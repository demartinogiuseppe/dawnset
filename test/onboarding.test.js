// Test dell'accoglienza al primo avvio (renderer/js/onboarding-steps.js): passi del tour, controlli e scelta dei brani.
const assert = require('assert');

(async () => {
  const { TOUR, DJ_STEPS, pickPair, pickPairs } = await import('../renderer/js/onboarding-steps.js');

  assert.deepStrictEqual(TOUR.map((s) => s.id), ['playA', 'wave', 'eq', 'cue', 'playB', 'syncB', 'xfade', 'automix', 'library']);
  assert.deepStrictEqual(DJ_STEPS, ['audio', 'console', 'library', 'tools', 'ready']);
  for (const s of TOUR) assert.ok(s.target && s.text, s.id);

  const st = (o = {}) => ({ A: { playing: false, sync: false, loaded: true }, B: { playing: false, sync: false, loaded: true }, xf: 0, ...o });
  const step = (id) => TOUR.find((s) => s.id === id);
  assert.strictEqual(step('playA').check(st()), false);
  assert.strictEqual(step('playA').check(st({ A: { playing: true } })), true);
  // A già in play non fa saltare il passo di B
  assert.strictEqual(step('playB').check(st({ A: { playing: true }, B: { playing: false } })), false);
  assert.strictEqual(step('playB').check(st({ B: { playing: true } })), true);
  assert.strictEqual(step('syncB').check(st({ B: { playing: true, sync: false } })), false);
  assert.strictEqual(step('syncB').check(st({ B: { playing: true, sync: true } })), true);
  assert.strictEqual(step('xfade').check(st({ xf: 0.6 })), false);
  assert.strictEqual(step('xfade').check(st({ xf: 0.9 })), true);
  assert.ok(!step('wave').check, 'i passi che spiegano vanno avanti con il tasto Avanti');

  const t = (id, bpm, duration) => ({ id, bpm, duration });
  const pair = pickPair([t('a', 138, 171), t('b', 128, 187), t('c', 131, 205), t('d', 128, 180), t('e', 125, 13550), t('f', 128, 90)]);
  assert.deepStrictEqual(pair.map((x) => x.id).sort(), ['b', 'd']);
  assert.strictEqual(pickPair([t('a', 128, 200)]), null);
  assert.strictEqual(pickPair([t('a', 120, 200), t('b', 130, 200)]), null, 'tempi troppo lontani');
  assert.strictEqual(pickPair([t('a', null, 200), t('b', 128, 200)]), null, 'senza BPM non si sceglie');

  // tutte le coppie buone, la più vicina prima: se un download fallisce si prova la successiva
  const all = pickPairs([t('a', 128, 200), t('b', 129, 200), t('c', 140, 200), t('d', 128, 200)]);
  assert.deepStrictEqual(all.map((p) => p.map((x) => x.id).join('')), ['ad', 'ab', 'bd']);
  assert.deepStrictEqual(pickPairs([]), []);

  console.log('onboarding: tutti i test passati');
})().catch((e) => { console.error(e); process.exit(1); });
