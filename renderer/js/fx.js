// Effetti (calcolati nel motore nativo), come sui mixer Pioneer:
// - BEAT FX: un'unità a tempo assegnabile a CH1, CH2 o MASTER, con BEAT ◀ ▶, TAP, TIME, LEVEL/DEPTH, ON/OFF;
// - COLOR FX: sei effetti scelti per tutti i canali, dosati dalla manopola COLOR di ogni canale.
export const BEAT_FX = ['DELAY', 'ECHO', 'PING PONG', 'SPIRAL', 'REVERB', 'TRANS', 'FILTER', 'FLANGER', 'PHASER', 'PITCH', 'SLIP ROLL', 'ROLL', 'VINYL BRAKE', 'HELIX', 'RING MOD', 'DOWN ECHO', 'UP ECHO', 'BACKSPIN'];
export const BEAT_FX_BEATS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16];
export const COLOR_FX = ['SPACE', 'DUB ECHO', 'CRUSH', 'SWEEP', 'NOISE', 'FILTER', 'JET', 'PITCH', 'GATE COMP'];   // come nel motore: gli indici restano
export const COLOR_FILTER = COLOR_FX.indexOf('FILTER');
// effetti di una sola parte STEMS, nell'ordine del motore (StemFx); da DELAY in poi sono quelli del BEAT FX, a tempo col deck
export const STEM_FX = ['ECHO', 'REVERB', 'LOW PASS', 'HIGH PASS', 'FLANGER', 'CRUSH', 'GATE', 'PITCH ▲', 'PITCH ▼',
  'DELAY', 'PING PONG', 'SPIRAL', 'TRANS', 'FILTER', 'PHASER', 'SLIP ROLL', 'ROLL', 'BRAKE', 'HELIX', 'RING MOD', 'ECHO ▼', 'ECHO ▲', 'BACKSPIN'];
// durata predefinita (beat) di ognuno; null = non va a tempo
export const STEM_FX_BEATS = [3 / 4, null, null, null, null, null, 1 / 4, null, null,
  1 / 2, 3 / 4, 3 / 4, 1 / 2, 4, 4, 1 / 2, 1 / 2, 2, 1 / 4, null, 3 / 4, 3 / 4, 2];
// durate possibili: fino a 4 beat (di più non sta nelle linee di ritardo), fino a 16 per TRANS, FILTER e PHASER
export const stemFxBeats = (type) => BEAT_FX_BEATS.filter((b) => b <= (['TRANS', 'FILTER', 'PHASER'].includes(STEM_FX[type]) ? 16 : 4));
export const BFX_CH = ['A', 'B', 'C', 'D', 'M'];   // deck 1..4, MASTER (= indice 4, come nel motore)

export const fmtBeats = (b) => (b === 0.75 ? '3/4' : b < 1 ? `1/${Math.round(1 / b)}` : String(b));

export class BeatFx {
  constructor(engine) {
    this.engine = engine;
    this.type = BEAT_FX.indexOf('ECHO');
    this.ch = 4;              // 0..3 = deck A..D, 4 = MASTER
    this.on = false;
    this.depth = 0.5;
    this.beatIdx = BEAT_FX_BEATS.indexOf(3 / 4);
    this.manualMs = null;     // TIME girato a mano: vale finché non si preme BEAT ◀ ▶
    this.autoBpm = 120;       // dal deck assegnato (o dal master)
    this.tapBpm = null;       // TAP: BPM battuto a mano
    this.taps = [];
    this.update();
  }

  get beats() { return BEAT_FX_BEATS[this.beatIdx]; }
  get bpm() { return this.tapBpm || this.autoBpm; }
  get seconds() { return this.manualMs != null ? this.manualMs / 1000 : (this.beats * 60) / this.bpm; }

  update() {
    const p = (name, v) => this.engine.param(`bfx.${name}`, v);
    p('type', this.type);
    p('ch', this.ch);
    p('on', this.on ? 1 : 0);
    p('depth', this.depth);
    p('time', this.seconds);
  }

  set(props) { Object.assign(this, props); this.update(); }

  beat(dir) {
    this.beatIdx = Math.max(0, Math.min(BEAT_FX_BEATS.length - 1, this.beatIdx + dir));
    this.manualMs = null;
    this.update();
  }

  setManualMs(ms) { this.manualMs = ms; this.engine.param('bfx.time', this.seconds); }

  setAutoBpm(bpm) {
    if (!bpm || Math.abs(bpm - this.autoBpm) < 0.01) return;
    this.autoBpm = bpm;
    if (!this.tapBpm && this.manualMs == null) this.engine.param('bfx.time', this.seconds);
  }

  // TAP: BPM dell'effetto battuto a mano (almeno 3 colpi); tenuto premuto torna automatico
  tap() {
    const now = performance.now();
    if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(now);
    if (this.taps.length > 8) this.taps.shift();
    if (this.taps.length < 3) return;
    const iv = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
    this.tapBpm = Math.round((60000 / iv) * 10) / 10;
    this.manualMs = null;
    this.update();
  }

  autoTempo() { this.tapBpm = null; this.taps = []; this.manualMs = null; this.update(); }
}
