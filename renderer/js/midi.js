// Controller MIDI USB (l'XDJ-RX3 collegato al computer, o un altro controller): ogni tasto, manopola, fader
// o rotella si collega a un comando con "Impara" (Impostazioni → Scorciatoie): si sceglie il comando e si tocca
// il controllo. Pulsanti (note o CC) = come i tasti della tastiera, premuto e rilasciato; manopole e fader
// muovono il controllo a schermo; la rotella jog manda passi relativi (64 = fermo, come sui controller Pioneer);
// il suo tocco (nota) fa scratch con VINYL acceso; SHIFT del controller vale come Maiusc.
// Mappe: "Personalizzata" (Impara), quella integrata dell'XDJ-RX3 e quelle importate (dalle mappe di Mixxx o da
// un file Dawnset condiviso da un altro utente). Ogni mappa resta legata al nome del controller e si
// ricarica quando lo si collega; un controller nuovo per cui Mixxx (installato) ha una mappa si configura da solo.
import { clamp, toast } from './util.js';
import { BEAT_LOOP_PADS } from './deck.js';
import { beatAt, timeAt } from './grid.js';
import { importMixxx, bestMatch } from './mixxx-map.js';
import { MixxxScripts } from './mixxx-bridge.js';
import { cmdlog, srcOf } from './cmdlog.js';
import { cueColor } from './hotcues.js';
import * as i18n from './i18n.js';

const STORE = 'ds.midi';                 // vecchia mappa unica (si trasferisce in "Personalizzata")
const PRESETS_STORE = 'ds.midiPresets', ACTIVE_STORE = 'ds.midiActive', ASSOC_STORE = 'ds.midiAssoc', SEEN_STORE = 'ds.midiSeen';
const JOG_SEC = 0.0025;   // secondi di brano per passo della rotella
export const SHARE_FORMAT = 'dawnset-midi';
const OLD_SHARE_FORMATS = ['cueline-midi', 'deckstation-midi'];   // mappe esportate con i nomi vecchi (Cueline, DeckStation)

// comandi che esistono solo come controlli MIDI: [id, etichetta, tipo]
export const MIDI_CONTROLS = (() => {
  const list = [];
  for (const d of ['A', 'B', 'C', 'D']) {
    list.push(
      [`${d}.shift`, i18n.t('SHIFT deck {d}', { d }), 'shift'],
      [`${d}.jog`, i18n.t('Rotella jog deck {d} (rotazione)', { d }), 'jog'],
      [`${d}.jogTouch`, i18n.t('Rotella jog deck {d} (tocco del piatto)', { d }), 'touch'],
      [`${d}.tempo`, i18n.t('TEMPO deck {d} (fader)', { d }), 'abs'],
      [`${d}.jogAdjust`, i18n.t('JOG ADJUST deck {d}', { d }), 'abs'],
      [`${d}.vinylSpeed`, i18n.t('VINYL SPEED ADJ deck {d}', { d }), 'abs'],
      ...['VOCAL', 'INST', 'BASS', 'DRUMS'].map((n, i) => [`${d}.stem${i + 1}fxAmt`, i18n.t('Effetto {n} deck {d}: quantità (SHIFT = durata)', { n, d }), 'abs']),
    );
  }
  for (const ch of ['A', 'B', 'C', 'D']) {
    for (const [k, n] of [['trim', 'TRIM'], ['hi', 'EQ HI'], ['mid', 'EQ MID'], ['low', 'EQ LOW'], ['color', 'COLOR'], ['fader', 'fader']]) {
      const i = 'ABCD'.indexOf(ch) + 1;
      list.push([`${ch}.${k}`, k === 'fader' ? i18n.t('fader canale {i}', { i }) : i18n.t('{n} canale {i}', { n, i }), 'abs']);
    }
  }
  list.push(['xf', 'Crossfader', 'abs'], ['master', 'MASTER LEVEL', 'abs'], ['booth', 'BOOTH MONITOR', 'abs'],
    ['hp.mixing', 'HEADPHONES MIXING', 'abs'], ['hp.level', 'HEADPHONES LEVEL', 'abs'], ['cfx.param', 'COLOR FX PARAMETER', 'abs'],
    ['bfx.time', 'BEAT FX TIME', 'abs'], ['bfx.depth', 'BEAT FX LEVEL/DEPTH', 'abs'],
    ['mic.level', 'MIC LEVEL', 'abs'], ['mic.hi', 'MIC EQ HI', 'abs'], ['mic.low', 'MIC EQ LOW', 'abs'], ['aux.trim', 'AUX TRIM', 'abs'],
    ['seq.vol', i18n.t('SEQUENCER volume'), 'abs'], ['seq.swing', 'SEQUENCER swing', 'abs']);
  return list.map(([id, label, kind]) => ({ id, label, kind }));
})();

// ---- mappa dell'XDJ-RX3 dall'elenco dei messaggi MIDI pubblicato dal costruttore (AlphaTheta "XDJ-RX3 MIDI Message List", 2021) ----
// Canali: deck 1 = 1, deck 2 = 2 (note e CC dei tasti, rotella, TEMPO); mixer ed effetti = 5 (tutti CC);
// pad: deck 1 = 6, deck 2 = 7; browser = 1. Lo SHIFT dell'RX3 non manda nulla: i tasti mandano note diverse.
// I pad indicano da soli la modalità: nota = modalità × 16 + (SHIFT ? 8 : 0) + pad.
const BFX_SELECT = { 42: 0, 55: 1, 51: 2, 43: 3, 54: 4, 53: 5, 59: 6, 50: 7, 57: 8, 63: 9, 58: 10, 46: 11, 61: 12, 62: 13 };   // CC → effetto
const CFX_SELECT = { 105: 0, 107: 1, 86: 2, 106: 3, 85: 4, 87: 5 };   // SPACE, DUB ECHO, CRUSH, SWEEP, NOISE, FILTER
export function rx3Map() {
  const m = {};
  for (const [d, c, p] of [['A', 1, 6], ['B', 2, 7]]) {
    const n = (note, id) => { m[`n${c}.${note}`] = id; };
    const cc = (num, id) => { m[`c${c}.${num}`] = id; };
    n(0, `${d}.play`); n(1, `${d}.cue`); n(31, `${d}.sync`); n(71, `${d}.doubles`); n(30, `${d}.master`); n(18, `${d}.vinyl`);
    n(17, `${d}.keylock`); n(16, `${d}.range`); n(4, `${d}.trackNext`); n(5, `${d}.trackPrev`); n(2, `${d}.searchFwd`); n(3, `${d}.searchBack`);
    n(33, `${d}.rev`); n(44, `${d}.slip`); n(6, `${d}.loopInPlain`); n(69, `${d}.loop4`); n(7, `${d}.loopOut`); n(8, `${d}.reloop`);
    n(11, `${d}.callNext`); n(12, `${d}.callPrev`); n(13, `${d}.memDelete`); n(10, `${d}.memory`); n(81, `${d}.load`); n(9, `${d}.quantize`);
    n(32, `${d}.jogTouch`); n(72, `${d}.jogTouch`);                     // tocco del piatto (anche con SHIFT)
    for (const x of [34, 41, 33, 38]) cc(x, `${d}.jog`);                 // piatto e bordo della rotella, anche con SHIFT
    cc(0, `${d}.tempo`); cc(30, `${d}.vinylSpeed`);
    n(34, `${d}.mode.hotcue`); n(38, `${d}.mode.gate`); n(35, `${d}.mode.beatloop`); n(39, `${d}.mode.beatloop`);
    n(36, `${d}.mode.sliploop`); n(40, `${d}.mode.release`); n(37, `${d}.mode.beatjump`); n(41, `${d}.mode.stemfx`);
    for (let k = 0; k < 128; k++) m[`n${p}.${k}`] = `${d}.rx3pad`;
  }
  const mx = (num, id) => { m[`c5.${num}`] = id; };
  mx(76, 'bfx.beatDown'); mx(77, 'bfx.beatUp'); mx(78, 'bfx.tap'); mx(126, 'bfx.auto');
  for (const x of Object.keys(BFX_SELECT)) mx(x, 'bfx.select');
  mx(34, 'bfx.ch.0'); mx(35, 'bfx.ch.1'); mx(41, 'bfx.ch.master');
  mx(45, 'bfx.timeRel'); mx(91, 'bfx.depth'); mx(114, 'bfx.on'); mx(52, 'bfx.on');
  mx(5, 'A.color'); mx(10, 'B.color'); mx(108, 'cfx.param');
  for (const x of Object.keys(CFX_SELECT)) mx(x, 'cfx.select');
  mx(11, 'xf'); mx(17, 'A.fader'); mx(18, 'B.fader'); mx(95, 'xf.curve');
  mx(1, 'A.trim'); mx(6, 'B.trim'); mx(2, 'A.hi'); mx(7, 'B.hi'); mx(3, 'A.mid'); mx(8, 'B.mid'); mx(4, 'A.low'); mx(9, 'B.low');
  mx(27, 'hp.mixing'); mx(26, 'hp.level'); mx(70, 'A.hp'); mx(71, 'B.hp'); mx(74, 'master.cue');
  mx(24, 'master'); mx(25, 'booth'); mx(122, 'aux.trim');
  m['c1.79'] = 'lib.scroll'; m['n1.51'] = 'lib.load'; m['n1.50'] = 'lib.back'; m['n1.48'] = 'lib.tag';
  return m;
}
const RX3_PAD_MODES = ['hotcue', 'beatloop', 'sliploop', 'beatjump', 'gate', 'beatloop', 'release', 'stemfx'];   // HOT CUE … EXTENSION1-4
// luci dei pad: l'elenco dice "0x01-0x7E accende il LED con il colore indicato" senza la tabella dei colori;
// si usano numeri diversi per gli hot cue A…H e uno per le altre modalità
const PAD_LED = [0x2a, 0x31, 0x01, 0x22, 0x0e, 0x3c, 0x16, 0x38];
const PAD_LED_MODE = { beatloop: 0x22, sliploop: 0x0e, beatjump: 0x2a, release: 0x31 };

// "n1.36" = nota 36 sul canale 1, "c1.19" = control change 19 sul canale 1
export function midiLabel(sig) {
  if (!sig) return 'MIDI';
  const m = /^([nc])(\d+)\.(\d+)$/.exec(sig);
  return m ? (m[1] === 'n' ? i18n.t('Nota {n} · ch {ch}', { n: m[3], ch: m[2] }) : `CC ${m[3]} · ch ${m[2]}`) : sig;
}

const readJson = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? def; } catch { return def; } };

export class MidiMap {
  constructor(app) {
    this.app = app;
    this.learning = null;      // comando in attesa di un controllo
    this.onLearn = null;       // avvisa le impostazioni
    this.shift = { A: false, B: false, C: false, D: false };
    this.inputs = [];
    this.ok = false;
    this.error = '';
    this.kinds = new Map(MIDI_CONTROLS.map((c) => [c.id, c.kind]));
    this.padUps = new Map();   // pad dell'RX3 tenuti premuti → cosa fare al rilascio
    this.outs = [];            // uscite MIDI dell'XDJ-RX3 (luci dei tasti)
    this.ledState = new Map(); // ultimo valore mandato a ogni luce
    this.takeRef = new Map();  // valore di partenza di ogni comando assoluto mentre l'automix suona (soglia del 3%)
    this.pickup = new Set();   // comandi mossi dall'automix: il fisico conta quando li raggiunge (aggancio morbido)
    this.pickPrev = new Map(); // ultimo valore fisico di un comando in attesa di aggancio (per vedere se lo scavalca)
    this.rx3 = false;
    this.allOuts = [];         // tutte le uscite MIDI (luci dei controller con mappa importata)
    this.lastAbs = new Map();  // ultimo valore dei controlli "diff" (encoder che mandano la posizione)
    this.mixxxIndex = [];      // mappe di Mixxx installato: { file, name, controllerId }
    this.onChange = null;      // avvisa le impostazioni (mappa cambiata)
    this.fns = this.buildFns();
    this.rx3Preset = { id: 'rx3', name: 'Pioneer XDJ-RX3 (mappa integrata)', source: 'builtin', map: rx3Map(), opts: {}, leds: [] };
    this.presets = this.loadPresets();
    this.activeId = localStorage.getItem(ACTIVE_STORE) || this.activeId || 'custom';
    if (!this.preset(this.activeId)) this.activeId = 'custom';
    this.assoc = readJson(ASSOC_STORE, {});             // nome del controller → mappa
    this.seen = new Set(readJson(SEEN_STORE, []));       // controller già visti (la configurazione automatica si fa una volta)
    this.scripts = new MixxxScripts(this);               // script delle mappe di Mixxx (mixxx-bridge.js)
  }

  // ---- mappe ----
  loadPresets() {
    const list = readJson(PRESETS_STORE, null);
    if (Array.isArray(list) && list.some((p) => p.id === 'custom')) return list;
    // prima volta: i collegamenti salvati diventano la mappa "Personalizzata" (o era l'RX3 completa)
    const old = readJson(STORE, {}) || {};
    const rx3 = this.rx3Preset.map, keys = Object.keys(rx3);
    const wasRx3 = keys.length && keys.every((s) => old[s] === rx3[s]);
    if (wasRx3) this.activeId = 'rx3';
    return [{ id: 'custom', name: 'Personalizzata (Impara)', source: 'learn', map: wasRx3 ? {} : old, opts: {}, leds: [] }];
  }

  preset(id) { return id === 'rx3' ? this.rx3Preset : this.presets.find((p) => p.id === id) || null; }
  get active() { return this.preset(this.activeId) || this.presets[0]; }
  get map() { return this.active.map; }
  get opts() { return this.active.opts || {}; }
  list() { return [this.presets.find((p) => p.id === 'custom'), this.rx3Preset, ...this.presets.filter((p) => p.id !== 'custom')]; }
  devicesOf(id) { return Object.keys(this.assoc).filter((n) => this.assoc[n] === id); }

  save() {
    try {
      localStorage.setItem(PRESETS_STORE, JSON.stringify(this.presets));
      localStorage.setItem(ACTIVE_STORE, this.activeId);
      localStorage.setItem(ASSOC_STORE, JSON.stringify(this.assoc));
      localStorage.setItem(SEEN_STORE, JSON.stringify([...this.seen]));
    } catch { /* non salvato */ }
  }

  // usa una mappa (e, se si indica il controller, la lega al suo nome)
  applyPreset(id, device = null) {
    if (!this.preset(id)) return false;
    this.activeId = id;
    if (device) this.assoc[device] = id;
    this.ledState.clear();
    this.save();
    this.scripts.sync();
    if (this.onChange) this.onChange();
    return true;
  }

  // la mappa dell'RX3 non si modifica: imparando un tasto diventa una copia "Personalizzata"
  ensureEditable() {
    if (this.activeId !== 'rx3') return;
    const custom = this.preset('custom');
    custom.map = { ...this.rx3Preset.map };
    custom.opts = {};
    this.activeId = 'custom';
  }

  addPreset(p) {
    const i = this.presets.findIndex((x) => x.id === p.id);
    if (i >= 0) this.presets[i] = p; else this.presets.push(p);
    this.save();
    return p;
  }

  // mappa di Mixxx (.midi.xml): tradotta e salvata
  importMixxxText(text, file = '') {
    const t = importMixxx(text);
    return this.addPreset({ id: `mx:${t.controllerId || t.name}`, name: `${t.name} (Mixxx)`, source: 'mixxx', file, author: t.author, map: t.map, opts: t.opts, leds: t.leds, stats: t.stats, scripts: t.scripts });
  }

  // mappe di Mixxx importate prima degli script: si aggiunge solo quello che serve agli script (la mappa resta com'è,
  // con eventuali controlli imparati)
  async addScripts(p) {
    if (!p || p.source !== 'mixxx' || p.scripts !== undefined || !p.file) return;
    try { p.scripts = importMixxx(await window.api.midi.readMixxx(p.file)).scripts; } catch { p.scripts = null; }
    this.save();
  }

  // mappa condivisa da un altro utente Dawnset (.json, vedi exportPreset)
  importShared(text) {
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(i18n.t('il file non è una mappa Dawnset')); }
    if (!j || (j.format !== SHARE_FORMAT && !OLD_SHARE_FORMATS.includes(j.format)) || typeof j.map !== 'object') throw new Error(i18n.t('il file non è una mappa Dawnset'));
    const map = {};
    for (const [s, id] of Object.entries(j.map)) if (/^[nc]\d{1,2}\.\d{1,3}$/.test(s) && typeof id === 'string') map[s] = id;
    const name = String(j.name || 'Mappa condivisa').slice(0, 80);
    return this.addPreset({ id: `ds:${name}`, name, source: 'file', author: String(j.author || ''), map, opts: j.opts && typeof j.opts === 'object' ? j.opts : {}, leds: Array.isArray(j.leds) ? j.leds : [] });
  }

  exportPreset(id = this.activeId) {
    const p = this.preset(id);
    return JSON.stringify({ format: SHARE_FORMAT, version: 1, name: p.name.replace(/ \((Mixxx|Impara)\)$/, ''), author: p.author || '', devices: this.devicesOf(id), map: p.map, opts: p.opts || {}, leds: p.leds || [] }, null, 1);
  }

  deletePreset(id) {
    if (id === 'custom' || id === 'rx3') return false;
    this.presets = this.presets.filter((p) => p.id !== id);
    for (const n of Object.keys(this.assoc)) if (this.assoc[n] === id) delete this.assoc[n];
    if (this.activeId === id) this.activeId = 'custom';
    this.save();
    if (this.onChange) this.onChange();
    return true;
  }

  // controller appena collegati: la mappa legata al loro nome; per uno nuovo, la mappa integrata (RX3) o quella
  // di Mixxx con il nome giusto, una volta sola (poi decide l'utente)
  async autoConfig() {
    for (const inp of this.inputs) {
      const name = inp.name;
      const linked = this.assoc[name];
      if (linked && this.preset(linked)) { await this.addScripts(this.preset(linked)); if (this.activeId !== linked) this.applyPreset(linked); continue; }
      if (this.seen.has(name)) continue;
      this.seen.add(name);
      this.save();
      if (/XDJ-RX3/i.test(name)) {
        if (!Object.keys(this.preset('custom').map).length || this.activeId === 'rx3') this.applyPreset('rx3', name);
        continue;
      }
      const m = bestMatch(name, this.mixxxIndex);
      if (!m) continue;
      try {
        const p = this.importMixxxText(await window.api.midi.readMixxx(m.file), m.file);
        this.applyPreset(p.id, name);
        toast(i18n.t('{name}: caricata la mappa di Mixxx "{map}" ({n} comandi). Si cambia in Audio e impostazioni → Controller MIDI.', { name, map: p.name.replace(/ \(Mixxx\)$/, ''), n: p.stats.mapped }));
      } catch (e) { console.warn('mappa Mixxx non caricata', m.file, e); }
    }
  }

  // comandi dei controller che non sono tasti della tastiera: [premuto, rilasciato] o funzione del valore
  buildFns() {
    const { app } = this;
    const f = {};
    for (const d of ['A', 'B', 'C', 'D']) {
      const deck = app.decks[d];
      const ui = () => app.deckUIs[d];
      Object.assign(f, {
        [`${d}.doubles`]: { down: () => app.instantDouble(d) },
        [`${d}.master`]: { down: () => { if (deck.track) app.sync.setMaster(d); } },
        [`${d}.vinyl`]: { down: () => { deck.vinyl = !deck.vinyl; } },
        [`${d}.load`]: { down: () => { const t = app.library.get(app.library.selected); if (t) app.loadToDeck(t, d); } },
        [`${d}.loopInPlain`]: { down: () => deck.loopIn() },
        [`${d}.loop4`]: { down: () => deck.loop4Beat() },
        [`${d}.memDelete`]: { down: () => deck.memoryDelete() },
        [`${d}.searchFwd`]: { down: () => deck.searchStart(1), up: () => deck.searchStop() },
        [`${d}.searchBack`]: { down: () => deck.searchStart(-1), up: () => deck.searchStop() },
        [`${d}.rx3pad`]: { pad: true },
        // comandi delle mappe importate (Mixxx): cue e trasporto
        [`${d}.cup`]: { down: () => { if (!deck.track) return; deck.seek(deck.cuePoint); if (!deck.playing) deck.start(); } },
        [`${d}.cueStop`]: { down: () => { if (!deck.track) return; deck.pause(); deck.seek(deck.cuePoint); } },
        [`${d}.cueSet`]: { down: () => { if (!deck.track) return; deck.cuePoint = deck.quantizeTime(deck.time); deck.saveMeta(); } },
        [`${d}.cueGoto`]: { down: () => deck.seek(deck.cuePoint) },
        [`${d}.stop`]: { down: () => { if (deck.playing) deck.pause(); } },
        [`${d}.eject`]: { down: () => { if (!deck.playing) deck.eject(); } },
        [`${d}.tap`]: { down: () => deck.tap() },
        // la griglia si sposta perché il beat più vicino cada qui (beats_translate_curpos di Mixxx)
        [`${d}.gridHere`]: { down: () => { if (!deck.bpm) return; const g = deck.grid, t = deck.time; deck.shiftGrid(t - timeAt(g, Math.round(beatAt(g, t)))); } },
      });
      for (const m of ['hotcue', 'gate', 'beatloop', 'sliploop', 'release', 'beatjump', 'stemfx']) {
        f[`${d}.mode.${m}`] = { down: () => { const base = { gate: 'hotcue', release: 'sliploop', stemfx: 'beatjump' }[m] || m; ui().setMode(base, m !== base); } };
      }
    }
    const bfx = app.engine.bfx;
    Object.assign(f, {
      'bfx.auto': { down: () => bfx.autoTempo() },
      'bfx.select': { value: (v, d1) => { if (v >= 64) bfx.set({ type: BFX_SELECT[d1] }); } },
      'bfx.ch.0': { down: () => { bfx.set({ ch: 0 }); bfx.autoTempo(); } },
      'bfx.ch.1': { down: () => { bfx.set({ ch: 1 }); bfx.autoTempo(); } },
      'bfx.ch.master': { down: () => { bfx.set({ ch: 4 }); bfx.autoTempo(); } },
      // TIME: passi relativi (1…30 in senso orario, 127…98 antiorario); ogni passo ±3 %
      'bfx.timeRel': { value: (v) => { const s = v < 64 ? v : v - 128; bfx.setManualMs(Math.max(1, Math.min(4000, Math.round(bfx.seconds * 1000 * 1.03 ** s)))); } },
      'cfx.select': { value: (v, d1) => { if (v >= 64) { const t = CFX_SELECT[d1]; app.engine.setColorFx(app.engine.colorType === t ? null : t); } } },
      'xf.curve': { value: (v) => { const c = v < 32 ? 'thru' : v < 96 ? 'mix' : 'cut'; app.engine.setCrossfader(app.engine.xfader, c); const sel = document.querySelector('.xf-curve'); if (sel) sel.value = c; } },
      'lib.scroll': { value: (v, d1, sig) => app.library.moveSelection(this.rel(sig, v, 'twos')) },
      'lib.next': { down: () => app.library.moveSelection(1) },
      'lib.prev': { down: () => app.library.moveSelection(-1) },
      'lib.load': { down: () => { const t = app.library.get(app.library.selected); if (t) app.loadToDeck(t, null); } },
      'lib.back': { down: () => app.library.setSource('all') },
      'lib.tag': { down: () => { if (app.library.selected) app.library.toggleTag(app.library.selected); } },
    });
    return f;
  }

  // comandi con un numero dentro (mappe importate): hot cue N, loop di N beat, salto di N beat
  dynFn(id) {
    const m = /^([ABCD])\.(hotcue|hotcueClear|beatloop|sliploop|jump|jumpLoop)\.(-?[\d.]+)$/.exec(id);
    if (!m) return null;
    const d = m[1], deck = this.app.decks[d], n = +m[3];
    const f = {
      hotcue: { down: () => { if (this.shift[d]) deck.clearHotcue(n - 1); else deck.hotcueDown(n - 1); }, up: () => deck.hotcueUp() },
      hotcueClear: { down: () => deck.clearHotcue(n - 1) },
      beatloop: { down: () => deck.autoLoop(n) },
      sliploop: { down: () => deck.slipLoopDown(n), up: () => deck.slipLoopUp() },
      jump: { down: () => deck.jumpBeats(n) },
      jumpLoop: { down: () => deck.beatJump(n) },
    }[m[2]];
    this.fns[id] = f;
    return f;
  }

  // passi di un encoder relativo: complemento a due (1 = +1, 127 = −1, come gli Hercules), centrato su 64
  // (65 = +1, 63 = −1, come i Pioneer), posizione assoluta (diff), o "auto" che riconosce le prime due
  rel(sig, v, def) {
    const o = this.opts[sig];
    const enc = (o && o.enc) || def;
    if (enc === 'off64') return v - 64;
    if (enc === 'twos') return v < 64 ? v : v - 128;
    if (enc === 'diff') {
      const last = this.lastAbs.get(sig);
      this.lastAbs.set(sig, v);
      if (last == null) return 0;
      let dv = v - last;
      if (dv > 64) dv -= 128; else if (dv < -64) dv += 128;
      return dv;
    }
    if (v >= 1 && v <= 31) return v;
    if (v >= 97) return v - 128;
    if (v >= 33 && v <= 95) return v - 64;
    return 0;
  }

  // mappa dell'XDJ-RX3 (si carica da sola quando l'RX3 è collegato e non ci sono collegamenti)
  loadRx3() { this.applyPreset('rx3'); }
  get isRx3() { return this.activeId === 'rx3'; }

  // stato di Dawnset per una luce delle mappe importate ("A.play", "B.hotcue.3"…)
  stateOn(s) {
    const { decks, engine, sync } = this.app;
    const m = /^([ABCD])\.(\w+)(?:\.(\d+))?$/.exec(s);
    if (!m) return false;
    const d = decks[m[1]], loaded = !!d.track;
    switch (m[2]) {
      case 'play': return d.playing && !d.cuePreview;
      case 'cue': return loaded && (d.cuePreview || (!d.playing && Math.abs(d.time - d.cuePoint) < 0.05));
      case 'sync': return d.sync;
      case 'master': return loaded && sync.masterId === m[1];
      case 'hp': return engine.channels[m[1]].cueOn;
      case 'keylock': return d.keylock;
      case 'slip': return d.slip || !!d.shadow;
      case 'quantize': return d.quantize;
      case 'loop': return d.loop.on;
      case 'rev': return d.reverse;
      case 'hotcue': return d.hotcues[+m[3] - 1] != null;
      default: return false;
    }
  }

  // uscite MIDI dei controller legati a una mappa (stesso nome dell'ingresso, o uno contenuto nell'altro)
  outsOf(id) {
    const names = this.devicesOf(id);
    return this.allOuts.filter((o) => names.some((n) => o.name === n || o.name.includes(n) || n.includes(o.name)));
  }

  // luci dei controller con una mappa importata: alle uscite che hanno il nome del controller legato alla mappa
  updatePresetLeds() {
    const leds = this.active.leds;
    if (!leds || !leds.length || !this.allOuts.length) return;
    const outs = this.outsOf(this.activeId);
    if (!outs.length) return;
    const hint = this.hint(), fast = Math.floor(performance.now() / 300) % 2 === 0;
    for (const l of leds) {
      const lit = hint && l.state === hint ? fast : this.stateOn(l.state);   // Learning mode: la prossima mossa lampeggia
      const key = `${l.status}.${l.midino}`, v = lit ? l.on : l.off;
      if (this.ledState.get(key) === v) continue;
      this.ledState.set(key, v);
      for (const o of outs) { try { o.send([l.status, l.midino, v]); } catch { /* uscita scollegata */ } }
    }
  }

  // luci dell'XDJ-RX3 (MIDI OUT con gli stessi numeri dei tasti): stato di Dawnset → LED, solo i cambiamenti
  updateLeds() {
    if (!this.rx3) { this.updatePresetLeds(); return; }
    if (!this.outs.length) return;
    const { decks, engine, sync, deckUIs } = this.app;
    const want = new Map();
    const set = (st, d1, v) => want.set(`${st}.${d1}`, v === true ? 127 : v || 0);
    const blink = Math.floor(performance.now() / 500) % 2 === 0;
    for (const [d, ch, pch] of [['A', 0, 5], ['B', 1, 6]]) {
      const k = decks[d], st = 0x90 + ch, loaded = !!k.track;
      const playing = k.playing && !k.cuePreview, atCue = Math.abs(k.time - k.cuePoint) < 0.05;
      set(st, 0, playing || (loaded && !k.playing && blink));              // PLAY: acceso in play, lampeggia in pausa
      set(st, 1, loaded && (k.cuePreview || (!k.playing && atCue) || (!k.playing && blink)));
      set(st, 31, k.sync); set(st, 30, loaded && sync.masterId === d); set(st, 17, k.keylock); set(st, 18, k.vinyl);
      set(st, 33, k.reverse); set(st, 44, k.slip || (!!k.shadow && blink)); set(st, 9, k.quantize);
      set(st, 6, k.loop.on || k.adjust === 'in'); set(st, 7, k.loop.on || k.adjust === 'out'); set(st, 8, k.loop.on);
      // Learning mode dell'automix: il tasto della prossima mossa lampeggia veloce
      const hint = this.hint(), fast = Math.floor(performance.now() / 300) % 2 === 0;
      for (const [name, note] of [['play', 0], ['cue', 1], ['sync', 31], ['master', 30]]) if (hint === `${d}.${name}`) set(st, note, fast);
      const mode = deckUIs[d].mode;
      const idx = { hotcue: 0, beatloop: 1, sliploop: 2, beatjump: 3, gate: 4, release: 6, stemfx: 7 }[mode];
      for (let i = 0; i < 4; i++) { set(st, 34 + i, idx === i); set(st, 38 + i, idx === 4 + i); }   // PAD MODE (e con SHIFT)
      for (let i = 0; i < 8; i++) {
        let v;
        if (mode === 'hotcue' || mode === 'gate') v = k.hotcues[i] != null ? PAD_LED[cueColor(k.hotcueTags[i], i)] : 0;
        else if (mode === 'beatloop') v = k.loop.on && k.loop.beats === BEAT_LOOP_PADS[i] ? 0x7e : PAD_LED_MODE.beatloop;
        else if (mode === 'stemfx') v = i >= 4 ? PAD_LED_MODE.beatjump : k.stemFx[i].on ? PAD_LED[i] : 0;
        else v = PAD_LED_MODE[mode];
        set(0x90 + pch, idx * 16 + i, v);
      }
    }
    set(0xb4, 70, engine.channels.A.cueOn); set(0xb4, 71, engine.channels.B.cueOn); set(0xb4, 74, !!engine.masterCue);
    set(0xb4, 114, engine.bfx.on);
    for (const [cc, t] of Object.entries(CFX_SELECT)) set(0xb4, +cc, engine.colorType === t);
    for (const [key, v] of this.ledState) if (!want.has(key) && v) want.set(key, 0);   // pad di un'altra modalità: spenti
    for (const [key, v] of want) {
      if (this.ledState.get(key) === v) continue;
      this.ledState.set(key, v);
      const [st, d1] = key.split('.').map(Number);
      for (const o of this.outs) { try { o.send([st, d1, v]); } catch { /* uscita scollegata */ } }
    }
  }

  async init() {
    if (!navigator.requestMIDIAccess) { this.error = i18n.t('MIDI non disponibile'); return; }
    try {
      // sysex: alcuni script di Mixxx lo usano per schermi e luci (se non è concesso, solo i messaggi normali)
      this.access = await navigator.requestMIDIAccess({ sysex: true }).catch(() => navigator.requestMIDIAccess());
      this.ok = true;
      // mappe di Mixxx installato: servono a configurare da soli i controller nuovi
      this.mixxxIndex = await window.api.midi.mixxxIndex().catch(() => []);
      const attach = () => {
        this.inputs = [...this.access.inputs.values()];
        this.allOuts = [...this.access.outputs.values()];
        this.outs = this.allOuts.filter((o) => /XDJ-RX3/i.test(o.name));
        this.ledState.clear();   // controller (ri)collegato: si rimandano tutte le luci
        // la Mk1 è letta in HID (hid-mk1.js): se è collegata, la porta MIDI del driver Hercules non si usa,
        // altrimenti ogni tasto arriva due volte (HID e MIDI) e il PLAY si accende e si spegne subito
        for (const i of this.inputs) i.onmidimessage = (e) => {
          if (/Hercules DJ Console/i.test(i.name) && this.app.hidMk1 && this.app.hidMk1.connected) return;
          this.onMessage(e.data);
        };
        this.autoConfig().then(() => { this.scripts.sync(); if (this.onChange) this.onChange(); });
      };
      attach();
      this.access.onstatechange = attach;
      setInterval(() => { this.rx3 = this.isRx3; this.updateLeds(); }, 100);
    } catch (e) {
      this.error = String((e && e.message) || e);
    }
  }

  sigOf(id) { return Object.keys(this.map).find((s) => this.map[s] === id) || ''; }
  learn(id) { this.learning = id; }
  cancelLearn() { this.learning = null; }
  clear(id) {
    this.ensureEditable();
    for (const s of Object.keys(this.map)) if (this.map[s] === id) delete this.map[s];
    this.save();
  }
  // "Cancella collegamenti MIDI": svuota la mappa personalizzata e la rende attiva
  reset() {
    const c = this.preset('custom');
    c.map = {}; c.opts = {};
    this.activeId = 'custom';
    this.save();
    if (this.onChange) this.onChange();
  }

  assign(sig, id) {
    this.clear(id);
    this.map[sig] = id;
    if (this.opts[sig]) delete this.opts[sig];   // il controllo cambia comando: le sue opzioni non valgono più
    this.save();
  }

  onMessage(data) {
    const [st, d1, d2 = 0] = data;
    const type = st & 0xf0, ch = (st & 0x0f) + 1;
    // controllo affidato a uno script di Mixxx in funzione: va a lui (anche pitch bend e simili)
    const toScript = !this.learning && this.scripts.handles(st, d1);
    if (toScript && type !== 0x90 && type !== 0x80 && type !== 0xb0) { this.scripts.input(data); return; }
    if (type !== 0x90 && type !== 0x80 && type !== 0xb0) return;
    const sig = `${type === 0xb0 ? 'c' : 'n'}${ch}.${d1}`;
    const noteOff = type === 0x80 || (type === 0x90 && d2 === 0);
    const owned = this.scripts.owns(sig);
    cmdlog.add({ src: 'MIDI', dir: 'in', text: `${sig} ${type === 0xb0 ? 'CC' : noteOff ? 'nota off' : 'nota on'} valore ${d2}${toScript ? ' → script di Mixxx' : this.map[sig] && !owned ? ' → ' + this.map[sig] : ' (non assegnato)'}` });
    if (toScript) { this.scripts.input(data); return; }
    if (this.learning) {
      if (noteOff) return;   // si impara alla pressione
      const id = this.learning;
      this.learning = null;
      this.assign(sig, id);
      if (this.onLearn) this.onLearn(id, sig);
      return;
    }
    const id = this.map[sig];
    if (!id || owned) return;   // nome indovinato di un controllo dello script: con lo script in funzione decide lui
    this.dispatch(id, type === 0xb0 ? d2 >= 64 : !noteOff, d2, d1, sig);
  }

  // Learning mode dell'automix o rilettura di un mix: il comando della prossima mossa
  hint() { const { automix, mixReplay } = this.app; return (automix && automix.hint) || (mixReplay && mixReplay.hint) || null; }

  // l'automix ha mosso questo comando a schermo: quello fisico conterà quando lo raggiunge
  requirePickup(id) {
    this.pickup.add(id);
    this.pickPrev.delete(id);
  }

  dispatch(id, pressed, value, d1, sig = '') {
    const deckId = /^[ABCD]\./.test(id) ? id[0] : null;
    const kind = this.kinds.get(id);
    cmdlog.add({ src: srcOf(sig), dir: 'out', text: `${id} ${kind === 'abs' || kind === 'jog' ? 'valore ' + value : pressed ? 'premuto' : 'rilasciato'}` });
    // automix acceso: toccare un suo comando gli toglie i comandi. Per i comandi assoluti conta solo un movimento
    // di almeno il 3% dal valore precedente (i piccoli disturbi MIDI no; il primo messaggio nemmeno).
    const am = this.app.takeover;
    // Lo spostamento si misura dal valore che il comando aveva quando l'automix suonava già (o dal primo messaggio):
    // un fader mosso piano manda valori a passi di 1–2, che sommati superano la soglia.
    if (kind === 'abs') {
      if (am && am.active) {
        const ref = this.takeRef.get(sig);
        if (ref == null) this.takeRef.set(sig, value); else if (Math.abs(value - ref) >= 127 * 0.03) am.userInput(id);
      } else this.takeRef.set(sig, value);
    } else if (am && am.active && (kind === 'jog' || kind === 'touch' || pressed)) am.userInput(id);
    const fn = this.fns[id] || this.dynFn(id);
    if (fn) {
      if (fn.pad) { this.rx3Pad(deckId, d1, pressed); return; }
      if (fn.value) { fn.value(value, d1, sig); return; }
      if (pressed) { if (fn.down) fn.down(); } else if (fn.up) fn.up();
      return;
    }
    const { decks, controls } = this.app;
    if (kind === 'shift') { this.shift[deckId] = pressed; return; }
    if (kind === 'touch') {
      const d = decks[deckId];
      if (pressed) { if (d.vinyl) d.scratchStart(); } else d.scratchEnd();
      return;
    }
    if (kind === 'jog') { this.jog(decks[deckId], this.rel(sig, value, 'off64')); return; }
    if (kind === 'abs') {
      const c = controls && controls[id];
      const o = this.opts[sig];
      const v = o && o.invert ? 127 - value : value;
      if (!c) return;
      // SHIFT del controller + manopola: il secondo valore; poi la manopola torna a contare quando raggiunge quella a schermo
      if (c.setShifted && this.shift[deckId]) { c.setShifted(v / 127); this.requirePickup(id); return; }
      const x = c.min + (v / 127) * (c.max - c.min);
      // aggancio morbido: dopo che l'automix ha mosso il comando a schermo, quello fisico (senza motore) conta
      // solo quando lo raggiunge, così il volume non salta
      if (this.pickup.has(id)) {
        // aggancia quando il fisico è vicino alla posizione a schermo o la scavalca (mosso veloce)
        const prev = this.pickPrev.get(id);
        this.pickPrev.set(id, x);
        const crossed = prev != null && (prev - c.value) * (x - c.value) <= 0;
        if (Math.abs(x - c.value) > 0.02 * (c.max - c.min) && !crossed) return;
        this.pickup.delete(id);
        this.pickPrev.delete(id);
      }
      c.set(x);
      return;
    }
    // pulsante: come il tasto della tastiera; SHIFT del controller (di quel deck, o di uno qualsiasi) = Maiusc
    const h = this.app.keymap.handlers[id];
    if (!h) return;
    // velocity: la forza della nota (0…127) arriva ai pad del sampler; per gli altri comandi non conta
    const e = { shiftKey: deckId ? this.shift[deckId] : Object.values(this.shift).some(Boolean), repeat: false, velocity: Math.max(0, Math.min(1, value / 127)) };
    if (Array.isArray(h)) (pressed ? h[0] : h[1])(e);
    else if (pressed) h(e);
  }

  // pad dell'RX3: la nota dice modalità, SHIFT e pad (modalità × 16 + SHIFT × 8 + pad)
  rx3Pad(deckId, note, pressed) {
    const key = `${deckId}${note}`;
    if (!pressed) { const up = this.padUps.get(key); this.padUps.delete(key); if (up) up(); return; }
    const mode = RX3_PAD_MODES[note >> 4], shift = (note & 8) !== 0, pad = note & 7;
    const ui = this.app.deckUIs[deckId];
    // GATE CUE e RELEASE FX sono modalità a sé; per le altre lo SHIFT vale come Maiusc sul pad
    if (mode === 'gate') ui.setMode('hotcue', true); else if (mode === 'release') ui.setMode('sliploop', true); else if (mode === 'stemfx') ui.setMode('beatjump', true); else ui.setMode(mode, false);
    const up = ui.padDown(pad, { shiftKey: shift });
    if (up) this.padUps.set(key, up);
  }

  // rotella: scratch se il piatto è toccato con VINYL, altrimenti nudge in play e scrub in pausa (JOG ADJUST)
  jog(d, steps) {
    if (!d.track || !steps) return;
    if (d.scratching) { d.scratchMove(steps * JOG_SEC); return; }
    if (d.adjust) { d.adjustLoop(steps * JOG_SEC * 0.25); return; }
    const k = 2 ** ((0.5 - d.jogAdjust) * 2);
    if (d.playing) {
      d.setBend(clamp(steps * 0.01 * k, -0.35, 0.35));
      clearTimeout(this.jogTimer);
      this.jogTimer = setTimeout(() => d.setBend(0), 60);
    } else d.seek(d.time + steps * JOG_SEC * k);
  }
}
