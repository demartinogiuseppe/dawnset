// Rilevatori delle mosse del DJ in un mix registrato, dalle sole caratteristiche del suono (mix-features.js) e
// dalla segmentazione (mix-segments.js). Un rilevatore per tipo di mossa, tutti con la firma (F, ctx) → Event[],
// ctx = { grid, tracks, joins }, Event = { t, beat, kind, conf, params, tracks, why }.
// conf è la sicurezza "grezza" del rilevatore; i tetti dei tipi incerti si applicano dopo, nella lettura.
// Regola di tutti (anti-obiettivo dello spec): una mossa inventata detta con sicurezza è peggio di una mossa non
// trovata, quindi ogni rilevatore chiede un indizio netto e nel dubbio abbassa conf. Funzioni pure, senza DOM.
import { beatAt, timeAt } from './grid.js';
import { keyCompat } from './analysis-core.js';
import { octaveDiff, trackStructure } from './automix-core.js';
import { inGrid, phraseOf, fitRamp, portrait, distance, trackBeats, beatTempo, segmentMix, mixGrid, cleanCuts } from './mix-segments.js';

export const SURE = 0.75;          // da qui la mossa è "sicura"
export const MAYBE = 0.45;         // da qui "probabile"; sotto è nascosta
export const UNCAPPED = new Set(); // tipi incerti a cui il banco di prova ha tolto il tetto (vuoto all'inizio)

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const median = (v) => { if (!v.length) return 0; const s = Float64Array.from(v).sort(); return s[s.length >> 1]; };
const dB = (p) => 10 * Math.log10(p + 1e-12);
const round = (x, d) => +x.toFixed(d);

// ---------- aiuti comuni ----------

// numero (da 1) del brano che suona a t: i confini fra i brani sono le metà delle giunzioni
function trackNo(ctx, t) {
  let i = 0;
  while (i < ctx.joins.length && t >= ctx.joins[i].t) i++;
  return i + 1;
}

function event(ctx, t, kind, conf, params, tracks = null, why = null) {
  return {
    t: round(t, 3), beat: inGrid(ctx.grid, t) ? round(beatAt(ctx.grid, t), 2) : null, kind,
    conf: round(clamp01(conf), 3), params, tracks: tracks || [trackNo(ctx, t)], why,
  };
}

// tratti del mix con un brano solo (fra le metà delle giunzioni), con la durata del battito (null senza ritmo)
function regions(F, ctx) {
  return ctx.tracks.map((tr, i) => ({
    a: i > 0 ? ctx.joins[i - 1].t : 0, b: i < ctx.joins.length ? ctx.joins[i].t : F.duration, beat: tr.bpm ? 60 / tr.bpm : null,
  }));
}

// istanti dei battiti (o delle loro frazioni 1/div) fra t0 e t1: dalla griglia del mix se vale, se no a passo fisso
function beatTimes(ctx, t0, t1, beat, div = 1) {
  const out = [];
  if (inGrid(ctx.grid, t0) && inGrid(ctx.grid, t1 - 1e-6)) {
    for (let k = Math.ceil(beatAt(ctx.grid, t0) * div); ; k++) { const t = timeAt(ctx.grid, k / div); if (t > t1) break; out.push(t); }
  } else for (let t = t0; t <= t1; t += beat / div) out.push(t);
  return out;
}

// pezzi consecutivi di indici dove ok(i) vale, unendo i buchi fino a `gap` indici: [[i0, i1], …] (estremi inclusi)
function runs(n, ok, gap = 0) {
  const out = [];
  let s = -1, last = -1;
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    if (s >= 0 && i - last - 1 <= gap) last = i;
    else { if (s >= 0) out.push([s, last]); s = last = i; }
  }
  if (s >= 0) out.push([s, last]);
  return out;
}

// spettro lineare (potenza) delle righe r0..r1 di F, e da lì livelli in dB mediati in potenza su tratti qualsiasi
function specView(F, t0, t1) {
  const B = F.spec.length / F.rms.length, rate = F.specRate;
  const r0 = Math.max(0, Math.floor(t0 * rate)), r1 = Math.min(F.rms.length, Math.ceil(t1 * rate)), n = Math.max(0, r1 - r0);
  const P = new Float64Array((n + 1) * B);                    // somme cumulate per banda
  for (let r = 0; r < n; r++) for (let k = 0; k < B; k++) P[(r + 1) * B + k] = P[r * B + k] + 10 ** (F.spec[(r0 + r) * B + k] / 10);
  const row = (i0, i1, out = new Float64Array(B)) => {        // dB della media fra le righe i0 e i1 (escluso), relative
    i0 = Math.max(0, Math.min(n - 1, i0)); i1 = Math.max(i0 + 1, Math.min(n, i1));
    for (let k = 0; k < B; k++) out[k] = dB((P[i1 * B + k] - P[i0 * B + k]) / (i1 - i0));
    return out;
  };
  const at = (t) => Math.round(t * rate) - r0;
  return { B, rate, r0, n, row, at, time: (i) => (r0 + i) / rate, level: (t0, t1) => row(at(t0), at(t1)) };
}
// retta dei minimi quadrati sui punti [x, y]: y ≈ my + beta·(x - mx); r2 = quanto la retta spiega, res = scarto
// quadratico medio
function linFit(pts) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x / n; my += y / n; }
  let sxy = 0, sxx = 0, syy = 0;
  for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  const beta = sxx > 0 ? sxy / sxx : 0, r2 = sxx > 0 && syy > 0 ? sxy * sxy / (sxx * syy) : 0;
  return { beta, mx, my, r2, res: Math.sqrt(Math.max(0, syy - beta * sxy) / n) };
}
const bandsPerOct = (F) => (F.bandHz.length - 1) / Math.log2(F.bandHz[F.bandHz.length - 1] / F.bandHz[0]);

// tabelle per la correlazione fra una riga di spettro x e il riferimento spostato di s bande: x(k) ≈ ref(k + s)
// (s > 0: il suono è più grave del riferimento)
function shiftTables(ref, shifts) {
  const B = ref.length;
  return shifts.map((s) => {
    const idx = [], y = [];
    for (let k = 0; k < B; k++) {
      const p = k + s, i = Math.floor(p), f = p - i;
      if (p < 0 || p > B - 1) continue;
      idx.push(k); y.push(i + 1 < B ? ref[i] * (1 - f) + ref[i + 1] * f : ref[i]);
    }
    const n = y.length, my = y.reduce((a, b) => a + b, 0) / n;
    const yc = y.map((v) => v - my), vy = yc.reduce((a, b) => a + b * b, 0);
    return { s, idx, yc, vy, n };
  });
}
function corr(x, tb) {
  if (tb.n < 12 || tb.vy <= 0) return -1;
  let sx = 0, sxx = 0, sxy = 0;
  for (let q = 0; q < tb.n; q++) { const v = x[tb.idx[q]]; sx += v; sxx += v * v; sxy += v * tb.yc[q]; }
  const vx = sxx - sx * sx / tb.n;
  return vx > 0 ? sxy / Math.sqrt(vx * tb.vy) : -1;
}

// ---------- passaggi e tagli ----------

// battito della griglia del mix in cui cade l'"uno" del brano tr (trackStructure sui suoi soli battiti)
function downbeatOf(F, grid, tr) {
  if (!inGrid(grid, tr.from + 1e-3)) return 0;
  const k0 = Math.ceil(beatAt(grid, tr.from) - 1e-9), p0 = Math.floor(timeAt(grid, k0) * F.peaksRate), t0 = p0 / F.peaksRate;
  const sub = {
    bpm: grid.bpm, offset: timeAt(grid, k0) - t0,
    anchors: (grid.anchors || []).map((p) => ({ b: p.b - k0, t: p.t - t0 })),
  };
  const s = trackStructure(F.peaks.low.subarray(p0, Math.ceil(tr.to * F.peaksRate)), F.peaksRate, sub, tr.to - t0);
  return k0 + (s ? s.downbeat : 0);
}

// Quanto suonano diversi i due lati della giunzione i (16 s prima dell'inizio e 16 s dopo la fine), con la misura
// della segmentazione (croma + forma dello spettro)
function joinDistance(F, ctx, i) {
  const { joins } = ctx, j = joins[i];
  const a0 = Math.max(i > 0 ? joins[i - 1].to : 0, j.from - 16), b1 = Math.min(i + 1 < joins.length ? joins[i + 1].from : F.duration, j.to + 16);
  return distance(portrait(F, a0, Math.max(a0 + 1, j.from)), portrait(F, j.to, Math.max(j.to + 1, b1)));
}

// Un evento per giunzione. Il passaggio comincia quando entra il brano dopo (t = inizio della sovrapposizione); il
// taglio è all'istante del salto. conf: quanto suonano diversi i due lati (due lati quasi uguali vogliono dire un
// confine incerto).
export function detectTransitions(F, ctx) {
  const { grid, tracks, joins } = ctx;
  return joins.map((j, i) => {
    const A = tracks[i], B = tracks[i + 1], cut = !(j.overlap > 0);
    const t = cut ? j.t : j.from, bar = 240 / (A.bpm || B.bpm || 120);
    const beat = inGrid(grid, t) ? beatAt(grid, t) : null;
    // senza griglia in quel punto la frase non si sa: null, e i testi non ne parlano
    const onPhrase = beat != null ? phraseOf(grid, beat, downbeatOf(F, grid, A)).onPhrase : null;
    const d = joinDistance(F, ctx, i);
    const diff = A.bpm && B.bpm ? octaveDiff(A.bpm, B.bpm) : null;
    const why = diff != null && diff > 0.08 ? 'tempo' : A.key && B.key && !keyCompat(A.key, B.key) ? 'key' : null;
    const params = {
      // bars: con la griglia (o un tempo di ripiego di 120 BPM, solo per la console); overlapSec: misurata, per i testi
      bars: cut ? 0 : Math.round(j.overlap / bar), overlapSec: cut ? 0 : round(j.overlap, 1), onPhrase,
      fromBpm: A.bpm, toBpm: B.bpm, fromKey: A.key || null, toKey: B.key || null,
    };
    const conf = 0.5 + 0.45 * clamp01((d - 0.02) / 0.08);
    return event(ctx, t, cut ? 'cut' : 'transition', conf, params, [i + 1, i + 2], why);
  });
}

// ---------- scambio dei bassi ----------

// Nel passaggio, l'energia dei bassi (per sedicesimo) cala di colpo per una frazione di battuta / 1-2 battute e
// torna, mentre il resto (sopra i 300 Hz circa) continua, e dopo il buco i bassi hanno un'altra forma (un'altra
// nota): se tornano uguali è un break del brano che esce, con o senza STEMS. Senza STEMS i bassi sono le bande dello
// spettro sotto 150 Hz (anche la cassa); con l'inviluppo STEMS del basso il buco è netto e la sicurezza grezza sale
// (nella lettura, readMix la tiene non più alta di quella del passaggio).
const SWAP_SHAPE = 2.5;   // dB medi di differenza di forma dei bassi prima e dopo il buco
export function detectBassSwap(F, ctx) {
  const out = [], stems = F.stems && F.stems.bass, depth = stems ? 15 : 12, hz = Array.from(F.bandHz);
  const lowTop = hz.findIndex((f) => f >= 150) - 1, restFrom = hz.findIndex((f) => f >= 250);
  ctx.joins.forEach((j, i) => {
    const bpm = ctx.tracks[i].bpm || ctx.tracks[i + 1].bpm;
    if (!(j.overlap > 0) || !bpm) return;
    const beat = 60 / bpm, q = beatTimes(ctx, j.from - 4 * beat, j.to + 4 * beat, beat, 4);
    const sv = specView(F, j.from - 8 * beat, j.to + 8 * beat), lev = [], rest = [];   // per sedicesimo
    for (let k = 0; k + 1 < q.length; k++) {
      const x = sv.level(q[k], q[k + 1]);
      let lo = 0, r = 0;
      for (let b = 0; b < x.length; b++) { const p = 10 ** (x[b] / 10); if (b < lowTop) lo += p; else if (b >= restFrom) r += p; }
      if (stems) {
        const a = Math.floor(q[k] * 150), e = Math.max(a + 1, Math.floor(q[k + 1] * 150));
        lo = 0;
        for (let m = a; m < e; m++) lo += (F.stems.bass[m] || 0) ** 2 / (e - a);
      }
      lev.push(dB(lo)); rest.push(dB(r));
    }
    const ref = median(lev), refRest = median(rest);
    let best = null;
    for (const [s, e] of runs(lev.length, (k) => lev[k] < ref - depth)) {
      // i bassi ci sono subito prima e subito dopo (il brano che esce è già più basso: si confronta con il buco)
      const len = e - s + 1, before = lev.slice(Math.max(0, s - 4), s), after = lev.slice(e + 1, e + 5), dip = median(lev.slice(s, e + 1));
      if (len > 32 || before.length < 4 || after.length < 4 || median(before) < dip + depth || median(after) < dip + depth) continue;
      if (median(rest.slice(s, e + 1)) < refRest - 6) continue;   // tace tutto, non solo i bassi: non è uno scambio
      const deep = ref - dip;
      // forma dei bassi (bande sotto i 300 Hz circa, tolta la media) 2 battiti prima e 2 dopo il buco
      const x = sv.level(q[s] - 2 * beat, q[s]), y = sv.level(q[e + 1], q[e + 1] + 2 * beat);
      let mx = 0, my = 0, dd = 0;
      for (let k = 0; k < restFrom; k++) { mx += x[k] / restFrom; my += y[k] / restFrom; }
      for (let k = 0; k < restFrom; k++) dd += Math.abs(x[k] - mx - (y[k] - my)) / restFrom;
      // se i bassi tornano uguali (stessa forma) è un break del brano, non uno scambio: anche con STEMS
      const conf = dd < SWAP_SHAPE ? 0.3 : stems ? 0.8 + 0.15 * clamp01((deep - depth) / 15)
        : 0.5 + 0.1 * clamp01((deep - depth) / 12) + 0.15 * clamp01((dd - SWAP_SHAPE) / 2);
      if (!best || conf > best.conf) best = { t: q[s], conf, dipBeats: len / 4 };
    }
    if (best) out.push(event(ctx, best.t, 'bassSwap', best.conf, { dipBeats: best.dipBeats }, [i + 1, i + 2]));
  });
  return out;
}

// ---------- loop ----------

const LOOP_PERIODS = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16, 32];   // battiti
const LOOP_ID = 0.0025;   // ripetizione identica: differenza media dell'inviluppo fine sotto lo 0,25 %
const LOOP_BASE = 8;      // …e nel resto del brano lo stesso periodo sta di solito almeno 8 volte sopra
const LOOP_LAG = 0.002;   // il periodo del lettore può scostarsi dello 0,2 % da quello della griglia
const LOOP_CTRL = 6;      // a un ritardo che non è il periodo la differenza deve essere almeno 6 volte quella al periodo
// il controllo del loop: ctl = differenza ai ritardi di controllo, q = differenza al periodo. Senza nessun confronto
// valido (ctl non finito: i ritardi di controllo escono dal segnale o il suono è troppo debole) il loop non vale
export const loopControlOk = (ctl, q) => Number.isFinite(ctl) && ctl >= LOOP_CTRL * q;

// Differenza relativa fra l'inviluppo fine in [a+m, a+m+W) e lo stesso tratto l valori prima (l frazionario:
// l'inviluppo è liscio, si interpola), per m in [0, n). Ogni banda conta alla pari (media delle bande che si
// sentono), così un suono tenuto e forte non nasconde le differenze del charleston. Infinity dove il confronto
// esce dal segnale o il suono è troppo debole (il silenzio si "ripete" sempre). buf: somme cumulate riusate.
function lagDist(ch, a, n, l, W, minSum, buf, out) {
  const C = ch.length, len = n + W, N = ch[0].length, li = Math.floor(l), f = l - li;   // x[j - l] = x[j-li-1]·f + x[j-li]·(1-f)
  for (let c = 0; c < C; c++) {
    const x = ch[c], E = buf.E[c], S = buf.S[c];
    for (let j = 0; j < len; j++) {
      const idx = a + j, i = idx - li - 1;
      let e = 0, s = 0;
      if (i >= 0 && idx < N) { const u = x[idx], v = x[i] * f + x[i + 1] * (1 - f); e = Math.abs(u - v); s = u + v; }
      E[j + 1] = E[j] + e; S[j + 1] = S[j] + s;
    }
  }
  const [E0, E1, E2] = buf.E, [S0, S1, S2] = buf.S;
  for (let m = 0; m < n; m++) {
    out[m] = Infinity;
    if (a + m - l < 0 || a + m + W > N) continue;
    const d0 = S0[m + W] - S0[m], d1 = S1[m + W] - S1[m], d2 = S2[m + W] - S2[m], tot = d0 + d1 + d2;
    if (tot < minSum * W) continue;
    const lim = 0.1 * Math.max(d0, d1, d2);
    let r = 0, k = 0;
    if (d0 >= lim) { r += (E0[m + W] - E0[m]) / d0; k++; }
    if (d1 >= lim) { r += (E1[m + W] - E1[m]) / d1; k++; }
    if (d2 >= lim) { r += (E2[m + W] - E2[m]) / d2; k++; }
    out[m] = r / k;
  }
}

// Ripetizione identica (molto più della normale ripetizione musicale) a ⅛ … 32 battiti, per almeno due giri e
// mezzo. Prima una ricerca grossolana (periodi a passi di mezzo valore, soglia larga), poi per ogni tratto trovato
// il periodo esatto (passi di 0,05) e la soglia vera. Non è del DJ se il brano a quel periodo si ripete identico
// quasi ovunque (produttore), se si ripete così anche nelle 4 battute attorno (uno schema del brano, per esempio un
// break con i battiti tutti uguali) o se prima non c'è almeno una battuta dello stesso brano (una sezione identica
// in apertura). Dal suono solo, una sezione identica del produttore e un loop sono uguali: un loop tenuto più di 4
// battute è al massimo probabile, più di 8 resta nascosto. Ogni istante va al periodo più corto che lo spiega;
// periodi che si accorciano sono un roll. I loop lunghi (≥ 4 battiti) hanno un solo indizio: restano probabili.
export function detectLoops(F, ctx) {
  const rate = F.fineRate, ch = [F.fine.low, F.fine.mid, F.fine.high], out = [];
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const a = Math.ceil(g.a * rate), b = Math.min(ch[0].length - 1, Math.floor(g.b * rate)), n = b - a, bl = g.beat * rate;
    const amp = [];
    for (let m = a; m < b; m += 8) amp.push(ch[0][m] + ch[1][m] + ch[2][m]);
    const minSum = 0.2 * median(amp), pieces = [];
    const maxW = Math.round(LOOP_PERIODS[LOOP_PERIODS.length - 1] * bl) + 2;
    const buf = { E: ch.map(() => new Float64Array(n + maxW + 1)), S: ch.map(() => new Float64Array(n + maxW + 1)) };
    const cur = new Float32Array(n), best = new Float32Array(n), bestLag = new Float32Array(n), fine = new Float32Array(n), ctrl = new Float32Array(n);
    for (const P of LOOP_PERIODS) {
      const L0 = P * bl, W = Math.round(Math.max(L0, bl / 2));
      if (2 * L0 + W > n) continue;
      best.fill(Infinity);
      for (let l = Math.min(L0 - 0.5, L0 * (1 - LOOP_LAG)); l <= Math.max(L0 + 0.5, L0 * (1 + LOOP_LAG)) + 1e-9; l += 0.5) {
        lagDist(ch, a, n, l, W, minSum, buf, cur);
        for (let m = 0; m < n; m++) if (cur[m] < best[m]) { best[m] = cur[m]; bestLag[m] = l; }
      }
      const finite = Array.from(best).filter(Number.isFinite);
      if (median(finite) < LOOP_BASE * LOOP_ID) continue;          // si ripete identico quasi ovunque
      const coarse = (m) => best[m] < 5 * LOOP_ID;
      for (const [s, e] of runs(n, coarse, 2)) {
        // periodo esatto del tratto
        const len = e - s + 1, l0 = median(Array.from(bestLag.subarray(s, e + 1)));
        let top = null;
        for (let l = l0 - 0.5; l <= l0 + 0.5 + 1e-9; l += 0.05) {
          lagDist(ch, a + s, len, l, W, minSum, buf, fine);
          const q = median(Array.from(fine.subarray(0, len)));
          if (!top || q < top.q) top = { l, q };
        }
        lagDist(ch, a + s, len, top.l, W, minSum, buf, fine);
        for (const [s2, e2] of runs(len, (m) => fine[m] < LOOP_ID, 2)) {
          const i0 = s + s2, i1 = s + e2, reps = (i1 - i0 + W) / top.l + 1;
          if (reps < 2.5) continue;
          // le 4 battute attorno (fuori dal loop) non devono ripetersi così, e prima del loop ci vuole almeno una
          // battuta di musica dello stesso brano con cui confrontarlo (il DJ ripete quello che stava suonando): una
          // sezione identica all'inizio di un brano è del produttore
          let near = 0, cnt = 0, pre = 0;
          for (const [u, v, before] of [[i0 - top.l - 16 * bl, i0 - top.l, true], [i1 + W + top.l, i1 + W + top.l + 16 * bl, false]]) {
            for (let m = Math.max(0, Math.round(u)); m < Math.min(n, Math.round(v)); m++) if (Number.isFinite(best[m])) { cnt++; if (before) pre++; if (coarse(m)) near++; }
          }
          if (pre < 4 * bl || near / cnt > 0.2) continue;
          // un suono fermo (un accordo tenuto, il solo charleston sotto un passa-alto) "si ripete" a qualsiasi ritardo:
          // è un loop solo se a due ritardi di controllo che non sono il periodo (0,62 e 1,38 volte) la copia è molto
          // peggiore (nei loop veri almeno 9 volte, nei suoni fermi misurati meno di 5)
          const q = median(Array.from(fine.subarray(s2, e2 + 1)));
          let ctl = Infinity;
          for (const cr of [0.62, 1.38]) {
            lagDist(ch, a + i0, i1 - i0 + 1, cr * top.l, W, minSum, buf, ctrl);
            const v = Array.from(ctrl.subarray(0, i1 - i0 + 1)).filter(Number.isFinite);
            if (v.length) ctl = Math.min(ctl, median(v));
          }
          if (!loopControlOk(ctl, q)) continue;
          const ta = (a + i0 - top.l) / rate, tb = (a + i1 + W) / rate;
          pieces.push({ P, a: ta, b: tb, q });
        }
      }
    }
    // ogni istante al periodo più corto: di ogni pezzo resta la parte non spiegata da periodi più corti
    const kept = [], taken = [];
    for (const p of pieces) {
      let segs = [[p.a, p.b]];
      for (const [x0, x1] of taken) segs = segs.flatMap(([u, v]) => (x1 <= u || x0 >= v ? [[u, v]] : [[u, Math.min(v, x0)], [Math.max(u, x1), v]]));
      for (const [u, v] of segs) if (v - u >= 0.9 * Math.max(p.P, 0.5) * g.beat) kept.push({ ...p, a: u, b: v });
      taken.push([p.a, p.b]);
    }
    kept.sort((x, y) => x.a - y.a);
    for (let i = 0; i < kept.length;) {
      const grp = [kept[i]];
      while (++i < kept.length && kept[i].a - grp[grp.length - 1].b <= 0.5 * g.beat) grp.push(kept[i]);
      const P = grp[0].P, roll = grp.length > 1 && grp.every((p, k) => k === 0 || p.P < grp[k - 1].P);
      const reps = grp.reduce((s, p) => s + (p.b - p.a) / (p.P * g.beat), 0);
      const q = clamp01(1 - median(grp.map((p) => p.q)) / LOOP_ID), long = P >= 4;
      const beats = round((grp[grp.length - 1].b - grp[0].a) / g.beat, 1);
      // un DJ tiene di rado un loop per più di 4 battute, quasi mai per più di 8: più a lungo è più facile che sia il
      // brano stesso. La lunghezza misurata esce un po' corta (8 giri di 1 battito → 7,9 battiti): da 3¾ battute in
      // su conta come 4, così una sezione identica di 4 battute del produttore non arriva mai a sicura
      const hold = beats / 4 > 8 ? 0.4 : beats / 4 >= 3.75 ? 0.7 : 1;
      const conf = Math.min(hold, long ? 0.45 + 0.25 * q * clamp01((reps - 2) / 2) : 0.55 + 0.4 * q * clamp01((reps - 2) / 4));
      out.push(event(ctx, grp[0].a, 'loop', conf, { period: P, roll, long, beats }));
    }
  }
  return out;
}

// ---------- fine del suono: eco e riverbero ----------

// Istanti in cui il suono "si ferma": l'energia dei 2 battiti dopo è almeno 4 dB sotto quella dei 2 prima.
// Di ogni gruppo di istanti vicini si tiene quello con il calo più forte.
function stops(F, g) {
  const rate = F.fineRate, ch = [F.fine.low, F.fine.mid, F.fine.high], w = Math.round(2 * g.beat * rate);
  const a = Math.ceil(g.a * rate), b = Math.min(ch[0].length, Math.floor(g.b * rate)), n = b - a;
  if (n < 2 * w + 1) return [];
  const C = new Float64Array(n + 1);
  for (let m = 0; m < n; m++) { let e = 0; for (const x of ch) e += x[a + m] ** 2; C[m + 1] = C[m] + e; }
  const drop = (m) => dB(C[m + w] - C[m]) - dB(C[m] - C[m - w]);
  const out = [];
  for (const [s, e] of runs(n - w, (m) => m >= w && drop(m) <= -4, Math.round(w / 2))) {
    let best = s;
    for (let m = s; m <= e; m++) if (drop(m) < drop(best)) best = m;
    out.push((a + best) / rate);
  }
  return out;
}

const ECHO_DELAYS = [0.25, 0.5, 0.75, 1];   // battiti
const ECHO_RES = 0.02;                        // differenza massima fra un giro e il precedente riscalato

// Quanto [m, m+W) è la copia riscalata dello stesso tratto l valori prima: stesso fattore (gain) per tutte le
// bande, differenza misurata banda per banda (le bande che si sentono contano alla pari, come per i loop).
function scaledRes(ch, m, l, W) {
  if (m - l - 1 < 0) return null;
  let xy = 0, yy = 0;
  const ys = [];
  for (const x of ch) for (let k = m; k < m + W; k++) {
    const p = k - l, i = Math.floor(p), f = p - i, y = x[i] * (1 - f) + x[i + 1] * f;
    ys.push(y); xy += x[k] * y; yy += y * y;
  }
  if (yy <= 0) return null;
  const gain = xy / yy, num = [], den = [];
  let q = 0;
  for (const x of ch) {
    let u = 0, v = 0;
    for (let k = m; k < m + W; k++, q++) { u += Math.abs(x[k] - gain * ys[q]); v += x[k] + gain * ys[q]; }
    num.push(u); den.push(v);
  }
  const top = Math.max(...den), use = den.map((_, c) => c).filter((c) => den[c] > 0 && den[c] >= 0.1 * top);
  return { gain, r: use.length ? use.reduce((t, c) => t + num[c] / den[c], 0) / use.length : 1 };
}
// la migliore fra i ritardi entro ±1 % da L0
function bestScaled(ch, m, L0, W) {
  let best = null;
  for (let l = L0 * 0.99; l <= L0 * 1.01 + 1e-9; l += 0.25) {
    const x = scaledRes(ch, m, l, W);
    if (x && (!best || x.r < best.r)) best = x;
  }
  return best;
}

// Coda d'eco dopo l'arresto st: ogni giro (¼, ½, ¾ o 1 battito) è la copia del precedente riscalata di un fattore
// costante < 1. Una copia identica (fattore 1) è un loop; la musica normale non è una copia riscalata. Un suono
// che si spegne in modo esponenziale lo sarebbe per qualsiasi ritardo: l'eco invece è periodica proprio al suo
// ritardo, quindi a un ritardo di controllo (0,62 volte) la copia non deve tornare. Il ritardo più corto che spiega
// la coda, o null.
function echoAt(F, g, st) {
  const rate = F.fineRate, ch = [F.fine.low, F.fine.mid, F.fine.high];
  const m0 = Math.max(0, Math.round((st - 2 * g.beat) * rate)), m1 = Math.min(ch[0].length - 1, Math.round((st + 16 * g.beat) * rate));
  for (const d of ECHO_DELAYS) {
    const L0 = d * g.beat * rate, W = Math.round(L0), res = [];
    for (let m = m0; m + W < m1; m++) {
      const best = bestScaled(ch, m, L0, W);
      res.push(best && best.r < ECHO_RES && best.gain >= 0.1 && best.gain <= 0.9 ? best : null);
    }
    for (const [s, e] of runs(res.length, (k) => !!res[k], 1)) {
      const periods = (e - s + W) / L0 + 1;
      if (periods < 3) continue;
      const seg = res.slice(s, e + 1).filter(Boolean), gain = median(seg.map((x) => x.gain)), r = median(seg.map((x) => x.r));
      const ctrl = [];
      for (let k = s; k <= e; k += Math.max(1, Math.round(W / 2))) { const c = bestScaled(ch, m0 + k, 0.62 * L0, W); ctrl.push(c ? c.r : 1); }
      if (median(ctrl) < Math.max(ECHO_RES, 3 * r)) continue;
      return {
        t: (m0 + s - L0) / rate, period: d, gain,
        conf: 0.55 + 0.4 * clamp01((periods - 2) / 4) * (0.5 + 0.5 * clamp01(1 - r / ECHO_RES)),
      };
    }
  }
  return null;
}

// Eco: copie riscalate che decadono dopo che la sorgente si ferma (spesso prima di un taglio o in chiusura).
export function detectEcho(F, ctx) {
  const out = [];
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    for (const st of stops(F, g)) {
      const e = echoAt(F, g, st);
      if (e) out.push(event(ctx, e.t, 'echo', e.conf, { period: e.period, decayBars: round((60 / (-20 * Math.log10(e.gain))) * e.period / 4, 2) }));
    }
  }
  return out;
}

// Riverbero: la sorgente si ferma di colpo (la coda parte almeno 4 dB sotto il battito prima) e resta una coda che
// cala in modo liscio (in dB quasi una retta, senza colpi né copie d'eco) per almeno un battito.
export function detectReverb(F, ctx) {
  const rate = F.fineRate, ch = [F.fine.low, F.fine.mid, F.fine.high], out = [];
  const lev = (m) => dB(ch[0][m] ** 2 + ch[1][m] ** 2 + ch[2][m] ** 2);
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    for (const st of stops(F, g)) {
      if (echoAt(F, g, st)) continue;
      const s = Math.round(st * rate), step = Math.max(1, Math.round(g.beat * rate / 4)), end = Math.min(ch[0].length, Math.round(g.b * rate));
      let fit = null;
      for (let e = s + 4 * step; e <= end; e += step) {   // la coda cresce di ¼ di battito finché resta una retta
        const pts = [];
        for (let m = s; m < e; m++) pts.push([(m - s) / rate, lev(m)]);
        const L = linFit(pts);
        if (L.res > 2 || L.beta > -3) break;
        fit = { e, slope: L.beta, res: L.res, icp: L.my - L.beta * L.mx };
      }
      if (!fit) continue;
      let pre = 0;
      for (let m = Math.max(0, s - Math.round(g.beat * rate)); m < s; m++) pre += 10 ** (lev(m) / 10);
      if (dB(pre / Math.round(g.beat * rate)) - fit.icp < 4) continue;   // non un taglio: un suono che si spegne piano
      const beats = (fit.e - s) / rate / g.beat;
      const conf = 0.45 + 0.35 * clamp01((beats - 1) / 3) * clamp01((2.5 - fit.res) / 1.5);
      out.push(event(ctx, st, 'reverb', conf, { tailBars: round(60 / -fit.slope / (4 * g.beat), 2) }));
    }
  }
  return out;
}

// ---------- filtro ----------

const FILTER_MIN = 2;   // battute

// Frequenza di taglio a ogni istante (spettro mediato su un battito, confrontato con la mediana del brano): per il
// passa-alto le ottave sopra 40 Hz fin dove le bande sono attenuate di almeno 6 dB partendo dal basso, per il
// passa-basso le ottave sotto 5000 Hz partendo dall'alto. Uno spostamento di almeno 2 ottave, distribuito su almeno
// una battuta, è un filtro; un salto netto (i bassi che si fermano in un break) no.
export function detectFilter(F, ctx) {
  const out = [], hz = F.bandHz, oct = (k) => Math.log2(hz[k] / hz[0]), top = Math.log2(hz[hz.length - 1] / hz[0]);
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const sv = specView(F, g.a, g.b), h = Math.max(1, Math.round(g.beat * sv.rate / 2)), step = 2;
    const rows = [], times = [];
    for (let i = 0; i < sv.n; i += step) { rows.push(sv.row(i - h, i + h + 1)); times.push(sv.time(i)); }
    if (rows.length < 16) continue;
    const ref = Array.from({ length: sv.B }, (_, k) => median(rows.map((r) => r[k]))), maxRef = Math.max(...ref);
    const valid = ref.map((v) => v > maxRef - 50);
    // ottave attenuate dal lato scelto: dove l'attenuazione scende sotto 6 dB, interpolata fra i centri di banda
    const ks = [...Array(sv.B).keys()].filter((k) => valid[k]), mid = (k) => (oct(k) + oct(k + 1)) / 2;
    const cut = (r, fromTop) => {
      const order = fromTop ? [...ks].reverse() : ks, pos = (k) => (fromTop ? top - mid(k) : mid(k));
      let prev = null;
      for (const k of order) {
        const att = ref[k] - r[k];
        if (att < 6) return prev == null ? 0 : pos(prev.k) + (prev.att - 6) / (prev.att - att) * (pos(k) - pos(prev.k));
        prev = { k, att };
      }
      return top;
    };
    for (const type of ['hp', 'lp']) {
      const c = rows.map((r) => cut(r, type === 'lp'));
      for (const [s, e] of runs(c.length, (i) => c[i] > 0.7, 2)) {
        // altezza tipica del tratto chiuso (mediana) e altezza massima (della mediana su 3 punti: un picco isolato
        // non conta)
        const plat = median(c.slice(s, e + 1));
        let vmax = 0;
        for (let i = s + 1; i < e; i++) vmax = Math.max(vmax, median([c[i - 1], c[i], c[i + 1]]));
        let p0 = s, p1 = e;   // primo e ultimo istante al 90 % dell'altezza massima
        while (c[p0] < 0.9 * vmax) p0++;
        while (c[p1] < 0.9 * vmax) p1--;
        // chiusura: da prima del tratto al primo arrivo in alto; apertura: dall'ultimo istante in alto alla fine
        for (const [i0, i1, closing] of [[Math.max(0, s - 1), p0, true], [p1, Math.min(c.length - 1, e + 1), false]]) {
          if (plat < 1 || vmax < 2) continue;
          // sopra (passa-alto) o sotto (passa-basso) il taglio il suono deve restare com'era: se cala tutto è una coda
          const pass = [];
          for (let i = i0; i <= i1; i++) {
            const att = ks.filter((k) => (type === 'hp' ? mid(k) > c[i] + 0.5 : top - mid(k) > c[i] + 0.5)).map((k) => ref[k] - rows[i][k]);
            if (att.length) pass.push(median(att));
          }
          if (median(pass) > 4) continue;
          // quanto dura il movimento: fra il primo arrivo al 10 % e al 90 % dell'altezza (tipica se il filtro poi resta
          // fermo, massima se è una rampa); un salto netto, anche smussato dalla media su un battito, dura molto meno di
          // una battuta e non è un filtro
          const hold = plat >= 0.75 * vmax, top90 = hold ? plat : vmax;
          const tq = (frac) => {
            if (closing) { for (let i = i0; i <= e; i++) if (c[i] >= frac * top90) return times[i]; }
            else for (let i = i1; i >= s; i--) if (c[i] >= frac * top90) return times[i];
            return times[closing ? e : s];
          };
          const span = Math.abs(tq(0.9) - tq(0.1)) / 0.8;
          if (span < 4 * g.beat) continue;
          let start = closing ? tq(0.1) - 0.1 * span : tq(0.9) - 0.1 * span, bars = span / (4 * g.beat), fit = 1;
          if (!hold) {
            // rampa: retta (tempo, ottave) sui punti fra il 10 % e il 90 % della corsa, da 0 (filtro aperto) a vmax
            const pts = [];
            for (let i = i0; i <= i1; i++) if (c[i] >= 0.1 * vmax && c[i] <= 0.9 * vmax) pts.push([times[i], c[i]]);
            if (pts.length < 5) continue;
            const L = linFit(pts);
            fit = L.r2;
            if (fit < 0.6 || (closing ? !(L.beta > 0) : !(L.beta < 0))) continue;
            const tA = L.mx - L.my / L.beta, tB = L.mx + (vmax - L.my) / L.beta;
            start = Math.min(tA, tB); bars = Math.abs(tB - tA) / (4 * g.beat);
          }
          // il movimento deve stare dentro il brano (una retta quasi piatta lo porterebbe ovunque) e durare almeno
          // FILTER_MIN battute ("su più battute", spec): sui mix di prova con brani veri i movimenti più corti erano quasi
          // tutti del brano (spazzate di produzione, cambi di sezione)
          if (bars < FILTER_MIN || start < g.a || start + bars * 4 * g.beat > g.b) continue;
          const conf = 0.5 + 0.25 * clamp01((vmax - 2) / 2) + 0.2 * clamp01((fit - 0.6) / 0.3) * clamp01((bars - 1) / 2);
          const dir = (type === 'hp') === closing ? 'up' : 'down';
          out.push(event(ctx, start, 'filter', conf, { type, dir, bars: round(bars, 1) }));
        }
      }
    }
  }
  return out.sort((x, y) => x.t - y.t);
}

// ---------- flanger ----------

// Flanger/phaser: le righe "a pettine" che si spostano fanno salire e scendere, con un giro regolare, le bande che
// nel brano restano stabili (note tenute). Si guarda il livello per mezzo battito di quelle bande: oscillazioni ampie
// per almeno 2 battute, almeno due bande che vanno su e giù più volte, con un periodo che si ripete. Nei passaggi
// no: due brani che suonano le stesse note fanno salire e scendere le bande allo stesso modo (interferenza).
export function detectFlanger(F, ctx) {
  const out = [], overlaps = ctx.joins.filter((j) => j.overlap > 0);
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const sv = specView(F, g.a, g.b), ts = beatTimes(ctx, g.a, g.b, g.beat, 2);
    if (ts.length < 40) continue;
    const hb = [], free = [];
    for (let i = 0; i + 1 < ts.length; i++) {
      hb.push(sv.level(ts[i], ts[i + 1]));
      free.push(!overlaps.some((j) => ts[i] > j.from - 2 * g.beat && ts[i] < j.to + 2 * g.beat));
    }
    const med = [], mad = [];
    for (let k = 0; k < sv.B; k++) {
      const v = hb.filter((_, i) => free[i]).map((r) => r[k]);
      med.push(median(v)); mad.push(median(v.map((x) => Math.abs(x - med[k]))));
    }
    const top = Math.max(...med), stable = med.map((m, k) => k).filter((k) => med[k] > top - 45 && mad[k] <= 2.5);
    if (stable.length < 2) continue;
    const swing = hb.map((r, i) => (free[i] ? stable.reduce((t, k) => t + Math.abs(r[k] - med[k]) / Math.max(1, mad[k]), 0) / stable.length : 0));
    const sm = swing.map((_, i) => { let t = 0, c = 0; for (let j = Math.max(0, i - 4); j < Math.min(swing.length, i + 4); j++) { t += swing[j]; c++; } return t / c; });
    for (const [s, e] of runs(sm.length, (i) => sm[i] > 2, 8)) {
      if (e - s + 1 < 16) continue;
      // per banda: livello tolta la retta (un filtro che si chiude piano non oscilla); oscilla se passa almeno 4 volte
      // da +2 dB a -2 dB o viceversa (un salto, come i bassi che si fermano, lo fa una volta sola)
      const len = e - s + 1, hs = (ts[e] - ts[s]) / (e - s);
      const series = stable.map((k) => {
        const v = hb.slice(s, e + 1).map((r) => r[k]), L = linFit(v.map((y, i) => [i, y]));
        return v.map((y, i) => y - L.my - L.beta * (i - L.mx));
      }).filter((v) => {
        let side = 0, flips = 0;
        for (const y of v) { const sd = y > 2 ? 1 : y < -2 ? -1 : 0; if (sd && side && sd !== side) flips++; if (sd) side = sd; }
        return flips >= 4;
      });
      if (series.length < 2) continue;
      // un giro che si ripete: autocorrelazione media fra 2 e 16 s, con un minimo negativo a metà periodo
      const ac = (lag) => series.reduce((t, v) => {
        let xy = 0, xx = 0;
        for (let i = 0; i < len; i++) { xx += v[i] * v[i]; if (i >= lag) xy += v[i] * v[i - lag]; }
        return t + (xx > 0 ? (xy / xx) * len / (len - lag) : 0);
      }, 0) / series.length;
      let best = { lag: 0, ac: 0 };
      for (let lag = Math.max(2, Math.round(2 / hs)); lag <= Math.min(Math.floor(len / 2), Math.round(16 / hs)); lag++) {
        const v = ac(lag);
        if (v > best.ac && ac(Math.round(lag / 2)) < -0.1) best = { lag, ac: v };
      }
      if (!best.lag) continue;
      let i0 = s;
      for (let i = Math.max(0, s - 4); i <= s + 4; i++) if (swing[i] > 2) { i0 = i; break; }
      const conf = 0.3 + 0.55 * clamp01((best.ac - 0.2) / 0.4);
      out.push(event(ctx, ts[i0], 'flanger', conf, { rateHz: round(1 / (best.lag * hs), 3) }));
    }
  }
  return out;
}

// ---------- frenata e disco mosso a mano (altezza del suono) ----------

// Spostamento dello spettro (in bande) di ogni riga rispetto a quello medio del brano, e quanto è chiaro.
function pitchTrack(F, g, h, shifts) {
  const sv = specView(F, g.a, g.b), ref = sv.row(0, sv.n), tabs = shiftTables(ref, shifts), out = [];
  const row = new Float64Array(sv.B);
  for (let i = 0; i < sv.n; i++) {
    sv.row(i - h, i + h + 1, row);
    const c = tabs.map((tb) => corr(row, tb));
    out.push(c);
  }
  return { sv, c: out };
}

// baricentro dello spettro fra t0 e t1 (media in potenza), in ottave sopra la prima banda
function centroid(F, sv, t0, t1) {
  const x = sv.level(t0, t1), hz = F.bandHz;
  let s = 0, w = 0;
  for (let k = 0; k < x.length; k++) { const p = 10 ** (x[k] / 10); s += p * Math.log2(Math.sqrt(hz[k] * hz[k + 1]) / hz[0]); w += p; }
  return w > 0 ? s / w : 0;
}

const BRAKE_MIN = 1;   // secondi
// Frenata: tempo e altezza scendono insieme fino a fermarsi. Lo spettro scivola verso il basso con continuità
// (fino a più di un'ottava) e la velocità che se ne ricava (2^(-ottave)) cala in linea fino a zero.
export function detectBrake(F, ctx) {
  const out = [], bpo = bandsPerOct(F), shifts = [];
  for (let s = -1; s <= 10; s += 0.5) shifts.push(s);
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const { sv, c } = pitchTrack(F, g, 2, shifts);
    const best = c.map((cs) => { let k = 0; for (let j = 1; j < cs.length; j++) if (cs[j] > cs[k]) k = j; return { s: shifts[k], c: cs[k] }; });
    const base = median(best.filter((b) => b.c >= 0.75).map((b) => b.s));
    const deep = (i) => best[i].c >= 0.75 && best[i].s - base >= 3;
    for (const [s, e] of runs(best.length, deep, Math.round(0.5 * sv.rate))) {
      let r0 = s;   // ultimo istante ancora a velocità normale prima della discesa
      while (r0 > 0 && s - r0 < 8 * sv.rate && !(best[r0].c >= 0.75 && best[r0].s - base <= 0.5)) r0--;
      const pts = [];
      for (let i = r0; i <= e; i++) if (best[i].c >= 0.7) pts.push([sv.time(i), 2 ** (-(best[i].s - base) / bpo)]);
      if (pts.length < 6) continue;
      const { beta, mx, my, r2 } = linFit(pts);
      if (!(beta < 0) || r2 < 0.7) continue;
      const tStart = mx + (1 - my) / beta, tStop = mx - my / beta;
      // da BRAKE_MIN secondi: sui mix di prova con brani veri le discese più corte erano del brano (stacchi, "tape stop")
      if (tStop - tStart < BRAKE_MIN || tStop - tStart > 8) continue;
      // tempo e altezza scendono insieme: tutto il suono va verso il basso, quindi il baricentro dello spettro nella
      // seconda metà della frenata sta almeno mezza ottava sotto quello dei 2 battiti prima (in una frenata vera scende
      // di circa un'ottava). Un passa-alto che sale lo alza, anche se la forma dello spettro somiglia per caso a
      // quella spostata in giù.
      if (centroid(F, sv, tStart - 2 * g.beat, tStart) - centroid(F, sv, (tStart + tStop) / 2, tStop) < 0.5) continue;
      const conf = 0.55 + 0.4 * clamp01((r2 - 0.7) / 0.2);
      out.push(event(ctx, tStart, 'brake', conf, { beats: round((tStop - tStart) / g.beat, 1) }));
    }
  }
  return out;
}

// Disco mosso a mano: il suono va avanti e indietro, quindi in pochi istanti è molto più acuto del normale (lo
// spettro somiglia a quello del brano spostato in su di almeno 1,5 bande) e subito dopo no. Nella musica normale lo
// spettro non è mai il proprio spostato in su; se lo è sempre (un'altra sezione) non è uno scratch.
export function detectScratch(F, ctx) {
  const out = [], shifts = [0];
  for (let s = -1.5; s >= -6; s -= 0.5) shifts.push(s);
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const { sv, c } = pitchTrack(F, g, 0, shifts);
    const up = c.map((cs) => { const u = Math.max(...cs.slice(1)); return u >= 0.6 && u > cs[0] + 0.15; });
    const ts = beatTimes(ctx, g.a, g.b, g.beat), stat = [];
    for (let k = 0; k + 1 < ts.length; k++) {
      const i0 = Math.max(0, sv.at(ts[k])), i1 = Math.min(sv.n, sv.at(ts[k + 1]));
      let u = 0, first = -1;
      for (let i = i0; i < i1; i++) if (up[i]) { u++; if (first < 0) first = i; }
      stat.push({ u, frac: u / Math.max(1, i1 - i0), first });
    }
    for (const [s, e] of runs(stat.length, (k) => stat[k].u >= 3 && stat[k].frac <= 0.85, 1)) {
      const beats = e - s + 1, frac = stat.slice(s, e + 1).reduce((a, x) => a + x.frac, 0) / beats;
      if (beats > 16) continue;   // un disco mosso a mano per più di 4 battute non è uno scratch: è il suono del brano
      const conf = 0.3 + 0.55 * clamp01(frac / 0.4) * clamp01((beats - 1) / 3);
      out.push(event(ctx, sv.time(stat[s].first), 'scratch', conf, { beats }));
    }
  }
  return out;
}

// ---------- cambio di tempo del DJ ----------

// Rampa di tempo all'interno di un brano: i battiti di ogni brano (trackBeats) e il tempo a ogni battito
// (beatTempo, mix-segments.js). Una rampa è un tratto continuo (passi sotto lo 0,3 %) da un tempo stabile (almeno 2
// battute) a un altro diverso di almeno lo 0,8 %, che sale per almeno 20 battiti: un salto di colpo, che la media su
// 16 battiti farebbe sembrare una rampa corta, no. Una rampa che la segmentazione aveva spezzato in due "brani" ora è
// un brano solo (sameTrackRamp).
export function detectTempoChange(F, ctx) {
  const beats = [];
  for (const g of regions(F, ctx)) {
    if (!g.beat) continue;
    const t0 = inGrid(ctx.grid, g.a) ? timeAt(ctx.grid, Math.ceil(beatAt(ctx.grid, g.a))) : g.a;
    trackBeats(F, t0, g.b, g.beat).beats.forEach((x, q) => {
      const p = beats[beats.length - 1];
      if (p && x.t - p.t < 0.5 * g.beat) return;   // lo stesso colpo dai due lati di una giunzione
      // a ogni brano si riparte da capo (brk): la parabola dei battiti non passa da un brano all'altro
      beats.push({ ...x, beat: g.beat, k: p ? p.k + Math.max(1, Math.round((x.t - p.t) / g.beat)) : 0, brk: q === 0 });
    });
  }
  const pts = beatTempo(beats).map((p, i) => ({ ...p, beat: beats[i].beat }));
  const out = [], linked = (i) => i > 0 && !pts[i].brk && pts[i].bpm && pts[i - 1].bpm && Math.abs(pts[i].bpm / pts[i - 1].bpm - 1) <= 0.003;
  for (const [s, e] of runs(pts.length, (i) => linked(i) || (i + 1 < pts.length && linked(i + 1)))) {
    for (let i = s; i <= e;) {
      let j = i;
      while (j < e && linked(j + 1)) j++;
      const run = pts.slice(i, j + 1);
      i = j + 1;
      if (run.length < 32) continue;
      const lo = median(run.slice(0, 16).map((p) => p.bpm)), hi = median(run.slice(-16).map((p) => p.bpm));
      if (Math.abs(hi / lo - 1) < 0.008) continue;
      const fr = fitRamp(run.map((p) => (p.bpm - lo) / (hi - lo)));
      if (fr.i < 8 || run.length - 1 - fr.j < 8 || fr.j - fr.i < 20) continue;
      const from = median(run.slice(0, fr.i + 1).map((p) => p.bpm)), to = median(run.slice(fr.j).map((p) => p.bpm));
      // inizio e fine dalla retta che segue la rampa, fra i due tempi stabili
      const { beta, mx, my } = linFit(run.slice(fr.i, fr.j + 1).map((p) => [p.t, p.bpm]));
      const t0 = beta ? mx + (from - my) / beta : run[fr.i].t, t1 = beta ? mx + (to - my) / beta : run[fr.j].t;
      const flat = run.slice(0, fr.i + 1).map((p) => p.bpm / from - 1).concat(run.slice(fr.j).map((p) => p.bpm / to - 1));
      const noise = median(flat.map(Math.abs));
      const conf = 0.5 + 0.45 * clamp01((Math.abs(to / from - 1) - 0.006) / 0.01) * clamp01(1 - noise / 0.003);
      out.push(event(ctx, t0, 'tempo', conf, { from: round(from, 2), to: round(to, 2), bars: round((t1 - t0) / (4 * run[0].beat), 1) }));
    }
  }
  return out;
}

// ---------- la lettura completa ----------

export const MAX_MIX_SEC = 7200;   // durata massima di un mix (2 ore: misurato in test/mix-long.js); sopra, l'analisi lo rifiuta
export const MIX_VERSION = 3;   // versione del formato della lettura: se cambia, la lettura in cache si rifà

// livello di una sicurezza: 'sure' (sicuro), 'maybe' (probabile), 'hidden' (nascosto: si vede solo con "mostra")
export const level = (conf) => (conf >= SURE ? 'sure' : conf >= MAYBE ? 'maybe' : 'hidden');

// Tetto a "probabile" (scelta dell'utente): riverbero, flanger, scratch e loop lunghi non sono mai sicuri finché il
// banco di prova non toglie il tetto al loro tipo (UNCAPPED). Lo scambio dei bassi senza gli inviluppi STEMS resta
// sempre al massimo probabile (spec, Vincoli), anche se 'bassSwap' è in UNCAPPED; con gli inviluppi readMix lo tiene
// comunque non più sicuro del suo passaggio. Restituisce la sicurezza dopo il tetto.
// Dal banco di prova (test/mix-bench.js, mix fatti con brani veri di GiantSteps, Task 6) hanno il tetto anche passaggi,
// tagli, eco, filtro e frenata: senza tetto le loro mosse "sicure" sbagliate sono molte più del 5 % ammesso (mix di
// taratura / di controllo: passaggi 76 % / 84 %, eco 43 % / 0 su 2, filtro 17 % / 33 %; frenata: nessuna delle 9 frenate
// vere trovata, e l'unica sicura era sbagliata). Lo scratch resta nascosto (sotto MAYBE, si vede con "mostra"): sui
// brani veri ne inventava 6 ogni 10 minuti, giuste 1 su 70.
const CAPPED = new Set(['reverb', 'flanger', 'scratch', 'transition', 'cut', 'echo', 'filter', 'brake']);
const HIDDEN = new Set(['scratch']);
export function capConf(ev, { stems = false } = {}) {
  const top = round(SURE - 0.01, 3);
  if (ev.kind === 'bassSwap' && !stems) return Math.min(ev.conf, top);
  if (HIDDEN.has(ev.kind) && !UNCAPPED.has(ev.kind)) return Math.min(ev.conf, round(MAYBE - 0.01, 3));
  const capped = CAPPED.has(ev.kind) || (ev.kind === 'loop' && ev.params.long === true);
  return capped && !UNCAPPED.has(ev.kind) ? Math.min(ev.conf, top) : ev.conf;
}

// Effetti già nel brano (spec, Rilevatori): un effetto conta come mossa del DJ solo se cade in un passaggio, in
// coincidenza con un taglio o una volta sola nel brano. Lo stesso effetto (stesso tipo e stessi parametri principali)
// due o più volte nello stesso brano torna a ogni ritornello: è del brano, e fuori dalle giunzioni si toglie. "Stesso
// brano" vuol dire lo stesso brano della segmentazione oppure entro SONG_FX_SEC secondi: sui mix di prova con brani
// veri la segmentazione spezza spesso un brano in due proprio vicino a un effetto, e i ritornelli finivano in "brani"
// diversi. Contano solo gli effetti lontani dalle giunzioni (un eco nel passaggio non fa del brano un eco a metà).
// Passaggi, tagli, scambio dei bassi e cambi di tempo non sono effetti.
const NOT_FX = new Set(['transition', 'cut', 'bassSwap', 'tempo']);
const SONG_FX_SEC = 64;
export function songEffects(events, tracks, joins) {
  const key = (e) => e.kind + '|' + (e.kind === 'filter' ? e.params.type + e.params.dir : e.params.period != null ? e.params.period : '');
  // vicino a una giunzione: nella sovrapposizione, da 4 battute prima (un eco o una frenata chiudono il brano poco
  // prima del taglio) a 1 battuta dopo
  const near = (e) => joins.some((j, i) => {
    const bar = 240 / (tracks[i].bpm || tracks[i + 1].bpm || 120);
    return e.t >= j.from - 4 * bar && e.t <= j.to + bar;
  });
  const fx = events.filter((e) => !NOT_FX.has(e.kind) && !near(e));
  const repeated = new Set(fx.filter((e) => fx.some((o) => o !== e && key(o) === key(e)
    && (o.tracks.join() === e.tracks.join() || Math.abs(o.t - e.t) <= SONG_FX_SEC))));
  return events.filter((e) => !repeated.has(e));
}

// La lettura del mix (spec, sezione 4) dalle caratteristiche F, con gli inviluppi STEMS F.stems facoltativi: brani e
// giunzioni, griglia del mix, tutti i rilevatori, poi via gli effetti già nei brani e il tetto ai tipi incerti. Gli
// eventi sotto MAYBE restano nella lettura (si vedono con "mostra"); sono ordinati per t. La griglia porta anche i
// buchi (gaps) dove non vale, per inGrid.
export const DETECTORS = [detectTransitions, detectBassSwap, detectLoops, detectEcho, detectReverb, detectFilter, detectFlanger,
  detectBrake, detectTempoChange, detectScratch];
// opts.cuts: i cambi di brano segnati dall'utente (secondi, vedi segmentMix). La lettura li riporta (cuts, sistemati
// con cleanCuts) e ogni passaggio o taglio, che cade su uno di quei cambi, è "segnato" (marked) e mai nascosto: che lì
// cambi brano lo sa l'utente; durata e tipo del passaggio restano stimati, con la loro sicurezza.
export function readMix(F, source, { cuts = null } = {}) {
  const user = cuts ? cleanCuts(cuts, F.duration) : null;
  const { tracks, joins } = segmentMix(F, user), grid = mixGrid(tracks), ctx = { grid, tracks, joins };
  const stems = !!(F.stems && F.stems.bass);
  const isJoin = (e) => e.kind === 'transition' || e.kind === 'cut';
  const capped = songEffects(DETECTORS.flatMap((d) => d(F, ctx)), tracks, joins).map((e) => ({ ...e, conf: capConf(e, { stems }) }))
    .map((e) => (user && isJoin(e) ? { ...e, conf: Math.max(e.conf, MAYBE), marked: true } : e));
  // lo scambio dei bassi esiste solo dentro un passaggio: non è mai più sicuro del passaggio stesso (stessi brani), che
  // è al massimo probabile e può essere inventato. Anche con STEMS (il banco di prova non è mai stato fatto con gli
  // inviluppi). Senza passaggio, al massimo probabile.
  const passOf = (e) => capped.find((o) => (o.kind === 'transition' || o.kind === 'cut') && o.tracks.join() === e.tracks.join());
  const events = capped
    .map((e) => (e.kind === 'bassSwap' ? { ...e, conf: Math.min(e.conf, passOf(e) ? passOf(e).conf : round(SURE - 0.01, 3)) } : e))
    .sort((x, y) => x.t - y.t);
  return {
    version: MIX_VERSION,
    source: { file: source.file, title: source.title, duration: F.duration },
    stems,
    grid,
    tracks: tracks.map((tr) => ({ from: tr.from, to: tr.to, bpm: tr.bpm, key: tr.key })),
    events,
    ...(user ? { cuts: user } : {}),
  };
}
