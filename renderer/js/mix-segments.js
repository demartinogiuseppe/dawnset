// Brani, giunzioni e griglia di un mix registrato, ricavati solo dalle caratteristiche del suono (mix-features.js).
// 1) confini: "novità" del croma e dello spettro fra i 16 s prima e i 16 s dopo; 2) per ogni brano tempo,
// griglia e tonalità; 3) per ogni giunzione il tratto in cui si sentono tutti e due i brani (sovrapposizione)
// o un salto netto (taglio); 4) una griglia unica per tutto il mix. Funzioni pure, senza DOM.
import { gridFromOnsets, detectKey } from './analysis-core.js';
import { beatAt, timeAt, meanBpm } from './grid.js';

const NOV_SIDE = 4;          // finestre di croma per lato nella novità (4 × 4 s = 16 s)
const MIN_GAP = 32;          // secondi minimi fra due confini
const NOV_FLOOR = 0.05;      // novità minima di un confine (sotto è la normale variazione di un brano)
export const SAME_LOOK = 0.02;      // due tratti vicini con le parti centrali più vicine di così sono un brano
const MIN_RHYTHM = 2.5;      // un tratto ha ritmo se sulla fase del battito gli attacchi sono 2,5 volte la media (rumore: < 2)
const SURE_RHYTHM = 5;       // da qui il ritmo è chiarissimo (conf = 1)
const SMOOTH = 0.5;          // secondi di spettro mediati per misurare quanto si sente ciascun brano
const STEP = 0.125;          // passo (secondi) di quella misura
const PRESENT = 0.6;         // in una dissolvenza i due pesi (in ampiezza) sommano a circa 1: sotto, il suono è debole
const BREAK_MAX = 80;        // secondi: un break dura al massimo 32 battute (62 s a 124 BPM, 77 s a 100)

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const median = (v) => { if (!v.length) return 0; const s = Float64Array.from(v).sort(); return s[s.length >> 1]; };
export const SAME_TIMBRE = 0.05;   // distanza di forma dello spettro sotto cui due tratti hanno lo stesso timbro

// spettro medio fra t0 e t1: in dB per la forma (novità), in potenza lineare per le miscele
function meanSpec(F, t0, t1, linear) {
  const B = F.spec.length / F.rms.length, rows = F.rms.length, out = new Float64Array(B);
  let a = Math.max(0, Math.floor(t0 * F.specRate)), b = Math.min(rows, Math.ceil(t1 * F.specRate));
  if (b <= a) { a = Math.min(rows - 1, Math.max(0, a)); b = a + 1; }
  for (let r = a; r < b; r++) for (let k = 0; k < B; k++) { const v = F.spec[r * B + k]; out[k] += linear ? 10 ** (v / 10) : v; }
  for (let k = 0; k < B; k++) out[k] /= b - a;
  return out;
}

function cosDist(x, y) {
  let xy = 0, xx = 0, yy = 0;
  for (let k = 0; k < x.length; k++) { xy += x[k] * y[k]; xx += x[k] * x[k]; yy += y[k] * y[k]; }
  return xx > 0 && yy > 0 ? 1 - xy / Math.sqrt(xx * yy) : 0;
}

// novità al confine fra la finestra di croma i-1 e la i: distanza coseno fra il croma medio dei 16 s prima e
// quello dei 16 s dopo, più la stessa distanza per la forma dello spettro (dB meno la sua media)
function novelty(F) {
  const n = Math.floor(F.chroma.length / 12), cs = F.chromaSec, B = F.spec.length / F.rms.length;
  const winSpec = Array.from({ length: n }, (_, w) => meanSpec(F, w * cs, (w + 1) * cs, false));
  const mean = (w0, w1) => {
    const c = new Float64Array(12), s = new Float64Array(B);
    for (let w = w0; w < w1; w++) {
      for (let k = 0; k < 12; k++) c[k] += F.chroma[w * 12 + k];
      for (let k = 0; k < B; k++) s[k] += winSpec[w][k];
    }
    let m = 0;
    for (let k = 0; k < B; k++) m += s[k] / B;
    for (let k = 0; k < B; k++) s[k] -= m;
    return { c, s };
  };
  const nov = new Float64Array(n + 1);
  for (let i = NOV_SIDE; i + NOV_SIDE <= n; i++) {
    const a = mean(i - NOV_SIDE, i), b = mean(i, i + NOV_SIDE);
    nov[i] = cosDist(a.c, b.c) + cosDist(a.s, b.s);
  }
  return nov;
}

// confini candidati (secondi): massimi della novità sopra la soglia adattiva, distanti almeno MIN_GAP. La soglia è
// mediana + 4 MAD della novità "di fondo": in un mix corto le gobbe dei confini netti (larghe ±NOV_SIDE finestre)
// sono una buona parte dei valori e la alzerebbero sopra un confine debole (due brani dallo stesso timbro e dallo
// stesso tempo), quindi si ricalcola una volta senza le gobbe dei massimi già sopra la prima soglia.
function boundaries(F) {
  const nov = novelty(F);
  const isPeak = (i) => nov[i] >= nov[i - 1] && nov[i] >= nov[i + 1];
  const thrOf = (skip) => {
    const vals = Array.from(nov).filter((v, i) => v > 0 && !skip(i)).sort((a, b) => a - b);
    if (!vals.length) return Infinity;
    const med = vals[vals.length >> 1];
    const mad = vals.map((v) => Math.abs(v - med)).sort((a, b) => a - b)[vals.length >> 1];
    return Math.max(NOV_FLOOR, med + 4 * mad);
  };
  const thr0 = thrOf(() => false);
  if (!Number.isFinite(thr0)) return [];
  const sure = [];
  for (let i = 1; i < nov.length - 1; i++) if (nov[i] > thr0 && isPeak(i)) sure.push(i);
  const thr = Math.min(thr0, thrOf((i) => sure.some((p) => Math.abs(i - p) <= NOV_SIDE)));
  const peaks = [];
  for (let i = 1; i < nov.length - 1; i++) if (nov[i] > thr && isPeak(i)) peaks.push(i);
  peaks.sort((a, b) => nov[b] - nov[a]);
  const out = [];
  for (const i of peaks) {
    const t = i * F.chromaSec;
    if (out.every((u) => Math.abs(u - t) >= MIN_GAP)) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

// tempo e griglia degli attacchi fra t0 e t1 (gridFromOnsets, come per un brano), in secondi del mix;
// null se non c'è ritmo
function rhythm(F, t0, t1) {
  const rate = F.onsetRate, a = Math.max(0, Math.floor(t0 * rate)), b = Math.min(F.onset.length, Math.floor(t1 * rate));
  const g = b > a ? gridFromOnsets(F.onset.subarray(a, b), rate) : null;
  if (!g || g.contrast < MIN_RHYTHM) return null;
  const t00 = a / rate;
  return {
    bpm: g.bpm, offset: g.offset + t00,
    anchors: g.anchors ? g.anchors.map((p) => ({ b: p.b, t: +(p.t + t00).toFixed(4) })) : [],
    conf: clamp01((g.contrast - MIN_RHYTHM) / (SURE_RHYTHM - MIN_RHYTHM)),
  };
}

// "ritratto" del suono fra t0 e t1: somma del croma delle finestre che ci cadono (almeno una) e forma dello
// spettro (dB meno la sua media). La distanza fra due ritratti è la stessa misura della novità.
export function portrait(F, t0, t1) {
  const n = Math.floor(F.chroma.length / 12), cs = F.chromaSec, c = new Float64Array(12);
  let w0 = Math.max(0, Math.floor(t0 / cs)), w1 = Math.min(n, Math.ceil(t1 / cs));
  if (w1 <= w0) { w0 = Math.max(0, Math.min(n - 1, w0)); w1 = w0 + 1; }
  for (let w = w0; w < Math.min(n, w1); w++) for (let k = 0; k < 12; k++) c[k] += F.chroma[w * 12 + k];
  const s = meanSpec(F, t0, t1, false), m = s.reduce((x, y) => x + y, 0) / s.length;
  for (let k = 0; k < s.length; k++) s[k] -= m;
  return { c, s };
}
export const distance = (x, y) => cosDist(x.c, y.c) + cosDist(x.s, y.s);

function keyOf(F, t0, t1) {
  const { c } = portrait(F, t0, t1);
  if (!c.some((v) => v > 0)) return null;
  const k = detectKey(c);
  return { tonic: k.tonic, mode: k.mode };
}

// un tratto fra due confini, con la sua parte centrale (il terzo di mezzo: lontano dalle sovrapposizioni)
function segment(F, from, to) {
  const L = to - from, core = [from + L / 3, to - L / 3];
  return { from, to, core, r: rhythm(F, core[0], core[1]), look: portrait(F, core[0], core[1]) };
}

// Due tratti vicini sono lo stesso brano se le loro parti centrali suonano uguali (croma e timbro): un confine
// trovato dentro un brano (un break, un filtro) cade fra due parti simili. BPM e tonalità non bastano: in un mix
// armonico e a tempo due brani diversi hanno spesso gli stessi. Il filtro può cadere proprio nella parte centrale di
// uno dei due: allora basta che la parte centrale dell'uno suoni come il terzo più lontano dell'altro. Mai il terzo
// vicino al confine, che in un passaggio contiene anche l'altro brano. (Sui mix di prova: stesso brano sotto 0,001,
// brani diversi sopra 0,6.)
const sameTrack = (F, x, y) => distance(x.look, y.look) < SAME_LOOK
  || distance(x.look, portrait(F, y.core[1], y.to)) < SAME_LOOK
  || distance(portrait(F, x.from, x.core[0]), y.look) < SAME_LOOK;

// Il tratto M fra A e C è un break dello stesso brano? M è corto (BREAK_MAX), senza bassi (sotto 150 Hz almeno BREAK_DB
// sotto i 16 s subito prima e subito dopo: i break di house e techno tolgono cassa e basso) e A e C hanno lo stesso
// tempo (se tutti e due lo hanno). Un brano corto diverso in mezzo ha i suoi bassi e resta un brano. Non si chiede che A
// e C suonino uguali: nei brani veri la sezione dopo il break è spesso un'altra (distanza 0,19-0,21 sui mix di prova),
// e due brani diversi possono somigliarsi più di così.
const BREAK_DB = 10;   // dB (banco di prova: 10 dB toglie 13 dei 50 passaggi inventati della taratura, 15 e 20 dB solo 6)
function lowDb(F, t0, t1) {
  const B = F.spec.length / F.rms.length, top = F.bandHz.findIndex((f) => f >= 150) - 1;
  const a = Math.max(0, Math.floor(t0 * F.specRate)), b = Math.min(F.rms.length, Math.floor(t1 * F.specRate));
  let e = 0;
  for (let r = a; r < b; r++) for (let k = 0; k < top; k++) e += 10 ** (F.spec[r * B + k] / 10);
  return 10 * Math.log10(e / Math.max(1, b - a) + 1e-12);
}
function isBreak(F, A, Mid, C) {
  const L = Mid.to - Mid.from;
  if (L > BREAK_MAX) return false;
  if (A.r && C.r && Math.abs(C.r.bpm / A.r.bpm - 1) > 0.005) return false;
  const inner = lowDb(F, Mid.from + L / 4, Mid.to - L / 4);
  return Math.min(lowDb(F, Mid.from - 16, Mid.from - 2), lowDb(F, Mid.to + 2, Mid.to + 16)) - inner >= BREAK_DB;
}

// p ≈ a·A + b·B con a, b ≥ 0 (minimi quadrati pesati, w per banda)
function mix2(p, A, B, w) {
  let aa = 0, bb = 0, ab = 0, pa = 0, pb = 0;
  for (let k = 0; k < p.length; k++) {
    aa += w[k] * A[k] * A[k]; bb += w[k] * B[k] * B[k]; ab += w[k] * A[k] * B[k];
    pa += w[k] * p[k] * A[k]; pb += w[k] * p[k] * B[k];
  }
  const det = aa * bb - ab * ab;
  let a = det > 0 ? (pa * bb - pb * ab) / det : 0, b = det > 0 ? (pb * aa - pa * ab) / det : 0;
  if (a < 0) { a = 0; b = Math.max(0, pb / bb); }
  if (b < 0) { b = 0; a = Math.max(0, pa / aa); }
  return [a, b];
}

// Rampa a tratti che segue meglio r (minimi quadrati): 0 fino a i, sale in linea fino a j, poi 1.
// Ricerca su tutte le coppie (i, j) con passo `step` punti, poi rifinitura vicino alla migliore. L'errore di una
// coppia si calcola in tempo costante con le somme cumulate di r, r² e k·r. Esportata per il test della velocità.
export function fitRamp(r) {
  const n = r.length, S1 = new Float64Array(n + 1), S2 = new Float64Array(n + 1), SK = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) { S1[k + 1] = S1[k] + r[k]; S2[k + 1] = S2[k] + r[k] * r[k]; SK[k + 1] = SK[k] + k * r[k]; }
  const err = (i, j) => {
    const after = (S2[n] - S2[j + 1]) - 2 * (S1[n] - S1[j + 1]) + (n - j - 1);   // Σ (r - 1)² dopo j
    if (j === i) return S2[i] + (r[i] - 0.5) ** 2 + after;
    // Σ (r_k - m_k)² con m_k = (k - i) / L: Σ r² - 2 Σ r·m + Σ m²
    const L = j - i, s1 = S1[j + 1] - S1[i], s2 = S2[j + 1] - S2[i], sk = SK[j + 1] - SK[i];
    return S2[i] + s2 - (2 * (sk - i * s1)) / L + ((L + 1) * (2 * L + 1)) / (6 * L) + after;
  };
  const search = (i0, i1, j0, j1, step) => {
    let best = null;
    for (let i = Math.max(0, i0); i <= Math.min(n - 1, i1); i += step) {
      for (let j = Math.max(i, j0); j <= Math.min(n - 1, j1); j += step) {
        const e = err(i, j);
        if (!best || e < best.e) best = { i, j, e };
      }
    }
    return best;
  };
  const s = Math.max(1, Math.round(0.5 / STEP)), c = search(0, n - 1, 0, n - 1, s);
  return search(c.i - s, c.i + s, c.j - s, c.j + s, 1);
}

// Giunzione fra il tratto A e il tratto B: in ogni istante quanto lo spettro somiglia a quello di A e di B
// (parti centrali); r = peso di B fra i due (in ampiezza) passa da 0 a 1. La rampa che lo segue meglio dà inizio
// e fine della sovrapposizione; se dura meno di una battuta è un taglio. B conta solo se si sente davvero: una
// coda che si spegne (eco, riverbero) ha pesi piccoli e non è B; un suono che la miscela di A e B non spiega (una
// frenata di A) non prova che B ci sia. Così una coda seguita da un taglio resta un taglio.
// mark: il cambio segnato dall'utente, se c'è: il passaggio si cerca solo da MARK_BEFORE secondi prima a MARK_AFTER dopo
// (il segno sta dove si sente entrare il brano nuovo; la sovrapposizione continua dopo)
const MARK_BEFORE = 30, MARK_AFTER = 60;
function join(F, A, B, mark = null) {
  const rA = meanSpec(F, A.core[0], A.core[1], true), rB = meanSpec(F, B.core[0], B.core[1], true);
  // contano le bande in cui i due brani sono diversi (cassa e charleston, uguali in tutti e due, no)
  const w = rA.map((v, k) => Math.log((v + 1e-12) / (rB[k] + 1e-12)) ** 2 / (v + rB[k]) ** 2);
  const t0 = mark == null ? A.core[1] : Math.max(A.core[1], mark - MARK_BEFORE);
  const t1 = mark == null ? B.core[0] : Math.min(B.core[0], mark + MARK_AFTER), r = [];
  for (let t = t0; t <= t1; t += STEP) {
    const p = meanSpec(F, t - SMOOTH / 2, t + SMOOTH / 2, true), [a, b] = mix2(p, rA, rB, w);
    // quanto la miscela spiega lo spettro (in una dissolvenza quasi tutto; in una frenata o in un effetto di A no)
    let e = 0, q = 0;
    for (let k = 0; k < p.length; k++) { e += w[k] * (p[k] - a * rA[k] - b * rB[k]) ** 2; q += w[k] * p[k] * p[k]; }
    const sa = Math.sqrt(a), sb = Math.sqrt(b), explained = q > 0 ? clamp01((0.8 - e / q) / 0.4) : 0;
    r.push(explained * sb / Math.max(sa + sb, PRESENT));
  }
  const fit = fitRamp(r);
  let from = t0 + fit.i * STEP, to = t0 + fit.j * STEP;
  const t = (from + to) / 2, bpm = (A.r && A.r.bpm) || (B.r && B.r.bpm) || 120;
  if (to - from < 240 / bpm) from = to = t;
  return { t: +t.toFixed(3), from: +from.toFixed(3), to: +to.toFixed(3), overlap: +(to - from).toFixed(3) };
}

// Battiti uno alla volta, sui colpi dell'inviluppo fine (quanto sale, banda per banda, rispetto al suo livello
// più alto: liscio, senza le increspature dell'inviluppo degli attacchi). Dal battito previsto (precedente +
// periodo) si prende la salita più forte entro ±12 % del periodo (un po' favorita se vicina) e il periodo segue
// piano gli intervalli misurati. ok: il colpo sporge chiaramente (un battito senza colpo non dice niente).
export function trackBeats(F, t0, t1, beat, seeded = false) {
  const rate = F.fineRate, ch = [F.fine.low, F.fine.mid, F.fine.high];
  const a = Math.max(1, Math.floor(t0 * rate)), b = Math.min(ch[0].length - 2, Math.floor(t1 * rate));
  if (b - a < 16) return { beats: [], per: beat };
  const lev = ch.map((x) => Float64Array.from(x.subarray(a, b)).sort()[Math.floor(0.95 * (b - a))] || 1e-9), rise = new Float64Array(b - a);
  let mean = 0;
  for (let m = a; m < b; m++) {
    let v = 0;
    for (let c = 0; c < 3; c++) v += Math.max(0, ch[c][m + 1] - ch[c][m - 1]) / lev[c];
    rise[m - a] = v; mean += v / (b - a);
  }
  const pick = (t, per) => {
    const c = t * rate - a, w = 0.12 * per * rate;
    let bi = -1, bv = 0;
    for (let i = Math.max(1, Math.ceil(c - w)); i <= Math.min(rise.length - 2, Math.floor(c + w)); i++) {
      const v = rise[i] * (1 - 0.3 * Math.abs(i - c) / w);
      if (v > bv) { bv = v; bi = i; }
    }
    if (bi < 0 || rise[bi] < 2 * mean) return null;
    const y0 = rise[bi - 1], y1 = rise[bi], y2 = rise[bi + 1], den = y0 - 2 * y1 + y2;
    return (a + bi + (den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0)) / rate;
  };
  const out = [];
  let per = beat, t = t0, prevOk = seeded;
  // seeded: t0 è già un battito (l'ultimo del tratto prima) e beat il suo periodo
  for (const first = seeded ? null : pick(t0, beat); t + per < t1;) {
    if (!out.length && first != null) { out.push({ t: first, ok: true }); t = first; prevOk = true; continue; }
    const tn = pick(t + per, per), ok = tn != null;
    if (ok && prevOk) per = 0.8 * per + 0.2 * Math.min(1.08 * per, Math.max(0.92 * per, tn - t));
    t = ok ? tn : t + per;
    out.push({ t, ok });
    prevOk = ok;
  }
  return { beats: out, per };
}

// Tempo a ogni battito (beats: [{ t, ok, k: numero del battito, brk: qui si riparte da capo }]): il periodo è la
// pendenza, al centro, della parabola che segue i 16 battiti attorno (precisa, e un ritardo fisso nel riconoscere il
// colpo non conta). Se i colpi non stanno su una curva liscia (scarto oltre 20 ms: di solito sono 5-8) bpm è null:
// succede dove un brano lascia il posto a un altro non a tempo. → [{ t, bpm, brk }]
export function beatTempo(beats) {
  return beats.map((x, i) => {
    const w = [];   // i battiti attorno, senza passare un punto in cui si è ripartiti da capo
    for (let q = i; q >= 0 && beats[q].k >= x.k - 8; q--) { if (beats[q].ok) w.push(beats[q]); if (beats[q].brk) break; }
    for (let q = i + 1; q < beats.length && beats[q].k <= x.k + 8 && !beats[q].brk; q++) if (beats[q].ok) w.push(beats[q]);
    if (w.length < 10) return { t: x.t, bpm: null, brk: x.brk };
    // parabola t = c0 + c1·u + c2·u² con u = k - k del battito (in una rampa i colpi stanno su una curva): c1 è il periodo
    const S = [0, 0, 0, 0, 0], T = [0, 0, 0];
    for (const y of w) { const u = y.k - x.k; for (let e = 0; e < 5; e++) S[e] += u ** e; for (let e = 0; e < 3; e++) T[e] += y.t * u ** e; }
    const det3 = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const A = [[S[0], S[1], S[2]], [S[1], S[2], S[3]], [S[2], S[3], S[4]]], D = det3(A);
    if (!D) return { t: x.t, bpm: null, brk: x.brk };
    const col = (j) => A.map((r, i) => r.map((v, q) => (q === j ? T[i] : v)));
    const c0 = det3(col(0)) / D, per = det3(col(1)) / D, c2 = det3(col(2)) / D;
    let res = 0;
    for (const y of w) { const u = y.k - x.k; res += (y.t - c0 - per * u - c2 * u * u) ** 2; }
    const n = w.length;
    return { t: x.t, bpm: Math.sqrt(res / n) <= 0.02 && per > 0 ? 60 / per : null, brk: x.brk };
  });
}

// Due tratti vicini con lo stesso timbro e tempi diversi sono lo stesso brano se un'unica fila di battiti li unisce e
// il suo tempo scivola con continuità (passi sotto lo 0,3 %) dal tempo dell'uno a quello dell'altro: il DJ ha
// cambiato il tempo senza key lock, la croma si sposta ma il brano è lo stesso. Due brani diversi saltano (di fase
// o di tempo) dove si incontrano.
function sameTrackRamp(F, x, y) {
  if (cosDist(x.look.s, y.look.s) >= SAME_TIMBRE) return false;
  // il tempo dalla parte centrale, o da tutto il tratto se quella è troppo corta
  const rx = x.r || rhythm(F, x.from, x.to), ry = y.r || rhythm(F, y.from, y.to);
  if (!rx || !ry) return false;
  const ratio = ry.bpm / rx.bpm;
  if (Math.abs(ratio - 1) < 0.008 || Math.abs(ratio - 1) > 0.1) return false;
  const g = { bpm: rx.bpm, offset: rx.offset, anchors: rx.anchors };
  const { beats } = trackBeats(F, timeAt(g, Math.ceil(beatAt(g, x.core[0]))), y.core[1], 60 / rx.bpm);
  // senza gli 8 battiti a ciascun capo, dove la parabola vede solo metà dei suoi battiti
  const pts = beatTempo(beats.map((b, k) => ({ ...b, k }))).slice(8, -8), ok = pts.filter((p) => p.bpm);
  if (ok.length < 32 || ok.length < 0.9 * pts.length) return false;
  for (let i = 1; i < pts.length; i++) if (pts[i].bpm && pts[i - 1].bpm && Math.abs(pts[i].bpm / pts[i - 1].bpm - 1) > 0.003) return false;
  const near = (v, ref) => Math.abs(v / ref - 1) <= 0.005;
  return near(median(ok.slice(0, 8).map((p) => p.bpm)), rx.bpm) && near(median(ok.slice(-8).map((p) => p.bpm)), ry.bpm);
}

// Griglia flessibile di un brano con il tempo che cambia (unito da sameTrackRamp): un punto per ogni colpo trovato,
// con la fase dal tempo dei primi 20 s. Un'unica griglia fissa non sta sui colpi di una rampa (rhythm direbbe "senza
// ritmo"). Stessa forma di rhythm, o null.
function beatGrid(F, a, b) {
  const r0 = rhythm(F, a, Math.min(b, a + 20));
  if (!r0) return null;
  const g = { bpm: r0.bpm, offset: r0.offset, anchors: r0.anchors };
  const { beats } = trackBeats(F, timeAt(g, Math.ceil(beatAt(g, a))), b, 60 / r0.bpm);
  const anchors = beats.map((x, k) => ({ b: k, t: +x.t.toFixed(4), ok: x.ok })).filter((x) => x.ok).map(({ b, t }) => ({ b, t }));
  if (anchors.length < 16 || anchors.length < 0.8 * beats.length) return null;
  const bpm = meanBpm(anchors);
  return { bpm, offset: anchors[0].t - anchors[0].b * 60 / bpm, anchors, conf: r0.conf };
}

// Cambi di brano segnati dall'utente (secondi): in ordine, dentro il mix (almeno CUT_EDGE dall'inizio e dalla fine) e
// almeno CUT_GAP l'uno dall'altro (di due troppo vicini resta il primo), arrotondati al millesimo.
export const CUT_GAP = 16, CUT_EDGE = 8;
export function cleanCuts(cuts, duration) {
  // si arrotonda prima di guardare i bordi, così cleanCuts sul proprio risultato lo lascia uguale
  const ok = cuts.map(Number).filter(Number.isFinite).map((t) => +t.toFixed(3))
    .filter((t) => t >= CUT_EDGE && t <= duration - CUT_EDGE).sort((a, b) => a - b);
  const out = [];
  for (const t of ok) if (!out.length || t - out[out.length - 1] >= CUT_GAP) out.push(t);
  return out;
}

// Brani e giunzioni del mix. userCuts (facoltativo): i cambi di brano segnati dall'utente, un punto per cambio dove
// entra il brano nuovo. Con quelli i confini sono esattamente quelli (niente confini trovati, niente tratti uniti);
// inizio e fine di ogni passaggio si cercano attorno al punto come per i confini trovati.
export function segmentMix(F, userCuts = null) {
  const user = userCuts ? cleanCuts(userCuts, F.duration) : null;
  const cuts = [0, ...(user || boundaries(F)), F.duration];
  const segs = [];
  for (let i = 0; i + 1 < cuts.length; i++) segs.push(segment(F, cuts[i], cuts[i + 1]));
  // tratti vicini che suonano uguali sono lo stesso brano, e così due tratti uniti da una rampa di tempo; un break
  // (isBreak) si unisce ai due tratti attorno. Con i cambi dell'utente no: i brani sono quelli che ha segnato.
  for (let i = 0; !user && i + 1 < segs.length;) {
    const same = sameTrack(F, segs[i], segs[i + 1]), ramp = !same && sameTrackRamp(F, segs[i], segs[i + 1]);
    const brk = !same && !ramp && i + 2 < segs.length && isBreak(F, segs[i], segs[i + 1], segs[i + 2]);
    if (ramp || same || brk) {
      const k = brk ? 3 : 2, m = segment(F, segs[i].from, segs[i + k - 1].to);
      m.ramp = ramp || segs.slice(i, i + k).some((s) => s.ramp);
      segs.splice(i, k, m); i = Math.max(0, i - 1);
    }
    else i++;
  }
  let joins = [];
  for (let i = 0; i + 1 < segs.length; i++) joins.push(join(F, segs[i], segs[i + 1], user ? user[i] : null));
  // la novità scatta spesso appena entra il brano nuovo, non a metà: le parti centrali si ricalcolano attorno alle
  // giunzioni trovate (la finestra di ricerca va dalla parte centrale di A a quella di B) e le giunzioni si rifanno.
  // Con i cambi dell'utente no: i confini sono i suoi segni, e il passaggio resta cercato vicino a ognuno.
  if (joins.length && !user) {
    const cuts2 = [0, ...joins.map((j) => j.t), F.duration];
    const segs2 = segs.map((_, i) => segment(F, cuts2[i], cuts2[i + 1]));
    joins = segs2.slice(1).map((b, i) => join(F, segs2[i], b));
  }
  const tracks = segs.map((s, i) => {
    const from = i > 0 ? joins[i - 1].from : 0, to = i < joins.length ? joins[i].to : F.duration;
    // tempo, griglia e tonalità dal tratto in cui si sente solo questo brano (o fra le due giunzioni, se è corto)
    let a = i > 0 ? joins[i - 1].to : 0, b = i < joins.length ? joins[i].from : F.duration;
    if (b - a < 16) { a = i > 0 ? joins[i - 1].t : 0; b = i < joins.length ? joins[i].t : F.duration; }
    const r = (s.ramp && beatGrid(F, a, b)) || rhythm(F, a, b);
    return {
      from, to,
      bpm: r ? r.bpm : null, offset: r ? +r.offset.toFixed(4) : 0, anchors: r ? r.anchors : [],
      key: keyOf(F, a, b), conf: r ? +r.conf.toFixed(3) : 0,
    };
  });
  return { tracks, joins };
}

// Griglia unica del mix: ogni brano tiene la sua griglia nel suo tratto (da metà della sovrapposizione prima a
// metà di quella dopo) e i battiti si contano di seguito. Alla giunzione il battito di B più vicino all'ultimo
// battito di A è lo stesso colpo: in un mix a tempo cadono insieme, a meno dell'errore di fase del DJ e della
// misura (decine di ms). Quel battito si mette a metà fra i due e B continua dal successivo.
// Un brano senza BPM lascia un buco (gaps) in cui la griglia non vale; dopo il buco il conteggio riprende.
export function mixGrid(tracks) {
  const anchors = [], gaps = [];
  let last = null;   // ultimo battito messo: { b, t, len, joined: se il brano dopo comincia subito }
  tracks.forEach((tr, i) => {
    const s0 = i > 0 ? (tracks[i - 1].to + tr.from) / 2 : tr.from;
    const s1 = i + 1 < tracks.length ? (tr.to + tracks[i + 1].from) / 2 : tr.to;
    const g = tr.bpm ? { bpm: tr.bpm, offset: tr.offset, anchors: tr.anchors || [] } : null;
    let k0 = 0, k1 = -1, shift = 0, shared = null;
    if (g) {
      if (last && last.joined) {
        const kc = Math.round(beatAt(g, last.t));
        shared = (last.t + timeAt(g, kc)) / 2;
        k0 = kc + 1;
        shift = last.b + 1 - k0;
      } else {
        k0 = Math.ceil(beatAt(g, s0) - 1e-9);
        shift = last ? last.b + Math.max(1, Math.round((timeAt(g, k0) - last.t) / last.len)) - k0 : -k0;
      }
      k1 = Math.floor(beatAt(g, s1) + 1e-9);
    }
    if (k1 <= k0) {   // senza ritmo (o tratto più corto di un battito): buco nella griglia
      gaps.push({ from: s0, to: s1 });
      if (last) last.joined = false;
      return;
    }
    if (shared != null) anchors[anchors.length - 1].t = +shared.toFixed(4);
    anchors.push({ b: k0 + shift, t: +timeAt(g, k0).toFixed(4) });
    for (const p of g.anchors) if (p.b > k0 && p.b < k1 - 1) anchors.push({ b: p.b + shift, t: p.t });
    // anche il penultimo battito: se l'ultimo si sposta per la giunzione, il tempo del brano non cambia
    if (k1 - 1 > k0) anchors.push({ b: k1 - 1 + shift, t: +timeAt(g, k1 - 1).toFixed(4) });
    anchors.push({ b: k1 + shift, t: +timeAt(g, k1).toFixed(4) });
    last = { b: k1 + shift, t: timeAt(g, k1), len: timeAt(g, k1) - timeAt(g, k1 - 1), joined: true };
  });
  if (anchors.length < 2) return { bpm: null, offset: 0, anchors: [], gaps };
  return { bpm: +meanBpm(anchors).toFixed(2), offset: anchors[0].t, anchors, gaps };   // il battito 0 è il primo punto
}

// la griglia vale all'istante t? (no nei tratti senza ritmo)
export function inGrid(grid, t) {
  return !!(grid && grid.bpm) && !(grid.gaps || []).some((g) => t >= g.from && t < g.to);
}

// Battuta del battito `beat` contata dall'"uno" (downbeat, un battito della griglia); onPhrase se è l'inizio di
// una frase di 8 battute. Un battito appena prima della linea di battuta (entro mezzo battito) conta già nella
// battuta dopo: i punti misurati cadono spesso un soffio prima.
export function phraseOf(grid, beat, downbeat = 0) {
  if (beat == null || !grid || !grid.bpm) return { bar: null, onPhrase: false };
  const bar = Math.floor((beat - downbeat) / 4 + 0.125);
  return { bar, onPhrase: ((bar % 8) + 8) % 8 === 0 };
}
