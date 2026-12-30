// Hercules DJ Console Mk1 (USB 06F8:B000) letta in HID, senza driver MIDI: con il driver Hercules la Mk1 non manda
// niente sulla porta MIDI, mentre il suo "controller gioco" HID manda tutti i comandi. Mappa presa da quella di Mixxx
// (Hercules-DJ-Console-Mk1-hid-scripts.js), verificata con la console dell'utente il 2026-11-20.
// Report d'ingresso 1: 19 byte (qui senza l'id); report d'uscita 1: 3 byte di luci.
// I comandi passano dal controller MIDI (MidiMap.dispatch): stessi comandi della tastiera, aggancio morbido dei fader
// e presa dei comandi dell'automix.

import { dlog, isDebugOn } from './debug.js';
import { cmdlog } from './cmdlog.js';

export const MK1 = { vendorId: 0x06f8, productId: 0xb000 };
// jog: 1 = passo pieno; sotto 1 la rotella è più lenta (scratch e nudge). Il verso è invertito in handle().
export const JOG_GAIN = 0.8;

// pulsanti: [byte, bit]
export const MK1_BUTTONS = {
  'A.play': [0, 0x80], 'A.cue': [1, 0x01], 'A.sync': [1, 0x02], 'A.trackPrev': [1, 0x04], 'A.trackNext': [1, 0x08],
  'A.bendUp': [2, 0x04], 'A.bendDown': [2, 0x08], 'A.beatlock': [2, 0x20], 'A.load': [3, 0x04], 'A.source': [3, 0x10],
  'A.layer': [0, 0x40], 'A.k1': [1, 0x40], 'A.k2': [1, 0x20], 'A.k3': [1, 0x10],
  'B.play': [0, 0x02], 'B.cue': [0, 0x04], 'B.sync': [0, 0x08], 'B.trackPrev': [0, 0x10], 'B.trackNext': [0, 0x20],
  'B.bendUp': [2, 0x40], 'B.bendDown': [2, 0x80], 'B.beatlock': [3, 0x02], 'B.load': [3, 0x08], 'B.source': [3, 0x20],
  'B.layer': [0, 0x01], 'B.k1': [1, 0x80], 'B.k2': [2, 0x01], 'B.k3': [2, 0x02],
  'hp.A': [2, 0x10], 'hp.B': [3, 0x01],
  // la mappa di Mixxx mette il tasto cuffia A+B nel byte 4, che però è il fader dei bassi B: lasciato fuori
};
// fader e manopole (0..255 → 0..127) e contatori a 8 bit (GAIN e jog: conta la differenza)
const MK1_ABS = { 'B.low': 4, 'B.mid': 5, 'B.hi': 6, 'A.low': 7, 'A.mid': 8, 'A.hi': 9, xf: 10, 'A.fader': 11, 'B.fader': 12 };
const MK1_REL = { 'A.trim': 13, 'B.trim': 14, 'A.jog': 15, 'B.jog': 16 };
const LEN = 17;   // byte usati (gli ultimi due sono il joystick, che fa da mouse)

// Eventi fra due report (prev = il precedente, null al primo: il primo fissa solo lo stato, niente salti).
// { id, type: 'button', pressed } | { id, type: 'abs', value: 0..127 } | { id, type: 'rel', delta }, nell'ordine dei byte.
export function mk1Events(prev, cur) {
  if (!prev || !cur || prev.length < LEN || cur.length < LEN) return [];
  const out = [];
  for (let i = 0; i < LEN; i++) {
    if (prev[i] === cur[i]) continue;
    for (const [id, [b, m]] of Object.entries(MK1_BUTTONS)) {
      if (b === i && (prev[i] & m) !== (cur[i] & m)) out.push({ id, type: 'button', pressed: (cur[i] & m) !== 0 });
    }
    for (const [id, b] of Object.entries(MK1_ABS)) if (b === i) out.push({ id, type: 'abs', value: cur[i] >> 1 });
    for (const [id, b] of Object.entries(MK1_REL)) {
      if (b !== i) continue;
      let d = cur[i] - prev[i];
      if (d > 127) d -= 256; else if (d < -128) d += 256;
      out.push({ id, type: 'rel', delta: d });
    }
  }
  return out;
}

// luci: { A: { play, cue, sync, scratch, layer: 'cue' | 'loop' | 'fx' }, B: … } → i 3 byte del report d'uscita
const LED = {
  A: { play: [1, 0x01], cue: [1, 0x08], sync: [1, 0x10], scratch: [0, 0x01], cue_layer: [0, 0x80], loop_layer: [1, 0x40] },
  B: { play: [0, 0x40], cue: [0, 0x20], sync: [1, 0x20], scratch: [0, 0x02], cue_layer: [0, 0x10], loop_layer: [1, 0x80] },
};
export function mk1Leds(state) {
  const b = new Uint8Array(3);
  for (const d of ['A', 'B']) {
    const s = state[d], L = LED[d];
    const on = { play: s.play, cue: s.cue, sync: s.sync, scratch: s.scratch, cue_layer: s.layer !== 'loop', loop_layer: s.layer !== 'cue' };   // 'fx': tutte e due accese
    for (const [k, [i, m]] of Object.entries(L)) if (on[k]) b[i] |= m;
  }
  return b;
}

// La console collegata: si apre da sola (all'avvio e quando si collega), i comandi vanno a Dawnset, le luci seguono.
// Tasti dei deck: BEATLOCK = scratch con la rotella (la Mk1 non sente il tocco del piatto); il tasto sopra i tre tasti
// (layer) passa da hot cue A, B, C a loop (4 battiti, 8 battiti, uscita/ritorno nel loop) e poi agli effetti STEMS: parte (tenuto + GAIN = durata),
// effetto successivo, ON/OFF; in questa funzione GAIN dosa l'effetto della parte scelta.
export class HidMk1 {
  constructor(app) {
    this.app = app;
    this.device = null;
    this.last = null;
    this.layer = { A: 'cue', B: 'cue' };
    this.part = { A: 0, B: 0 };     // funzione 'fx': parte STEMS scelta
    this.k1 = { A: null, B: null }; // funzione 'fx': primo tasto tenuto → passi di GAIN accumulati (null = non premuto)
    this.k1Turned = { A: false, B: false };
    this.scratch = { A: false, B: false };
    this.jogAcc = { A: 0, B: 0 };   // parte frazionaria del jog, che si somma fra un report e l'altro
    this.scratchGain = 4;           // rapporto della rotella durante lo scratch (1 = 1:1, 4 = quadruplo), dalle impostazioni
    this.playWait = { A: 0, B: 0 }; // PLAY premuto con lo scratch acceso: istante della richiesta (0 = nessuna)
    this.ledsSent = '';
    this.onChange = null;   // per le impostazioni: la console si è collegata o scollegata
  }

  get connected() { return !!(this.device && this.device.opened); }

  async init() {
    if (!navigator.hid) return;
    navigator.hid.addEventListener('connect', () => this.open());
    navigator.hid.addEventListener('disconnect', (e) => { if (e.device === this.device) this.close(); });
    await this.open();
    setInterval(() => { this.flushPlay(); this.updateLeds(); }, 100);
  }

  // il canale HID che manda i comandi: report d'ingresso 1 (la console ha anche mouse e tastiera HID, non accessibili)
  async open() {
    if (this.connected) return;
    try {
      let ds = (await navigator.hid.getDevices()).filter((d) => d.vendorId === MK1.vendorId && d.productId === MK1.productId);
      if (!ds.length) ds = await navigator.hid.requestDevice({ filters: [MK1] }).catch(() => []);
      const d = ds.find((x) => x.collections.some((c) => c.inputReports.some((r) => r.reportId === 1)));
      if (!d) return;
      if (!d.opened) await d.open();
      this.device = d;
      this.last = null;
      this.ledsSent = '';
      d.oninputreport = (e) => { if (e.reportId === 1) this.onReport(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength)); };
      if (this.onChange) this.onChange();
    } catch (e) {
      this.error = String((e && e.message) || e);
    }
  }

  close() {
    this.device = null;
    this.last = null;
    if (this.onChange) this.onChange();
  }

  onReport(cur) {
    const evs = mk1Events(this.last, cur);
    this.last = Uint8Array.from(cur);
    for (const e of evs) this.handle(e);
  }

  // un evento della console → comando di Dawnset (dal controller MIDI: stessi comandi e presa dei comandi)
  handle(e) {
    cmdlog.add({ src: 'HID Mk1', dir: 'in', text: e.type === 'button' ? `${e.id} ${e.pressed ? 'premuto' : 'rilasciato'}` : e.type === 'abs' ? `${e.id} valore ${e.value}` : `${e.id} passi ${e.delta}` });
    if (e.id.endsWith('.play') && isDebugOn()) {   // registro di debug (dsDebug.on() nella console)
      const dd = e.id[0], dk = this.app.decks[dd];
      const snap = (tag) => dlog('PLAY', tag, { id: e.id, pressed: e.pressed, playing: dk.playing, _playing: dk._playing, scratching: dk.scratching, engine: this.app.engine.deck[dd] });
      snap('evento');
      setTimeout(() => snap('dopo 300 ms'), 300);
    }
    const midi = this.app.midi, { decks, controls } = this.app;
    if (!midi) return;
    const sig = `hid.${e.id}`;
    const press = (id, p) => midi.dispatch(id, p, p ? 127 : 0, 0, sig);
    if (e.type === 'abs') { midi.dispatch(e.id, false, e.value, 0, sig); return; }
    if (e.type === 'rel') {
      const d = e.id[0];
      if (e.id.endsWith('.jog')) {
        // verso invertito e velocità ridotta: la parte decimale resta in attesa per il report successivo
        this.jogAcc[d] += e.delta * (this.app.decks[d].scratching ? this.scratchGain : JOG_GAIN);
        const n = Math.trunc(this.jogAcc[d]);
        this.jogAcc[d] -= n;
        if (n) midi.dispatch(`${d}.jog`, false, Math.max(1, Math.min(127, 64 + n)), 0, sig);
        return;
      }
      if (this.layer[d] === 'fx') {   // GAIN: quantità dell'effetto, o durata con il primo tasto tenuto (un valore ogni 4 passi)
        const i = this.part[d];
        if (this.k1[d] == null) { const k = controls[`${d}.stem${i + 1}fxAmt`]; k.set(k.value + e.delta / 64); return; }
        this.k1[d] += e.delta;
        this.k1Turned[d] = true;
        const n = Math.trunc(this.k1[d] / 4);
        if (n) { this.k1[d] -= n * 4; decks[d].stepStemFxBeats(i, n); }
        return;
      }
      // GAIN: un passo = 1/64 della corsa del TRIM
      const c = controls && controls[e.id];
      if (!c) return;
      const pos = Math.round(((c.value - c.min) / (c.max - c.min)) * 127);
      midi.dispatch(e.id, false, Math.max(0, Math.min(127, pos + 2 * e.delta)), 0, sig);
      return;
    }
    const [d, k] = e.id.split('.');
    // PLAY con lo scratch acceso (BEATLOCK): prima si chiude lo scratch, poi il brano parte (flushPlay)
    if (k === 'play' && e.pressed && this.scratch[d]) {
      this.scratch[d] = false;
      midi.dispatch(`${d}.jogTouch`, false, 0, 0, sig);
      this.playWait[d] = performance.now();
      return;
    }
    if (d === 'hp') { if (e.pressed) press(`${k}.hp`, true); return; }
    switch (k) {
      case 'layer':
        if (!e.pressed) return;
        this.layer[d] = { cue: 'loop', loop: 'fx', fx: 'cue' }[this.layer[d]];
        this.k1[d] = null;
        return;
      case 'beatlock': {
        if (!e.pressed) return;
        // scratch con la rotella: VINYL acceso e piatto "toccato" finché non si ripreme
        this.scratch[d] = !this.scratch[d];
        const deck = decks[d];
        if (this.scratch[d]) deck.vinyl = true;
        midi.dispatch(`${d}.jogTouch`, this.scratch[d], 0, 0, sig);
        return;
      }
      case 'k1': case 'k2': case 'k3': {
        const n = +k[1];
        if (this.layer[d] === 'fx') {
          const i = this.part[d];
          if (n === 1 && e.pressed) { this.k1[d] = 0; this.k1Turned[d] = false; }
          else if (n === 1) {   // al rilascio: parte successiva, se nel frattempo non si è cambiata la durata
            if (this.k1[d] != null && !this.k1Turned[d]) { this.part[d] = (i + 1) % 4; decks[d].emit('stemfx', this.part[d]); }
            this.k1[d] = null;
          } else if (e.pressed) press(`${d}.stem${i + 1}fx${n === 2 ? 'Next' : ''}`, true);
          return;
        }
        const id = this.layer[d] === 'cue' ? `${d}.hotcue.${n}` : [`${d}.beatloop.4`, `${d}.beatloop.8`, `${d}.reloop`][n - 1];
        press(id, e.pressed);
        return;
      }
      case 'source': return;   // selettore d'ingresso della console: in Dawnset non serve
      default: press(e.id, e.pressed);   // play, cue, sync, pitch bend, ◀◀ ▶▶ (brano), LOAD
    }
  }

  // stato di Dawnset → luci (solo quando cambiano): PLAY acceso in play e lampeggiante in pausa, CUE fermo sul
  // punto di cue, SYNC, BEATLOCK = scratch, luci hot cue / loop = funzione dei tre tasti
  // PLAY in attesa: parte quando il motore ha lasciato il disco (scratching torna falso); scade dopo 1 s
  flushPlay() {
    const midi = this.app.midi;
    if (!midi) return;
    for (const d of ['A', 'B']) {
      const t = this.playWait[d];
      if (!t) continue;
      if (this.app.decks[d].scratching && performance.now() - t < 1000) continue;
      this.playWait[d] = 0;
      const dk = this.app.decks[d];
      if (dk.scratching || dk.playing) continue;   // play diretto: un secondo PLAY non deve fermare il brano
      dk.play();
    }
  }

  updateLeds() {
    if (!this.connected) return;
    const blink = Math.floor(performance.now() / 500) % 2 === 0;
    const st = {};
    for (const d of ['A', 'B']) {
      const k = this.app.decks[d], loaded = !!k.track;
      st[d] = {
        play: (k.playing && !k.cuePreview) || (loaded && !k.playing && blink),
        cue: loaded && (k.cuePreview || (!k.playing && Math.abs(k.time - k.cuePoint) < 0.05)),
        sync: !!k.sync, scratch: this.scratch[d], layer: this.layer[d],
      };
    }
    const b = mk1Leds(st), key = b.join(',');
    if (key === this.ledsSent) return;
    this.ledsSent = key;
    this.device.sendReport(1, b).catch(() => { this.ledsSent = ''; });
  }
}
