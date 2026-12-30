// Analisi offline di un brano già diviso in tre bande (basse, medie, alte) a bassa frequenza di campionamento.
// Produce i picchi per la forma d'onda a colori e stima BPM + posizione del primo beat (griglia), e per i
// brani con il tempo che cambia i punti di una griglia flessibile.
import { beatAt, timeAt } from './grid.js';

export const PEAKS_PER_SEC = 150;
const ENV_RATE = 220;          // frame/s dell'inviluppo usato per i beat
const BPM_MIN = 68, BPM_MAX = 200;

// Livello del brano per il TRIM automatico: RMS dei blocchi da 1 s sopra -50 dBFS (i silenzi non contano), in dB.
export function trackLevelDb(x, sr) {
  const win = Math.min(Math.round(sr), x.length);
  if (!(win > 0)) return null;
  const powers = [];
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += x[j] * x[j];
    powers.push(s / win);
  }
  const kept = powers.filter((p) => p > 1e-5);   // 1e-5 = -50 dBFS
  if (!kept.length) return null;
  return 10 * Math.log10(kept.reduce((a, b) => a + b, 0) / kept.length);
}

// Livello di riferimento a cui si portano i brani; il TRIM copre ±12 dB (come la manopola, valore -1..1)
export const LEVEL_TARGET_DB = -14;
export function autoTrimValue(levelDb) {
  if (levelDb == null) return 0;
  return Math.max(-1, Math.min(1, (LEVEL_TARGET_DB - levelDb) / 12));
}

export function computePeaks(low, mid, high, sr) {
  const hop = sr / PEAKS_PER_SEC;
  const n = Math.max(1, Math.floor(low.length / hop));
  const out = { low: new Float32Array(n), mid: new Float32Array(n), high: new Float32Array(n) };
  let max = 1e-9;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * hop), b = Math.min(low.length, Math.floor((i + 1) * hop));
    let l = 0, m = 0, h = 0;
    for (let j = a; j < b; j++) {
      const x = Math.abs(low[j]); if (x > l) l = x;
      const y = Math.abs(mid[j]); if (y > m) m = y;
      const z = Math.abs(high[j]); if (z > h) h = z;
    }
    out.low[i] = l; out.mid[i] = m; out.high[i] = h;
    if (l > max) max = l; if (m > max) max = m; if (h > max) max = h;
  }
  for (const k of ['low', 'mid', 'high']) {
    const arr = out[k];
    for (let i = 0; i < n; i++) arr[i] /= max;
  }
  return out;
}

// Energia (log) per frame di `hop` campioni, soprattutto sulle basse (cassa). Prima metà di onsetEnvelope,
// separata per poterla calcolare a blocchi in streaming.
export function onsetEnergy(low, mid, hop) {
  const n = Math.floor(low.length / hop);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sl = 0, sm = 0;
    const a = i * hop;
    for (let j = a; j < a + hop; j++) { sl += low[j] * low[j]; sm += mid[j] * mid[j]; }
    env[i] = Math.log1p(100 * (Math.sqrt(sl / hop) + 0.5 * Math.sqrt(sm / hop)));
  }
  return env;
}

// Inviluppo di "onset" dall'energia per frame: aumento fra frame consecutivi meno la media locale.
export function onsetFromEnergy(env) {
  const n = env.length;
  const o = new Float32Array(n);
  for (let i = 1; i < n; i++) o[i] = Math.max(0, env[i] - env[i - 1]);
  // sottrae la media locale per togliere le variazioni lente
  const W = 16;
  const out = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < Math.min(n, W); i++) acc += o[i];
  for (let i = 0; i < n; i++) {
    if (i + W < n) acc += o[i + W];
    if (i - W - 1 >= 0) acc -= o[i - W - 1];
    const cnt = Math.min(n - 1, i + W) - Math.max(0, i - W) + 1;
    out[i] = Math.max(0, o[i] - acc / cnt);
  }
  return out;
}

// Inviluppo di "onset": aumento di energia (log) fra frame consecutivi, soprattutto sulle basse (cassa).
export function onsetEnvelope(low, mid, hop) {
  return onsetFromEnergy(onsetEnergy(low, mid, hop));
}

// "Ripiega" l'inviluppo sul periodo del beat: con il tempo giusto gli onset si sommano tutti nella stessa fase.
function fold(o, period, hist) {
  const bins = Math.ceil(period);
  hist.fill(0, 0, bins);
  let ph = 0;
  for (let i = 0; i < o.length; i++) {
    hist[ph | 0] += o[i];
    ph += 1;
    if (ph >= period) ph -= period;
  }
  let best = -1, bestBin = 0;
  for (let b = 0; b < bins; b++) {
    const s = hist[(b - 1 + bins) % bins] + 2 * hist[b] + hist[(b + 1) % bins];
    if (s > best) { best = s; bestBin = b; }
  }
  return { score: best / 4 / (o.length / period), bin: bestBin, bins };
}

const weight = (bpm) => Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.75) ** 2);

// prior: preferenza per l'ottava di tempo (quanto è plausibile un BPM a parità di evidenza)
export function detectTempo(o, rate, prior = weight) {
  const hist = new Float64Array(Math.ceil(rate * 60 / (BPM_MIN / 2)) + 2);
  let mean = 0;
  for (let i = 0; i < o.length; i++) mean += o[i];
  mean /= o.length;
  // contrasto: quanto la fase migliore sporge sopra il livello medio (uguale per tutti i candidati)
  const scoreOf = (bpm) => Math.max(0, fold(o, rate * 60 / bpm, hist).score - mean);
  // un tempo vero è sostenuto anche dalla sua metà (battute) e dal doppio (sedicesimi);
  // così si scartano gli errori 3:2 (es. 130 invece di 87)
  const family = (bpm) => (scoreOf(bpm) + 0.5 * (scoreOf(bpm / 2) + scoreOf(bpm * 2))) * prior(bpm);

  // 1) griglia grossolana logaritmica
  const coarse = [];
  for (let bpm = BPM_MIN; bpm <= BPM_MAX; bpm *= 1.0008) coarse.push({ bpm, s: family(bpm) });
  const peaks = coarse.filter((c, i) => (i === 0 || c.s >= coarse[i - 1].s) && (i === coarse.length - 1 || c.s >= coarse[i + 1].s));
  peaks.sort((a, b) => b.s - a.s);

  // 2) raffinamento attorno ai candidati migliori: tempo preciso dal fold, scelta finale sulla famiglia
  let best = null;
  for (const c of peaks.slice(0, 6)) {
    let top = null;
    for (let bpm = c.bpm * 0.999; bpm <= c.bpm * 1.001; bpm += 0.002) {
      const s = scoreOf(bpm);
      if (!top || s > top.s) top = { bpm, s };
    }
    const f = family(top.bpm);
    if (!best || f > best.f) best = { bpm: top.bpm, s: top.s, f };
  }
  if (!best) return null;

  // 2b) la famiglia sceglie la "classe" di tempo; l'ottava (metà/doppio) la decide il contrasto semplice
  for (const k of [0.5, 2]) {
    const alt = best.bpm * k;
    if (alt < BPM_MIN || alt > BPM_MAX) continue;
    const s = scoreOf(alt);
    if (s * prior(alt) > best.s * prior(best.bpm)) best = { bpm: alt, s, f: best.f };
  }

  // 3) aggancio all'intero se praticamente equivalente
  let bpm = best.bpm;
  const r = Math.round(bpm);
  if (Math.abs(bpm - r) <= 0.05 || (Math.abs(bpm - r) < 0.1 && scoreOf(r) >= best.s * 0.97)) bpm = r;
  else bpm = Math.round(bpm * 100) / 100;

  // 4) fase: bin con più energia, raffinato con interpolazione parabolica
  const period = rate * 60 / bpm;
  const f = fold(o, period, hist);
  const sm = (b) => { const n = f.bins; return hist[(b - 1 + n) % n] + 2 * hist[(b + n) % n] + hist[(b + 1) % n]; };
  const y0 = sm(f.bin - 1), y1 = sm(f.bin), y2 = sm(f.bin + 1);
  const den = y0 - 2 * y1 + y2;
  const delta = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
  const offset = ((f.bin + delta + 0.5 + period) % period) / rate; // +0.5: centro del frame dell'inviluppo
  return { bpm, offset, confidence: f.score };
}

// ---------------- Griglia flessibile ----------------
// 1) Tempo locale: su finestre di 16 beat (ogni 4 beat) il periodo che allinea meglio gli onset (±6 % dal
// tempo del brano). Il periodo non cambia se in un punto gli onset più forti sono in levare, quindi è una
// misura robusta anche dove la fase sarebbe ambigua; conf dice quanto la finestra ha un ritmo chiaro.
const FLEX_WIN = 16, FLEX_HOP = 4;
export function localTempo(o, rate, bpm) {
  const P = (rate * 60) / bpm, W = Math.round(FLEX_WIN * P), H = Math.round(FLEX_HOP * P);
  const hist = new Float64Array(Math.ceil(P * 1.07) + 2);
  const out = [];
  for (let a = 0; a + W <= o.length; a += H) {
    const seg = o.subarray(a, a + W);
    let mean = 0;
    for (let i = 0; i < W; i++) mean += seg[i];
    mean /= W;
    let best = null;
    for (let r = 0.94; r <= 1.0601; r += 0.0005) {
      const f = fold(seg, P * r, hist);
      if (!best || f.score > best.score) best = { r, score: f.score };
    }
    // fase del beat nella finestra, raffinata con una parabola sui bin vicini (come per la griglia fissa)
    const per = P * best.r, f = fold(seg, per, hist), nb = f.bins;
    const sm = (b) => hist[(b - 1 + nb) % nb] + 2 * hist[(b + nb) % nb] + hist[(b + 1) % nb];
    const y0 = sm(f.bin - 1), y1 = sm(f.bin), y2 = sm(f.bin + 1), den = y0 - 2 * y1 + y2;
    const d = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den)) : 0;
    // edge: la stima è finita contro il bordo della ricerca (nessun vero massimo dentro: non vale)
    out.push({ t: (a + W / 2) / rate, ratio: best.r, conf: best.score - mean, beat: (a + f.bin + d + 0.5) / rate, edge: Math.abs(best.r - 1) > 0.0585 });
  }
  return out;
}

// Il tempo cambia davvero? Nei brani a tempo costante, dove il ritmo è chiaro, il tempo locale coincide con
// quello del brano entro lo 0,1 %; le stime sbagliate (intro, breakdown) saltano da una finestra all'altra.
// Un tempo che cambia davvero invece cambia con continuità: si dichiara variabile solo se c'è un tratto
// continuo (salti fra finestre vicine ≤ 0,4 %) di almeno 6 finestre (oltre 36 beat) lontano almeno lo 0,4 %
// dal tempo tipico. Restituisce { periodAt(t) in secondi, good: le finestre affidabili }, o null se è costante.
export function tempoCurve(lt, bpm, { dev = 0.004, step = 0.004, run = 6 } = {}) {
  const confs = lt.map((w) => w.conf).filter((c) => c > 0).sort((a, b) => a - b);
  if (confs.length < 8) return null;
  const cmin = confs[Math.floor(confs.length / 2)] * 0.6;
  const ok = lt.filter((w) => w.conf >= cmin && !w.edge);
  if (ok.length < 8) return null;
  const ref = [...ok.map((w) => w.ratio)].sort((a, b) => a - b)[Math.floor(ok.length / 2)];
  // tratti continui di finestre consecutive (nella sequenza originale) con salti piccoli
  const runs = [];
  let cur = [];
  for (const w of ok) {
    const prev = cur[cur.length - 1];
    const adjacent = prev && Math.abs(lt.indexOf(w) - lt.indexOf(prev)) === 1;
    if (prev && adjacent && Math.abs(w.ratio - prev.ratio) <= step) cur.push(w);
    else { if (cur.length) runs.push(cur); cur = [w]; }
  }
  if (cur.length) runs.push(cur);
  const varying = runs.some((r) => r.length >= run && r.filter((w) => Math.abs(w.ratio / ref - 1) >= dev).length >= run);
  if (!varying) return null;
  // il tempo si ricostruisce solo dai tratti continui (almeno 3 finestre): le stime isolate non contano
  const good = runs.filter((r) => r.length >= 3).flat().sort((a, b) => a.t - b.t);
  if (good.length < 4) return null;
  const len = 60 / bpm;
  const periodAt = (t) => {   // periodo interpolato fra le finestre affidabili
    if (t <= good[0].t) return len * good[0].ratio;
    for (let i = 1; i < good.length; i++) {
      if (t <= good[i].t) { const k = (t - good[i - 1].t) / (good[i].t - good[i - 1].t); return len * (good[i - 1].ratio + k * (good[i].ratio - good[i - 1].ratio)); }
    }
    return len * good[good.length - 1].ratio;
  };
  return { periodAt, good };
}

// 2) I punti della griglia dalle finestre affidabili: ognuna dice con precisione (media su 16 beat) dove cade
// un beat vicino al suo centro. Fra due finestre si contano i beat con il tempo locale. Una finestra può
// agganciarsi al levare (mezzo beat di scarto): le finestre si dividono nelle due fasi e, fra battere e levare,
// si tiene la griglia che sta meglio sui colpi. Poi la spezzata con il minimo di punti entro tol secondi.
export function windowAnchors(o, rate, bpm, offset, curve, duration, tol = 0.012) {
  const len = 60 / bpm, pts = [];
  let prev = null;
  for (const w of curve.good) {
    const lp = len * w.ratio;
    const tb = w.beat + Math.round((w.t - w.beat) / lp) * lp;   // il beat più vicino al centro della finestra
    if (!prev) { prev = { c: 0, t: tb }; pts.push(prev); continue; }
    const nb = (tb - prev.t) / ((curve.periodAt(prev.t) + curve.periodAt(tb)) / 2);
    const h = Math.round(nb * 2) / 2;
    if (h <= 0 || Math.abs(nb - h) > 0.12) continue;   // conteggio incerto: la finestra non conta
    prev = { c: prev.c + h, t: tb };
    pts.push(prev);
  }
  let best = null;
  for (const ph of [0, 0.5]) {
    const ps = pts.filter((p) => Math.abs((((p.c - ph) % 1) + 1) % 1) < 1e-6);
    if (ps.length < 4) continue;
    const b0 = Math.round((ps[0].t - offset) / len) - ps[0].c;   // numerazione vicina a quella della griglia fissa
    const coarse = { bpm, offset, anchors: simplify(ps.map((p) => ({ b: Math.round(p.c + b0), t: p.t })), tol / 2) };
    const fine = refineBeats(o, rate, coarse, duration);
    const a = fine.length >= 8 ? simplify(fine, tol) : coarse.anchors;
    const s = gridScore(o, rate, { bpm, offset, anchors: a }, duration);
    if (!best || s > best.s) best = { a, s };
  }
  return best ? best.a.map((p) => ({ b: p.b, t: +p.t.toFixed(4) })) : null;
}

// Rifinitura beat per beat: la griglia grezza è già vicina ai colpi, quindi per ogni beat si cerca il picco di
// onset entro ±8 % del periodo (deve staccarsi dalla media attorno); lo scarto si leviga con la mediana su
// 7 beat, così un colpo sbagliato o mancante non sposta la griglia.
function refineBeats(o, rate, g, duration) {
  const ks = [], res = [];
  for (let k = Math.ceil(beatAt(g, 0)); ks.length < 100000; k++) {
    const t = timeAt(g, k);
    if (t >= duration) break;
    const p = (timeAt(g, k + 1) - t) * rate, c = t * rate;
    let loc = 0, cnt = 0;
    for (let i = Math.max(0, Math.floor(c - p / 2)); i <= Math.min(o.length - 1, Math.ceil(c + p / 2)); i++) { loc += o[i]; cnt++; }
    loc = cnt ? loc / cnt : 0;
    let bi = -1, bv = 1.5 * loc;
    for (let i = Math.max(0, Math.floor(c - 0.08 * p)); i <= Math.min(o.length - 1, Math.ceil(c + 0.08 * p)); i++) if (o[i] > bv) { bv = o[i]; bi = i; }
    ks.push(k);
    res.push(bi >= 0 && bv > 0 ? (bi + 0.5) / rate - t : null);
  }
  const out = [];
  for (let i = 0; i < ks.length; i++) {
    const v = [];
    for (let j = Math.max(0, i - 3); j <= Math.min(ks.length - 1, i + 3); j++) if (res[j] != null) v.push(res[j]);
    if (v.length < 3) continue;
    v.sort((a, b) => a - b);
    out.push({ b: ks[i], t: timeAt(g, ks[i]) + v[v.length >> 1] });
  }
  return out;
}

// i punti { b, t } stanno tutti entro tol secondi da una retta (minimi quadrati)? = tempo costante
function nearlyStraight(p, tol) {
  const n = p.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const { b, t } of p) { sx += b; sy += t; sxx += b * b; sxy += b * t; }
  const den = n * sxx - sx * sx;
  if (!den) return true;
  const k = (n * sxy - sx * sy) / den, q = (sy - k * sx) / n;
  return p.every(({ b, t }) => Math.abs(q + k * b - t) <= tol);
}

// spezzata con il minimo di punti: si allunga il tratto finché tutti i punti stanno entro tol
function simplify(p, tol) {
  const out = [p[0]];
  let s = 0;
  for (let e = 2; e < p.length; e++) {
    const k = (p[e].t - p[s].t) / (p[e].b - p[s].b);
    for (let j = s + 1; j < e; j++) {
      if (Math.abs(p[s].t + (p[j].b - p[s].b) * k - p[j].t) > tol) { s = e - 1; out.push(p[s]); break; }
    }
  }
  if (out[out.length - 1] !== p[p.length - 1]) out.push(p[p.length - 1]);
  return out;
}

// 3) Quanto una griglia sta sui colpi: energia di onset sul beat (±2 frame, ~9 ms) meno la media a ¼, ½ e ¾
// di beat. Serve a decidere fra griglia fissa e flessibile: una griglia giusta ha un contrasto alto; una che
// scivola rispetto ai colpi passa dal battere al levare e il contrasto si annulla. In un brano a tempo
// costante la fissa è già giusta e la flessibile non può fare meglio.
export function gridScore(o, rate, g, duration) {
  const at = (t) => {
    const c = Math.round(t * rate - 0.5);
    let m = 0;
    for (let i = c - 2; i <= c + 2; i++) if (i >= 0 && i < o.length && o[i] > m) m = o[i];
    return m;
  };
  let on = 0, off = 0, n = 0;
  for (let k = Math.ceil(beatAt(g, 0)); n < 100000; k++) {
    const t = timeAt(g, k);
    if (t >= duration) break;
    on += at(t);
    off += (at(timeAt(g, k + 0.25)) + at(timeAt(g, k + 0.5)) + at(timeAt(g, k + 0.75))) / 3;
    n++;
  }
  return n ? (on - off) / n : 0;
}

// ---------------- Tonalità ----------------
// Cromagramma: picchi spettrali (FFT 8192 a 11025 Hz) assegnati alle 12 classi di altezza,
// con stima dell'accordatura; poi correlazione con i profili maggiore/minore.

function fftMag(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const a = i + k, b = a + h;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const KEY_N = 8192, KEY_HOP = 4096, F_LO = 50, F_HI = 5000;

// Restituisce i picchi (frequenza, ampiezza) di ogni frame: servono sia all'accordatura sia al cromagramma.
function spectralPeaks(x, sr, maxSec) {
  const N = KEY_N, half = N >> 1;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float64Array(N), im = new Float64Array(N), mag = new Float64Array(half);
  const kLo = Math.ceil((F_LO * N) / sr), kHi = Math.min(half - 2, Math.floor((F_HI * N) / sr));
  const end = Math.min(x.length, Math.floor(maxSec * sr));
  const frames = [];
  for (let s = 0; s + N <= end; s += KEY_HOP) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fftMag(re, im);
    for (let k = 0; k < half; k++) mag[k] = Math.hypot(re[k], im[k]);
    const peaks = [];
    for (let k = kLo; k <= kHi; k++) {
      const m = mag[k];
      if (m <= mag[k - 1] || m < mag[k + 1]) continue;
      // parabola sul log per la frequenza precisa del picco
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m + 1e-12), c = Math.log(mag[k + 1] + 1e-12);
      const d = a - 2 * b + c;
      const p = d !== 0 ? 0.5 * (a - c) / d : 0;
      peaks.push((k + p) * sr / N, m);
    }
    frames.push(peaks);
  }
  return frames;
}

// Istogramma per nota (MIDI 24..119) mediato sui frame; ogni frame pesa per il proprio
// contenuto tonale relativo, così le parti forti non dominano. L'accordatura viene stimata prima.
export const HIST_LO = 24, HIST_N = 96;
export function pitchHist(x, sr, maxSec = 600) {
  const frames = spectralPeaks(x, sr, maxSec);
  // accordatura: scarto medio (circolare, in semitoni) dei picchi dal temperamento equabile a 440 Hz
  let cs = 0, sn = 0;
  for (const pk of frames) {
    for (let i = 0; i < pk.length; i += 2) {
      const p = 12 * Math.log2(pk[i] / 440), w = pk[i + 1];
      cs += w * Math.cos(2 * Math.PI * p); sn += w * Math.sin(2 * Math.PI * p);
    }
  }
  const tuning = Math.atan2(sn, cs) / (2 * Math.PI);
  const hist = new Float64Array(HIST_N), fh = new Float64Array(HIST_N);
  for (const pk of frames) {
    fh.fill(0);
    let tot = 0;
    for (let i = 0; i < pk.length; i += 2) {
      const p = 12 * Math.log2(pk[i] / 440) - tuning + 69;    // altezza MIDI
      const r = Math.round(p), b = r - HIST_LO;
      if (b < 0 || b >= HIST_N) continue;
      const w = pk[i + 1] * Math.cos(Math.PI * (p - r)) ** 2;
      fh[b] += w; tot += w;
    }
    if (tot <= 0) continue;
    for (let b = 0; b < HIST_N; b++) hist[b] += fh[b] / tot;
  }
  return { hist, tuning };
}

// Cromagramma dalle note da E2 (MIDI 40, ~82 Hz) in su: sotto ci sono soprattutto cassa e sub-bass,
// che confondono la tonalità (provato su GiantSteps: 0,65 → 0,71 di punteggio MIREX).
const CHROMA_FROM = 40;
export function chromaFromHist(hist) {
  const chroma = new Float64Array(12);
  for (let b = CHROMA_FROM - HIST_LO; b < HIST_N; b++) chroma[(b + HIST_LO) % 12] += hist[b];
  return chroma;
}

export function keyChroma(x, sr, maxSec = 600) {
  const { hist, tuning } = pitchHist(x, sr, maxSec);
  return { chroma: chromaFromHist(hist), tuning };
}

// classi di altezza: 0 = C. Profili maggiore/minore (tonica in posizione 0) appresi da GiantSteps Key
// (566 brani di musica elettronica annotati a mano) con questo stesso cromagramma.
// Con validazione incrociata a 5 parti: 0,731 MIREX, 63,6 % esatte (Krumhansl classico: 0,554).
export const KEY_PROFILES = {
  major: [0.1213, 0.0636, 0.0899, 0.0672, 0.0943, 0.0819, 0.0673, 0.116, 0.066, 0.0807, 0.0699, 0.0819],
  minor: [0.1163, 0.067, 0.0873, 0.0902, 0.0723, 0.0837, 0.0663, 0.1115, 0.0743, 0.0705, 0.0912, 0.0695],
};
const MINOR_BIAS = 0.02;   // a parità quasi perfetta preferisce il minore, molto più frequente nella dance

function pearson(a, b, rot) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / Math.sqrt(da * db || 1);
}

// tonic 0..11 (0 = C), mode 'major' | 'minor'
export function detectKey(chroma, profiles = KEY_PROFILES) {
  let best = null, second = -Infinity;
  for (const mode of ['major', 'minor']) {
    for (let t = 0; t < 12; t++) {
      const s = pearson(chroma, profiles[mode], t) + (mode === 'minor' ? MINOR_BIAS : 0);
      if (!best || s > best.score) { if (best) second = Math.max(second, best.score); best = { tonic: t, mode, score: s }; }
      else if (s > second) second = s;
    }
  }
  best.confidence = best.score - second;
  return best;
}

function keyOf(full, sr) {
  const k = detectKey(keyChroma(full, sr).chroma);
  return { tonic: k.tonic, mode: k.mode };
}

const NOTE = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// Camelot: 8B = C maggiore, 8A = A minore; ogni quinta in su è +1
export function keyName(k) {
  if (!k) return '';
  return NOTE[k.tonic] + (k.mode === 'minor' ? 'm' : '');
}
export function camelot(k) {
  if (!k) return '';
  const rel = k.mode === 'minor' ? (k.tonic + 3) % 12 : k.tonic;   // maggiore relativa
  const n = ((rel * 7) % 12 + 7) % 12 + 1;                        // C → 8
  return n + (k.mode === 'minor' ? 'A' : 'B');
}

// Tonalità effettiva con il pitch cambiato e il key lock spento (il tono sale/scende con la velocità).
export function shiftKey(k, semis) {
  if (!k || !semis) return k;
  return { tonic: (((k.tonic + semis) % 12) + 12) % 12, mode: k.mode };
}
// Compatibili per il mix armonico (ruota Camelot): stessa tonalità, ±1 sulla ruota, relativa maggiore/minore.
export function keyCompat(a, b) {
  if (!a || !b) return false;
  const ca = camelot(a), cb = camelot(b);
  const na = parseInt(ca, 10), nb = parseInt(cb, 10);
  if (ca.slice(-1) === cb.slice(-1)) return ((na - nb + 12) % 12) <= 1 || ((nb - na + 12) % 12) <= 1;
  return na === nb;
}
// ordinamento: 1A, 1B, 2A, 2B, ...
export const camelotRank = (k) => (k ? parseInt(camelot(k), 10) * 2 + (k.mode === 'major' ? 1 : 0) : null);

// Tempo e griglia da un inviluppo di attacchi (frame a `rate` al secondo): { bpm, offset, anchors (null se la
// griglia è fissa), confidence, contrast (confidence / attacco medio: quanto il battito sporge) }, o null se
// l'inviluppo è troppo corto. Serve sia a un brano intero (analyzeBands) sia a un tratto di un mix.
export function gridFromOnsets(oFull, rate) {
  const o = oFull.length > rate * 420 ? oFull.subarray(0, Math.floor(rate * 420)) : oFull; // per il tempo bastano 7 minuti
  const tempo = o.length > rate * 8 ? detectTempo(o, rate) : null;
  if (!tempo) return null;
  // griglia flessibile solo se il tempo cambia davvero lungo il brano
  const curve = tempoCurve(localTempo(oFull, rate, tempo.bpm), tempo.bpm);
  let anchors = null;
  if (curve) {
    const dur = oFull.length / rate;
    const cand = windowAnchors(oFull, rate, tempo.bpm, tempo.offset, curve, dur);
    const fixed = { bpm: tempo.bpm, offset: tempo.offset, anchors: [] };
    // flessibile solo se sta sui colpi chiaramente meglio della fissa e se i suoi punti non stanno su una
    // retta (cioè il tempo cambia davvero: altrimenti è un brano a tempo costante)
    if (cand && cand.length >= 2 && !nearlyStraight(cand, 0.025)
      && gridScore(oFull, rate, { ...fixed, anchors: cand }, dur) > gridScore(oFull, rate, fixed, dur) * 1.1) anchors = cand;
  }
  let mean = 0;
  for (let i = 0; i < o.length; i++) mean += o[i];
  mean /= o.length;
  return { bpm: tempo.bpm, offset: tempo.offset, anchors, confidence: tempo.confidence, contrast: mean > 0 ? tempo.confidence / mean : 0 };
}

export function analyzeBands({ low, mid, high, full, sr }) {
  const peaks = computePeaks(low, mid, high, sr);
  const hop = Math.max(1, Math.round(sr / ENV_RATE));
  const rate = sr / hop;
  const g = gridFromOnsets(onsetEnvelope(low, mid, hop), rate);
  return {
    peaks,
    peaksRate: PEAKS_PER_SEC,
    bpm: g ? g.bpm : null,
    offset: g ? g.offset : 0,
    anchors: g ? g.anchors : null,
    confidence: g ? g.confidence : 0,
    key: full && full.length > sr * 8 ? keyOf(full, sr) : null,
  };
}
