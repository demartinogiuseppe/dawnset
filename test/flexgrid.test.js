// Test della griglia flessibile: brani sintetici con il tempo che cambia (rampa, salto, oscillazione "dal vivo")
// devono avere una griglia che cade sui beat veri; quelli a tempo costante devono restare con la griglia fissa.
// Poi le operazioni sulla griglia (renderer/js/grid.js): conversioni tempo ↔ beat, PIN, UNPIN.
const assert = require('assert');

// bande come nell'app (11025 Hz): cassa su ogni beat, rullante sui pari, charleston in levare
function synthBeats(times, seconds, sr = 11025, seed = 3) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s / 0x7fffffff) * 2 - 1; };
  const n = Math.floor(seconds * sr);
  const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
  for (let i = 0; i < n; i++) { low[i] = 0.02 * rnd(); mid[i] = 0.03 * rnd(); high[i] = 0.05 * rnd(); }
  times.forEach((t, k) => {
    const a = Math.floor(t * sr), len = (times[k + 1] || t + 0.5) - t;
    for (let j = 0; j < sr * 0.18 && a + j < n; j++) {
      const tt = j / sr;
      low[a + j] += Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 14);
    }
    if (k % 2 === 1) for (let j = 0; j < sr * 0.12 && a + j < n; j++) mid[a + j] += 0.5 * rnd() * Math.exp((-j / sr) * 25);
    const h = Math.floor((t + len / 2) * sr);
    for (let j = 0; j < sr * 0.05 && h + j < n; j++) high[h + j] += 0.4 * rnd() * Math.exp((-j / sr) * 60);
  });
  return { low, mid, high, sr };
}

// istanti dei beat con il tempo dato in funzione del tempo
function beatTimes(bpmOf, start, seconds) {
  const out = [];
  for (let t = start; t < seconds; t += 60 / bpmOf(t)) out.push(t);
  return out;
}

(async () => {
  const { analyzeBands } = await import('../renderer/js/analysis-core.js');
  const G = await import('../renderer/js/grid.js');
  let failed = 0;
  const check = (ok, msg) => { console.log(`${ok ? 'OK ' : 'ERR'} ${msg}`); if (!ok) failed++; };

  const SEC = 120;
  const cases = [
    { name: 'rampa 120 → 128', bpm: (t) => 120 + (8 * t) / SEC },
    { name: 'salto 124 → 130 a 60 s', bpm: (t) => (t < 60 ? 124 : 130) },
    { name: 'dal vivo 122 ± 2', bpm: (t) => 122 + 2 * Math.sin((2 * Math.PI * t) / 30) },
  ];
  for (const c of cases) {
    const times = beatTimes(c.bpm, 0.3, SEC);
    const t0 = Date.now();
    const r = analyzeBands(synthBeats(times, SEC));
    const g = { bpm: r.bpm, offset: r.offset, anchors: r.anchors || [] };
    let worst = 0, skips = 0;
    const inner = times.filter((t) => t > 2 && t < SEC - 2);
    let prev = null;
    for (const t of inner) {
      const b = G.beatAt(g, t), k = Math.round(b);
      worst = Math.max(worst, Math.abs(G.timeAt(g, k) - t));
      if (prev != null && k - prev !== 1) skips++;
      prev = k;
    }
    check(G.isFlex(g) && worst < 0.02 && skips === 0,
      `${c.name}: ${r.anchors ? r.anchors.length : 0} punti, BPM medio ${r.bpm}, errore massimo ${(worst * 1000).toFixed(1)} ms, beat saltati ${skips} (${Date.now() - t0} ms)`);
  }

  // a tempo costante la griglia deve restare fissa (nessun punto)
  for (const bpm of [128, 95.5, 174]) {
    const times = beatTimes(() => bpm, 0.2, 90);
    const r = analyzeBands(synthBeats(times, 90, 11025, 9));
    check(r.anchors == null && Math.abs(r.bpm - bpm) < 0.05, `costante ${bpm}: griglia fissa (${r.bpm}, punti: ${r.anchors ? r.anchors.length : 0})`);
  }

  // ---- operazioni sulla griglia ----
  const fixed = { bpm: 120, offset: 0.1, anchors: [] };
  assert.strictEqual(G.timeAt(fixed, 4), 2.1);
  assert.strictEqual(G.beatAt(fixed, 2.1), 4);
  // PIN su una griglia fissa: il beat 0 resta, il beat 8 va dove si dice → nuovo tempo
  const p1 = G.pinBeat(fixed, 4.2);   // beat 8 era a 4.1
  check(G.isFlex(p1) && Math.abs(G.timeAt(p1, 8) - 4.2) < 1e-9 && Math.abs(G.timeAt(p1, 0) - 0.1) < 1e-9, 'PIN: beat 8 spostato a 4,2 s, beat 0 fermo');
  // secondo PIN più avanti: cambia solo il tratto fra i due punti vicini
  const p2 = G.pinBeat(p1, 8.2);      // beat 16 secondo p1 è a 8.3 → diventa 8.2
  check(Math.abs(G.timeAt(p2, 16) - 8.2) < 1e-9 && Math.abs(G.timeAt(p2, 8) - 4.2) < 1e-9 && Math.abs(G.timeAt(p2, 0) - 0.1) < 1e-9, 'PIN: secondo punto, i precedenti restano');
  check(Math.abs(G.bpmAt(p2, 6) - 120) < 1e-9 && Math.abs(G.bpmAt(p2, 2) - 60 / (4.1 / 8)) < 1e-9, 'tempo locale per tratto');
  check(Math.abs(G.beatAt(p2, G.timeAt(p2, 11.5)) - 11.5) < 1e-9, 'beatAt e timeAt sono inverse');
  // dopo l'ultimo punto il tempo continua quello dell'ultimo tratto
  check(Math.abs(G.timeAt(p2, 24) - 12.2) < 1e-9, 'dopo l\'ultimo punto continua l\'ultimo tempo');
  // un PIN troppo vicino a un altro punto viene rifiutato
  check(G.pinBeat(p2, 4.23) === null || Math.abs(G.timeAt(G.pinBeat(p2, 4.23), 8) - 4.23) < 1e-9, 'PIN vicino a un punto: rifiutato o sostituisce lo stesso beat');
  // UNPIN: tolto il punto centrale, il tratto 0..16 torna dritto
  const u = G.unpinNear(p2, 4.3);
  check(u.anchors.length === 2 && Math.abs(G.timeAt(u, 8) - (0.1 + 8.1 / 2)) < 1e-9, 'UNPIN: tolto il punto più vicino');
  const u2 = G.unpinNear(u, 0.1);
  check(!G.isFlex(u2) && u2.bpm > 0, `UNPIN fino all'ultimo: griglia fissa a ${u2.bpm} BPM`);
  // PIN sul beat 0 di una griglia fissa: è solo uno spostamento
  const sh = G.pinBeat(fixed, 0.13);
  check(!G.isFlex(sh) && Math.abs(sh.offset - 0.13) < 1e-9, 'PIN sul beat 0: sposta la griglia');
  // da flessibile a fissa con il tempo del punto
  const fl = G.flattenAt(p2, 6);
  check(!G.isFlex(fl) && Math.abs(fl.bpm - 120) < 0.01, `ritorno a griglia fissa: ${fl.bpm} BPM`);

  if (failed) { console.error(`${failed} verifiche fallite`); process.exit(1); }
  console.log('Tutti i test della griglia flessibile superati');
})();
