// Caratteristiche del suono di un mix, estratte in streaming (a pezzi) da un segnale già diviso in quattro
// canali interleaved a MIX_SR: basse, medie, alte, intero. Funzioni pure, senza DOM: servono sia al mix
// registrato dal vivo sia a un file intero. Riusa le analisi di analysis-core.js così i numeri sono gli stessi.
import { PEAKS_PER_SEC, onsetEnergy, onsetFromEnergy, keyChroma } from './analysis-core.js';

export const MIX_SR = 11025;
export const SPEC_BANDS = 24;       // bande logaritmiche dello spettro
export const SPEC_HOP = 276;        // campioni fra due righe di spettro (~40 righe/s)
export const ONSET_HOP = 50;        // campioni per frame dell'inviluppo di attacchi (220,5 frame/s)
export const CHROMA_SEC = 4;        // durata di una finestra di croma
export const FINE_HOP = 64;         // campioni fra due valori dell'inviluppo fine (~172/s)
const FINE_BOX = 512;               // due medie mobili di 512 campioni in fila = finestra triangolare di 1023
const FFT_N = 512, SPEC_LO = 40, SPEC_HI = 5000;

// FFT radice 2 sul posto (re/im di lunghezza FFT_N), con tabelle precalcolate una volta sola
const COS = new Float64Array(FFT_N / 2), SIN = new Float64Array(FFT_N / 2), REV = new Uint16Array(FFT_N);
for (let i = 0; i < FFT_N / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / FFT_N); SIN[i] = -Math.sin(2 * Math.PI * i / FFT_N); }
for (let i = 0, bits = Math.log2(FFT_N); i < FFT_N; i++) {
  let r = 0;
  for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
  REV[i] = r;
}
const HANN = Float64Array.from({ length: FFT_N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT_N));

function fft(re, im) {
  for (let i = 0; i < FFT_N; i++) {
    const j = REV[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= FFT_N; size <<= 1) {
    const half = size >> 1, step = FFT_N / size;
    for (let a = 0; a < FFT_N; a += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step], wi = SIN[k * step];
        const i = a + k, j = i + half;
        const tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr; im[j] = im[i] - ti;
        re[i] += tr; im[i] += ti;
      }
    }
  }
}

// confini delle bande (SPEC_BANDS + 1 valori in Hz) e banda di ogni bin della FFT (-1 = fuori dallo spettro)
const BAND_HZ = Float32Array.from({ length: SPEC_BANDS + 1 }, (_, k) => SPEC_LO * (SPEC_HI / SPEC_LO) ** (k / SPEC_BANDS));
const BIN_BAND = new Int8Array(FFT_N / 2).fill(-1);
for (let b = 1; b < FFT_N / 2; b++) {
  const f = b * MIX_SR / FFT_N;
  for (let k = 0; k < SPEC_BANDS; k++) if (f >= BAND_HZ[k] && f < BAND_HZ[k + 1]) { BIN_BAND[b] = k; break; }
}
// le bande più basse sono più strette di un bin: usano il bin più vicino al loro centro
const BAND_FALLBACK = Array.from({ length: SPEC_BANDS }, (_, k) => {
  if (BIN_BAND.includes(k)) return -1;
  return Math.round(Math.sqrt(BAND_HZ[k] * BAND_HZ[k + 1]) * FFT_N / MIX_SR);
});

// vettore che cresce a pezzi, per non conoscere in anticipo la durata
class Growing {
  constructor() { this.a = new Float32Array(1 << 14); this.n = 0; }
  push(v) {
    if (this.n === this.a.length) { const b = new Float32Array(this.n * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = v;
  }
  done() { return this.a.slice(0, this.n); }
}

export class FeatureStream {
  constructor() {
    this.n = 0;                                    // campioni (per canale) ricevuti finora
    // picchi: una finestra di sr / PEAKS_PER_SEC campioni (non intera), come computePeaks
    this.pkHop = MIX_SR / PEAKS_PER_SEC;
    this.pkIdx = 0; this.pkEnd = Math.floor(this.pkHop);
    this.pkMax = [0, 0, 0];
    this.pk = [new Growing(), new Growing(), new Growing()];
    // attacchi: energia a blocchi di ONSET_HOP campioni
    this.onLo = new Float32Array(ONSET_HOP); this.onMi = new Float32Array(ONSET_HOP); this.onCnt = 0;
    this.onEnv = new Growing();
    // spettro: anello degli ultimi campioni del canale intero
    this.ring = new Float32Array(1024);
    this.re = new Float64Array(FFT_N); this.im = new Float64Array(FFT_N);
    this.spec = new Growing(); this.rms = new Growing();
    // croma: finestre non sovrapposte di CHROMA_SEC secondi del canale intero
    this.win = new Float32Array(CHROMA_SEC * MIX_SR); this.winN = 0;
    this.chroma = new Growing();
    // inviluppo fine: per banda, somma mobile dei quadrati (s1) e somma mobile di s1 (s2), con i loro anelli
    this.fq = [0, 1, 2].map(() => ({ r1: new Float64Array(FINE_BOX), r2: new Float64Array(FINE_BOX), s1: 0, s2: 0 }));
    this.fine = [new Growing(), new Growing(), new Growing()];
  }

  push(chunk) {
    const frames = Math.floor(chunk.length / 4);
    for (let t = 0; t < frames; t++) {
      const lo = chunk[4 * t], mi = chunk[4 * t + 1], hi = chunk[4 * t + 2], fu = chunk[4 * t + 3];
      const i = this.n++;
      // picchi
      const m = this.pkMax, al = Math.abs(lo), am = Math.abs(mi), ah = Math.abs(hi);
      if (al > m[0]) m[0] = al;
      if (am > m[1]) m[1] = am;
      if (ah > m[2]) m[2] = ah;
      if (i + 1 === this.pkEnd) {
        for (let c = 0; c < 3; c++) { this.pk[c].push(m[c]); m[c] = 0; }
        this.pkIdx++;
        this.pkEnd = Math.floor((this.pkIdx + 1) * this.pkHop);
      }
      // attacchi
      this.onLo[this.onCnt] = lo; this.onMi[this.onCnt] = mi;
      if (++this.onCnt === ONSET_HOP) {
        this.onEnv.push(onsetEnergy(this.onLo, this.onMi, ONSET_HOP)[0]);
        this.onCnt = 0;
      }
      // inviluppo fine: il valore f (emesso dopo il campione 64·f + 511) è centrato sul campione 64·f
      const j = i % FINE_BOX, emit = (i + 1) % FINE_HOP === 0 && i + 1 >= FINE_BOX;
      for (let c = 0; c < 3; c++) {
        const q = this.fq[c], v = c === 0 ? lo : c === 1 ? mi : hi, e = v * v;
        q.s1 += e - q.r1[j]; q.r1[j] = e;
        q.s2 += q.s1 - q.r2[j]; q.r2[j] = q.s1;
        if (emit) this.fine[c].push(Math.sqrt(Math.max(0, q.s2) / (FINE_BOX * FINE_BOX)));
      }
      // spettro
      this.ring[i & 1023] = fu;
      if (i + 1 >= FFT_N && (i + 1 - FFT_N) % SPEC_HOP === 0) this._specFrame(i + 1 - FFT_N);
      // croma
      this.win[this.winN++] = fu;
      if (this.winN === this.win.length) { this._chromaWindow(); this.winN = 0; }
    }
  }

  _specFrame(start) {
    const { re, im, ring } = this;
    let e = 0;
    for (let k = 0; k < FFT_N; k++) {
      const v = ring[(start + k) & 1023];
      e += v * v;
      re[k] = v * HANN[k]; im[k] = 0;
    }
    fft(re, im);
    const p = new Float64Array(SPEC_BANDS);
    for (let b = 1; b < FFT_N / 2; b++) if (BIN_BAND[b] >= 0) p[BIN_BAND[b]] += (re[b] * re[b] + im[b] * im[b]) / (FFT_N * FFT_N);
    for (let k = 0; k < SPEC_BANDS; k++) {
      const b = BAND_FALLBACK[k];
      if (b >= 0) p[k] = (re[b] * re[b] + im[b] * im[b]) / (FFT_N * FFT_N);
      this.spec.push(10 * Math.log10(p[k] + 1e-10));
    }
    this.rms.push(Math.sqrt(e / FFT_N));
  }

  _chromaWindow() {
    const c = keyChroma(this.win, MIX_SR, CHROMA_SEC).chroma;
    let s = 0;
    for (let k = 0; k < 12; k++) s += c[k];
    for (let k = 0; k < 12; k++) this.chroma.push(s > 0 ? c[k] / s : 1 / 12);
  }

  finish() {
    const peaks = { low: this.pk[0].done(), mid: this.pk[1].done(), high: this.pk[2].done() };
    let max = 1e-9;
    for (const k of ['low', 'mid', 'high']) for (let i = 0; i < peaks[k].length; i++) if (peaks[k][i] > max) max = peaks[k][i];
    for (const k of ['low', 'mid', 'high']) for (let i = 0; i < peaks[k].length; i++) peaks[k][i] /= max;
    return {
      sr: MIX_SR,
      duration: this.n / MIX_SR,
      peaks, peaksRate: PEAKS_PER_SEC,
      onset: onsetFromEnergy(this.onEnv.done()), onsetRate: MIX_SR / ONSET_HOP,
      spec: this.spec.done(), specRate: MIX_SR / SPEC_HOP, bandHz: BAND_HZ.slice(),
      rms: this.rms.done(),
      chroma: this.chroma.done(), chromaSec: CHROMA_SEC,
      // RMS di ogni banda pesato da una finestra triangolare di 1023 campioni (liscio: si può interpolare fra
      // due valori, serve a riconoscere le ripetizioni identiche dei loop e la forma delle code)
      fine: { low: this.fine[0].done(), mid: this.fine[1].done(), high: this.fine[2].done() }, fineRate: MIX_SR / FINE_HOP,
    };
  }
}
