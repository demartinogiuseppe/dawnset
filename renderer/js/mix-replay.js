// Rilettura di un mix sulla console (Task 9): la registrazione suona sul deck A del motore, con il canale A neutro;
// i comandi a schermo mostrano la mossa tipica di ogni evento (mix-console.js) muovendosi SOLO nella vista
// (ctl.set(v, false), app.fxView, app.deckView). Prima di ogni mossa il mix ripete le 4 battute precedenti finché
// non si preme Avanti, come la Learning mode dell'automix. Uscendo torna tutto com'era.
import { Emitter, clamp, toast, escapeHtml, setClass, setText, fmtTime } from './util.js';
import { beatAt, timeAt } from './grid.js';
import { eventScript, replayStops, deckOf, VIEW_CONTROLS, PITCH_RANGE_PCT } from './mix-console.js';
import { stepHint } from './automix-core.js';
import { TAKEOVER } from './automix.js';
import { stepText, KIND_NAMES } from './mix-text.js';
import { level } from './mix-detect.js';
import { BEAT_FX } from './fx.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

const WAIT = 16;     // loop d'attesa: 4 battute prima della mossa
const BACK = 32;     // Indietro: 8 battute prima della mossa precedente
const LISTEN = 8;    // Ascolta da qui: 2 battute prima
// motore neutro durante la rilettura (con emit: cambia l'audio)
const NEUTRAL = { 'A.hi': 0, 'A.mid': 0, 'A.low': 0, 'A.color': 0, 'A.fader': 1, xf: 0.5 };
// comandi che la vista può muovere (con set(v, false))
const VIEW_SETS = [...VIEW_CONTROLS].filter((id) => /^(xf|[AB]\.)/.test(id));
const other = (id) => (id === 'A' ? 'B' : 'A');

export class MixReplay extends Emitter {
  constructor(app) {
    super();
    this.app = app;
    this.lettura = null;
    this.script = null;
    this.idx = -1;
    this.ramps = [];
    this.waiting = false;
    this.granted = false;
  }

  get active() { return !!this.lettura; }
  get current() { return this.idx; }

  // Entra: solo con i due deck fermi. Ricorda deck A, comandi ed effetti; mette il mix sul deck A con i picchi dati.
  async enter(lettura, { file, peaks, peaksRate = 150, minLevel = 'maybe' } = {}) {
    const { decks, controls: C, engine, sync } = this.app, A = decks.A;
    if (this.active) return false;
    if (decks.A.playing || decks.B.playing) { toast(i18n.t('Impara dai mix: ferma i due deck, poi riprova'), 'error'); return false; }
    // l'automix acceso (anche mentre carica il primo brano, a deck fermi) non si interrompe: si spegne prima
    if (this.app.automix.active) { toast(i18n.t('Impara dai mix: ferma prima l\'automix'), 'error'); return false; }
    const B = decks.B;
    this.saved = {
      track: A.track, time: A.time, pitch: A.pitch, pitchRange: A.pitchRange, keylock: A.keylock, sync: A.sync,
      // deck B: col SYNC il mix sul deck A (che diventa MASTER suonando) gli cambierebbe il tempo nel motore
      bSync: B.sync, bPitch: B.pitch, bPitchRange: B.pitchRange, master: sync.masterId,
      vals: Object.fromEntries(Object.entries(C).map(([id, c]) => [id, c.value])),
      bfx: { on: engine.bfx.on, type: engine.bfx.type, ch: engine.bfx.ch }, colorType: engine.colorType,
    };
    this.lettura = lettura;
    this.minLevel = minLevel;
    this.stops = replayStops(lettura, minLevel);
    this.idx = -1;   // nessuna mossa finché non si sceglie: niente indice rimasto dalla rilettura prima
    this.script = null;
    this.stopping = this.held = this.waiting = this.granted = false;
    // un ritorno al tempo dell'automix ancora in corso muoverebbe il fader del tempo (e il motore) durante la rilettura
    this.app.automix.cancelTempoReturns();
    if (A.sync) sync.disengage(A);
    if (B.sync) sync.disengage(B);
    for (const [id, v] of Object.entries(NEUTRAL)) C[id].set(v);
    engine.bfx.set({ on: false });
    A.setPitch(0);
    const g = lettura.grid || {}, src = lettura.source || {};
    const track = { path: file, title: src.title || 'Mix', bpm: g.bpm || null, offset: g.offset || 0, grid: g.anchors || [], duration: src.duration, mix: true };
    const auto = A.autoStems;
    A.autoStems = false;   // niente separazione STEMS di un mix intero
    try {
      await A.load(track, { analyze: false, decode: { mix: true } });
    } catch (e) {
      A.autoStems = auto;
      toast(i18n.t('Impara dai mix: il mix non si carica ({err})', { err: e.message || e }), 'error');
      await this.exit();
      return false;
    }
    A.autoStems = auto;
    if (!this.active || A.track !== track) return false;   // uscito mentre caricava
    A.peaks = peaks;
    A.peaksRate = peaksRate;
    this.app.fxView = { on: false, type: BEAT_FX.indexOf('ECHO'), ch: 0, colorType: null };
    this.app.deckView = { A: { no: 1, playing: false }, B: { no: 2, playing: false } };
    this.emit('change');
    return true;
  }

  // Esce: comandi ed effetti di prima (canale A, crossfader ed effetti anche nel motore; il canale B solo a schermo,
  // nel motore non è mai cambiato), poi il brano di prima sul deck A, nella sua posizione, con pitch e key lock.
  async exit() {
    if (!this.active) return;
    const { decks, controls: C, engine, sync } = this.app, A = decks.A, s = this.saved;
    this.lettura = null;
    this.script = null;
    this.ramps = [];
    this.waiting = false;
    for (const id of VIEW_SETS) { if (id in NEUTRAL) C[id].set(s.vals[id]); else C[id].set(s.vals[id], false); }
    engine.bfx.set(s.bfx);
    engine.setColorFx(s.colorType);
    this.app.fxView = null;
    this.app.deckView = null;
    if (A.loop.on) A.exitLoop();
    A.pause();
    this.emit('change');
    this.emit('exit');
    if (s.track) await this.app.loadToDeck(s.track, 'A'); else A.eject();
    A.setPitchRange(s.pitchRange);
    A.setPitch(s.pitch);
    A.setKeylock(s.keylock);
    if (s.track && A.track === s.track) A.seek(s.time);
    // MASTER e SYNC di prima; B riprende la corsa e il pitch che aveva (il SYNC poi lo riallinea come prima)
    const B = decks.B;
    B.setPitchRange(s.bPitchRange);
    B.setPitch(s.bPitch);
    sync.setMaster(s.master);
    if (s.sync && A.track === s.track) sync.engage(A);
    if (s.bSync) sync.engage(B);
  }

  // ---- orologio: battiti dalla mossa (senza griglia in quel tratto, 120 BPM come replayStops) ----
  onGrid(ev) {
    const g = this.lettura.grid;
    return ev.beat != null && !!(g && g.bpm) && !(g.gaps || []).some((x) => ev.t >= x.from && ev.t < x.to);
  }
  clockOf(ev) {
    const t = this.app.decks.A.time;
    return this.onGrid(ev) ? beatAt(this.lettura.grid, t) - ev.beat : (t - ev.t) * 2;
  }
  timeOf(ev, beats) { return Math.max(0, this.onGrid(ev) ? timeAt(this.lettura.grid, ev.beat + beats) : ev.t + beats / 2); }

  // prepara la mossa i: scaletta, e la vista com'era subito prima (il brano che suona su, l'altro deck giù)
  prepare(i) {
    const { decks, controls: C } = this.app, L = this.lettura, ev = L.events[i];
    this.idx = i;
    this.script = eventScript(ev, L);
    this.end = this.script.steps.reduce((m, s) => Math.max(m, s.at + (s.overBeats || 0)), 0);
    this.next = 0;
    this.ramps = [];
    this.held = this.waiting = this.granted = false;
    if (decks.A.loop.on) decks.A.exitLoop();
    const n = ev.tracks[0], d = deckOf(n), o = other(d), nTracks = (L.tracks || []).length;
    const m = ev.tracks[1] || (n + 1 <= nTracks ? n + 1 : n - 1);
    for (const id of VIEW_SETS) C[id].set(id === `${d}.fader` ? 1 : 0, false);
    C.xf.set(0.5, false);
    const info = (no) => ({ no: no >= 1 ? no : null, bpm: no >= 1 ? (L.tracks[no - 1] || {}).bpm : null, key: no >= 1 ? (L.tracks[no - 1] || {}).key : null });
    this.app.deckView = { [d]: { ...info(n), playing: true, master: true }, [o]: { ...info(m), playing: false } };
    this.app.fxView = { on: false, type: BEAT_FX.indexOf('ECHO'), ch: 0, colorType: null };
    this.emit('change');
  }

  seekPlay(t) {
    const A = this.app.decks.A;
    A.seek(t);
    if (!A.playing) A.play();
  }

  // attesa: il mix ripete le 4 battute prima della mossa
  hold() {
    const ev = this.lettura.events[this.idx];
    this.held = this.waiting = true;
    this.granted = false;
    this.app.decks.A.setLoop(this.timeOf(ev, -WAIT), this.timeOf(ev, 0));
    this.emit('change');
  }

  // una mossa sola: si ferma nel loop d'attesa
  show(i) {
    if (!this.active || !this.lettura.events[i]) return;
    this.stopping = true;
    this.prepare(i);
    const ev = this.lettura.events[i];
    this.seekPlay(this.timeOf(ev, -WAIT));
    this.hold();
  }

  // Avanti: in attesa la mossa parte alla fine del giro del loop (il loop si chiude e la musica arriva alla mossa);
  // a mossa in corso si passa alla prossima
  advance() {
    if (!this.active) return;
    if (this.waiting) {
      if (this.granted) return;
      this.granted = true;
      if (this.app.decks.A.loop.on) this.app.decks.A.exitLoop();
      this.emit('change');
      return;
    }
    const n = this.stopAfter(this.idx);
    if (n != null) this.show(n);
  }

  // Indietro: la mossa precedente (o questa, se è la prima), 8 battute prima
  back() {
    if (!this.active || this.idx < 0) return;
    const p = this.stopBefore(this.idx);
    const i = p != null ? p : this.idx;
    this.stopping = true;
    this.prepare(i);
    this.seekPlay(this.timeOf(this.lettura.events[i], -BACK));
  }

  // Ascolta da qui: 2 battute prima, senza fermarsi
  listenFrom(i) {
    if (!this.active || !this.lettura.events[i]) return;
    this.stopping = false;
    this.prepare(i);
    this.seekPlay(this.timeOf(this.lettura.events[i], -LISTEN));
  }

  // la stessa lettura rifatta (miglioramento STEMS) mentre si ascolta: si continua con quella nuova, sulla stessa mossa
  // se c'è ancora (altrimenti la mossa in corso si lascia e la musica continua)
  swapLettura(L) {
    if (!this.active) return;
    const old = this.idx >= 0 ? this.lettura.events[this.idx] : null;
    this.lettura = L;
    this.stops = replayStops(L, this.minLevel);
    if (!old) return;
    this.idx = L.events.findIndex((e) => e.kind === old.kind && Math.abs(e.t - old.t) < 1);
    if (this.idx < 0) {
      this.script = null;
      this.ramps = [];
      this.held = this.waiting = this.granted = false;
      if (this.app.decks.A.loop.on) this.app.decks.A.exitLoop();
    }
    this.emit('change');
  }

  // ascolto da un punto qualsiasi (clic sulla striscia della lettura), senza fermarsi: la console mostra le mosse dopo
  listenAt(t) {
    if (!this.active || this.app.decks.A.loading) return;   // il mix si sta ancora caricando sul deck A
    this.stopping = false;
    const s = this.stops.find((x) => x.at >= t);
    if (s) this.prepare(s.i); else this.script = null;
    this.seekPlay(Math.max(0, t));
  }

  // tutto il mix da fromT, fermandosi a ogni mossa
  replayAll(fromT = 0) {
    if (!this.active) return;
    this.stopping = true;
    const s = this.stops.find((x) => x.at >= fromT);
    if (s) this.prepare(s.i); else this.script = null;
    this.seekPlay(fromT);
  }

  stopAfter(i) { const s = this.stops.find((x) => x.i > i); return s ? s.i : null; }
  stopBefore(i) { const s = [...this.stops].reverse().find((x) => x.i < i); return s ? s.i : null; }

  // la rilettura si spegne con gli stessi comandi dell'automix
  userInput(id) {
    if (!this.active || !id || !TAKEOVER.test(id)) return;
    toast(i18n.t('Rilettura finita: hai preso tu i comandi'));
    this.exit();
  }

  // valore di arrivo a schermo: il tempo della scaletta è una frazione di ±10 %, il fader del deck della sua corsa vera
  target(s) {
    const m = /^([AB])\.tempo$/.exec(s.control);
    return m ? clamp((s.to * PITCH_RANGE_PCT) / this.app.decks[m[1]].pitchRange, -1, 1) : s.to;
  }

  exec(s) {
    const C = this.app.controls, fx = this.app.fxView, dv = this.app.deckView, v = dv[s.deck];
    if (s.do === 'set') {
      if (s.overBeats) {
        this.ramps = this.ramps.filter((r) => r.control !== s.control);
        this.ramps.push({ control: s.control, from: C[s.control].value, to: this.target(s), at: s.at, over: s.overBeats });
      } else C[s.control].set(this.target(s), false);
      return;
    }
    const ch = s.deck === 'B' ? 1 : 0;
    switch (s.control) {
      case 'play': v.playing = true; break;
      case 'pause': case 'cue': v.playing = false; break;
      case 'syncOn': v.sync = true; break;
      case 'syncOff': v.sync = false; break;
      case 'master': for (const id of ['A', 'B']) dv[id].master = id === s.deck; break;
      case 'reset':
        for (const k of ['hi', 'mid', 'low', 'color']) C[`${s.deck}.${k}`].set(0, false);
        C[`${s.deck}.fader`].set(1, false);
        break;
      case 'colorFx': fx.colorType = s.arg; break;
      case 'echoOn': Object.assign(fx, { on: true, type: BEAT_FX.indexOf('ECHO'), ch }); break;
      case 'fxOn': Object.assign(fx, { on: true, type: s.arg, ch }); break;
      case 'echoOff': case 'fxOff': fx.on = false; break;
      case 'loopIn': v.loop = 'in'; break;
      case 'loopOut': v.loop = 'on'; break;
      case 'loopExit': v.loop = null; break;
      case 'jog': v.jogUntil = s.at + (s.arg || 1); break;
      default: break;
    }
  }

  tick() {
    if (!this.script) return;
    const ev = this.lettura.events[this.idx], c = this.clockOf(ev), st = this.script.steps;
    if (this.stopping && !this.held && c >= -WAIT && c < 0) this.hold();
    if (this.waiting && this.granted && c >= 0) { this.waiting = false; this.emit('change'); }
    // in attesa le mosse della preparazione (prima del battito della mossa) partono, la mossa no
    while (this.next < st.length && st[this.next].at <= c && !(this.waiting && st[this.next].at >= 0)) {
      const s = st[this.next++];
      this.exec(s);
      this.emit('step', s);
    }
    for (const r of this.ramps) this.app.controls[r.control].set(r.from + (r.to - r.from) * clamp((c - r.at) / r.over, 0, 1), false);
    this.ramps = this.ramps.filter((r) => c < r.at + r.over);
    for (const v of Object.values(this.app.deckView)) if (v.jogUntil != null && c >= v.jogUntil) v.jogUntil = null;
    // mossa finita (più una battuta): si passa alla prossima fermata; se è già passata, con le fermate si torna indietro
    if (this.next >= st.length && !this.waiting && c >= this.end + 4) {
      const n = this.stopAfter(this.idx);
      if (n == null) { this.script = null; this.emit('change'); return; }
      this.prepare(n);
      const e2 = this.lettura.events[n];
      if (this.stopping && this.clockOf(e2) >= 0) this.seekPlay(this.timeOf(e2, -WAIT));
    }
  }

  // i passi della prossima mossa (stesso at)
  get pending() {
    const st = this.script ? this.script.steps : [], s = st[this.next];
    return s ? st.slice(this.next).filter((x) => x.at === s.at) : [];
  }
  // indice della mossa in arrivo fra quelle della scaletta (passi con lo stesso at = una mossa)
  get group() {
    const st = this.script ? this.script.steps : [];
    return new Set(st.slice(0, this.next).map((x) => x.at)).size;
  }
  get hint() {
    if (!this.active) return null;
    const g = this.pending;
    return g.length ? stepHint(g.find((x) => x.do === 'set') || g[0]) : null;
  }
  // dove andrà il prossimo comando a schermo (il tratteggio)
  get ghost() {
    const s = this.active && this.script ? this.script.steps.slice(this.next).find((x) => x.do === 'set') : null;
    return s ? { control: s.control, to: this.target(s) } : null;
  }
}

// ---- pannello della console (#mix-panel): la mossa, il perché e Indietro / Avanti ----
export function buildReplayPanel(app) {
  const mr = app.mixReplay, panel = document.getElementById('mix-panel');
  panel.innerHTML = `
    <div class="am-head"></div>
    <div class="am-moves"></div>
    <div class="am-foot"><span class="am-when"></span>
      <span><button class="btn small mx-back">${i18n.t('‹ Indietro')}</button> <button class="btn small am-next mx-next">${i18n.t('Avanti ›')}</button> <button class="btn small mx-exit">${i18n.t('Esci')}</button></span></div>`;
  const head = panel.querySelector('.am-head'), moves = panel.querySelector('.am-moves');
  const when = panel.querySelector('.am-when'), next = panel.querySelector('.mx-next');
  panel.querySelector('.mx-back').addEventListener('click', () => mr.back());
  next.addEventListener('click', () => mr.advance());
  panel.querySelector('.mx-exit').addEventListener('click', () => mr.exit());
  let shown = '', ghosted = null;

  function renderGhost() {
    const g = mr.ghost, c = g && app.controls[g.control];
    const el = c ? c.el : null;
    if (ghosted && ghosted !== el) ghosted.classList.remove('mx-ghost');
    ghosted = el;
    if (!el) return;
    el.classList.add('mx-ghost');
    const f = (g.to - c.min) / (c.max - c.min);
    el.style.setProperty('--g', el.classList.contains('pitch') ? 1 - f : f);
  }

  function render() {
    const L = mr.lettura, ev = L && mr.idx >= 0 ? L.events[mr.idx] : null;
    setClass(panel, 'hidden', !ev);
    renderGhost();
    if (!ev) { shown = ''; return; }
    const g = mr.pending, steps = mr.script ? mr.script.steps : [];
    // in attesa (o prima della mossa) il passo in arrivo; a mossa partita l'ultimo eseguito
    const say = ((mr.waiting || !mr.next ? g[0] : steps[mr.next - 1]) || steps[steps.length - 1] || {}).say;
    const k = mr.stops.findIndex((s) => s.i === mr.idx);
    const sig = `${mr.idx}|${say}`;
    if (sig !== shown) {
      shown = sig;
      const lv = level(ev.conf);
      head.innerHTML = `${fmtTime(ev.t)} · ${escapeHtml(KIND_NAMES[ev.kind] || ev.kind)} ${ev.tracks.join(' → ')}`
        + `${k >= 0 ? ` · ${i18n.t('mossa {k} di {n}', { k: k + 1, n: mr.stops.length })}` : ''} <span class="mx-level ${lv}">${lv === 'sure' ? i18n.t('sicuro') : lv === 'maybe' ? i18n.t('probabile') : i18n.t('poco sicuro')}</span>`;
      const t = say ? stepText(say, ev, L, steps) : { title: '', body: '' };
      moves.innerHTML = `<div class="am-title">${escapeHtml(t.title)}</div><div class="am-body">${escapeHtml(t.body)}</div>`;
    }
    setText(when, mr.waiting ? i18n.t('Intanto il mix ripete le ultime 4 battute.') : '');
    setClass(next, 'on', mr.granted);
    setText(next, mr.granted ? i18n.t('Pronto ✓') : i18n.t('Avanti ›'));
  }
  return { render };
}
