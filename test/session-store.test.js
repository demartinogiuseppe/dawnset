// Test dell'istantanea della serata su disco (session-store.js): chiusa bene / male, file rovinato, salvataggi ravvicinati.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sessionStore, bootMode } = require('../session-store.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-sessione-'));
let k = 0;
const fresh = () => { const d = path.join(root, String(k++)); fs.mkdirSync(d); return d; };
const read = (d) => JSON.parse(fs.readFileSync(path.join(d, 'sessione.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const snapT = { v: 1, decks: { A: { trackId: 't1', pos: 12.5 }, B: null, C: null, D: null } };
const snapE = { v: 1, decks: { A: null, B: null, C: null, D: null } };

(async () => {
  // prima volta: niente da riprendere
  const d = fresh();
  assert.deepStrictEqual(await sessionStore(d).boot(), { unclean: false, snap: null });

  // chiusa male con un brano sul deck: si riprende
  let s = sessionStore(d, { throttleMs: 50 });
  await s.boot(); s.save(snapT); await s.flush();
  assert.deepStrictEqual(await sessionStore(d).boot(), { unclean: true, snap: snapT });

  // chiusa bene: niente
  s = sessionStore(d); await s.boot(); s.save(snapT); await s.flush(); s.markClean();
  assert.deepStrictEqual(await sessionStore(d).boot(), { unclean: false, snap: null });

  // chiusa male ma senza brani: niente da riprendere
  const d2 = fresh();
  s = sessionStore(d2); await s.boot(); s.save(snapE); await s.flush();
  assert.strictEqual((await sessionStore(d2).boot()).unclean, false);

  // file rovinato (corrente staccata mentre si scriveva): nessun errore, e il salvataggio dopo funziona
  const d3 = fresh();
  fs.writeFileSync(path.join(d3, 'sessione.json'), '{"v":1,"runn');
  s = sessionStore(d3);
  assert.deepStrictEqual(await s.boot(), { unclean: false, snap: null });
  s.save(snapT); await s.flush();
  assert.deepStrictEqual(read(d3).snap, snapT);

  // salvataggi ravvicinati: subito il primo, poi solo l'ultimo alla fine della finestra
  const d4 = fresh();
  s = sessionStore(d4, { throttleMs: 100 }); await s.boot();
  s.save({ ...snapT, n: 1 }); await sleep(20); assert.strictEqual(read(d4).snap.n, 1);
  s.save({ ...snapT, n: 2 }); s.save({ ...snapT, n: 3 }); await sleep(20); assert.strictEqual(read(d4).snap.n, 1);
  await sleep(150); assert.strictEqual(read(d4).snap.n, 3);
  // nessun file temporaneo rimasto
  assert.deepStrictEqual(fs.readdirSync(d4), ['sessione.json']);

  // chiusa bene, poi Dawnset si blocca nei primi secondi della riapertura: la volta dopo i brani di ieri non tornano
  const d5 = fresh();
  s = sessionStore(d5); await s.boot(); s.save(snapT); await s.flush(); s.markClean();
  await sessionStore(d5).boot();   // riaperta e chiusa male prima della prima istantanea
  assert.deepStrictEqual(await sessionStore(d5).boot(), { unclean: false, snap: null });

  // come parte la finestra: 'ui' solo col motore di prima ancora vivo e con la scheda aperta
  const ok = 'E open ok shared 48000 480 10 22 ""';
  const base = { uiReload: true, engineAlive: true, samePid: true, openLine: ok, unclean: false, appBootUsed: false };
  assert.strictEqual(bootMode(base), 'ui');
  assert.strictEqual(bootMode({ ...base, openLine: undefined }), null);                    // scheda mai aperta
  assert.strictEqual(bootMode({ ...base, openLine: 'E open fail "x"' }), null);
  assert.strictEqual(bootMode({ ...base, samePid: false }), null);                       // motore ripartito vuoto
  assert.strictEqual(bootMode({ ...base, engineAlive: false }), null);
  assert.strictEqual(bootMode({ ...base, uiReload: false }), null);
  assert.strictEqual(bootMode({ ...base, uiReload: false, unclean: true }), 'app');
  assert.strictEqual(bootMode({ ...base, uiReload: false, unclean: true, appBootUsed: true }), null);
  assert.strictEqual(bootMode({ ...base, samePid: false, unclean: true }), 'app');

  fs.rmSync(root, { recursive: true, force: true });
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
