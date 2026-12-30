// Mix di prova con le risposte note (non è un test): compone mix da brani veri (le anteprime di GiantSteps, solo sul PC
// dell'utente, mai nel repository) applicando mosse note, e scrive il mix più le risposte giuste.
//   node test/mix-make.js <cartella giantsteps> <cartella uscita> [--n 8] [--seed 1] [--minutes 10] [--exclude <cartella>]
// Per ogni mix: mix-<n>.wav (44100 Hz mono), mix-<n>.answers.json = [{ t, kind, params }] (le mosse del DJ) e
// mix-<n>.info.json (brani usati, effetti del brano e break messi apposta, che non sono mosse). --exclude salta i brani
// già usati dai mix di un'altra cartella (per un insieme di controllo con brani mai visti in taratura).
// Ogni brano è portato al tempo del precedente ricampionandolo (come un DJ senza key lock); la griglia di ogni brano
// viene da detectTempo (analyzeBands di analysis-core.js), e si usano solo i brani in cui coincide con il BPM di
// Beatport e non cambia (griglia fissa), così le risposte sono esatte.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const X = require('./mix-fx.js');
const { writeWav } = require('./mix-synth.js');
let automix = null;   // automix-core.js (modulo ES), caricato in main

const SR = 44100;
const GRAPH = 'aresample=11025,pan=mono|c0=0.5*c0+0.5*c1,asplit=3[a][b][c];[a]lowpass=f=200[l];[b]highpass=f=200,lowpass=f=2000[m];[c]highpass=f=2000[h];[l][m][h]amerge=inputs=3';
const TRIM = 3;          // secondi tolti a ciascun capo dell'anteprima (dissolvenze di Beatport)
const PH = 32;           // battiti di una frase (8 battute)

function rng(seed) {     // Mulberry32: stesso seme, stesso mix
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(process.env.DAWNSET_FFMPEG || 'ffmpeg', args, { encoding: 'buffer', maxBuffer: 1 << 30, windowsHide: true }, (err, buf) => {
      if (err) reject(err); else resolve(new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4).slice());
    });
  });
}

// brano decodificato a 44100 Hz mono, con la sua griglia; null se la griglia non è affidabile
async function loadTrack(core, file, refBpm) {
  const b3 = await ffmpeg(['-v', 'error', '-i', file, '-filter_complex', GRAPH, '-f', 'f32le', '-']);
  const n = b3.length / 3, low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
  for (let i = 0; i < n; i++) { low[i] = b3[3 * i]; mid[i] = b3[3 * i + 1]; high[i] = b3[3 * i + 2]; }
  const a = core.analyzeBands({ low, mid, high, sr: 11025 });
  if (!a.bpm || a.anchors || Math.abs(a.bpm - refBpm) > 0.5) return null;
  const phrase0 = phraseStart(a.peaks.low, a.peaksRate, a.bpm, a.offset, n / 11025);
  const x = await ffmpeg(['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-']);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  const g = 0.1 / Math.sqrt(s / x.length || 1);       // stesso volume (RMS 0,1) per tutti i brani
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return { x, bpm: a.bpm, offset: a.offset, phrase0 };
}

// Battito (della griglia di analyzeBands, 0 = offset) in cui comincia una frase di 8 battute. L'"uno" della battuta
// viene da trackStructure (automix-core.js), come per downbeatOf della lettura; la frase è la fase (0..7 battute) in cui
// l'energia dei bassi cambia di più fra una battuta e la precedente (i brani cambiano sezione a inizio frase).
function phraseStart(lowPeaks, rate, bpm, offset, duration) {
  const g = { bpm, offset, anchors: [] }, st = automix.trackStructure(lowPeaks, rate, g, duration);
  const d = st ? st.downbeat : 0, beat = 60 / bpm, E = [];
  for (let t = offset + d * beat; t + 4 * beat <= duration; t += 4 * beat) {
    let e = 0;
    const i0 = Math.floor(t * rate), i1 = Math.floor((t + 4 * beat) * rate);
    for (let i = i0; i < i1; i++) e += lowPeaks[i] || 0;
    E.push(e / Math.max(1, i1 - i0));
  }
  let best = 0, bs = -1;
  for (let p = 0; p < 8; p++) {
    let sc = 0;
    for (let j = p; j < E.length; j += 8) if (j > 0) sc += Math.abs(E[j] - E[j - 1]);
    if (sc > bs) { bs = sc; best = p; }
  }
  return d + 4 * best;
}

// ricampiona alla velocità v (v > 1: più veloce e più acuto)
function resample(x, v) {
  const n = Math.floor((x.length - 1) / v), y = new Float32Array(n);
  for (let j = 0; j < n; j++) { const p = j * v, i = Math.floor(p), f = p - i; y[j] = x[i] * (1 - f) + x[i + 1] * f; }
  return y;
}

// Disco mosso a mano da t per sec secondi, con colpi irregolari (come le mani vere): ogni colpo dura da 0,06 a 0,25 s
// e porta la posizione a un punto a caso fino a 0,3 s avanti; poi il brano riprende dove sarebbe arrivato.
// (X.scratch di mix-fx.js va avanti e indietro a ritmo fisso: periodico, sembra un loop.)
function scratchIrregular(x, t, sec, rand) {
  const y = Float32Array.from(x), a = Math.round(t * SR), D = Math.round(sec * SR);
  let j = 0, d0 = 0;
  while (j < D && a + j < y.length) {
    const len = Math.round((0.06 + 0.19 * rand()) * SR), d1 = 0.3 * rand();
    for (let k = 0; k < len && j < D && a + j < y.length; k++, j++) {
      const d = d0 + (d1 - d0) * (1 - Math.cos(Math.PI * k / len)) / 2, p = a + d * SR, i = Math.floor(p), f = p - i;
      y[a + j] = i + 1 < x.length ? x[i] * (1 - f) + x[i + 1] * f : 0;
    }
    d0 = d1;
  }
  return y;
}

// La catena delle mosse di un mix. Ogni brano ha un tempo locale (0 = il battito in cui entra) e un periodo P.
// Le mosse dentro un brano stanno nel suo tratto da solo, con 4 battute libere attorno.
async function makeMix(core, pool, rand, minutes) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const chance = (p) => rand() < p;
  // battito della mossa (il battito 0 di ogni brano è un inizio di frase): a inizio frase con probabilità 0,8, se no
  // all'inizio di una battuta qualsiasi
  const phrasesIn = (lo, hi) => { const ph = []; for (let k = Math.ceil(lo / PH) * PH; k <= hi; k += PH) ph.push(k); return ph; };
  const moveBeat = (lo, hi) => {
    const ph = phrasesIn(lo, hi), bars = [];
    if (ph.length && chance(0.8)) return { k: pick(ph), onPhrase: true };
    for (let k = Math.ceil(lo / 4) * 4; k <= hi; k += 4) if (k % PH) bars.push(k);
    return bars.length ? { k: pick(bars), onPhrase: false } : ph.length ? { k: pick(ph), onPhrase: true } : null;
  };
  const answers = [], info = { tracks: [], songEffects: [], negatives: [] };
  let out = new Float32Array(Math.ceil((minutes * 60 + 200) * SR)), mixBpm = null, prev = null, songFxDone = false, brkDone = false;
  const add = (t, kind, params) => answers.push({ t: +t.toFixed(3), kind, params });
  // per i mix lunghi il buffer cresce
  const ensure = (n) => { if (n > out.length) { const o = new Float32Array(Math.ceil(n * 1.3)); o.set(out); out = o; } };

  for (let ti = 0; ; ti++) {
    const last = prev && prev.mixEnd / 60 >= minutes - 2.5;   // l'ultimo brano chiude il mix
    // brano dopo: BPM entro ±5 % del tempo del mix
    const cand = pool.filter((p) => !p.used && (!mixBpm || Math.abs(p.refBpm / mixBpm - 1) <= 0.05));
    if (!cand.length) throw new Error('niente brani al tempo ' + mixBpm);
    let tr = null, c = null;
    for (let tries = 0; !tr && tries < 30; tries++) {
      c = pick(cand); c.used = true;
      tr = await loadTrack(core, c.file, c.refBpm);
    }
    if (!tr) throw new Error('nessun brano con una griglia affidabile');
    const target = mixBpm || tr.bpm, v = target / tr.bpm, P = 60 / target, BAR = 4 * P;
    let y = resample(tr.x, v);
    // tempo locale dal primo inizio di frase dopo TRIM secondi: il battito 0 del brano è l'"uno" di una frase, così le
    // mosse a inizio frase e l'entrata del brano cadono davvero sulla frase della musica
    const off = tr.offset / v;
    let k0 = Math.ceil((TRIM - off) / P);
    k0 += (((tr.phrase0 - k0) % PH) + PH) % PH;
    const t0 = off + k0 * P;
    y = y.slice(Math.round(t0 * SR), Math.round((y.length / SR - TRIM) * SR));
    const nBeats = Math.floor(y.length / SR / P);
    const at = (k) => k * P;                     // istante del battito k (cambia dopo un cambio di tempo)

    // ---- entrata (decisa dal brano prima) ----
    const ent = prev ? prev.exit : null;          // { beats: battiti di sovrapposizione (0 = taglio), swap, … }
    const inBeats = ent ? ent.beats : 0;

    // ---- uscita: lunghezza della sovrapposizione decisa ora, il punto dopo le mosse dentro il brano ----
    // l'effetto del brano va sul primo brano (dopo il primo) che ha posto: sovrapposizioni corte attorno
    const songFx = !songFxDone && ti > 0 && !last && inBeats <= 64;
    let exit = null;
    if (!last) {
      const kind = pick(['ov', 'ov', 'ov', 'cut', 'echoCut', 'reverbCut', 'brakeCut']);
      const bars = kind === 'ov' ? (songFx ? 8 : pick([8, 16, 16, 32])) : 0;
      // dissolvenze: 'eq' = il brano che entra sale in 1 battuta senza bassi, scambio dei bassi a metà, quello che esce
      // scende nelle ultime 2 battute; 'quick' = il fader sale nel primo quarto e scende nell'ultimo; 'slow' = dissolvenza
      // lineare per tutta la sovrapposizione (all'inizio il brano che entra quasi non si sente)
      const swap = kind === 'ov' && chance(0.6);
      exit = { kind, beats: bars * 4, swap, fade: swap ? 'eq' : chance(0.75) ? 'quick' : 'slow', filt: kind === 'ov' && chance(0.3) ? pick(['in', 'out']) : null };
      // la sovrapposizione deve starci: entrata + uscita + almeno 16 battute da solo
      while (exit.beats > 32 && inBeats + exit.beats + 64 + 36 > nBeats) exit.beats /= 2;
    }
    // tratto da solo [lo, hi] in battiti: dopo l'entrata, prima dell'uscita (che deve ancora stare nel brano)
    const outNeed = exit ? exit.beats + (exit.kind === 'ov' ? 0 : 16) : 0;
    const lo = inBeats + 16, hi = nBeats - outNeed - 16 - 4;
    if (hi - lo < 16) throw new Error('brano troppo corto per il mix');

    // ---- mosse dentro il brano ----
    const fx = [];
    const free = (a, b) => fx.every((m) => b + 16 <= m.a || a >= m.b + 16);
    const songAt = phrasesIn(lo, hi - 2 * PH - 8), brkAt = phrasesIn(lo, hi - 64);
    if (songFx && songAt.length) {
      // effetto del brano: lo stesso eco in uscita su 3 "ritornelli" (a inizio frase, 8 battute l'uno dall'altro), la
      // musica riprende dopo 2 battute. Non è una mossa del DJ e non va nelle risposte.
      const k = pick(songAt);
      for (const q of [0, PH, 2 * PH]) fx.push({ type: 'songEcho', a: k + q, b: k + q + 8 });
      songFxDone = true;
    } else if (!brkDone && ti > 0 && brkAt.length && chance(0.4)) {
      // break di 16 battute del brano a inizio frase (bassi e cassa tolti di colpo, passa-alto a 250 Hz): non è una mossa
      const k = pick(brkAt);
      fx.push({ type: 'break', a: k, b: k + 64 });
      brkDone = true;
    } else {
      const want = pick([1, 1, 2, 2, 3]);
      const kinds = ['loop', 'loopLong', 'roll', 'echo', 'reverb', 'filter', 'filter', 'flanger', 'scratch', 'tempo'];
      for (let w = 0; w < 20 && fx.length < want; w++) {
        const type = pick(kinds);
        if (type === 'tempo' && fx.some((m) => m.type === 'tempo')) continue;
        const extra = type === 'filter' ? { kind: [pick(['hp', 'lp']), pick(['up', 'down'])], bars: pick([2, 4, 8]) } : {};
        const dur = { loop: 8, loopLong: 24, roll: 4, echo: 8, reverb: 8, filter: 32, flanger: 32, scratch: 8, tempo: 64 }[type];
        const mb = moveBeat(lo, hi - dur);
        if (!mb || !free(mb.k, mb.k + dur)) continue;
        fx.push({ type, a: mb.k, b: mb.k + dur, onPhrase: mb.onPhrase, ...extra });
      }
      // a volte lo stesso filtro due volte nello stesso brano (una mossa vera ripetuta: songEffects la toglierebbe)
      const f0 = fx.find((m) => m.type === 'filter');
      if (f0 && chance(0.3)) {
        const mb = moveBeat(lo, hi - 32);
        if (mb && free(mb.k, mb.k + 32)) { f0.repeat = true; fx.push({ type: 'filter', a: mb.k, b: mb.k + 32, onPhrase: mb.onPhrase, repeat: true, kind: f0.kind, bars: f0.bars }); }
      }
    }
    fx.sort((p, q) => p.a - q.a);
    // il cambio di tempo per ultimo (dopo cambia la griglia): le mosse dopo di lui si tolgono
    const iT = fx.findIndex((m) => m.type === 'tempo');
    if (iT >= 0) fx.splice(iT + 1);

    const S0 = prev ? prev.entryTime : 0;        // istante del mix in cui entra questo brano (suo tempo 0)
    const mixT = (tl) => S0 + tl;
    let ramp = null;                              // { t0, t1, r } dopo un cambio di tempo
    for (const m of fx) {
      const t = at(m.a), params = { bpm: +target.toFixed(2), onPhrase: m.onPhrase };
      if (m.type === 'songEcho' || m.type === 'echo') {
        const d = m.type === 'songEcho' ? 0.5 : pick([0.5, 0.75, 1]), e = X.echoOut(y, SR, t, d * P, pick([0.5, 0.6]));
        for (let i = Math.round(t * SR); i < Math.round((t + 2 * BAR) * SR) && i < y.length; i++) y[i] = e[i];
        if (m.type === 'songEcho') info.songEffects.push({ t: +mixT(t).toFixed(3), kind: 'echo', period: d });
        else add(mixT(t), 'echo', { ...params, period: d });
      } else if (m.type === 'break') {
        const h = X.filt4(y, 'hp', 250, SR);
        for (let i = Math.round(t * SR); i < Math.round((t + 16 * BAR) * SR) && i < y.length; i++) y[i] = h[i];
        info.negatives.push({ t: +mixT(t).toFixed(3), kind: 'break', bars: 16 });
      } else if (m.type === 'loop') {
        const per = pick([0.5, 1, 2]);
        // giri tali che la musica riprende sulla griglia: (giri - 1)·periodo è un numero intero di battiti
        y = X.loopAt(y, SR, t, per * P, per === 0.5 ? 15 : Math.round(8 / per));
        add(mixT(t), 'loop', { ...params, period: per, long: false, roll: false });
      } else if (m.type === 'loopLong') {
        const per = pick([4, 8]);
        y = X.loopAt(y, SR, t, per * P, 3);
        add(mixT(t), 'loop', { ...params, period: per, long: true, roll: false });
      } else if (m.type === 'roll') {
        y = X.rollAt(y, SR, t, P);
        add(mixT(t), 'loop', { ...params, period: 0.5, long: false, roll: true });
      } else if (m.type === 'reverb') {
        const e = X.reverbTail(y, SR, t, pick([2, 3, 4]));
        for (let i = Math.round(t * SR); i < Math.round((t + 2 * BAR) * SR) && i < y.length; i++) y[i] = e[i];
        add(mixT(t), 'reverb', params);
      } else if (m.type === 'filter') {
        const { kind, bars } = m;
        y = X.filterSweep(y, SR, t, t + bars * BAR, kind[0], kind[1]);
        add(mixT(t), 'filter', { ...params, type: kind[0], dir: kind[1], bars, repeat: !!m.repeat });
      } else if (m.type === 'flanger') {
        y = X.flanger(y, SR, t, t + 8 * BAR, pick([2, 4, 8]));
        add(mixT(t), 'flanger', params);
      } else if (m.type === 'scratch') {
        const bars = pick([1, 2]);
        y = scratchIrregular(y, t, bars * BAR, rand);
        add(mixT(t), 'scratch', { ...params, beats: 4 * bars });
      } else if (m.type === 'tempo') {
        const r = 1 + (chance(0.5) ? 1 : -1) * (0.015 + 0.025 * rand()), bars = pick([8, 16]);
        y = X.tempoRamp(y, SR, t, t + bars * BAR, r);
        ramp = { t0: t, t1: t + bars * BAR, r };
        add(mixT(t), 'tempo', { ...params, from: +target.toFixed(2), to: +(target * r).toFixed(2), bars });
      }
    }
    // istante (tempo locale) del battito k con il cambio di tempo: la posizione nel brano è k·P
    const beatTime = (k) => {
      const p = k * P;
      if (!ramp || p <= ramp.t0) return p;
      const D = ramp.t1 - ramp.t0, pEnd = ramp.t0 + D * (1 + ramp.r) / 2;
      if (p >= pEnd) return ramp.t1 + (p - pEnd) / ramp.r;
      // p = t0 + u + (r - 1)·u²/(2D), u = τ - t0
      const a = (ramp.r - 1) / (2 * D), q = p - ramp.t0;
      return ramp.t0 + (Math.abs(a) < 1e-12 ? q : (-1 + Math.sqrt(1 + 4 * a * q)) / (2 * a));
    };
    const nowBpm = ramp ? target * ramp.r : target, Pn = 60 / nowBpm, BARn = 4 * Pn;
    const lenT = y.length / SR;
    // battiti disponibili dopo le mosse (i loop accorciano la coda)
    const kEnd = Math.floor((ramp ? ramp.t0 + (ramp.t1 - ramp.t0) * (1 + ramp.r) / 2 + (lenT - ramp.t1) * ramp.r : lenT) / P) - 1;
    const kLastFx = fx.length ? Math.max(...fx.map((m) => m.b)) : lo;

    // ---- uscita: punto e mossa ----
    let mixEnd, exitInfo = null;
    if (exit) {
      const kMin = Math.max(kLastFx + 16, lo), kMax = kEnd - outNeed;
      const mb = moveBeat(kMin, kMax);
      if (!mb) throw new Error('nessun punto di uscita');
      const kx = mb.k, tx = beatTime(kx), mx = mixT(tx);
      const params = { bpm: +nowBpm.toFixed(2), onPhrase: mb.onPhrase };
      if (exit.kind === 'ov') {
        const Lsec = exit.beats * Pn;
        exitInfo = { ...exit, tx, Lsec, bar: BARn, entryTime: mx, swapAt: mx + Lsec / 2, dip: pick([1, 2, 4]) * Pn };
        add(mx, 'transition', { ...params, bars: exit.beats / 4, swap: exit.swap, fade: exit.fade, filtered: exit.filt });
        if (exit.swap) add(exitInfo.swapAt, 'bassSwap', { bpm: params.bpm, dipBeats: exitInfo.dip / Pn });
        if (exit.filt === 'out') {   // il brano che esce se ne va con un passa-alto che sale nella seconda metà
          y = X.filterSweep(y, SR, tx + Lsec / 2, tx + Lsec, 'hp', 'up');
          add(mx + Lsec / 2, 'filter', { bpm: params.bpm, type: 'hp', dir: 'up', bars: exit.beats / 8, join: true });
        }
        y = y.slice(0, Math.round((tx + Lsec) * SR));
        mixEnd = mx + Lsec;
      } else {
        let enter = tx;
        if (exit.kind === 'echoCut') {
          const d = pick([0.5, 0.75, 1]);
          y = X.echoOut(y, SR, tx, d * Pn, pick([0.5, 0.6]));
          add(mx, 'echo', { ...params, period: d, join: true });
          enter = beatTime(kx + 8);
        } else if (exit.kind === 'reverbCut') {
          y = X.reverbTail(y, SR, tx, pick([2, 3, 4]));
          add(mx, 'reverb', { ...params, join: true });
          enter = beatTime(kx + 8);
        } else if (exit.kind === 'brakeCut') {
          const sec = pick([1, 1.5, 2, 2.5, 3]);
          y = X.brake(y, SR, tx, sec);
          add(mx, 'brake', { ...params, sec, join: true });
          let k = kx; while (beatTime(k) < tx + sec) k++;
          enter = beatTime(k);
        }
        y = y.slice(0, Math.round(enter * SR));
        add(mixT(enter), 'cut', { ...params, bars: 0 });
        exitInfo = { ...exit, tx: enter, Lsec: 0, entryTime: mixT(enter) };
        mixEnd = mixT(enter);
      }
    } else mixEnd = S0 + y.length / SR;

    // ---- suono del brano nel mix, con le dissolvenze ----
    const a = Math.round(S0 * SR);
    ensure(a + y.length);
    const swapIn = ent && ent.swap, swapOut = exitInfo && exitInfo.swap;
    if (ent && ent.filt === 'in') {   // entra con un passa-alto che scende (si aprono i bassi) nella prima metà
      y = X.filterSweep(y, SR, 0, ent.Lsec / 2, 'hp', 'down');
      add(S0, 'filter', { bpm: +target.toFixed(2), type: 'hp', dir: 'down', bars: ent.beats / 8, join: true });
    }
    const lo200 = swapIn || swapOut ? X.filt4(y, 'lp', 200, SR) : null, hi200 = lo200 ? X.filt4(y, 'hp', 200, SR) : null;
    for (let j = 0; j < y.length; j++) {
      const t = j / SR;
      let gHi = 1, gLo = 1;
      if (ent && ent.Lsec > 0 && t < ent.Lsec) {
        if (ent.fade === 'eq') { gHi = Math.min(1, t / ent.bar); gLo = S0 + t >= ent.swapAt + ent.dip ? 1 : 0; }
        else gHi = gLo = Math.min(1, t / (ent.fade === 'quick' ? ent.Lsec / 4 : ent.Lsec));
      }
      if (exitInfo && exitInfo.Lsec > 0 && t >= exitInfo.tx) {
        const u = t - exitInfo.tx, L = exitInfo.Lsec, down = (len) => Math.max(0, Math.min(1, (L - u) / len));
        if (exitInfo.fade === 'eq') { gHi *= down(2 * exitInfo.bar); gLo *= S0 + t < exitInfo.swapAt ? 1 : 0; }
        else { const g = down(exitInfo.fade === 'quick' ? L / 4 : L); gHi *= g; gLo *= g; }
      }
      out[a + j] += lo200 ? gHi * hi200[j] + gLo * lo200[j] : gHi * y[j];
    }
    info.tracks.push({ id: c.id, file: path.basename(c.file), bpm: tr.bpm, played: +target.toFixed(2), from: +S0.toFixed(3), to: +mixEnd.toFixed(3) });
    prev = { exit: exitInfo, entryTime: exitInfo ? exitInfo.entryTime : null, mixEnd };
    mixBpm = nowBpm;
    if (!exit) break;
  }
  const n = Math.round(prev.mixEnd * SR);
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const x = out.subarray(0, n);
  if (peak > 0.95) for (let i = 0; i < n; i++) x[i] *= 0.95 / peak;
  answers.sort((p, q) => p.t - q.t);
  return { x, answers, info };
}

async function main() {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
  const exclude = [];   // --exclude si può ripetere
  for (let i; (i = args.indexOf('--exclude')) >= 0;) exclude.push(args.splice(i, 2)[1]);
  const n = +opt('--n', 8), seed = +opt('--seed', 1), minutes = +opt('--minutes', 10);
  const [dir, outDir] = args;
  if (!dir || !outDir) { console.error('uso: node test/mix-make.js <cartella giantsteps> <cartella uscita> [--n 8] [--seed 1] [--minutes 10] [--exclude <cartella>]…'); process.exit(2); }
  const core = await import('../renderer/js/analysis-core.js');
  automix = await import('../renderer/js/automix-core.js');
  fs.mkdirSync(outDir, { recursive: true });
  const skip = new Set();
  for (const ex of exclude) for (const f of fs.readdirSync(ex).filter((f) => f.endsWith('.info.json'))) for (const t of JSON.parse(fs.readFileSync(path.join(ex, f), 'utf8')).tracks) skip.add(t.id);
  const pool = [];
  for (const af of fs.readdirSync(path.join(dir, 'audio')).filter((f) => f.endsWith('.mp3')).sort()) {
    const id = af.split(/[ .]/)[0], mf = path.join(dir, 'meta', af.replace(/\.mp3$/, '.json'));
    if (skip.has(id) || !fs.existsSync(mf)) continue;
    // alcuni JSON di Beatport non sono validi: basta il campo bpm
    const m = /"bpm":\s*([\d.]+)/.exec(fs.readFileSync(mf, 'utf8'));
    if (m && +m[1] >= 115 && +m[1] <= 135) pool.push({ id, file: path.join(dir, 'audio', af), refBpm: +m[1] });
  }
  const rand = rng(seed * 7919 + 13);
  for (let i = 1; i <= n; i++) {
    // ogni mix: almeno 3 tipi di mossa e almeno un effetto del brano (se no se ne fa un altro)
    const t0 = Date.now();
    let r = null;
    for (let tries = 0; tries < 10 && !r; tries++) {
      try {
        r = await makeMix(core, pool, rand, minutes);
        if (new Set(r.answers.map((a) => a.kind)).size < 3 || !r.info.songEffects.length) r = null;
      } catch (e) { console.error('mix-' + i + ': ' + e.message + ', riprovo'); r = null; }
    }
    if (!r) throw new Error('mix-' + i + ': non riesco a comporlo');
    const { x, answers, info } = r;
    const base = path.join(outDir, 'mix-' + i);
    writeWav(base + '.wav', x, SR);
    fs.writeFileSync(base + '.answers.json', JSON.stringify(answers, null, 1));
    fs.writeFileSync(base + '.info.json', JSON.stringify({ seed, duration: x.length / SR, ...info }, null, 1));
    const kinds = new Set(answers.map((a) => a.kind));
    console.log(`mix-${i}: ${(x.length / SR / 60).toFixed(1)} min, ${info.tracks.length} brani, ${answers.length} mosse (${[...kinds].join(', ')}), ` +
      `effetti del brano ${info.songEffects.length}, break ${info.negatives.length} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
