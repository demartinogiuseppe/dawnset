// Test dei brani suggeriti (suggest.js) e delle regole delle playlist intelligenti (smart.js).
const assert = require('assert');

(async () => {
  const { suggest, tempoDiff, playedTonight, reorder } = await import('../renderer/js/suggest.js');
  const { smartTracks, playStats, complete, KEYS } = await import('../renderer/js/smart.js');
  const now = Date.UTC(2026, 11, 21, 22), min = 60e3, day = 86400e3, K = (c) => KEYS.get(c);
  assert.strictEqual(KEYS.size, 24);
  assert.deepStrictEqual([...KEYS.keys()].slice(0, 4), ['1A', '1B', '2A', '2B']);

  // tempo: anche doppio e metà
  assert.ok(Math.abs(tempoDiff(128, 64)) < 1e-9 && Math.abs(tempoDiff(87, 174)) < 1e-9);
  assert.ok(Math.abs(tempoDiff(128, 125) - 0.024) < 1e-9);

  const T = [
    { id: 'ref', title: 'Ref', bpm: 124, key: K('8A'), genre: 'House' },
    { id: 'top', title: 'Top', bpm: 124.5, key: K('8A'), genre: 'house', rating: 5 },
    { id: 'near', title: 'Near', bpm: 126, key: K('9A') },
    { id: 'clash', title: 'Clash', bpm: 124, key: K('2B') },
    { id: 'fast', title: 'Fast', bpm: 140, key: K('8A') },
    { id: 'half', title: 'Half', bpm: 62, key: K('8B') },
    { id: 'raw', title: 'Raw', bpm: null },
    { id: 'done', title: 'Done', bpm: 124, key: K('8A') },
    { id: 'try', title: 'Try', bpm: 124, key: K('8A') },
    { id: 'gone', title: 'Gone', bpm: 124, key: K('8A') },
  ];
  const history = [
    { id: 'ref', at: now - 30 * day }, { id: 'fast', at: now - 30 * day + 5 * min },                      // un'altra sera: già mixati
    { id: 'near', at: now - 5 * 3600e3 },                                                                    // prima della pausa: altra serata
    { id: 'done', at: now - 20 * min, end: now - 10 * min }, { id: 'try', at: now - 9 * min, end: now - 9 * min + 10e3 }, { id: 'ref', at: now - 8 * min },
  ];
  assert.deepStrictEqual([...playedTonight(history, now)].sort(), ['done', 'ref']);
  assert.deepStrictEqual([...playedTonight(history, now + 4 * 3600e3)], [], 'dopo ore di pausa comincia un\'altra serata');
  const r = suggest({ track: T[0], bpm: 124, key: K('8A') }, T, { history, now, skip: (t) => t.id === 'gone' });
  const ids = r.list.map((x) => x.track.id);
  assert.strictEqual(ids[0], 'top');
  assert.deepStrictEqual([...ids].sort(), ['clash', 'fast', 'half', 'near', 'top', 'try']);   // fast: fuori tempo, ma già messo dopo questo
  assert.ok(ids.indexOf('near') < ids.indexOf('clash') && ids.indexOf('half') < ids.indexOf('clash'));
  assert.strictEqual(r.todo, 1);
  assert.ok(r.list.every((x) => x.score >= 0 && x.score <= 100));
  assert.ok(/già messo dopo/.test(r.list.find((x) => x.track.id === 'fast').why) && /stesso genere/.test(r.list[0].why));

  // riordino di una playlist: il primo resta, poi ogni volta il più adatto al precedente; i non analizzati in fondo
  const P = (id, bpm, key) => ({ id, title: id, bpm, key: key && K(key) });
  const ord = (list, h) => reorder(list, h).map((t) => t.id).join();
  const pl = [P('a', 124, '8A'), P('far', 140, '8A'), P('raw', null), P('d', 124, '2B'), P('c', 126, '9A'), P('b', 124.5, '8A')];
  assert.strictEqual(ord(pl), 'a,b,c,d,far,raw');
  assert.strictEqual(ord([P('x', 124, '8A'), P('y1', 124, '8A'), P('y2', 124, '8A')]), 'x,y1,y2', 'a parità resta l\'ordine di prima');
  assert.strictEqual(ord([P('x', 124, '8A'), P('y1', 124, '8A'), P('y2', 124, '8A')], [{ id: 'x', at: now - day }, { id: 'y2', at: now - day + 5 * min }]), 'x,y2,y1', 'brani già messi uno dopo l\'altro');
  assert.strictEqual(ord([P('solo', 120, '1A')]), 'solo');
  assert.strictEqual(ord([]), '');

  // playlist intelligenti
  const L = [
    { id: '1', title: 'Uno', artist: 'Àlfa', genre: 'Deep House', bpm: 122.04, year: 1999, rating: 4, duration: 300, key: K('8A'), addedAt: now - 2 * day, source: 'local' },
    { id: '2', title: 'Due', artist: 'Beta', genre: 'Techno', bpm: 130, duration: 400, key: K('9A'), addedAt: now - 40 * day, source: 'youtube', comment: 'finale' },
    { id: '3', title: 'Tre', artist: 'Beta', bpm: null, duration: 0, key: null, addedAt: now - 5 * day, source: 'local' },
  ];
  const stats = playStats([{ id: '2', at: now - 3 * day }, { id: '2', at: now - 50 * day }, { id: '1', at: now - 90 * day }, { id: '3', at: now, end: now + 5e3 }]);
  const run = (rules, extra = {}) => smartTracks({ match: 'all', rules, ...extra }, L, stats, now).map((t) => t.id).join('');
  const R = (field, op, value, value2) => ({ field, op, value, value2 });
  assert.strictEqual(run([R('genre', 'has', 'HOUSE')]), '1');
  assert.strictEqual(run([R('genre', 'not', 'house')]), '32');
  assert.strictEqual(run([R('artist', 'is', 'àlfa')]), '1');
  assert.strictEqual(run([R('bpm', 'between', '135', '122')]), '12');
  assert.strictEqual(run([R('bpm', 'max', '125,5')]), '1', 'la virgola vale come il punto; senza BPM non entra');
  assert.strictEqual(run([R('bpm', 'is', '122')]), '1');
  assert.strictEqual(run([R('rating', 'min', '3')]), '1');
  assert.strictEqual(run([R('rating', 'is', '0')]), '32');
  assert.strictEqual(run([R('key', 'compat', '8A')]), '12');
  assert.strictEqual(run([R('key', 'is', '9A')]), '2');
  assert.strictEqual(run([R('played', 'in', '7')]), '2');
  assert.strictEqual(run([R('played', 'out', '30')]), '13', 'mai suonato (o solo provato) vale come non suonato');
  assert.strictEqual(run([R('plays', 'is', '0')]), '3');
  assert.strictEqual(run([R('added', 'in', '7')]), '13');
  assert.strictEqual(run([R('source', 'not', 'local')]), '2');
  assert.strictEqual(run([R('minutes', 'min', '6')]), '2');
  assert.strictEqual(run([R('genre', 'has', 'house'), R('comment', 'has', 'fin')]), '');
  assert.strictEqual(run([R('genre', 'has', 'house'), R('comment', 'has', 'fin')], { match: 'any' }), '12');
  assert.strictEqual(run([R('bpm', 'min', '1'), R('genre', 'has', ' ')], { order: 'most' }), '21', 'la regola vuota non conta');
  assert.strictEqual(run([R('duration', 'min', '1')]), '', 'campo che non esiste');
  assert.strictEqual(run([R('plays', 'min', '0')], { order: 'least', limit: 2 }), '31');
  assert.ok(!complete(R('bpm', 'between', '120', '')) && complete(R('plays', 'min', '0')));
  console.log('smart-suggest: ok');
})().catch((e) => { console.error(e); process.exit(1); });
