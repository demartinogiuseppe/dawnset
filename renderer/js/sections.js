// Struttura di un brano: intro, strofa, ritornello, break, outro, e se c'è la voce ("cantato").
// Euristica senza modelli, solo dai picchi delle tre bande (basse, medie, alte) e dalla griglia:
// 1) una riga per battuta con l'energia delle tre bande (in scala logaritmica, normalizzata sul brano);
// 2) confini dove cambia il suono fra le 4 battute prima e le 4 dopo (distanza euclidea), allineati alle frasi da 4 battute;
// 3) etichette dal confronto fra tratti: il primo e l'ultimo tratto se sono più piani della media sono intro e outro;
//    fra i tratti interni, quelli che si ripetono (stessa forma) e sono fra i più pieni sono il ritornello; i tratti
//    scarichi di bassi sono break; il resto è strofa.
// 4) "cantato": la voce sta nelle medie e pesa una quota alta dello spettro. È un indizio, non una misura:
//    ritorna il punteggio grezzo, e cantato = true solo sopra soglia.
// Funzioni pure, senza DOM (testate in node).
import { timeAt, beatAt } from './grid.js';
import { trackStructure } from './automix-core.js';

const BAR_BEATS = 4;
const NOV_HALF = 4;      // battute per lato della finestra di novità
const MIN_BARS = 8;      // un tratto dura almeno 8 battute
const SNAP = 4;          // i confini si allineano alle frasi da 4 battute, se distano al massimo 1 battuta
const TWIN = 0.9;        // similarità (coseno) oltre cui due tratti sono "ripetuti"
const SING_MIN = 0.3;    // punteggio della voce oltre cui il tratto è "cantato"

const median = (v) => { if (!v.length) return 0; const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const cosine = (x, y) => {
  let xy = 0, xx = 0, yy = 0;
  for (let k = 0; k < x.length; k++) { xy += x[k] * y[k]; xx += x[k] * x[k]; yy += y[k] * y[k]; }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
};

// energia media dei picchi fra due istanti (indici di picco)
function bandMean(p, i0, i1) {
  i0 = Math.max(0, i0); i1 = Math.min(p.length, i1);
  if (i1 <= i0) return 0;
  let s = 0;
  for (let i = i0; i < i1; i++) s += p[i];
  return s / (i1 - i0);
}

// una riga per battuta: [basse, medie, alte] in log, e la quota delle medie
function barRows(peaks, rate, grid, down, nBars) {
  const rows = [];
  for (let k = 0; k < nBars; k++) {
    const t0 = timeAt(grid, down + k * BAR_BEATS), t1 = timeAt(grid, down + (k + 1) * BAR_BEATS);
    const i0 = Math.floor(t0 * rate), i1 = Math.ceil(t1 * rate);
    const L = bandMean(peaks.low, i0, i1), M = bandMean(peaks.mid, i0, i1), H = bandMean(peaks.high, i0, i1);
    rows.push({ v: [Math.log(L + 1e-3), Math.log(M + 1e-3), Math.log(H + 1e-3)], share: M / (L + M + H + 1e-9) });
  }
  return rows;
}

// normalizza una colonna (z-score sul brano)
function zscore(vals) {
  const m = mean(vals);
  const sd = Math.sqrt(mean(vals.map((x) => (x - m) ** 2))) || 1;
  return vals.map((x) => (x - m) / sd);
}

// confini in battute: massimi della novità sopra mediana + 1,5 scarti medi, distanti almeno MIN_BARS
function boundaries(Z) {
  const n = Z.length;
  const nov = new Float64Array(n);
  for (let i = NOV_HALF; i + NOV_HALF <= n; i++) {
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let j = i - NOV_HALF; j < i; j++) for (let c = 0; c < 3; c++) a[c] += Z[j][c] / NOV_HALF;
    for (let j = i; j < i + NOV_HALF; j++) for (let c = 0; c < 3; c++) b[c] += Z[j][c] / NOV_HALF;
    nov[i] = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  const vals = Array.from(nov).filter((v) => v > 0);
  if (!vals.length) return [];
  const med = median(vals);
  const mad = median(vals.map((v) => Math.abs(v - med)));
  const thr = med + 1.5 * mad;
  const peaks = [];
  for (let i = 1; i < n - 1; i++) if (nov[i] > thr && nov[i] >= nov[i - 1] && nov[i] >= nov[i + 1]) peaks.push(i);
  peaks.sort((a, b) => nov[b] - nov[a]);
  const kept = [];
  for (const i of peaks) if (kept.every((j) => Math.abs(j - i) >= MIN_BARS)) kept.push(i);
  // allineamento alle frasi: se un confine sta a meno di una battuta da un multiplo di 4, ci si sposta
  const snapped = kept.map((b) => {
    const s = Math.round(b / SNAP) * SNAP;
    return Math.abs(s - b) <= 1 ? s : b;
  });
  return [...new Set(snapped)].filter((b) => b > 0 && b < n).sort((a, b) => a - b);
}

// medie per tratto: energia (media delle tre colonne), basse, quota delle medie
function segmentStats(Z, share, bounds, n) {
  const cuts = [0, ...bounds, n];
  const segs = [];
  for (let s = 0; s + 1 < cuts.length; s++) {
    const a = cuts[s], b = cuts[s + 1];
    const vec = [0, 1, 2].map((c) => mean(Z.slice(a, b).map((r) => r[c])));
    segs.push({ a, b, vec, energy: mean(vec), low: vec[0], voice: mean(share.slice(a, b)) });
  }
  return segs;
}

// etichette italiane dai tratti; intro/outro sui tratti di bordo più piani della media, ritornello fra i ripetuti più pieni
function labelSegments(segs) {
  const n = segs.length;
  const labels = new Array(n).fill('verse');
  if (n === 1) return labels;
  const med = median(segs.map((s) => s.energy));
  // intro: il primo tratto è più piano della media o della parte che segue (il brano sale dopo l'intro)
  if (segs[0].energy <= med || segs[0].energy < segs[1].energy) labels[0] = 'intro';
  // outro: l'ultimo tratto è più piano della media o di quello prima (il brano scende alla fine)
  if (segs[n - 1].energy <= med || segs[n - 1].energy < segs[n - 2].energy) labels[n - 1] = 'outro';
  const inner = [];
  for (let j = 0; j < n; j++) if (labels[j] === 'verse') inner.push(j);
  if (!inner.length) return labels;
  const innerEnergy = median(inner.map((j) => segs[j].energy));
  const repeated = (j) => inner.some((k) => k !== j && cosine(segs[j].vec, segs[k].vec) >= TWIN);
  let chorus = inner.filter((j) => repeated(j) && segs[j].energy >= innerEnergy);
  if (!chorus.length) {
    // nessun tratto che si ripete: il più pieno dei tratti interni, se davvero più pieno della media
    const top = inner.reduce((best, j) => (segs[j].energy > segs[best].energy ? j : best), inner[0]);
    if (segs[top].energy > innerEnergy) chorus = [top];
  }
  for (const j of chorus) labels[j] = 'chorus';
  for (const j of inner) if (labels[j] === 'verse' && segs[j].low < -0.5 && segs[j].energy < med) labels[j] = 'break';
  return labels;
}

// sezioni del brano. peaks: { low, mid, high } a rate campioni/s (come in analysis-core); grid: { bpm, offset, anchors };
// duration in secondi. Ritorna { sections: [{ start, end, label, energy, voice, singing }] } in secondi del brano,
// o null se non c'è una griglia o il brano è troppo corto (meno di 2 tratti minimi).
export function sectionsOf(peaks, rate, grid, duration) {
  if (!peaks || !peaks.low || !peaks.low.length || !grid || !grid.bpm) return null;
  const st = trackStructure(peaks.low, rate, grid, duration);
  if (!st) return null;
  const down = st.downbeat;
  const nBars = Math.floor((Math.floor(beatAt(grid, duration) + 1e-6) - down) / BAR_BEATS);
  if (nBars < 2 * MIN_BARS) return null;

  const rows = barRows(peaks, rate, grid, down, nBars);
  const cols = [0, 1, 2].map((c) => zscore(rows.map((r) => r.v[c])));
  const Z = rows.map((_, i) => [cols[0][i], cols[1][i], cols[2][i]]);
  const shareZ = zscore(rows.map((r) => r.share));

  const bounds = boundaries(Z);
  const segs = segmentStats(Z, shareZ, bounds, nBars);
  const labels = labelSegments(segs);

  const sections = segs.map((s, j) => {
    const voice = mean(shareZ.slice(s.a, s.b));
    return {
      start: timeAt(grid, down + s.a * BAR_BEATS),
      end: timeAt(grid, down + s.b * BAR_BEATS),
      label: labels[j],
      energy: s.energy,
      voice,
      singing: voice > SING_MIN,
    };
  });
  return { sections };
}
