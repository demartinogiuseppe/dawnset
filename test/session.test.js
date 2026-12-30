// Test dell'istantanea della serata vista dall'interfaccia (renderer/js/session.js): cosa si salva, come si ritrovano i brani.
const assert = require('assert');

(async () => {
  const { snapshotOf, planRestore, restoreMessage, settleAll } = await import('../renderer/js/session.js');

  const tr = { id: 't1', path: 'C:/m/uno.wav', title: 'Uno' };
  const app = {
    deckCount: 2,
    engine: {
      deck: { A: { pos: 12.5, playing: 1 }, B: { pos: 3, playing: 0 }, C: { pos: 0, playing: 0 }, D: { pos: 0, playing: 0 } }, params: new Map([['xf', 0.3]]),
      channels: { A: { cueOn: true }, B: { cueOn: false }, C: { cueOn: false }, D: { cueOn: false } },
      colorType: 2, xfCurve: 'cut', masterCue: true, talkOver: false,
      bfx: { type: 3, ch: 0, on: true, depth: 0.7, beatIdx: 4, manualMs: null, tapBpm: 126, other: 'no' },
    },
    sync: { masterId: 'B' },
    sequencer: { playing: true },
    decks: {
      A: { track: tr, loading: false, pitch: 3, pitchRange: 10, keylock: false, loop: { on: false, in: null, out: null, beats: 4 }, stems: { state: 'ready', file: 'C:/s/uno', on: [true, false, true, true] },
        sync: true, syncCorr: 0.012, stemFx: [{ on: true }, { on: false }, { on: false }, { on: true }] },
      B: { track: { id: 't2', path: 'C:/m/due.wav', title: 'Due' }, loading: true },
      C: { track: null }, D: { track: null },
    },
    controls: { xf: { value: 0.3 }, 'A.fader': { value: 0.6 }, strano: { value: NaN } },
    recorder: { on: true, paths: ['C:/r/1.wav'], t0: 1000 },
  };
  const s = snapshotOf(app);
  assert.deepStrictEqual(s.decks.A, { trackId: 't1', path: 'C:/m/uno.wav', title: 'Uno', pos: 12.5, playing: true, pitch: 3, pitchRange: 10, keylock: false,
    loop: { on: false, in: null, out: null, beats: 4 }, stems: { ready: true, file: 'C:/s/uno', on: [true, false, true, true] },
    sync: true, syncCorr: 0.012, stemFxOn: [true, false, false, true] });
  assert.strictEqual(s.decks.B, null);   // si stava caricando: alla ripresa il deck resta vuoto
  assert.strictEqual(s.decks.C, null);
  assert.deepStrictEqual(s.controls, { xf: 0.3, 'A.fader': 0.6 });
  assert.deepStrictEqual(s.params, [['xf', 0.3]]);
  assert.deepStrictEqual(s.rec, { on: true, paths: ['C:/r/1.wav'], t0: 1000 });
  assert.strictEqual(s.deckCount, 2);
  assert.strictEqual(s.syncMaster, 'B');
  // CUE dei canali, COLOR FX, curva del crossfader, MASTER CUE, TALK OVER, BEAT FX, sequencer: lo schermo li riprende
  assert.deepStrictEqual(s.mix, { cue: { A: true, B: false, C: false, D: false }, colorType: 2, xfCurve: 'cut', masterCue: true, talkOver: false,
    bfx: { type: 3, ch: 0, on: true, depth: 0.7, beatIdx: 4, manualMs: null, tapBpm: 126 }, seq: true });
  assert.strictEqual(s.v, 1);
  // l'istantanea passa dal processo principale: deve restare un oggetto semplice
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s)), s);

  // ripresa: per id, poi per percorso; i mancanti per titolo
  const snap = { decks: { A: { trackId: 't1', path: 'x', title: 'Uno' }, B: { trackId: 'vecchio', path: 'C:/m/due.wav', title: 'Due' }, C: { trackId: 'via', path: 'C:/m/tre.wav', title: 'Tre' }, D: null } };
  const r = planRestore(snap, [tr, { id: 't2', path: 'C:/m/due.wav', title: 'Due' }]);
  assert.deepStrictEqual(r.items.map((x) => [x.id, x.track.id]), [['A', 't1'], ['B', 't2']]);
  assert.strictEqual(r.items[0].st, snap.decks.A);
  assert.deepStrictEqual(r.missing, ['Tre']);
  // senza titolo: il nome del file
  assert.deepStrictEqual(planRestore({ decks: { A: { trackId: 'x', path: 'C:/m/Senza titolo.mp3' } } }, []).missing, ['Senza titolo.mp3']);

  assert.strictEqual(restoreMessage('app', []), "Dawnset si era chiuso male: ho rimesso i brani dov'erano. Premi PLAY per ripartire");
  assert.strictEqual(restoreMessage('ui', []), 'La finestra si era chiusa: la musica non si è fermata');
  assert.strictEqual(restoreMessage('ui', ['Tre', 'Quattro']), 'La finestra si era chiusa: la musica non si è fermata (non trovati: Tre, Quattro)');
  // avvio: si aspetta che finiscano tutti (libreria compresa) anche se uno sbaglia subito
  let libraryDone = false;
  const err = await settleAll([Promise.reject(new Error('MIDI non disponibile')), new Promise((r) => setTimeout(() => { libraryDone = true; r(); }, 50))]);
  assert.strictEqual(libraryDone, true);
  assert.strictEqual(err.message, 'MIDI non disponibile');
  assert.strictEqual(await settleAll([Promise.resolve(1)]), null);
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
