// Test del TRIM automatico (renderer/js/analysis-core.js): il livello di un brano ignora i silenzi, e il trim
// che ne deriva porta il brano al livello di riferimento, con il limite di ±12 dB della manopola.
const assert = require('assert');

(async () => {
  const A = await import('../renderer/js/analysis-core.js');
  const sr = 11025;

  // sinusoide a ampiezza 0,1: RMS = 0,1 / √2 → -23,0 dB
  const tone = (secs, amp) => Float32Array.from({ length: Math.round(sr * secs) }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / sr));
  const db = A.trackLevelDb(tone(3, 0.1), sr);
  assert.ok(Math.abs(db - 20 * Math.log10(0.1 / Math.SQRT2)) < 0.05, `livello di un tono: ${db}`);

  // solo silenzio: nessun livello
  assert.strictEqual(A.trackLevelDb(new Float32Array(sr * 3), sr), null, 'silenzio: null');

  // metà silenzio: il livello è quello della parte suonata (i blocchi sotto -50 dBFS non contano)
  const half = new Float32Array(sr * 4); half.set(tone(2, 0.1), sr * 2);
  assert.ok(Math.abs(A.trackLevelDb(half, sr) - db) < 0.05, 'il silenzio non abbassa la media');

  // brano più corto di un secondo: usa tutto il segnale
  assert.ok(Math.abs(A.trackLevelDb(tone(0.5, 0.1), sr) - db) < 0.05, 'brano corto');

  // trim: 0 al livello di riferimento (-14 dB), ±1 agli estremi della manopola
  assert.strictEqual(A.LEVEL_TARGET_DB, -14);
  assert.ok(Math.abs(A.autoTrimValue(-14)) < 1e-9, 'a -14 dB non si tocca nulla');
  assert.ok(Math.abs(A.autoTrimValue(-26) - 1) < 1e-9, 'brano piano (-26 dB): +12 dB');
  assert.ok(Math.abs(A.autoTrimValue(-8) - (-0.5)) < 1e-9, 'brano forte (-8 dB): -6 dB');
  assert.strictEqual(A.autoTrimValue(-40), 1, 'oltre il limite: si ferma a +12 dB');
  assert.strictEqual(A.autoTrimValue(0), -1, 'oltre il limite: si ferma a -12 dB');
  assert.strictEqual(A.autoTrimValue(null), 0, 'senza analisi: trim neutro');

  console.log('auto-level: OK');
})().catch((e) => { console.error(e); process.exit(1); });
