// Ponte tra Dawnset e gli script dei controller di Mixxx (mixxx-script.js, nel Worker chiuso mixxx-worker.js):
// i controlli che la mappa affida a uno script vanno al Worker; lo stato di Dawnset (play, posizione, hot cue,
// loop, livelli…) gli arriva ogni 33 ms con i nomi dei comandi di Mixxx; i comandi che lo script cambia tornano
// qui e diventano comandi di Dawnset (passando da MidiMap.dispatch, così valgono automix, aggancio e registro).
// Se lo script non si carica, si blocca o dà troppi errori, si ferma e restano i comandi della mappa senza script.
import { toast, clamp } from './util.js';
import * as i18n from './i18n.js';
import { mixxxTarget } from './mixxx-map.js';
import { PITCH_RANGES, HOTCUES } from './deck.js';
import { HOTCUE_COLORS, cueColor } from './hotcues.js';

const SR = 44100;          // campioni al secondo dichiarati agli script: le posizioni sono in campioni stereo (× 2)
const STATE_MS = 33;
const HANG_MS = 4000;      // senza risposta per 4 s lo script si considera bloccato
const JOG_SEC = 0.0025;    // secondi di brano per passo della rotella (come midi.js)

// TRIM: ±12 dB ↔ guadagno di Mixxx (1 = 0 dB); EQ: -1 = kill, 0 = piatto, +1 = +6 dB ↔ guadagno di Mixxx 0…4
const trimToGain = (k) => 10 ** ((k * 12) / 20);
const gainToTrim = (g) => clamp((20 * Math.log10(Math.max(g, 1e-4))) / 12, -1, 1);
const eqToGain = (k) => (k < 0 ? 1 + k : 10 ** ((k * 6) / 20));
const gainToEq = (g) => (g < 1 ? clamp(g - 1, -1, 0) : clamp((20 * Math.log10(g)) / 6, 0, 1));
// livelli del master e della cuffia: guadagno di Mixxx (1 = normale, fino a 5) ↔ manopola con il suo valore normale
const gainToKnob = (g, def) => clamp(g <= 1 ? g * def : def + ((1 - def) * (g - 1)) / 4, 0, 1);
const STATE_KEYS = { pfl: 'hp', keylock: 'keylock', sync_enabled: 'sync', slip_enabled: 'slip', quantize: 'quantize', reverse: 'rev' };
const EQ_KEYS = { filterHigh: 'hi', filterMid: 'mid', filterLow: 'low' };

export class MixxxScripts {
  constructor(midi) {
    this.midi = midi;
    this.app = midi.app;
    this.worker = null;
    this.preset = null;      // mappa a cui appartiene lo script avviato (o fermato per errore)
    this.ready = false;
    this.failed = '';        // motivo dell'ultimo arresto
    this.last = new Map();   // ultimo valore mandato allo script
    this.vals = new Map();   // ultimo valore messo dallo script (beatjump_size, beatloop_size…)
    this.kills = {};         // EQ prima di un kill
    this.scr2 = {};          // scratch2 (velocità del piatto) per deck
    this.missing = 0;
    this.binds = new Set();
    this.sigs = new Set();
  }

  get running() { return !!this.worker && this.ready; }
  handles(status, d1) { return this.running && this.binds.has(`${status}.${d1}`); }
  // controlli dello script: con lo script in funzione il nome indovinato della mappa non vale
  owns(sig) { return this.running && this.sigs.has(sig); }

  // avvia o ferma lo script per la mappa attiva (solo se un controller legato a quella mappa è collegato)
  async sync() {
    const midi = this.midi, p = midi.active;
    const names = p ? midi.devicesOf(p.id) : [];
    const connected = midi.inputs.some((i) => names.includes(i.name));
    const want = p && p.source === 'mixxx' && p.scripts && connected ? p : null;
    if (want && want === this.preset && (this.worker || this.failed)) return;
    if (!want && !this.preset) return;
    this.stop();
    if (!want) return;
    this.preset = want;
    this.failed = '';
    let texts;
    try { texts = await window.api.midi.readMixxxScripts(want.file || '', want.scripts.files.map((f) => f.file)); } catch (e) { this.fail(want, (e && e.message) || String(e)); return; }
    if (this.preset !== want) return;
    const prefix = new Map(want.scripts.files.map((f) => [f.file, f.prefix]));
    this.launch(want, texts.map((t) => ({ name: t.name, text: t.text, prefix: prefix.get(t.name) || '' })));
  }

  // avvia il Worker con i file già letti (anche dall'autotest, con uno script di prova)
  launch(want, files) {
    if (this.worker) this.stop();
    this.preset = want;
    this.failed = '';
    this.binds = new Set(want.scripts.binds.map((b) => `${b.status}.${b.midino}`));
    this.sigs = new Set(want.scripts.sigs);
    const w = new Worker(new URL('./mixxx-worker.js', import.meta.url), { type: 'module' });
    this.worker = w;
    this.ready = false;
    this.last.clear(); this.vals.clear(); this.kills = {}; this.scr2 = {};
    w.onmessage = (e) => this.onWorker(want, e.data || {});
    w.onerror = (e) => { e.preventDefault(); this.fail(want, e.message || i18n.t('errore nello script')); };
    w.postMessage({ type: 'load', files, binds: want.scripts.binds, settings: want.scripts.settings, id: want.id.replace(/^mx:/, '') });
    this.pong = performance.now();
    this.pingAt = 0;
    this.timer = setInterval(() => this.tick(), STATE_MS);
  }

  stop() {
    clearInterval(this.timer);
    const w = this.worker;
    if (w) { try { w.postMessage({ type: 'stop' }); } catch { /* già chiuso */ } setTimeout(() => w.terminate(), 300); }   // il tempo di spegnere le luci
    for (const id of Object.keys(this.scr2)) { const d = this.app.decks[id]; if (d && d.scratching) d.scratchEnd(); }
    this.worker = null; this.ready = false; this.preset = null; this.scr2 = {};
  }

  fail(p, text) {
    if (this.preset !== p) return;
    this.stop();
    this.preset = p;
    this.failed = text;
    toast(i18n.t('Script di Mixxx della mappa "{name}" fermato: {why}. Per i suoi controlli valgono i comandi indovinati dal nome.', { name: p.name.replace(/ \(Mixxx\)$/, ''), why: text }), 'error');
    if (this.midi.onChange) this.midi.onChange();
  }

  // stato per le impostazioni
  statusOf(p) {
    if (!p.scripts) return '';
    if (this.preset === p && this.running) {
      return this.missing ? i18n.t('Script di Mixxx in funzione ({n} controlli, {m} senza funzione nello script).', { n: this.binds.size, m: this.missing })
        : i18n.t('Script di Mixxx in funzione ({n} controlli).', { n: this.binds.size });
    }
    if (this.preset === p && this.failed) return i18n.t('Script di Mixxx fermato ({why}): per i suoi controlli valgono i comandi indovinati dal nome.', { why: this.failed });
    return i18n.t('Gli script di Mixxx della mappa partono quando colleghi il controller.');
  }

  input(data) { if (this.worker) this.worker.postMessage({ type: 'midi', data: Array.from(data) }); }

  onWorker(p, m) {
    if (this.preset !== p || !this.worker) return;
    switch (m.type) {
      case 'ready':
        if (!m.ok) { this.fail(p, m.error || i18n.t('non si carica')); return; }
        this.ready = true;
        this.missing = (m.missing || []).length;
        if (this.missing) console.warn('script Mixxx: funzioni non trovate', m.missing);
        if (this.midi.onChange) this.midi.onChange();
        return;
      case 'pong': this.pong = performance.now(); return;
      case 'set':
        if (typeof m.group === 'string' && typeof m.key === 'string' && Number.isFinite(m.value)) this.apply(m.group, m.key, m.value);
        return;
      case 'midi': this.send(m.data); return;
      case 'scratch': this.scratch(m.deck, !!m.on); return;
      case 'scratchTick': this.scratchTick(m.deck, Number(m.sec) || 0); return;
      case 'brake': { const id = this.deckOf(m.deck); if (id && m.on && this.app.decks[id].playing) this.midi.dispatch(`${id}.stop`, true, 127, 0, 'mx'); return; }
      case 'error': console.warn('script Mixxx:', m.text); return;
      case 'fatal': this.fail(p, m.text || i18n.t('troppi errori')); return;
      case 'log': console.debug('script Mixxx:', m.text); return;
      default:
    }
  }

  // luci e schermi: alle uscite MIDI del controller legato alla mappa
  send(data) {
    if (!Array.isArray(data) || !data.length || data.length > 4096 || !data.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) return;
    for (const o of this.midi.outsOf(this.preset.id)) { try { o.send(data); } catch { /* uscita scollegata o sysex non consentito */ } }
  }

  tick() {
    const t = performance.now();
    if (t - this.pong > HANG_MS) { this.fail(this.preset, i18n.t('lo script non risponde')); return; }
    if (t - this.pingAt > 1000) { this.pingAt = t; this.worker.postMessage({ type: 'ping' }); }
    for (const [id, v] of Object.entries(this.scr2)) { const d = this.app.decks[id]; if (d.scratching && v) d.scratchMove((v * STATE_MS) / 1000); }
    if (!this.ready) return;
    const changes = [];
    for (const [k, v] of this.snapshot()) {
      if (this.last.get(k) === v) continue;
      this.last.set(k, v);
      const i = k.indexOf('|');
      changes.push([k.slice(0, i), k.slice(i + 1), v]);
    }
    if (changes.length) this.worker.postMessage({ type: 'state', changes });
  }

  get visible() { return Number(document.body.dataset.decks) || 2; }
  // [ChannelN] → deck di Dawnset: con 4 deck a schermo uno a uno, altrimenti 3 e 4 sono A e B
  deckOf(n) { n = Number(n); if (!(n >= 1 && n <= 4)) return null; return n <= this.visible ? 'ABCD'[n - 1] : n % 2 ? 'A' : 'B'; }

  snapshot() {
    const { decks, engine, controls: C = {} } = this.app, midi = this.midi;
    const out = new Map();
    for (let n = 1; n <= 4; n++) {
      const id = this.deckOf(n), d = decks[id], ch = engine.channels[id], g = `[Channel${n}]`;
      const put = (k, v) => out.set(`${g}|${k}`, typeof v === 'boolean' ? +v : Number.isFinite(v) ? v : 0);
      const loaded = !!d.track, dur = loaded ? d.duration || 0 : 0, t = loaded ? d.time : 0;
      const playing = d.playing && !d.cuePreview, phase = loaded ? d.beatPhase(t) : null, lvl = ch.level();
      put('play', playing); put('play_indicator', playing); put('cue_indicator', midi.stateOn(`${id}.cue`));
      put('track_loaded', loaded); put('duration', dur); put('track_samples', dur * SR * 2); put('track_samplerate', SR);
      put('playposition', dur ? t / dur : 0); put('bpm', loaded ? d.effBpm || 0 : 0); put('file_bpm', loaded ? d.bpm || 0 : 0);
      put('rate', C[`${id}.tempo`] ? C[`${id}.tempo`].value : 0); put('rateRange', d.pitchRange / 100);
      put('keylock', d.keylock); put('sync_enabled', d.sync); put('sync_leader', midi.stateOn(`${id}.master`)); put('pfl', ch.cueOn);
      if (C[`${id}.fader`]) put('volume', C[`${id}.fader`].value);
      if (C[`${id}.trim`]) put('pregain', trimToGain(C[`${id}.trim`].value));
      for (const [k, b] of Object.entries(EQ_KEYS)) if (C[`${id}.${b}`]) put(k, eqToGain(C[`${id}.${b}`].value));
      put('loop_enabled', d.loop.on); put('loop_start_position', d.loop.in != null ? d.loop.in * SR * 2 : -1); put('loop_end_position', d.loop.out != null ? d.loop.out * SR * 2 : -1);
      put('quantize', d.quantize); put('slip_enabled', d.slip); put('reverse', d.reverse);
      put('vu_meter', Math.min(1, lvl)); put('peak_indicator', lvl > 0.98);
      put('beat_active', playing && phase != null && phase < 0.15); put('beat_distance', phase ?? 0);
      put('cue_point', d.cuePoint * SR * 2); put('scratch2_enable', d.scratching); put('end_of_track', playing && dur - t < 30);
      for (let i = 0; i < HOTCUES; i++) {
        const h = loaded ? d.hotcues[i] : null;
        put(`hotcue_${i + 1}_enabled`, h != null); put(`hotcue_${i + 1}_status`, h != null);
        put(`hotcue_${i + 1}_position`, h != null ? h * SR * 2 : -1);
        put(`hotcue_${i + 1}_color`, parseInt(HOTCUE_COLORS[cueColor(d.hotcueTags[i], i)].slice(1), 16));
      }
    }
    const [l, r] = engine.masterLevels();
    const m = (k, v) => out.set(`[Master]|${k}`, Number.isFinite(v) ? v : 0);
    if (C.xf) m('crossfader', C.xf.value * 2 - 1);
    if (C['hp.mixing']) m('headMix', C['hp.mixing'].value * 2 - 1);
    m('vu_meter_left', Math.min(1, l)); m('vu_meter_right', Math.min(1, r)); m('vu_meter', Math.min(1, Math.max(l, r)));
    m('num_decks', this.visible);
    return out;
  }

  // ---- comandi dello script → Dawnset ----
  press(id) { this.midi.dispatch(id, true, 127, 0, 'mx'); this.midi.dispatch(id, false, 0, 0, 'mx'); }
  // manopola o fader a un valore di Dawnset (passa da dispatch per l'automix e l'aggancio morbido)
  abs(id, x) {
    const c = this.app.controls && this.app.controls[id];
    if (!c) return;
    this.midi.dispatch(id, true, clamp(((x - c.min) / (c.max - c.min)) * 127, 0, 127), 0, `mx:${id}`);
  }
  kill(id, on) {
    const c = this.app.controls && this.app.controls[id];
    if (!c) return;
    if (on) { if (this.kills[id] == null) this.kills[id] = c.value; this.abs(id, -1); } else if (this.kills[id] != null) { this.abs(id, this.kills[id]); delete this.kills[id]; }
  }

  apply(group, key, v) {
    this.vals.set(`${group}|${key}`, v);
    const ch = /^\[Channel([1-4])\]$/.exec(group);
    if (ch) { this.applyDeck(this.deckOf(+ch[1]), group, key, v); return; }
    this.applyOther(group, key, v);
  }

  applyDeck(id, group, key, v) {
    const { decks, engine } = this.app, d = decks[id], on = v > 0;
    const state = { pfl: engine.channels[id].cueOn, keylock: d.keylock, sync_enabled: d.sync, slip_enabled: d.slip, quantize: d.quantize, reverse: d.reverse };
    if (key === 'play') { if (on !== (d.playing && !d.cuePreview)) this.press(`${id}.play`); return; }
    if (STATE_KEYS[key]) { if (on !== !!state[key]) this.press(`${id}.${STATE_KEYS[key]}`); return; }
    if (EQ_KEYS[key]) { this.abs(`${id}.${EQ_KEYS[key]}`, gainToEq(v)); return; }
    let m = /^filter(High|Mid|Low)Kill$/.exec(key);
    if (m) { this.kill(`${id}.${EQ_KEYS[`filter${m[1]}`]}`, on); return; }
    const size = (k) => this.vals.get(`${group}|${k}`) || 4;
    switch (key) {
      case 'sync_leader': case 'sync_master': if (on) this.press(`${id}.master`); return;
      case 'loop_enabled': if (!on && d.loop.on) d.exitLoop(); else if (on && !d.loop.on) d.reloop(); return;
      case 'rate': this.abs(`${id}.tempo`, clamp(v, -1, 1)); return;
      case 'volume': this.abs(`${id}.fader`, clamp(v, 0, 1)); return;
      case 'pregain': this.abs(`${id}.trim`, gainToTrim(v)); return;
      case 'playposition': if (d.track) d.seek(clamp(v, 0, 1) * d.duration); return;
      case 'jog': this.midi.jog(d, v); return;
      case 'scratch2_enable': if (on) { if (d.scratchStart() !== false) this.scr2[id] = this.scr2[id] || 0; } else { delete this.scr2[id]; d.scratchEnd(); } return;
      case 'scratch2': if (id in this.scr2) this.scr2[id] = v; return;
      case 'rateRange': { const r = PITCH_RANGES.reduce((a, b) => (Math.abs(b - v * 100) < Math.abs(a - v * 100) ? b : a)); if (r !== d.pitchRange) d.setPitchRange(r); return; }
      case 'beatjump_forward': case 'beatjump_backward': if (on) d.jumpBeats((key.endsWith('forward') ? 1 : -1) * size('beatjump_size')); return;
      case 'beatloop_activate': if (on) d.autoLoop(size('beatloop_size')); return;
      case 'loop_start_position': case 'loop_end_position': {
        const a = this.vals.get(`${group}|loop_start_position`), b = this.vals.get(`${group}|loop_end_position`);
        if (d.loop.on && a >= 0 && b > a) d.setLoop(a / SR / 2, b / SR / 2);
        return;
      }
      default:
    }
    m = /^hotcue_(\d+)_(set|goto|gotoandplay|gotoandstop)$/.exec(key);
    if (m) {
      const i = +m[1] - 1, h = d.hotcues[i];
      if (!on || i >= HOTCUES || !d.track) return;
      if (m[2] === 'set') { if (h == null) d.hotcue(i); return; }
      if (h == null) return;
      if (m[2] === 'gotoandstop') d.pause();
      d.seek(h);
      if (m[2] === 'gotoandplay' && !d.playing) d.start();
      return;
    }
    this.generic(group, key, v, id);
  }

  applyOther(group, key, v) {
    const on = v > 0;
    if (group === '[Master]') {
      const f = { crossfader: ['xf', (v + 1) / 2], headMix: ['hp.mixing', (v + 1) / 2], gain: ['master', gainToKnob(v, 0.85)], headGain: ['hp.level', gainToKnob(v, 0.8)], booth_gain: ['booth', gainToKnob(v, 0.5)] }[key];
      if (f) this.abs(f[0], f[1]);
      return;
    }
    if (group === '[Library]' || group === '[Playlist]') {
      const lib = this.app.library;
      if (/^(MoveVertical|SelectTrackKnob|ScrollVertical)$/.test(key)) { if (v) lib.moveSelection(Math.round(v)); return; }
      if (/^(MoveUp|SelectPrevTrack)$/.test(key)) { if (on) lib.moveSelection(-1); return; }
      if (/^(MoveDown|SelectNextTrack)$/.test(key)) { if (on) lib.moveSelection(1); return; }
      if (/^(GoToItem|LoadSelectedIntoFirstStopped)$/.test(key)) { if (on) this.midi.dispatch('lib.load', true, 127, 0, 'mx'); return; }
      return;
    }
    let m = /^\[EqualizerRack1_\[Channel([1-4])\]_Effect1\]$/.exec(group);
    if (m) {
      const id = this.deckOf(+m[1]);
      const b = { parameter1: 'low', parameter2: 'mid', parameter3: 'hi' }[key];
      if (b) { this.abs(`${id}.${b}`, gainToEq(v)); return; }
      const k = /^button_parameter([1-3])$/.exec(key);
      if (k) this.kill(`${id}.${['low', 'mid', 'hi'][+k[1] - 1]}`, on);
      return;
    }
    m = /^\[QuickEffectRack1_\[Channel([1-4])\]\]$/.exec(group);
    if (m) { if (key === 'super1') this.abs(`${this.deckOf(+m[1])}.color`, clamp(v * 2 - 1, -1, 1)); return; }
    if (/^\[EffectRack1_EffectUnit\d\]$/.test(group)) {
      const bfx = this.app.engine.bfx;
      if (key === 'enabled') { if (on !== !!bfx.on) this.press('bfx.on'); return; }
      if (key === 'mix' || key === 'super1') { this.abs('bfx.depth', clamp(v, 0, 1)); return; }
      if (/^next_(effect|chain)$/.test(key) && on) this.press('bfx.next');
      return;
    }
    this.generic(group, key, v, null);
  }

  // il resto con la stessa tabella delle mappe senza script: tasti (1 = premuto, 0 = rilasciato) e manopole 0…1
  generic(group, key, v, deckId) {
    const t = mixxxTarget(group, key);
    if (!t) return;
    const id = deckId && /^[ABCD]\./.test(t.id) ? deckId + t.id.slice(1) : t.id;
    if (t.abs) { const c = this.app.controls && this.app.controls[id]; if (c) this.abs(id, c.min + clamp(v, 0, 1) * (c.max - c.min)); return; }
    this.midi.dispatch(id, v > 0, v > 0 ? 127 : 0, 0, 'mx');
  }

  // rotella in scratch (engine.scratchEnable / scratchTick / scratchDisable)
  scratch(n, on) {
    const id = this.deckOf(n);
    if (!id) return;
    const d = this.app.decks[id];
    if (on) d.scratchStart(); else d.scratchEnd();
  }
  scratchTick(n, sec) {
    const id = this.deckOf(n);
    if (!id || !sec) return;
    const d = this.app.decks[id];
    if (d.scratching) d.scratchMove(sec); else this.midi.jog(d, sec / JOG_SEC);
  }
}
