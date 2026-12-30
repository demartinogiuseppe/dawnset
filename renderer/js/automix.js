// Automix: esegue la scaletta di mosse calcolata da automix-core.js muovendo i comandi veri della console
// (app.controls) e i deck. Un orologio in battiti, contato dall'inizio della sovrapposizione, decide quando
// parte ogni mossa; le rampe di fader ed EQ seguono lo stesso orologio.
import { Emitter, clamp, toast } from './util.js';
import { beatAt, timeAt } from './grid.js';
import { trackStructure, planTransition, stepHint } from './automix-core.js';
import { explain, styleLabel } from './automix-text.js';
import { BEAT_FX_BEATS } from './fx.js';
import * as i18n from './i18n.js';   // «t» qui è spesso un brano: le frasi passano per i18n.t

const FAKE_GRID = { bpm: 120, offset: 0, anchors: [] };   // per i brani senza BPM: l'orologio conta comunque
const other = (id) => (id === 'A' ? 'B' : 'A');
// comandi che, toccati dall'utente, spengono l'automix: tutto quello dei deck tranne il CUE in cuffia, crossfader,
// effetti. Non contano cuffia, MASTER, BOOTH, microfono, AUX, sequencer, libreria.
export const TAKEOVER = /^[AB]\.(?!hp$|shift$)|^xf(\.|$)|^bfx\.|^cfx\./;

// nome di un comando per gli avvisi di ASSISTITO ("fader A", "bassi B", "crossfader")
const CONTROL_NAMES = { fader: i18n.t('fader'), low: i18n.t('bassi'), mid: i18n.t('medi'), hi: i18n.t('alti'), color: 'COLOR', tempo: i18n.t('tempo'), play: 'PLAY', sync: 'SYNC',
  cue: 'CUE', master: 'MASTER', stems: i18n.t('parti STEMS'), jog: 'jog', seek: i18n.t('posizione'), pad: 'pad', trim: 'TRIM' };
export function controlName(id) {
  if (id === 'xf' || /^xf\./.test(id)) return i18n.t('crossfader');
  if (/^bfx\./.test(id)) return 'BEAT FX';
  if (/^cfx\./.test(id)) return 'COLOR FX';
  const m = /^([AB])\.(\w+)/.exec(id);
  return m ? `${CONTROL_NAMES[m[2]] || m[2]} ${m[1]}` : id;
}

export class Automix extends Emitter {
  constructor(app) {
    super();
    this.app = app;
    this.active = false;
    this.mode = 'mix';
    this.style = 'classic';   // stile scelto dall'utente (elenco in automix-ui.js, piani in automix-core.js)
    this.barsPref = null;     // battute dei passaggi sovrapposti scelte dall'utente (null = Auto: decide il piano)
    this.nextPick = null;     // brano scelto dall'utente come prossimo (pickNext); curPick = quello del passaggio in corso
    this.curPick = null;
    this.route = null;        // playlist che si sta seguendo: { source, current, target } (target = brano in arrivo)
    this.moveGroup = null;    // l'ultimo momento della scaletta eseguito (la mossa scritta sulla forma d'onda)
    this.assisted = false;    // ASSISTITO: toccare un comando non ferma l'automix, quel comando passa all'utente
    this.mine = new Set();    // comandi presi dall'utente nel passaggio in corso (id come "A.fader", "xf", "bfx.on")
    this.scr = null;          // scratch in corso fatto dall'automix: { d, at, beats, amp, off }
    this.colorBack = undefined;   // COLOR FX dell'utente, da rimettere a fine passaggio
    this.bfxBeat = null;      // lunghezza del BEAT FX dell'utente, da rimettere quando l'effetto si spegne
    this.script = null;
    this.nowArmed = false;   // MIXA ORA premuto per questo passaggio: il tasto lampeggia e conta fino all'inizio
    this.clock = 0;
    this.next = 0;
    this.waiting = false;
    this.moved = new Set();
    this.ramps = [];
    this.ref = null;       // deck da cui si legge l'orologio
    this.prevBeat = null;
    this.done = null;      // risolve la promessa del passaggio in corso
  }

  gridOf(d) { return d.bpm ? d.grid : FAKE_GRID; }
  beatOf(d) { return beatAt(this.gridOf(d), d.time); }

  async waitAnalysis(d, ms = 60000) {
    const t0 = performance.now();
    while ((d.loading || d.analyzing || !d.peaks) && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50));
    return !!d.peaks;
  }

  // Un passaggio dal brano del deck fromId a toTrack (sull'altro deck), nello stile this.style. test = { a, b, bars, stems, style }:
  // strutture e lunghezza imposte (self-test; a può essere una funzione del battito attuale di A; stems: false = senza parti;
  // style al posto di quello scelto). Risolve con 'done' o 'stopped'.
  async runTransition(fromId, toTrack, mode = this.mode, test = {}) {
    const { decks, controls: C } = this.app;
    const standalone = !this.active;
    this.active = true;
    this.mode = mode;
    const from = decks[fromId], toId = other(fromId), to = decks[toId];
    this.mine = new Set();   // ASSISTITO: a ogni passaggio l'automix riprende tutti i comandi
    if (to.track !== toTrack) {
      await this.load(toTrack, toId);
      if (to.track !== toTrack) throw new Error(`"${toTrack.title}" non si carica`);
    }
    await this.waitAnalysis(from);
    await this.waitAnalysis(to);
    if (!this.active) return 'stopped';

    const struct = (d, extra) => {
      const s = d.peaks ? trackStructure(d.peaks.low, d.peaksRate, this.gridOf(d), d.duration) : null;
      return s && extra ? { ...s, ...extra } : s;
    };
    const ga = this.gridOf(from), gb = this.gridOf(to);
    const nowA = this.beatOf(from);
    const testA = typeof test.a === 'function' ? test.a(nowA) : test.a;
    const a = {
      deck: fromId, bpm: from.bpm ? from.effBpm : null, key: from.effKey, structure: struct(from, testA),
      endBeat: beatAt(ga, from.duration), nowBeat: nowA, fader: C[`${fromId}.fader`].value,
    };
    // AUTO IN: il punto d'ingresso scelto per questo brano (se c'è), in battiti del suo tempo
    const b = { deck: toId, bpm: to.bpm, key: to.key, structure: struct(to, test.b), endBeat: beatAt(gb, to.duration), userIn: to.mixIn != null ? beatAt(gb, to.mixIn) : null };
    const style = test.style || this.style;
    const barsPref = test.barsPref !== undefined ? test.barsPref : this.barsPref;
    // il self-test può chiedere lo scambio dei bassi senza parti; Auto usa le parti solo se sono già pronte (non le aspetta)
    const useStems = (style === 'stems' || style === 'auto') && test.stems !== false;
    const ready = (d) => useStems && d.stems.state === 'ready';
    a.stems = ready(from); b.stems = ready(to);
    let script = planTransition(a, b, { mode, bars: test.bars, barsPref, style });
    // STEMS: se le parti di un brano sono ancora in separazione si aspetta, ma solo fino alla preparazione del
    // passaggio (poi il Classico); pronte in tempo, si rifà il piano con le parti. MIXA ORA durante l'attesa la
    // chiude: il passaggio si fa subito, con le parti se sono già pronte.
    const busy = () => [from, to].some((d) => d.stems.state === 'busy');
    this.soonAsked = false;
    this.nowArmed = false;
    this.repick = false;
    if (style === 'stems' && useStems && ['bassSwap', 'filter', 'fixed'].includes(script.style) && busy() && [from, to].every((d) => ready(d) || d.stems.state === 'busy')) {
      const prep = script.start.beat + Math.min(...script.steps.map((s) => s.at));
      const t0 = performance.now();
      const secsLeft = () => ((prep - this.beatOf(from)) * 60) / (from.effBpm || 120) - 2;
      this.stemsWait = true;
      this.emit('change');
      try {
        while (this.active && busy() && !this.soonAsked && !this.repick && secsLeft() > 0 && performance.now() - t0 < 180000) await new Promise((r) => setTimeout(r, 250));
      } finally { this.stemsWait = false; }
      if (!this.active) return 'stopped';
      if (ready(from) && ready(to)) {
        a.nowBeat = this.beatOf(from);
        a.fader = C[`${fromId}.fader`].value;
        a.stems = b.stems = true;
        script = planTransition(a, b, { mode, bars: test.bars, barsPref, style });
      }
    }
    if (this.soonAsked) {
      a.nowBeat = this.beatOf(from);
      a.fader = C[`${fromId}.fader`].value;
      const soon = planTransition(a, b, { mode, bars: test.bars, barsPref, style, soon: true });
      if (soon.start.beat < script.start.beat) script = soon;
      this.soonAsked = false;
    }
    // l'utente ha scelto un altro brano mentre questo si caricava o si aspettavano le parti: si ricomincia con quello
    if (this.repick || (this.nextPick && this.nextPick !== toTrack && this.nextPick !== this.curPick) || this.nextMoved()) { this.repick = false; return 'repick'; }
    this.plan = { a, b, opts: { mode, bars: test.bars, barsPref, style }, from, ready };   // per MIXA ORA (mixNow)
    this.install(script);
    const res = await new Promise((resolve) => { this.done = resolve; });
    this.done = null;
    if (standalone) { this.active = false; this.emit('change'); }
    return res;
  }

  // la scaletta che si esegue (anche quella rifatta da MIXA ORA): orologio in battiti dall'inizio della sovrapposizione
  install(script) {
    const { decks } = this.app, from = decks[script.from], to = decks[script.to];
    script.steps = script.steps.map((s, i) => ({ ...s, i })).sort((x, y) => x.at - y.at || x.i - y.i);
    script.info.titleA = from.track ? from.track.title : '';
    script.info.titleB = to.track ? to.track.title : '';
    // "momenti": le mosse con lo stesso at partono insieme (in Learning mode, un solo Avanti)
    this.groups = [];
    for (const st of script.steps) {
      const last = this.groups[this.groups.length - 1];
      if (last && last.at === st.at) last.steps.push(st); else this.groups.push({ at: st.at, steps: [st] });
    }
    this.group = 0;
    this.moveGroup = null;
    this.granted = false;
    this.looped = [];
    this.scr = null;
    this.colorBack = undefined;
    this.bfxBeat = null;
    this.script = script;
    this.level = this.app.controls[`${script.from}.fader`].value;
    this.next = 0;
    this.ramps = this.ramps.filter((r) => r.deck);   // il ritorno al tempo del passaggio prima continua
    this.waiting = false;
    this.ref = from;
    this.prevBeat = this.beatOf(from);
    this.clock = this.prevBeat - script.start.beat;
    this.emit('change');
  }

  // MIXA ORA si può premere finché il passaggio aspetta: nessuna mossa partita, preparazione compresa
  // (anche mentre si aspettano le parti STEMS, prima che il passaggio sia preparato)
  get canMixNow() {
    if (this.active && this.stemsWait) return !this.soonAsked;
    return !!(this.active && this.script && this.plan && this.group === 0 && !this.waiting && this.groups[0] && this.clock < this.groups[0].at);
  }

  // MIXA ORA: lo stesso passaggio, rifatto perché cominci all'inizio della prossima frase di A (planTransition, soon).
  // true se il passaggio è stato anticipato; false se non si può o se il punto nuovo non viene prima di quello previsto.
  mixNow() {
    if (!this.canMixNow) return false;
    if (this.stemsWait) { this.soonAsked = this.nowArmed = true; this.emit('change'); return true; }   // runTransition rifà il piano
    const { a, b, opts, from, ready } = this.plan, to = this.app.decks[b.deck];
    // le parti STEMS di adesso (possono essere arrivate dopo l'attesa)
    const now = { ...a, nowBeat: this.beatOf(from), fader: this.app.controls[`${a.deck}.fader`].value, stems: ready(from) };
    const script = planTransition(now, { ...b, stems: ready(to) }, { ...opts, soon: true });
    if (!(script.start.beat < this.script.start.beat)) return false;
    const granted = this.granted;   // Learning mode: un Avanti già premuto vale anche per il piano nuovo
    this.install(script);
    this.granted = granted;
    this.nowArmed = true;
    return true;
  }

  // segni del passaggio sulle forme d'onda (AUTOMIX acceso, passaggio preparato), in secondi del brano del deck id:
  // sul brano che esce il punto e la fascia del passaggio { point, from, to }, su quello che entra dove parte { point }
  marksFor(id) {
    const s = this.script;
    if (!this.active || !s) return null;
    const g = this.gridOf(this.app.decks[id]);
    if (id === s.from) {
      const last = Math.max(...s.steps.map((x) => x.at));
      // scritta: lo stile e, a passaggio cominciato, la mossa del momento (il titolo della sua spiegazione)
      const mg = this.moveGroup, move = mg ? explain(mg.steps[0].say, s, mg.steps).title : '';
      return {
        point: timeAt(g, s.start.beat + (s.info.point || 0)), from: timeAt(g, s.start.beat), to: timeAt(g, s.start.beat + last),
        label: styleLabel(s), move,
      };
    }
    return id === s.to ? { point: timeAt(g, s.cue.beat) } : null;
  }

  // secondi all'inizio della sovrapposizione, al tempo del brano che suona (conto alla rovescia di MIXA ORA);
  // 0 a passaggio cominciato, null senza passaggio preparato
  get secsToStart() {
    const s = this.status;
    return s ? (s.beatsToStart * 60) / ((this.ref && this.ref.effBpm) || 120) : null;
  }

  // Mix sulla playlist aperta nella libreria, nel suo ordine: si continua dal brano che suona (se è nella lista),
  // altrimenti si parte dal primo sul deck A. Un brano che non si carica si salta; a fine lista l'ultimo brano
  // suona fino in fondo e l'automix si spegne.
  async start(mode = 'mix', test = {}) {
    if (this.active) return;
    // durante la rilettura di un mix il deck A suona la registrazione: l'automix non parte (si esce prima dalla rilettura)
    if (this.app.mixReplay && this.app.mixReplay.active) { toast(i18n.t('Automix: esci prima dalla rilettura del mix')); return; }
    const { decks, library } = this.app;
    const source = library.order() ? library.source : null;
    // Suggeriti: niente ordine fisso, dopo ogni passaggio si prende il più adatto al brano che suona
    const live = library.source === 'suggest', failed = new Set();
    let list = library.sourceTracks().slice();
    if (!list.length) { toast(live ? i18n.t('Automix: nessun brano adatto fra i suggeriti') : i18n.t('Automix: la playlist è vuota')); return; }
    const playing = ['A', 'B'].filter((id) => decks[id].playing);
    if (playing.length === 2) { toast(i18n.t('Automix: ferma uno dei due deck, poi riprova (parto mixando da quello che suona)')); return; }
    this.active = true;
    this.mode = mode;
    this.emit('change');
    // un deck che suona (anche un brano fuori dalla lista): si parte mixando da lui verso il brano dopo
    let cur = playing[0] || null;
    let idx = cur ? list.indexOf(decks[cur].track) : -1;
    if (!cur) {
      for (idx = 0; idx < list.length && this.active; idx++) {
        await this.load(list[idx], 'A');
        if (decks.A.track === list[idx]) break;
        toast(i18n.t('Automix: "{title}" non si carica, passo al successivo', { title: list[idx].title }), 'error');
      }
      if (!this.active || idx >= list.length) { this.active = false; this.emit('change'); return; }
      cur = 'A';
      decks.A.seek(decks.A.cuePoint || 0);
      decks.A.play();
    }
    // il brano dopo: quello scelto dall'utente (nextPick), se c'è; poi la playlist riprende dal brano dopo quello scelto
    // (se è nella playlist) o da dove era
    while (this.active) {
      // la playlist può essere stata riordinata (o allungata) mentre suonava: si prosegue con l'ordine di adesso
      if (source) {
        const now = library.sourceTracks(source), i = now.indexOf(list[idx]);
        if (i >= 0 || (idx < 0 && now.length)) { list = now; idx = i; }
      }
      if (live) {
        library.setRef(decks[cur]);
        list = library.sourceTracks('suggest').filter((t) => !failed.has(t));
        idx = -1;
      }
      const pick = this.nextPick;
      const next = pick ? (list.includes(pick) ? list.indexOf(pick) : idx) : idx + 1;
      if (!pick && next >= list.length) { toast(live ? i18n.t('Automix: nessun altro brano adatto fra i suggeriti') : i18n.t('Automix: ultimo brano della playlist')); break; }
      const target = pick || list[next];
      this.curPick = pick;
      this.route = source && { source, current: list[idx], target };
      let res;
      try {
        res = await this.runTransition(cur, target, mode, test);
      } catch (e) {
        toast(i18n.t('Automix: "{title}" non si carica, passo al successivo', { title: target.title }), 'error');
        if (pick && this.nextPick === pick) this.nextPick = null;
        failed.add(target);
        idx = next;
        continue;
      } finally { this.curPick = this.route = null; }
      if (res === 'repick') continue;   // l'utente ha scelto un altro brano prima che il passaggio cominciasse
      if (res !== 'done') break;
      if (pick && this.nextPick === pick) { this.nextPick = null; this.emit('change'); }
      cur = other(cur);
      idx = next;
    }
    this.active = false;
    this.emit('change');
  }

  // per la riga di stato: brano in arrivo, battiti all'inizio della sovrapposizione, stile
  get status() {
    const s = this.script;
    if (!s) return null;
    const t = this.app.decks[s.to].track;
    return { nextTitle: t ? t.title : '', beatsToStart: Math.max(0, -this.clock), style: s.style, auto: !!s.info.auto, picked: !!this.curPick && t === this.curPick, mine: [...this.mine].map(controlName) };
  }

  // Brano scelto dall'utente come prossimo dell'automix (anche fuori dalla playlist); ripremuto si toglie. Se il
  // passaggio verso il brano già caricato non è ancora cominciato (o si aspettano le parti STEMS), si rifà con questo.
  pickNext(track) {
    this.nextPick = track && track !== this.nextPick ? track : null;
    if (this.active && this.nextPick && this.curPick !== this.nextPick) this.redo();
    this.emit('change');
  }

  // Playlist riordinata: se dopo il brano che suona adesso ne viene un altro, si carica quello.
  orderChanged() { if (this.active && this.nextMoved()) this.redo(); }

  nextMoved() {
    const r = this.route;
    if (!r || this.curPick || this.nextPick) return false;
    const now = this.app.library.sourceTracks(r.source), i = now.indexOf(r.current), next = now[i + 1];
    return !!next && (i >= 0 || !r.current) && next !== r.target;
  }

  // rifà il passaggio con un altro brano, se quello previsto non è ancora cominciato (o si aspettano le parti STEMS)
  redo() {
    const s = this.script, waitingStart = s && this.group === 0 && !this.waiting && this.groups[0] && this.clock < this.groups[0].at;
    if (!waitingStart && !this.stemsWait) return;
    this.repick = true;
    if (s) { this.script = null; this.ref = null; this.release(); if (this.done) this.done('repick'); }
  }

  // toglie i ritorni al tempo rimasti dopo un passaggio (rampe legate a un deck), che muovono il tempo anche ad automix spento
  cancelTempoReturns() { this.ramps = this.ramps.filter((r) => !r.deck); }

  // ferma tutto quello che è in corso; i comandi restano dove sono (si chiudono solo i loop dell'attesa)
  stop(reason) {
    if (!this.active && !this.script) return;
    this.active = false;
    this.ramps = [];
    this.script = null;
    this.nowArmed = false;
    this.mine = new Set();
    this.release();
    if (this.scr) { this.scr.d.scratchEnd(); this.scr = null; }   // il disco si lascia: riparte se suonava
    if (this.done) this.done('stopped');
    if (reason) this.emit('stopped', reason);
    this.emit('change');
  }

  // Learning mode: Avanti. Vale per il prossimo momento; premerlo di nuovo prima che parta non salta mosse.
  advance() {
    if (this.mode !== 'learn' || !this.script || this.granted) return;
    this.granted = true;
    this.emit('change');
  }

  // il momento in arrivo (Learning mode: quello che il pannello spiega)
  get pending() { return this.script && this.groups ? this.groups[this.group] || null : null; }

  // comando da evidenziare per il momento in arrivo: "B.low", "B.play", "bfx.on"…
  get hint() {
    const g = this.mode === 'learn' && this.pending;
    if (!g) return null;
    return stepHint(g.steps.find((x) => x.do === 'set') || g.steps[0]);
  }

  // attesa di Avanti: l'orologio si ferma e i deck che suonano ripetono le 4 battute in corso
  hold() {
    this.waiting = true;
    this.clock = this.groups[this.group].at;
    this.looped = [];
    for (const d of Object.values(this.app.decks)) {
      // niente loop se le 4 battute passerebbero la fine del brano (il deck andrebbe a finire nel loop)
      if (d.playing && !d.loop.on && this.beatOf(d) + 16 <= beatAt(this.gridOf(d), d.duration)) { d.autoLoop(16); this.looped.push(d); }
    }
    this.emit('change');
  }

  release() {
    for (const d of this.looped || []) if (d.loop.on) d.exitLoop();
    this.looped = [];
    this.waiting = false;
  }

  tick() {
    const now = performance.now(), dt = this.lastTick ? (now - this.lastTick) / 1000 : 0;
    this.lastTick = now;
    if (this.ref) {
      const bt = this.beatOf(this.ref);
      const d = bt - this.prevBeat;
      this.prevBeat = bt;
      // in attesa, dopo Avanti si riparte quando il loop ricomincia (il deck è di nuovo nel punto della mossa),
      // subito se il deck non è in loop (vicino alla fine del brano)
      if (this.waiting) { if (this.granted && (d < -1 || !this.looped.includes(this.ref))) this.release(); }
      else if (this.ref.playing) {
        // giro di un loop dell'automix (loop che si stringe): il brano torna indietro, ma il tempo va avanti.
        // È un giro solo un salto indietro di almeno mezzo loop (i piccoli scatti indietro della posizione no)
        const l = this.ref.loop, g = this.gridOf(this.ref);
        const L = l.on && l.out != null ? beatAt(g, l.out) - beatAt(g, l.in) : 0;
        const k = d < 0 && L > 0 && -d > L / 2 ? d + L : d;
        if (k > 0 && k < 1) this.clock += k;
      }
      else this.clock += (dt * (this.ref.effBpm || 120)) / 60;   // il brano è finito prima della scaletta: si va avanti a tempo
    }
    // rampe: quelle del passaggio seguono l'orologio; quelle legate a un deck (ritorno al tempo) i battiti di quel deck
    for (const r of this.ramps) {
      if (r.deck) { const b = this.beatOf(r.deck), d = b - r.prev; r.prev = b; if (d > 0 && d < 1) r.pos += d; }
      const k = r.deck ? r.pos / r.over : (this.clock - r.at) / r.over;
      this.setValue(r.control, r.from + (r.to - r.from) * clamp(k, 0, 1));
    }
    this.ramps = this.ramps.filter((r) => (r.deck ? r.pos < r.over : this.clock < r.at + r.over));
    if (!this.ramps.length && !this.script) this.ref = null;

    const s = this.script;
    if (!s) return;
    while (this.group < this.groups.length && this.groups[this.group].at <= this.clock) {
      if (this.mode === 'learn' && !this.granted) { if (!this.waiting) this.hold(); break; }
      if (this.waiting) break;
      const g = this.groups[this.group++];
      this.moveGroup = g;
      this.granted = false;
      for (const step of g.steps) {
        if (this.isMine(step)) continue;   // ASSISTITO: comando dell'utente
        this.next++;
        this.exec(step);
        this.emit('step', step);
        if (!this.script) return;   // una mossa può fermare l'automix
      }
      this.emit('change');
    }
    // scratch dell'automix: a ogni battito il disco va avanti di mezzo battito e torna indietro, a tempo con l'orologio
    const sc = this.scr;
    if (sc) {
      const ph = this.clock - sc.at;
      const off = ph >= sc.beats ? 0 : sc.amp * (1 - Math.abs(2 * (ph - Math.floor(ph)) - 1));
      sc.d.scratchMove(off - sc.off);
      sc.off = off;
    }
    if (this.group >= this.groups.length) {
      this.script = null;
      this.nowArmed = false;
      if (this.done) this.done('done');
      this.emit('change');
    }
  }

  // valore attuale di un comando (il tempo come frazione della corsa del pitch)
  value(control) {
    const m = /^([AB])\.tempo$/.exec(control);
    if (m) { const d = this.app.decks[m[1]]; return d.pitch / d.pitchRange; }
    return this.app.controls[control].value;
  }

  setValue(control, v) {
    this.moved.add(control);
    if (this.app.midi) this.app.midi.requirePickup(control);   // il comando fisico non salta: deve prima raggiungerlo
    this.app.controls[control].set(v);
  }

  // un caricamento fatto dall'automix (quelli dell'utente spengono l'automix: vedi app.loadToDeck)
  async load(track, id) {
    this.selfLoad = true;
    try { await this.app.loadToDeck(track, id); } finally { this.selfLoad = false; }
  }

  // l'utente ha toccato un comando (mouse, tastiera, MIDI, caricamento): se è uno dell'automix, prende lui i comandi.
  // ASSISTITO: l'automix non si ferma; quel comando è dell'utente fino a fine passaggio (caricare un brano lo ferma comunque)
  userInput(id) {
    if (!this.active || !id || !TAKEOVER.test(id)) return;
    if (this.assisted && !/\.load$/.test(id)) { this.takeControl(id); return; }
    this.stop(i18n.t('Automix fermato: hai preso tu i comandi'));
  }

  // ASSISTITO: il comando id (con i suoi "parenti": un tasto del BEAT FX = il BEAT FX) resta dell'utente fino a fine
  // passaggio: la rampa in corso si ferma, le sue mosse si saltano
  takeControl(id) {
    const key = /^bfx\./.test(id) ? 'bfx.on' : id;
    if (this.mine.has(key)) return;
    this.mine.add(key);
    this.ramps = this.ramps.filter((r) => r.control !== key);
    toast(i18n.t('Assistito: {control} lo tieni tu, l\'automix continua', { control: controlName(key) }));
    this.emit('change');
  }

  // mosse da saltare: quelle su un comando che l'utente ha preso (ASSISTITO)
  isMine(step) {
    return this.mine.size > 0 && this.mine.has(stepHint(step));
  }

  beatSecs(beats) { return (beats * 60) / (this.app.decks[this.script.from].effBpm || 120); }

  exec(step) {
    const { decks, sync, engine } = this.app;
    if (step.do === 'set') {
      // una mossa sullo stesso comando ferma la rampa rimasta (anche il ritorno al tempo di un passaggio prima)
      this.ramps = this.ramps.filter((x) => x.control !== step.control);
      if (step.overBeats) {
        const r = { control: step.control, from: this.value(step.control), to: step.to, at: step.at, over: step.overBeats };
        const m = /^([AB])\.tempo$/.exec(step.control);
        if (m) { r.deck = this.app.decks[m[1]]; r.prev = this.beatOf(r.deck); r.pos = 0; }   // ritorno al tempo
        this.ramps.push(r);
      }
      else this.setValue(step.control, step.to);
      return;
    }
    const d = decks[step.deck];
    switch (step.control) {
      case 'cue': d.seek(timeAt(this.gridOf(d), this.script.cue.beat)); break;
      case 'syncOn':
        // un ritorno al tempo ancora in corso su questo deck muoverebbe il pitch e spegnerebbe il SYNC
        this.ramps = this.ramps.filter((x) => x.control !== `${d.id}.tempo`);
        sync.setMaster(this.script.from);
        d.setKeylock(true);
        if (!d.sync) sync.engage(d);
        break;
      case 'syncOff': if (d.sync) sync.disengage(d); break;
      case 'master':
        sync.setMaster(d.id);
        this.ref = d;
        this.prevBeat = this.beatOf(d);
        break;
      case 'play': if (!d.playing) d.play(); break;
      case 'pause': if (d.playing) d.pause(); break;
      case 'colorFx':
        if (this.colorBack === undefined) this.colorBack = engine.colorType;
        engine.setColorFx(step.arg);
        break;
      case 'echoOn': engine.bfx.set({ type: 1, ch: 'ABCD'.indexOf(d.id), on: true }); engine.bfx.autoTempo(); break;
      case 'echoOff': engine.bfx.set({ on: false }); break;
      // BEAT FX scelto dallo stile: arg = [tipo, battiti] (senza battiti resta la lunghezza dell'utente). Con lo stesso
      // tipo già acceso cambia solo la lunghezza (lo SLIP ROLL si stringe); spento, la lunghezza torna quella di prima
      case 'fxOn': {
        const [type, beats] = step.arg, k = BEAT_FX_BEATS.indexOf(beats);
        if (this.bfxBeat == null) this.bfxBeat = engine.bfx.beatIdx;
        engine.bfx.set({ type, ch: 'ABCD'.indexOf(d.id), on: true, ...(k >= 0 ? { beatIdx: k } : {}) });
        engine.bfx.autoTempo();
        break;
      }
      case 'fxOff':
        engine.bfx.set({ on: false, ...(this.bfxBeat != null ? { beatIdx: this.bfxBeat } : {}) });
        this.bfxBeat = null;
        break;
      // scratch per arg battiti (lo muove tick); se lo scratch non è disponibile la mossa si salta
      case 'scratch':
        if (d.scratchStart()) this.scr = { d, at: step.at, beats: step.arg, amp: 30 / (d.bpm || 120), off: 0 };
        break;
      // fine dello scratch: il deck che entra parte lasciando il disco (il motore del piatto lo porta a velocità),
      // quello che esce si ferma. Senza scratch il deck che entra parte e basta.
      case 'scratchEnd': {
        const enter = d.id === this.script.to;
        if (this.scr && this.scr.d === d) {
          d.scratchMove(-this.scr.off);
          this.scr = null;
          d.scratchEnd(enter);
        } else if (enter && !d.playing) d.play();
        break;
      }
      // frenata, partenza e backspin: durate in battiti del brano che esce
      case 'brake': if (d.playing) d.rampStop(1, this.beatSecs(step.arg)); break;
      case 'spinUp': if (!d.playing) d.play(this.beatSecs(step.arg)); break;
      case 'backspin': if (d.playing) d.rampStop(-4, this.beatSecs(step.arg)); break;
      // loop che si stringe: il primo parte sull'uno della sua battuta, gli altri si accorciano dallo stesso punto.
      // Sul deck che entra (loop dell'intro) il loop parte dal punto da cui B è partito.
      case 'loop': {
        const base = d.id === this.script.from ? this.script.start.beat : this.script.cue.beat;
        const inT = d.loop.on ? d.loop.in : timeAt(this.gridOf(d), base + step.at);
        d.setLoop(inT, d.beatsAfter(inT, step.arg));
        break;
      }
      case 'loopExit': if (d.loop.on) d.exitLoop(); break;
      case 'stems':   // [VOCAL, INST, BASS, DRUMS]; se le parti nel frattempo non ci sono più, la mossa si salta
        if (d.stems.state === 'ready') { d.stems.on = step.arg.map(Boolean); d.applyStems(); }
        break;
      case 'reset':
        // ASSISTITO: i comandi presi dall'utente restano dove li ha messi
        for (const k of ['hi', 'mid', 'low', 'color']) if (!this.mine.has(`${d.id}.${k}`)) this.setValue(`${d.id}.${k}`, 0);
        if (!this.mine.has(`${d.id}.fader`)) this.setValue(`${d.id}.fader`, this.level);
        if (this.script.style === 'stems' && d.stems.state === 'ready') { d.stems.on = [true, true, true, true]; d.applyStems(); }
        if (this.colorBack !== undefined) { engine.setColorFx(this.colorBack); this.colorBack = undefined; }
        break;
      default: break;
    }
  }
}
