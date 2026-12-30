// Test del rilevamento BPM/griglia su segnali sintetici (bande già separate, sr 11025 come nell'app).
const assert = require('assert');

function synth(bpm, offset, seconds, sr = 11025, seed = 1) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff * 2 - 1; };
  const n = Math.floor(seconds * sr);
  const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
  const beat = 60 / bpm;
  for (let i = 0; i < n; i++) { low[i] = 0.02 * rnd(); mid[i] = 0.03 * rnd(); high[i] = 0.05 * rnd(); }
  for (let k = 0, t = offset; t < seconds; k++, t = offset + k * beat) {
    const a = Math.floor(t * sr);
    for (let j = 0; j < sr * 0.18 && a + j < n; j++) {               // cassa
      const tt = j / sr;
      low[a + j] += Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 14);
    }
    if (k % 2 === 1) for (let j = 0; j < sr * 0.12 && a + j < n; j++) mid[a + j] += 0.5 * rnd() * Math.exp(-j / sr * 25); // rullante
    const h = Math.floor((t + beat / 2) * sr);                          // charleston in levare
    for (let j = 0; j < sr * 0.05 && h + j < n; j++) high[h + j] += 0.4 * rnd() * Math.exp(-j / sr * 60);
  }
  return { low, mid, high, sr };
}

(async () => {
  const { analyzeBands } = await import('../renderer/js/analysis-core.js');
  const cases = [
    { bpm: 128, offset: 0.25 },
    { bpm: 124, offset: 0.61 },
    { bpm: 95, offset: 0.1 },
    { bpm: 140, offset: 0.33 },
    { bpm: 100.5, offset: 0.05 },
    { bpm: 174, offset: 0.2 },
  ];
  let failed = 0;
  for (const c of cases) {
    const t0 = Date.now();
    const r = analyzeBands(synth(c.bpm, c.offset, 90));
    const beat = 60 / c.bpm;
    let dOff = Math.abs(((r.offset - c.offset) % beat + beat) % beat);
    dOff = Math.min(dOff, beat - dOff);
    const ok = Math.abs(r.bpm - c.bpm) < 0.05 && dOff < 0.012;
    if (!ok) failed++;
    console.log(`${ok ? 'OK ' : 'ERR'} atteso ${c.bpm} @${c.offset}s -> ${r.bpm} @${r.offset.toFixed(4)}s (err griglia ${(dOff * 1000).toFixed(1)} ms, ${Date.now() - t0} ms)`);
  }
  const silent = analyzeBands({ low: new Float32Array(11025 * 5), mid: new Float32Array(11025 * 5), high: new Float32Array(11025 * 5), sr: 11025 });
  assert.strictEqual(silent.bpm, null, 'un brano troppo corto non deve avere BPM');
  console.log('OK  brano corto -> BPM null');
  if (failed) { console.error(`${failed} casi falliti`); process.exit(1); }
  console.log('Tutti i test BPM superati');
})();
