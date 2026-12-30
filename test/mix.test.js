// Test dell'apprendimento dai mix: caratteristiche del suono (renderer/js/mix-features.js) su segnali sintetici.
const assert = require('assert');
const S = require('./mix-synth.js');

const maxAbsDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
const sumRows = (m, w) => { const s = new Float64Array(w); for (let i = 0; i < m.length; i++) s[i % w] += m[i]; return s; };
const topK = (v, k) => Array.from(v, (x, i) => [x, i]).sort((a, b) => b[0] - a[0]).slice(0, k).map((p) => p[1]);

(async () => {
  const F = await import('../renderer/js/mix-features.js');
  const A = await import('../renderer/js/analysis-core.js');

  // ---- caratteristiche ----
  {
    const x = S.synthTrack({ bpm: 124, sec: 40, tonic: 9, minor: true, seed: 3 });
    const x4 = S.bands4(x);
    const fs = new F.FeatureStream(); S.feed(fs, x4, [1001 * 4, 4, 65536 * 4, 7 * 4]);   // pezzi irregolari
    const f = fs.finish();
    // stessi picchi e stessi attacchi dell'analisi a file intero
    const [lo, mi, hi] = [0, 1, 2].map((c) => x4.filter((_, i) => i % 4 === c));
    const ref = A.computePeaks(lo, mi, hi, 11025);
    assert.ok(maxAbsDiff(f.peaks.low, ref.low) < 1e-6 && f.peaks.low.length === ref.low.length);
    assert.ok(maxAbsDiff(f.peaks.high, ref.high) < 1e-6 && maxAbsDiff(f.peaks.mid, ref.mid) < 1e-6);
    const refOn = A.onsetEnvelope(lo, mi, 50);
    assert.ok(f.onset.length === refOn.length && maxAbsDiff(f.onset, refOn) < 1e-6);
    assert.ok(Math.abs(f.duration - 40) < 0.01);
    assert.strictEqual(f.spec.length, f.rms.length * 24);
    // invarianza rispetto ai pezzi: stesso segnale spinto con altri pezzi dà le stesse caratteristiche
    const n = x4.length / 4, rows = Math.floor((n - 512) / 276) + 1;
    assert.strictEqual(f.rms.length, rows);
    for (const sizes of [[4], [333 * 4], [100 * 4, 7 * 4]]) {
      const h = new F.FeatureStream(); S.feed(h, x4, sizes); const fh = h.finish();
      assert.strictEqual(fh.rms.length, rows);
      for (const k of ['spec', 'rms', 'chroma', 'onset']) {
        assert.ok(fh[k].length === f[k].length && maxAbsDiff(fh[k], f[k]) < 1e-6, 'pezzi ' + sizes + ': ' + k);
      }
      for (const k of ['low', 'mid', 'high']) assert.ok(maxAbsDiff(fh.peaks[k], f.peaks[k]) < 1e-6);
    }
    assert.strictEqual(f.bandHz.length, 25);
    // spettro: un seno a 1100 Hz ha il massimo nella banda che contiene 1100 Hz
    // (non 1000 Hz: è esattamente un confine di banda, 40·125^(16/24), e il picco cadrebbe a cavallo)
    const sin = Float32Array.from({ length: 11025 * 3 }, (_, i) => Math.sin(2 * Math.PI * 1100 * i / 11025));
    const g = new F.FeatureStream(); S.feed(g, S.bands4(sin), [4096]); const gs = g.finish();
    const row = gs.spec.subarray(24 * 40, 24 * 41), band = row.indexOf(Math.max(...row));
    assert.ok(gs.bandHz[band] <= 1100 && gs.bandHz[band + 1] > 1100);
    // croma: accordo La minore (La, Do, Mi) → le tre classi più forti sono 9, 0, 4
    assert.strictEqual(f.chroma.length, 10 * 12);
    for (let r = 0; r < 10; r++) assert.ok(Math.abs(f.chroma.subarray(r * 12, r * 12 + 12).reduce((a, b) => a + b, 0) - 1) < 1e-5);
    const top3 = topK(sumRows(f.chroma, 12), 3).sort((a, b) => a - b); assert.deepStrictEqual(top3, [0, 4, 9]);

    // inviluppo fine (per i loop e le code): RMS delle tre bande con una finestra triangolare di 1023 campioni,
    // un valore ogni 64 campioni; il valore f è centrato sul campione 64·f. Uguale a pezzi diversi.
    assert.strictEqual(f.fineRate, 11025 / 64);
    for (const k of ['low', 'mid', 'high']) assert.strictEqual(f.fine[k].length, Math.floor((n - 512) / 64) + 1);
    for (const sizes of [[4], [333 * 4]]) {
      const h = new F.FeatureStream(); S.feed(h, x4, sizes); const fh = h.finish();
      for (const k of ['low', 'mid', 'high']) assert.ok(maxAbsDiff(fh.fine[k], f.fine[k]) < 1e-6, 'fine ' + k);
    }
    // un seno di ampiezza 0,8 nel canale basso → RMS 0,8/√2; un colpo isolato → massimo nel valore che lo centra
    const tone = new Float32Array(4 * 11025);
    for (let i = 0; i < 11025; i++) tone[4 * i] = 0.8 * Math.sin(2 * Math.PI * 100 * i / 11025);
    for (let i = 7000; i < 7064; i++) tone[4 * i + 1] = 1;
    const ft = new F.FeatureStream(); ft.push(tone); const fto = ft.finish();
    assert.ok(Math.abs(fto.fine.low[80] - 0.8 / Math.SQRT2) < 0.005, 'RMS del seno: ' + fto.fine.low[80]);
    const midPeak = fto.fine.mid.indexOf(Math.max(...fto.fine.mid));
    assert.strictEqual(midPeak, Math.round(7032 / 64));
  }

  // il generatore: battute tutte diverse, oppure identiche ogni repeatBars
  {
    const bar = 2 * 11025, diff = (x, a, b) => maxAbsDiff(x.subarray(a * bar, (a + 1) * bar), x.subarray(b * bar, (b + 1) * bar));
    const free = S.synthTrack({ bpm: 120, sec: 20, seed: 2 }), rep = S.synthTrack({ bpm: 120, sec: 20, seed: 2, repeatBars: 2 });
    assert.ok(diff(free, 0, 2) > 0.05 && diff(free, 1, 3) > 0.05);
    assert.ok(diff(rep, 0, 2) === 0 && diff(rep, 1, 3) === 0 && diff(rep, 0, 1) > 0.05);
  }

  // ---- brani, confini e griglia del mix ----
  {
    const G = await import('../renderer/js/grid.js');
    const M = await import('../renderer/js/mix-segments.js');
    const features = (x) => { const fs = new F.FeatureStream(); S.feed(fs, S.bands4(x), [65536 * 4]); return fs.finish(); };
    const spec = [{ bpm: 124, tonic: 9 }, { bpm: 128, tonic: 2 }, { bpm: 128, tonic: 4 }];   // La, Re, Mi minore
    const parts = spec.map((p, i) => ({ bpm: p.bpm, x: S.synthTrack({ bpm: p.bpm, sec: 75, tonic: p.tonic, minor: true, seed: 11 + i }) }));
    const mix = S.mixTracks(parts, [16, 0]);                 // sovrapposizione di 16 battute, poi un taglio
    const { tracks, joins } = M.segmentMix(features(mix.x));
    assert.strictEqual(tracks.length, 3);
    assert.strictEqual(joins.length, 2);
    tracks.forEach((tr, i) => {
      assert.ok(Math.abs(tr.bpm - spec[i].bpm) < 0.3, 'bpm brano ' + i + ': ' + tr.bpm);
      assert.deepStrictEqual([tr.key.tonic, tr.key.mode], [spec[i].tonic, 'minor'], 'tonalità brano ' + i);
    });
    const barOf = (i) => 240 / spec[i].bpm;                 // battuta del brano che esce, in secondi
    joins.forEach((j, i) => assert.ok(Math.abs(j.t - mix.truth[i].t) < 2 * barOf(i), 'giunzione ' + i + ': ' + j.t + ' invece di ' + mix.truth[i].t));
    const ovBars = joins.map((j, i) => j.overlap / barOf(i));
    assert.ok(ovBars[0] >= 12 && ovBars[0] <= 20, 'sovrapposizione di ' + ovBars[0] + ' battute');
    assert.ok(ovBars[1] < 1, 'taglio con sovrapposizione di ' + ovBars[1] + ' battute');

    // griglia unica: ogni cassa del brano che "ha" la griglia (fra una giunzione e l'altra) cade su un battito.
    // Vicino alla giunzione (entro 1,5 battiti) c'è il colpo condiviso: l'ultimo di A e il più vicino di B sono lo
    // stesso battito, messo a metà fra i due; qui i brani non sono a tempo, quindi lì basta stare entro 0,3.
    const grid = M.mixGrid(tracks);
    const kicks = (i) => Array.from({ length: Math.round(75 * spec[i].bpm / 60) }, (_, k) => mix.starts[i] + k * 60 / spec[i].bpm);
    const off = (b) => Math.abs(b - Math.round(b));
    tracks.forEach((_, i) => {
      const a = i > 0 ? joins[i - 1].t : 0, b = i < joins.length ? joins[i].t : Infinity, len = 60 / spec[i].bpm;
      for (const t of kicks(i)) {
        if (t < a || t > b) continue;
        const tol = joins.some((j) => Math.abs(t - j.t) < 1.5 * len) ? 0.3 : 0.05;
        assert.ok(off(G.beatAt(grid, t)) < tol, 'cassa a ' + t.toFixed(3) + ' s: battito ' + G.beatAt(grid, t));
      }
    });
    // a cavallo di una giunzione: l'ultima cassa di prima e la cassa dopo (due casse a meno di mezzo battito
    // l'una dall'altra sono lo stesso colpo) distano esattamente un battito
    joins.forEach((j, i) => {
      const ka = kicks(i).filter((t) => t <= j.t).pop();
      const kb = kicks(i + 1).find((t) => t > ka + 0.5 * 60 / spec[i].bpm);
      assert.strictEqual(Math.round(G.beatAt(grid, kb)) - Math.round(G.beatAt(grid, ka)), 1, 'battiti a cavallo della giunzione ' + i);
    });
    assert.ok(M.inGrid(grid, 30) && M.inGrid(grid, 150));

    // tratto senza ritmo: 20 s di rumore rosa davanti al primo brano
    const noisy = S.mixTracks([{ x: S.pinkNoise(20, 5), bpm: null }, parts[0]], [0]);
    const sn = M.segmentMix(features(noisy.x));
    assert.strictEqual(sn.tracks.length, 2);
    assert.strictEqual(sn.tracks[0].bpm, null);
    assert.ok(Math.abs(sn.tracks[1].bpm - 124) < 0.3);
    const gn = M.mixGrid(sn.tracks);
    assert.strictEqual(M.inGrid(gn, 10), false);
    assert.strictEqual(M.inGrid(gn, 50), true);
    for (let k = 0; k < 150; k++) assert.ok(off(G.beatAt(gn, 20 + k * 60 / 124)) < 0.05);

    // un brano solo: nessuna giunzione
    const one = M.segmentMix(features(parts[0].x));
    assert.strictEqual(one.tracks.length, 1);
    assert.strictEqual(one.joins.length, 0);

    // cambi segnati dall'utente (un punto dove entra il brano nuovo): i confini sono quelli, niente aggiunto né unito;
    // attorno a ogni punto si trovano inizio e fine del passaggio come senza segni
    {
      const fm = features(mix.x);
      const marks = [mix.truth[0].t - 4, mix.truth[1].t + 1];
      const u = M.segmentMix(fm, marks);
      assert.strictEqual(u.tracks.length, 3);
      u.tracks.forEach((tr, i) => assert.ok(Math.abs(tr.bpm - spec[i].bpm) < 0.3, 'segnati: bpm brano ' + i + ': ' + tr.bpm));
      u.joins.forEach((j, i) => assert.ok(Math.abs(j.t - mix.truth[i].t) < 2 * barOf(i), 'segnati: giunzione ' + i + ': ' + j.t));
      assert.ok(u.joins[0].overlap / barOf(0) >= 12 && u.joins[1].overlap / barOf(1) < 1, 'segnati: passaggio e taglio');
      // il passaggio si cerca vicino al segno (da 30 s prima a 60 s dopo): un segno 40 s dopo un cambio vero non viene
      // spostato su quel cambio
      const late = mix.truth[0].t + 40, uL = M.segmentMix(fm, [late, mix.truth[1].t]);
      assert.ok(uL.joins[0].from >= late - 30.01 && uL.joins[0].to <= late + 60.01, 'passaggio vicino al segno: ' + JSON.stringify(uL.joins[0]) + ' segno ' + late);
      // un segno dentro un brano lo spezza (l'app da sola lo terrebbe intero); nessun segno: un brano solo
      const f1 = features(parts[0].x);
      assert.strictEqual(M.segmentMix(f1, [37]).tracks.length, 2);
      assert.strictEqual(M.segmentMix(fm, []).tracks.length, 1);
      // segni in disordine, doppi (meno di 16 s) o fuori dal mix si sistemano
      assert.deepStrictEqual(M.cleanCuts([90, 20, 25, -3, 500, 20], 150), [20, 90]);
      assert.deepStrictEqual(M.cleanCuts([4, 147], 150), []);
      // si arrotonda prima di controllare i bordi: rifarlo sul risultato dà lo stesso risultato (la cache lo confronta)
      assert.deepStrictEqual(M.cleanCuts([142.0004, 20.0004], 150), [20, 142]);
      assert.deepStrictEqual(M.cleanCuts(M.cleanCuts([142.0004, 20], 150), 150), [20, 142]);
    }
    assert.ok(Math.abs(one.tracks[0].bpm - 124) < 0.3);

    // due brani diversi (altro timbro) con lo stesso BPM e la stessa tonalità, messi a tempo come fa un DJ: le
    // casse di B cadono 30 ms dopo quelle di A. Restano due brani e il conteggio dei battiti non salta.
    const delay = (x, sec) => { const d = Math.round(sec * 11025), y = new Float32Array(x.length + d); y.set(x, d); return y; };
    const bm = S.mixTracks([
      { x: S.synthTrack({ bpm: 128, sec: 75, tonic: 9, seed: 11 }), bpm: 128 },
      { x: delay(S.synthTrack({ bpm: 128, sec: 75, tonic: 9, seed: 12, bright: true }), 0.03), bpm: 128 },
    ], [16]);
    const sb = M.segmentMix(features(bm.x));
    assert.strictEqual(sb.tracks.length, 2, 'brani a tempo e nella stessa tonalità: ' + sb.tracks.length);
    const jb = sb.joins[0], bar128 = 240 / 128;
    assert.ok(Math.abs(jb.t - bm.truth[0].t) < 2 * bar128, 'giunzione a tempo: ' + jb.t);
    assert.ok(jb.overlap / bar128 >= 12 && jb.overlap / bar128 <= 20, 'sovrapposizione a tempo: ' + jb.overlap / bar128);
    const gb = M.mixGrid(sb.tracks), b0 = Math.round(G.beatAt(gb, 0)), lenB = 60 / 128;
    for (let k = 0; k < 160; k++) {
      const ta = k * lenB, tb = bm.starts[1] + 0.03 + k * lenB;   // B entra sul battito 96 di A
      if (ta <= jb.t) { assert.ok(off(G.beatAt(gb, ta)) < 0.05); assert.strictEqual(Math.round(G.beatAt(gb, ta)) - b0, k); }
      if (tb >= jb.t) { assert.ok(off(G.beatAt(gb, tb)) < 0.05); assert.strictEqual(Math.round(G.beatAt(gb, tb)) - b0, 96 + k, 'battito di B ' + k); }
    }

    // un confine trovato dentro un brano (24 s con un passa-basso a 300 Hz) si riunisce: le parti centrali sono uguali
    const T = S.synthTrack({ bpm: 124, sec: 120, tonic: 9, seed: 7 }), lp = S.biquad(S.biquad(T, 'lowpass', 300), 'lowpass', 300);
    for (let i = 50 * 11025; i < 74 * 11025; i++) T[i] = lp[i];
    const sf = M.segmentMix(features(T));
    assert.strictEqual(sf.tracks.length, 1, 'brano con un filtro: ' + sf.tracks.length);

    // la rampa delle giunzioni resta veloce anche su una finestra lunga (6400 punti = 800 s)
    const rr = Float64Array.from({ length: 6400 }, (_, k) => Math.min(1, Math.max(0, (k - 2000) / 2000)) + 0.1 * Math.sin(k * 1.7));
    const t0 = Date.now(), fr = M.fitRamp(rr), ms = Date.now() - t0;
    assert.ok(ms < 200, 'fitRamp su 6400 punti: ' + ms + ' ms');
    assert.ok(Math.abs(fr.i - 2000) <= 20 && Math.abs(fr.j - 4000) <= 20, 'rampa ' + fr.i + '-' + fr.j);

    // frasi: battute contate dall'"uno"; un battito appena prima della linea (entro mezzo battito) conta già
    assert.deepStrictEqual(M.phraseOf(grid, 32, 0), { bar: 8, onPhrase: true });
    assert.deepStrictEqual(M.phraseOf(grid, 36, 0), { bar: 9, onPhrase: false });
    assert.deepStrictEqual(M.phraseOf(grid, 34, 2), { bar: 8, onPhrase: true });
    assert.deepStrictEqual(M.phraseOf(grid, 31.6, 0), { bar: 8, onPhrase: true });
    assert.deepStrictEqual(M.phraseOf(grid, null, 0), { bar: null, onPhrase: false });
  }

  // ---- rilevatori delle mosse ----
  {
    const D = await import('../renderer/js/mix-detect.js');
    const M = await import('../renderer/js/mix-segments.js');
    const X = require('./mix-fx.js');
    const SR = 11025, BEAT = 60 / 124, BAR = 4 * BEAT;
    assert.strictEqual(D.SURE, 0.75);
    assert.strictEqual(D.MAYBE, 0.45);
    assert.ok(D.UNCAPPED instanceof Set && D.UNCAPPED.size === 0);
    const read = (x, stems) => {
      const fs = new F.FeatureStream(); S.feed(fs, S.bands4(x), [65536 * 4]); const f = fs.finish();
      if (stems) f.stems = stems;
      const s = M.segmentMix(f);
      return { f, ctx: { ...s, grid: M.mixGrid(s.tracks) } };
    };
    const track = (o = {}) => S.synthTrack({ bpm: 124, sec: 60, tonic: 9, minor: true, seed: 5, ...o });
    const clean = track(), T = 48 * BEAT;              // l'effetto parte sul battito 48 (23,2 s)
    // brano A, effetto che finisce il brano a `stop`, poi un taglio netto su un altro brano
    const thenCut = (x, stop) => S.mixTracks([{ x: x.slice(0, Math.round(stop * SR)), bpm: 124 },
      { x: S.synthTrack({ bpm: 124, sec: 40, tonic: 2, seed: 9, bright: true }), bpm: 124 }], [0]).x;
    const shown = (evs) => evs.filter((e) => e.conf >= D.MAYBE);
    // esattamente un evento mostrato, del tipo giusto, entro tol secondi da t; deve avere la forma di Event
    const one = (evs, kind, t, tol, what) => {
      const s = shown(evs);
      assert.strictEqual(s.length, 1, what + ': ' + JSON.stringify(evs));
      const e = s[0];
      assert.strictEqual(e.kind, kind, what);
      assert.ok(Math.abs(e.t - t) <= tol, what + ': t = ' + e.t + ' invece di ' + t);
      assert.ok(Number.isFinite(e.conf) && e.conf <= 1 && Array.isArray(e.tracks) && e.params && 'why' in e, what + ': forma');
      assert.ok(e.beat === null || Number.isFinite(e.beat), what + ': battito');
      return e;
    };
    const none = (evs, what) => assert.strictEqual(shown(evs).length, 0, what + ': ' + JSON.stringify(shown(evs)));
    const DETECTORS = ['detectTransitions', 'detectBassSwap', 'detectLoops', 'detectEcho', 'detectReverb', 'detectFilter',
      'detectFlanger', 'detectBrake', 'detectTempoChange', 'detectScratch'];

    // brano pulito: nessun rilevatore mostra niente
    const c0 = read(clean);
    for (const d of DETECTORS) none(D[d](c0.f, c0.ctx), 'brano pulito, ' + d);

    // passaggi e tagli: La m 124 → (16 battute) → Re m 128 → taglio → Si m 128 → taglio → Si m 142 (altro timbro)
    {
      const spec = [{ bpm: 124, tonic: 9 }, { bpm: 128, tonic: 2 }, { bpm: 128, tonic: 11 }, { bpm: 142, tonic: 11, bright: true }];
      const parts = spec.map((p, i) => ({ bpm: p.bpm, x: S.synthTrack({ sec: 75, minor: true, seed: 21 + i, ...p }) }));
      const mix = S.mixTracks(parts, [16, 0, 0]);
      const { f, ctx } = read(mix.x);
      const evs = D.detectTransitions(f, ctx);
      assert.strictEqual(evs.length, 3, 'un evento per giunzione: ' + JSON.stringify(evs));
      const kinds = evs.map((e) => e.kind), bars = (i) => 240 / spec[i].bpm;
      assert.deepStrictEqual(kinds, ['transition', 'cut', 'cut']);
      evs.forEach((e, i) => {
        assert.ok(Math.abs(e.t - mix.starts[i + 1]) <= bars(i), 'giunzione ' + i + ': ' + e.t + ' invece di ' + mix.starts[i + 1]);
        assert.ok(e.conf >= D.SURE, 'sicurezza della giunzione ' + i + ': ' + e.conf);
        assert.deepStrictEqual(e.tracks, [i + 1, i + 2]);
        assert.ok(Math.abs(e.params.fromBpm - spec[i].bpm) < 0.3 && Math.abs(e.params.toBpm - spec[i + 1].bpm) < 0.3);
        assert.strictEqual(e.params.fromKey.tonic, spec[i].tonic);
        assert.strictEqual(e.params.toKey.tonic, spec[i + 1].tonic);
        assert.strictEqual(typeof e.params.onPhrase, 'boolean');
      });
      assert.ok(Math.abs(evs[0].params.bars - 16) <= 2, 'battute del passaggio: ' + evs[0].params.bars);
      // la sovrapposizione anche in secondi (per i testi dove la griglia manca)
      assert.ok(Math.abs(evs[0].params.overlapSec - 16 * bars(0)) <= 2 * bars(0), 'secondi del passaggio: ' + evs[0].params.overlapSec);
      assert.strictEqual(evs[1].params.overlapSec, 0);
      assert.strictEqual(evs[1].params.bars, 0);
      assert.deepStrictEqual(evs.map((e) => e.why), [null, 'key', 'tempo']);   // Re m → Si m non è compatibile
    }

    // scambio dei bassi: La m e Re m a 124 (90 s), a tempo, 16 battute insieme; i bassi passano a metà, con 1 battito
    // senza
    {
      const parts = [{ bpm: 124, x: track({ sec: 90 }) }, { bpm: 124, x: S.synthTrack({ bpm: 124, sec: 90, tonic: 2, seed: 6 }) }];
      const zeros = (x) => new Float32Array(x.length);
      const lineA = (pa) => S.mixTracks([pa[0], { bpm: 124, x: zeros(pa[1].x) }], [16]).x;
      const lineB = (pa) => S.mixTracks([{ bpm: 124, x: zeros(pa[0].x) }, pa[1]], [16]).x;
      const tSwap = 90 - 8 * BAR, plain = S.mixTracks(parts, [16]);
      const x = X.bassSwap(lineA(parts), lineB(parts), SR, tSwap, BEAT);
      const r = read(x);
      const e = one(D.detectBassSwap(r.f, r.ctx), 'bassSwap', tSwap, BAR, 'scambio dei bassi senza STEMS');
      assert.ok(Math.abs(e.params.dipBeats - 1) <= 0.5, 'battiti senza bassi: ' + e.params.dipBeats);
      assert.deepStrictEqual(e.tracks, [1, 2]);
      // con STEMS: l'inviluppo del basso viene dalla sola linea di basso dei due brani, con lo stesso scambio
      const bass = [track({ sec: 90, only: 'bass' }), S.synthTrack({ bpm: 124, sec: 90, tonic: 2, seed: 6, only: 'bass' })];
      const drums = [track({ sec: 90, only: 'drums' }), S.synthTrack({ bpm: 124, sec: 90, tonic: 2, seed: 6, only: 'drums' })];
      const pb = bass.map((b) => ({ bpm: 124, x: b })), pd = drums.map((b) => ({ bpm: 124, x: b }));
      const stems = {
        bass: S.rmsEnvelope(X.bassSwap(lineA(pb), lineB(pb), SR, tSwap, BEAT)),
        drums: S.rmsEnvelope(X.bassSwap(lineA(pd), lineB(pd), SR, tSwap, BEAT)),
      };
      const rs = read(x, stems);
      const es = one(D.detectBassSwap(rs.f, rs.ctx), 'bassSwap', tSwap, BAR, 'scambio dei bassi con STEMS');
      assert.ok(es.conf >= D.SURE, 'sicurezza con STEMS: ' + es.conf);
      // nella lettura, però, lo scambio non è mai più sicuro del passaggio in cui cade: il passaggio è al massimo
      // probabile (e può essere inventato), quindi anche con STEMS lo scambio non è "sicuro"
      {
        const L = D.readMix(rs.f, { file: 'C:/mix/scambio.mp3', title: 'Scambio' });
        const sw = L.events.find((x) => x.kind === 'bassSwap');
        const pa = sw && L.events.find((x) => (x.kind === 'transition' || x.kind === 'cut') && x.tracks.join() === sw.tracks.join());
        assert.ok(L.stems && sw && pa, 'lettura con STEMS, scambio e passaggio: ' + JSON.stringify(L.events));
        assert.ok(D.level(pa.conf) !== 'sure', 'passaggio probabile: ' + pa.conf);
        assert.ok(sw.conf <= pa.conf && D.level(sw.conf) !== 'sure', 'scambio con STEMS in un passaggio probabile: ' + sw.conf + ' > ' + pa.conf);
      }
      // lo stesso passaggio senza scambio (dissolvenza semplice): niente
      const rp = read(plain.x);
      none(D.detectBassSwap(rp.f, rp.ctx), 'passaggio senza scambio');
      // il brano che esce ha un suo break di 1 battuta nella sovrapposizione e i bassi tornano uguali; i bassi di B
      // entrano solo alla fine, senza buco. Non è uno scambio, nemmeno con STEMS.
      const tBreak = 90 - 12 * BAR, tLate = 90 - 2 * BAR;
      const gap = (x, cut) => { const y = Float32Array.from(x), h = cut(x); for (let i = Math.round(tBreak * SR); i < Math.round((tBreak + BAR) * SR); i++) y[i] = h[i]; return y; };
      const own = (pa, cut) => X.bassSwap(gap(lineA(pa), cut), lineB(pa), SR, tLate, 0);
      const xb = own(parts, (v) => X.filt4(v, 'hp', 250, SR));
      const sb = { bass: S.rmsEnvelope(own(pb, (v) => new Float32Array(v.length))), drums: S.rmsEnvelope(own(pd, (v) => v)) };
      for (const st of [null, sb]) {
        const rb = read(xb, st);
        none(D.detectBassSwap(rb.f, rb.ctx), 'break del brano nella sovrapposizione' + (st ? ', con STEMS' : ''));
      }
    }

    // loop
    {
      let r = read(X.loopAt(clean, SR, T, BEAT, 8));
      let e = one(D.detectLoops(r.f, r.ctx), 'loop', T, BAR, 'loop di 1 battito');
      assert.ok(e.conf >= D.SURE && e.params.period === 1 && e.params.long === false && !e.params.roll, JSON.stringify(e));
      r = read(X.rollAt(clean, SR, T, BEAT));
      e = one(D.detectLoops(r.f, r.ctx), 'loop', T, BAR, 'roll');
      assert.ok(e.conf >= D.SURE && e.params.roll === true && e.params.long === false, JSON.stringify(e));
      r = read(X.loopAt(clean, SR, T, 8 * BEAT, 3));
      e = one(D.detectLoops(r.f, r.ctx), 'loop', T, BAR, 'loop di 2 battute');
      assert.ok(e.conf >= D.MAYBE && e.params.period === 8 && e.params.long === true, JSON.stringify(e));
      // battute identiche "da produttore" per tutto il brano: non è un loop del DJ
      r = read(track({ repeatBars: 2 }));
      none(D.detectLoops(r.f, r.ctx), 'battute identiche');
      // una sezione identica del produttore solo in una parte del brano: 16 battute uguali (o 16 battute dello stesso
      // battito) in apertura, poi musica varia; e 16 battute dello stesso battito a metà brano
      const section = (t0, per, bars = 16) => {
        const y = Float32Array.from(clean), a = Math.round(t0 * SR), P = Math.round(per * SR);
        for (let i = 0; i < Math.round(bars * BAR * SR); i++) y[a + i] = clean[a + (i % P)];
        return y;
      };
      for (const [t0, per, what] of [[0, BAR, 'battute uguali in apertura'], [0, BEAT, 'battiti uguali in apertura'], [T, BEAT, 'battiti uguali a metà']]) {
        r = read(section(t0, per));
        none(D.detectLoops(r.f, r.ctx), 'sezione identica: ' + what);
      }
      // una sezione identica di esattamente 4 battute a metà brano (lo stesso battito ripetuto): dal suono solo è
      // uguale a un loop, quindi può essere probabile ma mai sicura (la lunghezza misurata esce un po' più corta)
      r = read(section(T, BEAT, 4));
      for (const ev of D.detectLoops(r.f, r.ctx)) assert.ok(ev.conf < D.SURE, 'sezione identica di 4 battute: ' + JSON.stringify(ev));
      // un suono fermo si "ripete" a qualsiasi ritardo: un passa-alto che sale su un brano dal timbro brillante lascia
      // l'accordo tenuto e il charleston, e non è un loop
      r = read(X.filterSweep(track({ bright: true }), SR, T, T + 8 * BAR, 'hp', 'up'));
      none(D.detectLoops(r.f, r.ctx), 'passa-alto su un brano brillante');
    }

    // lo stesso passa-alto su un altro brano brillante (Si m), che entra 207 campioni dopo l'inizio del file: lo spettro
    // somiglia per caso a quello spostato in giù, ma non è una frenata (il suono non scende, sale) e non è un loop
    {
      const c = X.filterSweep(S.synthTrack({ bpm: 124, sec: 60, tonic: 11, seed: 9, bright: true }), SR, 16 * BAR, 24 * BAR, 'hp', 'up');
      const x = new Float32Array(c.length + 207); x.set(c, 207);
      const r = read(x);
      none(D.detectBrake(r.f, r.ctx), 'passa-alto su un brano brillante, frenata');
      none(D.detectLoops(r.f, r.ctx), 'passa-alto su un brano brillante (Si m), loop');
    }

    // eco in uscita a ½ battito, poi un taglio 2 battute dopo; coda di riverbero, uguale. La coda non è una
    // sovrapposizione: la giunzione è un taglio dove entra davvero il brano dopo.
    const cutAt = (r, t, what) => {
      const tr = shown(D.detectTransitions(r.f, r.ctx));
      assert.ok(tr.length === 1 && tr[0].kind === 'cut' && Math.abs(tr[0].t - t) <= BAR, what + ': ' + JSON.stringify(tr));
    };
    {
      const tE = T + 8 * BAR;
      let r = read(thenCut(X.echoOut(clean, SR, tE, BEAT / 2, 0.5), tE + 2 * BAR));
      let e = one(D.detectEcho(r.f, r.ctx), 'echo', tE, BAR, 'eco');
      assert.ok(e.conf >= D.SURE && e.params.period === 0.5 && e.params.decayBars > 0, JSON.stringify(e));
      cutAt(r, tE + 2 * BAR, 'eco, giunzione');
      r = read(thenCut(X.reverbTail(clean, SR, tE, 3), tE + 2 * BAR));
      e = one(D.detectReverb(r.f, r.ctx), 'reverb', tE, BAR, 'riverbero');
      assert.ok(e.conf >= D.MAYBE && e.params.tailBars > 0, JSON.stringify(e));
      cutAt(r, tE + 2 * BAR, 'riverbero, giunzione');
    }

    // filtro passa-alto che sale per 8 battute; bassi che si fermano di colpo (break) non sono un filtro né una frenata
    {
      let r = read(X.filterSweep(clean, SR, T, T + 8 * BAR, 'hp', 'up'));
      const e = one(D.detectFilter(r.f, r.ctx), 'filter', T, BAR, 'filtro');
      assert.ok(e.conf >= D.SURE && e.params.type === 'hp' && e.params.dir === 'up' && Math.abs(e.params.bars - 8) <= 1, JSON.stringify(e));
      // le altre direzioni: esattamente un evento, con tipo e direzione giusti (né l'aggancio né il rilascio del
      // filtro, che sono salti, contano come un altro filtro)
      for (const [type, dir] of [['lp', 'down'], ['hp', 'down'], ['lp', 'up']]) {
        const rr = read(X.filterSweep(clean, SR, T, T + 8 * BAR, type, dir));
        const ee = one(D.detectFilter(rr.f, rr.ctx), 'filter', T, BAR, 'filtro ' + type + ' ' + dir);
        assert.ok(ee.params.type === type && ee.params.dir === dir && Math.abs(ee.params.bars - 8) <= 1, JSON.stringify(ee));
      }
      const brk = Float32Array.from(clean), hp = X.filt4(clean, 'hp', 250, SR);
      for (let i = Math.round(T * SR); i < Math.round((T + 8 * BAR) * SR); i++) brk[i] = hp[i];
      r = read(brk);
      none(D.detectFilter(r.f, r.ctx), 'break, filtro');
      none(D.detectBrake(r.f, r.ctx), 'break, frenata');
    }

    // flanger per 12 battute
    {
      const r = read(X.flanger(clean, SR, T, T + 12 * BAR));
      const e = one(D.detectFlanger(r.f, r.ctx), 'flanger', T, BAR, 'flanger');
      assert.ok(e.conf >= D.MAYBE && e.params.rateHz > 0, JSON.stringify(e));
    }

    // frenata di 2 s alla fine del brano, poi un taglio sul brano dopo
    {
      const tB = T + 8 * BAR, r = read(thenCut(X.brake(clean, SR, tB, 2), tB + 2));
      const e = one(D.detectBrake(r.f, r.ctx), 'brake', tB, BAR, 'frenata');
      assert.ok(e.conf >= D.SURE, JSON.stringify(e));
      assert.ok(Math.abs(e.t + e.params.beats * BEAT - (tB + 2)) <= 2 * BAR, 'fine della frenata: ' + JSON.stringify(e));
      cutAt(r, tB + 2, 'frenata, giunzione');
    }

    // cambio di tempo del DJ: da 124 a 127,7 in 8 battute
    {
      const r = read(X.tempoRamp(clean, SR, T, T + 8 * BAR, 127.7 / 124));
      const e = one(D.detectTempoChange(r.f, r.ctx), 'tempo', T, BAR, 'cambio di tempo');
      assert.ok(e.conf >= D.SURE && Math.abs(e.params.from - 124) <= 0.3 && Math.abs(e.params.to - 127.7) <= 0.3, JSON.stringify(e));
      // un brano solo: la rampa (che sposta anche l'altezza) non è un confine fra due brani
      assert.strictEqual(r.ctx.tracks.length, 1, 'cambio di tempo, brani');
      assert.strictEqual(D.detectTransitions(r.f, r.ctx).length, 0, 'cambio di tempo, passaggi');
    }

    // disco mosso a mano per 2 battute
    {
      const r = read(X.scratch(clean, SR, T, 2 * BAR));
      const e = one(D.detectScratch(r.f, r.ctx), 'scratch', T, BAR, 'scratch');
      assert.ok(e.conf >= D.MAYBE && e.params.beats > 0, JSON.stringify(e));
      // per 8 battute di fila non è uno scratch (è il suono del brano, o un brano che la segmentazione non ha separato)
      const rl = read(X.scratch(clean, SR, T, 8 * BAR));
      none(D.detectScratch(rl.f, rl.ctx), 'disco mosso per 8 battute');
    }

    // mix di quasi 10 minuti senza effetti: 5 brani da 122 a 126 BPM non a tempo fra loro (nei passaggi le note in
    // comune interferiscono), ognuno con un break di 8 battute senza bassi; passaggi, un taglio, passaggi. Si
    // mostrano solo i 4 passaggi: niente flanger nei passaggi, niente rampa di tempo a cavallo di tagli e passaggi.
    {
      const parts = [0, 1, 2, 3, 4].map((i) => {
        const bpm = 122 + i, x = S.synthTrack({ bpm, sec: 130, tonic: (i * 5) % 12, seed: 40 + i, bright: i % 2 === 1 });
        const hp = X.filt4(x, 'hp', 250, SR);
        for (let k = Math.round(60 * SR); k < Math.round((60 + 32 * 60 / bpm) * SR); k++) x[k] = hp[k];
        return { bpm, x };
      });
      const r = read(S.mixTracks(parts, [16, 0, 16, 8]).x);
      const tr = shown(D.detectTransitions(r.f, r.ctx));
      assert.deepStrictEqual(tr.map((e) => e.kind), ['transition', 'cut', 'transition', 'transition']);
      for (const d of DETECTORS.slice(1)) none(D[d](r.f, r.ctx), 'mix senza effetti, ' + d);
    }
  }

  // ---- lettura completa ----
  {
    const D = await import('../renderer/js/mix-detect.js');
    const X = require('./mix-fx.js');
    const SR = 11025, BEAT = 60 / 124, BAR = 4 * BEAT;
    const features = (x, stems) => {
      const fs = new F.FeatureStream(); S.feed(fs, S.bands4(x), [65536 * 4]); const f = fs.finish();
      if (stems) f.stems = stems;
      return f;
    };
    const src = { file: 'C:/mix/prova.mp3', title: 'Prova' };
    const shown = (L) => L.events.filter((e) => D.level(e.conf) !== 'hidden');
    // ogni numero, a qualsiasi profondità, è finito; e la lettura è JSON puro (rilegge uguale)
    const finite = (v, path) => {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), 'numero non finito in ' + path + ': ' + v);
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) finite(v[k], path + '.' + k);
    };
    const wellFormed = (L, what) => {
      finite(L, what);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(L)), L, what + ': non è JSON puro');
      assert.strictEqual(L.version, D.MIX_VERSION);
      assert.deepStrictEqual(Object.keys(L.source), ['file', 'title', 'duration']);
      L.tracks.forEach((tr) => assert.deepStrictEqual(Object.keys(tr), ['from', 'to', 'bpm', 'key'], what + ': brano'));
      for (let i = 1; i < L.events.length; i++) assert.ok(L.events[i].t >= L.events[i - 1].t, what + ': eventi non in ordine');
    };

    // cambi segnati dall'utente: la lettura li porta (cuts) e i passaggi su quei punti sono "segnati" (marked), mai nascosti
    {
      const ps = [9, 2, 4].map((tonic, i) => ({ bpm: 124, x: S.synthTrack({ bpm: 124, sec: 75, tonic, minor: true, seed: 31 + i }) }));
      const mx = S.mixTracks(ps, [16, 0]), f = features(mx.x);
      const cuts = [mx.truth[0].t - 4, mx.truth[1].t];
      const L = D.readMix(f, src, { cuts: [cuts[1], cuts[0]] });
      wellFormed(L, 'cambi segnati');
      assert.deepStrictEqual(L.cuts, cuts.map((t) => +t.toFixed(3)), 'cambi segnati in ordine nella lettura');
      assert.strictEqual(L.tracks.length, 3);
      const joins = L.events.filter((e) => e.kind === 'transition' || e.kind === 'cut');
      assert.strictEqual(joins.length, 2, JSON.stringify(joins));
      assert.ok(joins.every((e) => e.marked === true && D.level(e.conf) !== 'hidden'), 'passaggi segnati, mai nascosti');
      assert.ok(L.events.filter((e) => e.kind !== 'transition' && e.kind !== 'cut').every((e) => !e.marked), 'solo i passaggi sono segnati');
      const T = await import('../renderer/js/mix-text.js');
      assert.ok(/segnato tu/.test(T.describe(joins[0], L).body) && !/probabile/.test(T.describe(joins[0], L).body), 'il testo dice chi ha segnato il cambio');
      // senza segni la lettura è quella di sempre
      const L0 = D.readMix(f, src);
      assert.ok(!('cuts' in L0) && L0.events.every((e) => !e.marked));
      // nessun segno (l'utente li ha tolti tutti): un brano solo, nessun passaggio
      const L1 = D.readMix(f, src, { cuts: [] });
      assert.ok(L1.tracks.length === 1 && Array.isArray(L1.cuts) && !L1.events.some((e) => e.kind === 'transition' || e.kind === 'cut'));
    }

    // 2: tetti e segmentazione tarati sul banco di prova (Task 6); 3: scambio dei bassi non più sicuro del suo passaggio,
    // sovrapposizione in secondi
    assert.strictEqual(D.MIX_VERSION, 3);
    // un loop senza nessun confronto valido ai ritardi di controllo (tutti fuori dal segnale o troppo deboli) non vale
    assert.strictEqual(D.loopControlOk(Infinity, 0.001), false, 'controllo infinito');
    assert.strictEqual(D.loopControlOk(NaN, 0.001), false, 'controllo NaN');
    assert.strictEqual(D.loopControlOk(0.02, 0.001), true, 'controllo 20 volte peggiore');
    assert.strictEqual(D.loopControlOk(0.004, 0.001), false, 'controllo solo 4 volte peggiore');
    assert.deepStrictEqual([0.95, 0.75, 0.749, 0.45, 0.449, 0].map(D.level), ['sure', 'sure', 'maybe', 'maybe', 'hidden', 'hidden']);

    // tetto a "probabile" per i tipi incerti (salvo quelli in UNCAPPED) e per lo scambio dei bassi senza STEMS
    const ev = (kind, params = {}) => ({ kind, conf: 0.95, params });
    // (passaggi, tagli, eco, filtro e frenata: tetto deciso dal banco di prova con brani veri; scratch nascosto)
    for (const k of ['reverb', 'flanger', 'transition', 'cut', 'echo', 'filter', 'brake']) assert.ok(D.capConf(ev(k)) < D.SURE && D.capConf(ev(k)) >= D.MAYBE, k);
    assert.ok(D.capConf(ev('scratch')) < D.MAYBE, 'scratch nascosto');
    assert.ok(D.capConf(ev('loop', { long: true })) < D.SURE);
    assert.strictEqual(D.capConf(ev('loop', { long: false })), 0.95);
    assert.strictEqual(D.capConf(ev('tempo')), 0.95);
    assert.ok(D.capConf(ev('bassSwap')) < D.SURE);
    assert.strictEqual(D.capConf(ev('bassSwap'), { stems: true }), 0.95);
    assert.strictEqual(D.capConf({ kind: 'reverb', conf: 0.5, params: {} }), 0.5);   // sotto il tetto non cambia
    D.UNCAPPED.add('reverb');
    assert.strictEqual(D.capConf(ev('reverb')), 0.95, 'tipo senza tetto');
    D.UNCAPPED.delete('reverb');
    // senza STEMS lo scambio dei bassi resta probabile anche se il suo tipo è senza tetto
    D.UNCAPPED.add('bassSwap');
    assert.ok(D.capConf(ev('bassSwap')) < D.SURE, 'bassSwap in UNCAPPED, senza STEMS');
    assert.strictEqual(D.capConf(ev('bassSwap'), { stems: true }), 0.95);
    D.UNCAPPED.delete('bassSwap');

    // effetti già nel brano (sugli eventi): lo stesso eco in 3 punti del brano 1 lontano dalle giunzioni è del brano;
    // lo stesso eco una volta sola nel passaggio resta, come un eco una volta sola nel brano 2 e un filtro una volta
    // sola nel brano 1
    {
      const tracks = [{ from: 0, to: 100, bpm: 124 }, { from: 80, to: 200, bpm: 124 }];
      const joins = [{ t: 90, from: 80, to: 100, overlap: 20 }];
      const e = (t, kind, tr, params = {}) => ({ t, beat: null, kind, conf: 0.9, params, tracks: tr, why: null });
      const echo = (t, tr) => e(t, 'echo', tr, { period: 0.5, decayBars: 1 });
      const evs = [echo(20, [1]), echo(40, [1]), echo(60, [1]), e(50, 'filter', [1], { type: 'hp', dir: 'up', bars: 8 }),
        e(80, 'transition', [1, 2], { bars: 10 }), echo(85, [1]), echo(150, [2])];
      const kept = D.songEffects(evs, tracks, joins).map((x) => x.kind + '@' + x.t);
      assert.deepStrictEqual(kept, ['filter@50', 'transition@80', 'echo@85', 'echo@150']);
      // la segmentazione ha spezzato un brano in due (taglio falso a 30 s) proprio fra due ritornelli con lo stesso eco:
      // sono a 20 s l'uno dall'altro, quindi è lo stesso brano e l'eco è del brano; un eco una volta sola dopo 2 minuti
      // resta
      const tr2 = [{ from: 0, to: 30, bpm: 124 }, { from: 30, to: 300, bpm: 124 }], jn2 = [{ t: 30, from: 30, to: 30, overlap: 0 }];
      const kept2 = D.songEffects([echo(20, [1]), echo(40, [2]), echo(170, [2])].map((x, i) => (i === 2 ? { ...x, params: { period: 1 } } : x)), tr2, jn2);
      assert.deepStrictEqual(kept2.map((x) => x.kind + '@' + x.t), ['echo@170']);
      // lo stesso eco (stessi parametri) in due brani diversi a più di 64 s: due mosse del DJ, restano tutte e due
      const kept3 = D.songEffects([echo(20, [1]), echo(100, [2])], tr2, jn2);
      assert.deepStrictEqual(kept3.map((x) => x.kind + '@' + x.t), ['echo@20', 'echo@100']);
    }

    // mix di 3 brani: La m → (16 battute, scambio dei bassi a metà) → Re m con un roll → eco in uscita e taglio →
    // Si m con un passa-alto che sale per 8 battute, dalla battuta 16 o dalla 8 del brano. Con il filtro alla battuta 8
    // la segmentazione perdeva il passaggio 1 → 2 (le gobbe di novità del filtro alzavano la soglia sopra quel
    // confine debole) o, con la soglia giusta, spezzava il brano 3 nel filtro: tutte e due le volte la stessa lettura.
    {
      const a = S.synthTrack({ bpm: 124, sec: 90, tonic: 9, seed: 5 });
      const ov = 16 * BAR, s2 = Math.round((90 - ov) * SR) / SR, tRoll = s2 + ov + 8 * BAR, tSwap = 90 - 8 * BAR;
      const b = X.rollAt(S.synthTrack({ bpm: 124, sec: 90, tonic: 2, seed: 6 }), SR, tRoll - s2, BEAT);
      const zeros = (x) => new Float32Array(x.length);
      const lineA = S.mixTracks([{ bpm: 124, x: a }, { bpm: 124, x: zeros(b) }], [16]).x;
      const lineB = S.mixTracks([{ bpm: 124, x: zeros(a) }, { bpm: 124, x: b }], [16]).x;
      const tE = tRoll + 8 * BAR, x12 = X.echoOut(X.bassSwap(lineA, lineB, SR, tSwap, BEAT), SR, tE, BEAT / 2, 0.5);
      for (const f0 of [16, 8]) {
        const c = X.filterSweep(S.synthTrack({ bpm: 124, sec: 60, tonic: 11, seed: 9 }), SR, f0 * BAR, (f0 + 8) * BAR, 'hp', 'up');
        const mix = S.mixTracks([{ bpm: 124, x: x12.slice(0, Math.round((tE + 2 * BAR) * SR)) }, { bpm: 124, x: c }], [0]);
        const tCut = mix.starts[1], tFilt = tCut + f0 * BAR, what = 'mix di 3 brani, filtro dalla battuta ' + f0;
        const L = D.readMix(features(mix.x), src);
        wellFormed(L, what);
        assert.strictEqual(L.tracks.length, 3, what + ': ' + JSON.stringify(L.tracks));
        assert.strictEqual(L.stems, false);
        assert.deepStrictEqual(L.source, { ...src, duration: L.source.duration });
        assert.ok(Math.abs(L.source.duration - mix.x.length / SR) < 0.1);
        assert.ok(L.grid.bpm && L.grid.anchors.length > 0 && Number.isFinite(L.grid.offset));
        const s = shown(L);
        // in ordine di t: la coda d'eco parte quando il brano 2 si ferma, 2 battute prima che entri il brano 3 (il piano
        // diceva "cut, echo": con gli eventi ordinati per t non può essere, vedi il resoconto del Task 4)
        assert.deepStrictEqual(s.map((x) => x.kind), ['transition', 'bassSwap', 'loop', 'echo', 'cut', 'filter'], JSON.stringify(s));
        const truth = [[s2, [1, 2]], [tSwap, [1, 2]], [tRoll, [2]], [tE, [2]], [tCut, [2, 3]], [tFilt, [3]]];
        s.forEach((x, i) => {
          assert.ok(Math.abs(x.t - truth[i][0]) <= 2 * BAR, x.kind + ': t = ' + x.t + ' invece di ' + truth[i][0]);
          assert.deepStrictEqual(x.tracks, truth[i][1], x.kind + ': brani');
        });
        assert.ok(D.level(s[1].conf) === 'maybe', 'scambio dei bassi senza STEMS: ' + s[1].conf);
        assert.ok(s[2].params.roll === true);
      }
    }

    // lo stesso eco in uscita su 3 ritornelli dello stesso brano (la musica riprende dopo 2 battute): i rilevatori lo
    // trovano 3 volte, la lettura no
    {
      const x = S.synthTrack({ bpm: 124, sec: 90, tonic: 9, seed: 5 }), y = Float32Array.from(x);
      for (const b of [12, 24, 36]) {
        const t = b * BAR, e = X.echoOut(x, SR, t, BEAT / 2, 0.5);
        for (let i = Math.round(t * SR); i < Math.round((t + 2 * BAR) * SR); i++) y[i] = e[i];
      }
      const f = features(y);
      const M = await import('../renderer/js/mix-segments.js');
      const sg = M.segmentMix(f);
      assert.strictEqual(D.detectEcho(f, { ...sg, grid: M.mixGrid(sg.tracks) }).filter((e) => e.conf >= D.MAYBE).length, 3);
      const L = D.readMix(f, src);
      wellFormed(L, 'eco del brano');
      assert.strictEqual(L.tracks.length, 1);
      assert.strictEqual(L.events.filter((e) => e.kind === 'echo').length, 0, JSON.stringify(L.events));
    }

    // un brano solo di 200 s con un break di 16 battute a metà (solo l'accordo, senza batteria e basso; oppure
    // passa-alto a 250 Hz): la novità trova due confini, ma è un brano solo e non ci sono passaggi né tagli (prima: 3
    // brani e tagli "sicuri" inventati). Nei brani veri la sezione dopo il break non suona come quella prima: nei casi
    // "con un elemento in più" dopo il break entra un accordo brillante, e i due lati non si somigliano più.
    const o = { bpm: 124, sec: 200, tonic: 9, minor: true, seed: 5 };
    const chordOnly = (p) => { const a = S.synthTrack(p), b = S.synthTrack({ ...p, only: 'bass' }), d = S.synthTrack({ ...p, only: 'drums' }); return a.map((v, i) => v - b[i] - d[i]); };
    for (const [kind, extra] of [['solo accordo', false], ['solo accordo, con un elemento in più dopo', true], ['passa-alto, con un elemento in più dopo', true]]) {
      const x = S.synthTrack(o), hp = kind.startsWith('passa-alto') ? X.filt4(x, 'hp', 250, SR) : null, pad = chordOnly(o);
      const b0 = Math.round(48 * BAR * SR), b1 = Math.round(64 * BAR * SR);
      for (let i = b0; i < b1; i++) x[i] = hp ? hp[i] : pad[i];
      if (extra) { const lead = chordOnly({ ...o, bright: true }); for (let i = b1; i < x.length; i++) x[i] += 0.8 * lead[i]; }
      const L = D.readMix(features(x), src);
      assert.strictEqual(L.tracks.length, 1, 'break di 16 battute, ' + kind + ': ' + JSON.stringify(L.tracks));
      const tc = L.events.filter((e) => (e.kind === 'transition' || e.kind === 'cut') && e.conf >= D.MAYBE);
      assert.strictEqual(tc.length, 0, 'break di 16 battute, ' + kind + ': ' + JSON.stringify(tc));
    }
    // il contrario: un brano corto e diverso (con i suoi bassi) fra due brani resta un brano a sé, anche se il terzo
    // brano suona come il primo (stessa tonalità e stesso timbro): 3 brani, 2 tagli
    for (const [what, c] of [['tre brani diversi', { tonic: 4, seed: 7 }], ['il terzo come il primo', { seed: 8 }]]) {
      const A = S.synthTrack({ ...o, sec: 70 }), Bm = S.synthTrack({ ...o, sec: 50, tonic: 2, seed: 6, bright: true }), C = S.synthTrack({ ...o, sec: 70, ...c });
      const L = D.readMix(features(S.mixTracks([{ bpm: 124, x: A }, { bpm: 124, x: Bm }, { bpm: 124, x: C }], [0, 0]).x), src);
      assert.strictEqual(L.tracks.length, 3, 'brano corto in mezzo, ' + what + ': ' + JSON.stringify(L.tracks));
    }

    // un brano solo di 20 s: 1 brano, nessun evento; con gli inviluppi STEMS la lettura lo dice
    {
      const x = S.synthTrack({ bpm: 124, sec: 20, tonic: 9, seed: 5 });
      const L = D.readMix(features(x), src);
      wellFormed(L, 'brano di 20 s');
      assert.strictEqual(L.tracks.length, 1);
      assert.strictEqual(L.events.length, 0, JSON.stringify(L.events));
      assert.strictEqual(L.stems, false);
      const env = S.rmsEnvelope(x);
      const Ls = D.readMix(features(x, { bass: env, drums: env }), src);
      assert.strictEqual(Ls.stems, true);
      wellFormed(Ls, 'brano di 20 s con STEMS');
    }
  }

  // ---- dalla mossa alla scaletta per la console ----
  {
    const C = await import('../renderer/js/mix-console.js');
    const grid = { bpm: 120, offset: 0, anchors: [], gaps: [] };
    const ev = (t, kind, params, tracks, conf = 0.9, beat = t * 2) => ({ t, beat, kind, conf, params, tracks, why: null });
    const events = [
      ev(30, 'transition', { bars: 16, onPhrase: true }, [1, 2]),
      ev(60, 'bassSwap', { dipBeats: 1 }, [1, 2]),
      ev(100, 'cut', { bars: 0 }, [2, 3]),
      ev(120, 'loop', { period: 1, roll: false, long: false, beats: 8 }, [3]),
      ev(130, 'loop', { period: 2, roll: true, long: false, beats: 8 }, [3]),
      ev(140, 'echo', { period: 0.75, decayBars: 2 }, [3]),
      ev(150, 'reverb', { tailBars: 2 }, [3], 0.6),
      ev(160, 'filter', { type: 'hp', dir: 'up', bars: 4 }, [3]),
      ev(165, 'filter', { type: 'lp', dir: 'down', bars: 2 }, [3]),
      ev(170, 'flanger', { rateHz: 0.2 }, [3], 0.6),
      ev(180, 'brake', { beats: 2 }, [3]),
      ev(190, 'scratch', { beats: 2 }, [3], 0.3),
      ev(200, 'tempo', { from: 120, to: 124, bars: 8 }, [3]),
      ev(210, 'bassSwap', { dipBeats: 1 }, [3, 4]),
    ];
    const L = { grid, tracks: [{ bpm: 120 }, { bpm: 120 }, { bpm: 120 }, { bpm: 120 }], events };
    for (const e of events) {
      const sc = C.eventScript(e, L);
      assert.strictEqual(sc.version, 1);
      assert.strictEqual(sc.style, e.kind);
      assert.ok(sc.steps.length > 0, e.kind);
      for (const s of sc.steps) assert.ok(C.VIEW_CONTROLS.has(s.control), `${e.kind}: comando ${s.control}`);
      assert.ok(sc.steps.every((s, i) => Number.isFinite(s.at) && (i === 0 || s.at >= sc.steps[i - 1].at)), `${e.kind}: at ordinati`);
      assert.ok(Number.isFinite(sc.start.beat));
    }
    const tr = C.eventScript(events[0], L);
    assert.strictEqual(tr.from, 'A'); assert.strictEqual(tr.to, 'B');
    const fin = tr.steps.find((s) => s.control === 'B.fader' && s.overBeats);
    assert.ok(fin && fin.overBeats >= 8 && fin.overBeats <= 16, 'rampa del fader');
    assert.ok(tr.steps.some((s) => s.control === 'B.low' && s.at < 0), 'bassi tolti nella preparazione, se c’è lo scambio');
    assert.ok(tr.steps.some((s) => s.control === 'A.low' && s.at === 60), 'scambio dei bassi dove dice l’evento (60 battiti dopo)');
    const cut = C.eventScript(events[2], L);
    assert.strictEqual(cut.from, 'B'); assert.strictEqual(cut.to, 'A');
    assert.ok(C.eventScript(events[1], L).steps.filter((s) => /\.low$/.test(s.control)).length === 2, 'scambio isolato: due low');
    // eventi senza griglia nel punto: numeri finiti
    const noBeat = ev(30, 'transition', { bars: 8 }, [1, 2], 0.9, null);
    const sn = C.eventScript(noBeat, { grid: { bpm: null, anchors: [], gaps: [] }, tracks: [], events: [noBeat] });
    assert.ok(Number.isFinite(sn.start.beat) && sn.steps.every((s) => Number.isFinite(s.at)));
    const stops = C.replayStops({ ...L, events: [noBeat, ...events.slice(0, 2)] }, 'hidden');
    assert.ok(stops.every((x) => Number.isFinite(x.waitFrom) && Number.isFinite(x.at) && Number.isFinite(x.until) && x.waitFrom < x.at && x.until > x.at));
    // livelli: 'sure' salta il probabile (0.6) e il nascosto (0.3)
    const lvl = (m) => C.replayStops(L, m).map((x) => x.i);
    assert.ok(!lvl('sure').includes(6) && !lvl('sure').includes(11));
    assert.ok(lvl('maybe').includes(6) && !lvl('maybe').includes(11));
    assert.ok(lvl('hidden').includes(11));
    assert.strictEqual(C.deckOf(1), 'A'); assert.strictEqual(C.deckOf(2), 'B');
    // filtro: il verso e dato dal taglio ("up" = la frequenza sale); passa-alto positivo, passa-basso negativo
    {
      const col = (type, dir) => {
        const sc = C.eventScript(ev(160, 'filter', { type, dir, bars: 4 }, [3]), L);
        return sc.steps.filter((x) => x.control === 'A.color').map((x) => [x.at, x.to, x.overBeats || 0]);
      };
      assert.deepStrictEqual(col('hp', 'up'), [[0, 0.8, 16]], 'hp up: chiude da 0 a +0,8');
      assert.deepStrictEqual(col('hp', 'down'), [[-1, 0.8, 0], [0, 0, 16]], 'hp down: apre da +0,8 a 0');
      assert.deepStrictEqual(col('lp', 'down'), [[0, -0.8, 16]], 'lp down: chiude da 0 a -0,8');
      assert.deepStrictEqual(col('lp', 'up'), [[-1, -0.8, 0], [0, 0, 16]], 'lp up: apre da -0,8 a 0');
    }
    // scambio dei bassi: dentro un passaggio lo suona il passaggio, isolato ha la sua sosta
    {
      const stops = C.replayStops(L, 'hidden').map((x) => x.i);
      assert.ok(!stops.includes(1), 'lo scambio assorbito dal passaggio non ha una sosta');
      assert.ok(stops.includes(0) && stops.includes(13), 'il passaggio e lo scambio isolato hanno la loro');
    }
    // eco: a meta brano riapre l'EQ, prima di un taglio no; il passaggio azzera il tempo dell'altro deck
    {
      const eq = (e, lt) => C.eventScript(e, { ...L, events: [e, ...lt] }).steps.filter((x) => /\.(hi|mid|low)$/.test(x.control) && x.to === 0);
      assert.strictEqual(eq(events[5], []).length, 3, 'eco a meta brano: EQ riaperto');
      assert.strictEqual(eq(events[5], [ev(142, 'cut', { bars: 0 }, [3, 4])]).length, 0, 'eco prima del taglio: EQ chiuso');
      assert.ok(tr.steps.some((x) => x.control === 'B.tempo' && x.to === 0 && x.at < 0), 'preparazione: tempo di B a 0');
    }
    console.log('mossa tipica per la console: OK');
  }

  // ---- testi delle mosse ----
  {
    const T = await import('../renderer/js/mix-text.js');
    const C = await import('../renderer/js/mix-console.js');
    const K = { tonic: 9, mode: 'minor' }, K2 = { tonic: 11, mode: 'minor' };
    const L = {
      tracks: [{ from: 0, to: 100, bpm: 122, key: K }, { from: 100, to: 200, bpm: 128, key: K2 }, { from: 200, to: 300, bpm: 122, key: K }],
      grid: { bpm: 122 }, events: [],
    };
    const ev = (kind, params, tracks, conf = 0.9, why = null) => ({ t: 100, beat: 200, kind, conf, params, tracks, why });
    const kinds = {
      transition: ev('transition', { bars: 16, onPhrase: true, fromBpm: 122, toBpm: 128, fromKey: K, toKey: K2 }, [1, 2]),
      cut: ev('cut', { bars: 0, onPhrase: true, fromBpm: 122, toBpm: 128, fromKey: K, toKey: K2 }, [1, 2]),
      bassSwap: ev('bassSwap', { dipBeats: 2 }, [1, 2]),
      loop: ev('loop', { period: 1, roll: false, long: true, beats: 8 }, [1]),
      echo: ev('echo', { period: 1, decayBars: 2 }, [1]),
      reverb: ev('reverb', { tailBars: 2 }, [1]),
      filter: ev('filter', { type: 'hp', dir: 'up', bars: 4 }, [1]),
      flanger: ev('flanger', { rateHz: 0.2 }, [1]),
      brake: ev('brake', { beats: 2 }, [1]),
      tempo: ev('tempo', { from: 122, to: 125, bars: 8 }, [1]),
      scratch: ev('scratch', { beats: 2 }, [1]),
    };
    const bad = /undefined|NaN|null/;
    for (const [k, e] of Object.entries(kinds)) {
      assert.ok(T.KIND_NAMES[k], 'nome del tipo ' + k);
      for (const conf of [0.9, 0.6, 0.3]) {
        const d = T.describe({ ...e, conf }, L);
        for (const f of ['title', 'detail', 'body']) assert.ok(typeof d[f] === 'string' && !bad.test(d[f]), k + ' ' + f + ': ' + d[f]);
        assert.ok(d.title && d.body, k + ': titolo e corpo');
      }
      // le mosse della console: ogni "say" della scaletta ha un testo con "di solito"
      const sc = C.eventScript(e, L);
      for (const st of sc.steps) {
        const t = T.stepText(st.say, e, L, sc.steps);
        assert.ok(t.title && t.body && !bad.test(t.title + t.body), k + '/' + st.say);
        assert.ok(/di solito/.test(t.body), k + '/' + st.say + ' manca "di solito": ' + t.body);
      }
    }
    // un passaggio di 16 battute fra 122 e 128 BPM
    const dt = T.describe({ ...kinds.transition, conf: 0.6, why: 'tempo' }, L);
    const all = dt.title + ' ' + dt.detail + ' ' + dt.body;
    assert.ok(/16 battute/.test(all) && /122/.test(all) && /128/.test(all), all);
    assert.ok(/4[,.]9/.test(dt.body) && /%/.test(dt.body), 'differenza di tempo in percentuale: ' + dt.body);
    assert.ok(/8A/.test(dt.detail) && /10A/.test(dt.detail), 'tonalità: ' + dt.detail);
    // sicurezza detta con onestà
    assert.ok(/probabil/.test(T.describe({ ...kinds.echo, conf: 0.6 }, L).body));
    assert.ok(!/probabil/.test(T.describe({ ...kinds.loop, params: { period: 0.25, roll: false, long: false, beats: 2 }, conf: 0.9 }, L).body), 'un loop sicuro non e probabile');
    assert.ok(/sicur/.test(T.describe({ ...kinds.loop, params: { period: 0.25, roll: false, long: false, beats: 2 }, conf: 0.9 }, L).body));
    // prima mossa dello script: dice che e probabile
    const sc = C.eventScript({ ...kinds.echo, conf: 0.6 }, L);
    assert.ok(/probabil/.test(T.stepText(sc.steps[0].say, { ...kinds.echo, conf: 0.6 }, L, sc.steps).body));
    // ---- giro di correzioni 1 ----
    {
      // period e in battiti, non in battute
      const per = { 0.25: 'un quarto di battito', 0.5: 'mezzo battito', 1: 'un battito', 2: '2 battiti', 4: '4 battiti', 8: '8 battiti' };
      for (const [pv, w] of Object.entries(per)) {
        const lp = { period: Number(pv), roll: false, long: Number(pv) >= 4, beats: 16 };
        const e1 = { ...kinds.echo, params: { period: Number(pv), decayBars: 2 } }, l1 = { ...kinds.loop, params: lp };
        assert.ok(T.describe(e1, L).body.includes(w), 'eco ' + pv + ': ' + T.describe(e1, L).body);
        assert.ok(T.describe(l1, L).body.includes(w), 'loop ' + pv + ': ' + T.describe(l1, L).body);
        assert.ok(T.describe(e1, L).detail.includes(w), 'eco detail ' + pv);
        assert.ok(T.describe(l1, L).detail.includes(w), 'loop detail ' + pv);
        for (const e of [e1, l1]) {
          const sc2 = C.eventScript(e, L), st = sc2.steps.find((x) => x.say === (e.kind === 'echo' ? 'echo' : 'loop'));
          assert.ok(T.stepText(st.say, e, L, sc2.steps).body.includes(w), 'stepText ' + e.kind + ' ' + pv);
          assert.ok(!/battut/.test((T.describe(e, L).detail + T.stepText(st.say, e, L, sc2.steps).body).replace(/(coda|circa|in|per|spegne in circa) \d+(,\d+)? battute/g, '')), 'nessuna battuta per il periodo ' + pv);
        }
      }
      // il perche non inventa una causa
      for (const why of ['tempo', 'key']) {
        const b = T.describe({ ...kinds.transition, conf: 0.6, why }, L).body;
        assert.ok(!/a lungo|per questo|non si sono/.test(b), why + ': ' + b);
        assert.ok(/può essere|potrebbe/.test(b), why + ' con cautela: ' + b);
      }
      assert.ok(/4,9 ?%/.test(T.describe({ ...kinds.transition, conf: 0.6, why: 'tempo' }, L).body));
      // filtro: chiude = (hp) === (up)
      const fw = { 'hp|up': ['toglie i bassi', 'bassi'], 'hp|down': ['riporta i bassi', 'bassi'], 'lp|down': ['toglie gli alti', 'alti'], 'lp|up': ['riporta gli alti', 'alti'] };
      for (const [k, [w]] of Object.entries(fw)) {
        const [type, dir] = k.split('|'), e = { ...kinds.filter, params: { type, dir, bars: 4 } };
        const wrong = w.startsWith('toglie') ? 'riporta' : 'toglie';
        const d = T.describe(e, L), sc3 = C.eventScript(e, L), st = T.stepText('filter', e, L, sc3.steps);
        assert.ok(d.body.includes(w) && !d.body.includes(wrong), k + ' describe: ' + d.body);
        assert.ok(st.body.includes(w) && !st.body.includes(wrong), k + ' stepText: ' + st.body);
      }
      // scratch: parole neutre
      const ss = C.eventScript(kinds.scratch, L), sct = T.stepText('scratch', kinds.scratch, L, ss.steps).body;
      assert.ok(!/non lo risuono|guardalo/.test(sct) && /di solito/.test(sct), sct);
      // niente fatti non misurati
      assert.ok(!/netto/.test(T.describe({ ...kinds.loop, conf: 0.9 }, L).body));
      const te = T.describe(kinds.tempo, L).body, ts = C.eventScript(kinds.tempo, L);
      assert.ok(!/nessuno|piano/.test(te + T.stepText('tempo', kinds.tempo, L, ts.steps).body), te);
      assert.ok(!/entra sotto/.test(T.describe(kinds.transition, L).body + T.stepText('faderIn', kinds.transition, L, []).body));
      const cs = C.eventScript(kinds.cut, L);
      assert.ok(!/EQ e fader/.test(T.stepText('end', kinds.cut, L, cs.steps).body), 'fine del taglio');
      const cutT = (op) => T.stepText('cut', { ...kinds.cut, params: { ...kinds.cut.params, onPhrase: op } }, L, cs.steps).body;
      assert.ok(/inizio frase/.test(cutT(true)) && !/inizio frase/.test(cutT(false)), 'taglio: inizio frase solo se onPhrase');
    }
    // ---- senza griglia (beat null, un tratto senza ritmo): niente frase né battute, la sovrapposizione in secondi ----
    {
      const ng = { ...kinds.transition, beat: null, params: { ...kinds.transition.params, onPhrase: null, overlapSec: 31.5 } };
      const ngCut = { ...kinds.cut, beat: null, params: { ...kinds.cut.params, onPhrase: null, overlapSec: 0 } };
      for (const conf of [0.9, 0.6]) {
        const d = T.describe({ ...ng, conf }, L), all = d.detail + ' ' + d.body;
        assert.ok(!/frase|battut/.test(all), 'passaggio senza griglia: ' + all);
        assert.ok(/31,5 secondi/.test(all), 'passaggio senza griglia, secondi: ' + all);
        const c = T.describe({ ...ngCut, conf }, L), allC = c.detail + ' ' + c.body;
        assert.ok(!/frase|battut/.test(allC), 'taglio senza griglia: ' + allC);
      }
      // la console: nessun numero di battute e nessun "come qui" / "a inizio frase" detto come fatto
      for (const e of [ng, ngCut]) {
        const sc = C.eventScript(e, L);
        for (const st of sc.steps) {
          const t = T.stepText(st.say, e, L, sc.steps).body;
          assert.ok(!/\d+(,\d+)? battut/.test(t) && !/come qui|, a inizio frase/.test(t), e.kind + '/' + st.say + ' senza griglia: ' + t);
          assert.ok(/di solito/.test(t) && !bad.test(t), e.kind + '/' + st.say + ': ' + t);
        }
      }
      // con la griglia resta tutto com'era
      assert.ok(/16 battute/.test(T.describe(kinds.transition, L).detail));
    }
    // un say sconosciuto non rompe nulla
    assert.deepStrictEqual(T.stepText('boh', kinds.echo, L, []), { title: '', body: '' });
    console.log('testi delle mosse: OK');
  }

  console.log('mix: OK');
})().catch((e) => { console.error(e); process.exit(1); });
