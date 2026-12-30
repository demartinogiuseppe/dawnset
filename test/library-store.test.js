// Test della libreria su disco (library-store.js): copie di sicurezza, file rovinato, salvataggi insieme, ripristino.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { libraryStore, KEEP } = require('../library-store.js');

const lib = (n) => ({ version: 2, tracks: Array.from({ length: n }, (_, i) => ({ id: `t${i}` })), playlists: [{ id: 'p', name: 'Serata', trackIds: ['t0'] }] });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-lib-'));
let k = 0;
const fresh = () => { const d = path.join(root, String(k++)); fs.mkdirSync(d); return d; };
const copies = (d) => (fs.existsSync(path.join(d, 'backup')) ? fs.readdirSync(path.join(d, 'backup')) : []);

(async () => {
  // prima volta: vuota, senza avvisi
  let d = fresh();
  assert.deepStrictEqual(await libraryStore(d).load(), { tracks: [] });

  // una copia al giorno
  await libraryStore(d).save(lib(20));
  await libraryStore(d).load();
  await libraryStore(d).load();
  assert.strictEqual(copies(d).length, 1, 'una sola copia nello stesso giorno');

  // file rovinato (scritto a metà): si torna alla copia, quello rovinato resta da parte
  fs.writeFileSync(path.join(d, 'library.json'), '{"tracks":[{"id":"t0"');
  let r = await libraryStore(d).load();
  assert.strictEqual(r.tracks.length, 20);
  assert.strictEqual(r.playlists[0].name, 'Serata');
  assert.ok(r.recovered);
  assert.ok(fs.readdirSync(d).some((f) => f.startsWith('library-illeggibile-')));
  assert.strictEqual((await libraryStore(d).load()).recovered, undefined, 'dopo il recupero il file è di nuovo buono');

  // anche un file vuoto o con dentro altro è rovinato; una copia rovinata si salta
  fs.writeFileSync(path.join(d, 'library.json'), '');
  fs.writeFileSync(path.join(d, 'backup', 'library-2099-01-01-000000.json'), 'rotta');
  assert.strictEqual((await libraryStore(d).load()).tracks.length, 20);

  // rovinato e senza copie: lo si dice
  d = fresh();
  fs.writeFileSync(path.join(d, 'library.json'), 'null');
  assert.deepStrictEqual(await libraryStore(d).load(), { tracks: [], unreadable: true });

  // sparisce metà libreria: prima si fa una copia; una modifica normale non ne fa
  d = fresh();
  let s = libraryStore(d);
  await s.save(lib(30));
  await s.save(lib(29));
  assert.strictEqual(copies(d).length, 0);
  await s.save(lib(3));
  assert.strictEqual(copies(d).length, 1);
  const [c] = await s.list();
  assert.strictEqual(c.tracks, 29);

  // ripristino: torna la copia, e quella di prima finisce fra le copie
  await new Promise((ok) => setTimeout(ok, 1100));
  await s.restore(c.name);
  assert.strictEqual((await s.load()).tracks.length, 29);
  assert.deepStrictEqual((await s.list()).map((x) => x.tracks), [3, 29]);
  await assert.rejects(s.restore('../library.json'));

  // salvataggi lanciati insieme: vince l'ultimo e il file resta buono
  await Promise.all([31, 32, 33, 34].map((n) => s.save(lib(n))));
  assert.strictEqual((await s.load()).tracks.length, 34);

  // le copie vecchie si tolgono
  for (let i = 10; i < 40; i++) fs.writeFileSync(path.join(d, 'backup', `library-2020-01-${String(i % 28 + 1).padStart(2, '0')}-0000${i}.json`), JSON.stringify(lib(1)));
  await s.save(lib(2));
  assert.strictEqual(copies(d).length, KEEP);
  assert.ok((await s.list()).some((x) => x.tracks === 34), 'la copia più recente resta');

  fs.rmSync(root, { recursive: true, force: true });
  console.log('library-store: ok');
})().catch((e) => { console.error(e); process.exit(1); });
