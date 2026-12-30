// Test delle playlist di streaming e di Audius (renderer/js/streaming.js e streaming-main.js).
const assert = require('assert');

(async () => {
  const { parseCsv, clean, matchScore, bestMatch, MATCH_MIN, audiusTrack, jamendoTrack, licenseName, gigUse } = await import('../renderer/js/streaming.js');

  // ---------- CSV ----------
  // TuneMyMusic
  let r = parseCsv('Track name,Artist name,Album,Playlist name,Type,ISRC\r\nOne More Time,Daft Punk,Discovery,Venerdì,Playlist,GBDUW0000053\r\n"Hello, World",Uno,,Venerdì,Playlist,\r\n', 'x.csv');
  assert.strictEqual(r.name, 'Venerdì');
  assert.deepStrictEqual(r.items[0], { title: 'One More Time', artist: 'Daft Punk', album: 'Discovery', isrc: 'GBDUW0000053' });
  assert.strictEqual(r.items[1].title, 'Hello, World');

  // Exportify: tutto tra virgolette, più artisti nella stessa cella, durata in ms, virgolette doppie dentro
  r = parseCsv('"Track URI","Track Name","Artist Name(s)","Album Name","Duration (ms)","ISRC"\n"spotify:track:1","Delilah (pull me out of this)","Fred again.., Delilah Montagu","USB","365000","GBAHS2200001"\n"spotify:track:2","Il ""vero"" brano","Due","","185500",""\n', 'Serata di prova.csv');
  assert.strictEqual(r.name, 'Serata di prova');
  assert.strictEqual(r.items.length, 2);
  assert.strictEqual(r.items[0].artist, 'Fred again.., Delilah Montagu');
  assert.strictEqual(r.items[0].duration, 365);
  assert.strictEqual(r.items[1].title, 'Il "vero" brano');
  assert.strictEqual(r.items[1].duration, 185.5);

  // Soundiiz con BOM e punto e virgola, durata mm:ss, righe vuote e righe senza titolo saltate
  r = parseCsv('\uFEFFtitle;artist;album;duration\nBrano A;Artista A;;3:10\n\n;Senza titolo;;\nBrano B;Artista B;Album B;200\n', 'lista.csv');
  assert.strictEqual(r.name, 'lista');
  assert.deepStrictEqual(r.items.map((x) => [x.title, x.duration]), [['Brano A', 190], ['Brano B', 200]]);
  assert.throws(() => parseCsv('a,b\n1,2\n', 'x.csv'), /titolo/);

  // ---------- confronto ----------
  assert.strictEqual(clean('Delilah (pull me out of this) - Radio Edit'), 'delilah');
  assert.strictEqual(clean('Perché [Extended Mix]'), 'perche');
  assert.strictEqual(clean('One More Time (feat. Romanthony)'), 'one more time');
  const want = { title: 'Delilah (pull me out of this)', artist: 'Fred again..', duration: 365 };
  const same = { title: 'Delilah (pull me out of this)', artist: 'Fred again..', duration: 364 };
  const radio = { title: 'Delilah (pull me out of this) - Radio Edit', artist: 'Fred again..', duration: 190 };
  const yt = { title: 'Fred again.. - Delilah (pull me out of this) [Official Audio]', artist: 'Fred again..', duration: 366 };
  const other = { title: 'Delilah', artist: 'Queen', duration: 214 };
  assert.ok(matchScore(want, same) >= 0.9);
  assert.ok(matchScore(want, radio) < matchScore(want, same));
  assert.ok(matchScore(want, yt) >= MATCH_MIN, 'su YouTube l\'artista sta nel titolo');
  assert.ok(matchScore(want, { ...same, duration: 0 }) >= MATCH_MIN, 'durata sconosciuta: non fa perdere');
  assert.ok(matchScore(want, other) < MATCH_MIN);
  assert.strictEqual(bestMatch(want, [radio, other, same]).cand, same);
  assert.strictEqual(bestMatch(want, [other]), null);
  // titoli non latini: non diventano vuoti (due vuoti sarebbero "uguali")
  assert.ok(matchScore({ title: 'Кино', artist: 'Виктор Цой' }, { title: '夜に駆ける', artist: 'YOASOBI' }) < MATCH_MIN);
  assert.ok(matchScore({ title: 'Группа крови', artist: 'Кино' }, { title: 'Группа крови', artist: 'Кино' }) >= 0.9);
  assert.ok(matchScore({ title: 'Группа крови', artist: 'Кино' }, { title: 'Звезда по имени Солнце', artist: 'Кино' }) < MATCH_MIN);
  // libreria grande: il confronto di una playlist non deve bloccare l'interfaccia
  const big = Array.from({ length: 10000 }, (_, i) => ({ title: `Brano numero ${i} (Original Mix)`, artist: `Artista ${i % 700}`, duration: 200 + (i % 90) }));
  const t0 = performance.now();
  for (let r = 0; r < 20; r++) bestMatch({ title: `Brano numero ${r * 37}`, artist: `Artista ${(r * 37) % 700}`, duration: 210 }, big);
  const ms = performance.now() - t0;
  assert.ok(ms < 300, `confronto lento: ${ms.toFixed(0)} ms per 20 righe su 10.000 brani`);
  // più artisti nella cella del CSV: ne basta uno
  assert.ok(matchScore({ title: 'Delilah (pull me out of this)', artist: 'Fred again.., Delilah Montagu' }, same) >= MATCH_MIN);

  // ---------- Audius (e i link di Deezer, rimandati al CSV) ----------
  const raw = { id: 'JbKjZ', title: 'No Magician', user: { name: 'Vincent' }, duration: 337, bpm: 126, musical_key: 'A minor', genre: 'Electronic', is_streamable: true, stream_conditions: null, permalink: '/v/no-magician' };
  assert.deepStrictEqual(audiusTrack(raw), { id: 'JbKjZ', title: 'No Magician', artist: 'Vincent', duration: 337, bpm: 126, key: { tonic: 9, mode: 'minor' }, genre: 'Electronic', permalink: '/v/no-magician', license: '', gated: false });
  // licenza scelta dall'artista e download riservato (a pagamento o ai follower)
  assert.strictEqual(audiusTrack({ ...raw, license: 'All rights reserved' }).license, 'All rights reserved');
  assert.strictEqual(audiusTrack({ ...raw, is_download_gated: true, download_conditions: { usdc_purchase: { price: 5000 } } }).gated, true);
  assert.strictEqual(audiusTrack({ ...raw, download_conditions: { follow_user_id: 1 } }).gated, true);
  assert.strictEqual(audiusTrack({ ...raw, is_download_gated: false, download_conditions: null }).gated, false);

  // ---------- serate a pagamento ----------
  const cc = (l) => `https://creativecommons.org/licenses/${l}/3.0/`;
  assert.deepStrictEqual(gigUse({ source: 'jamendo', license: cc('by-sa') }), { ok: true, label: 'CC BY-SA' });
  assert.deepStrictEqual(gigUse({ source: 'jamendo', license: cc('by-nc-sa') }), { ok: false, label: 'CC BY-NC-SA' });
  assert.strictEqual(gigUse({ source: 'jamendo', license: cc('by-nc') }).ok, false);
  assert.strictEqual(gigUse({ source: 'jamendo', license: cc('by-nd') }).ok, true);
  assert.strictEqual(gigUse({ source: 'jamendo', license: cc('by') }).ok, true);
  assert.strictEqual(gigUse({ source: 'jamendo', license: 'https://creativecommons.org/publicdomain/zero/1.0/' }).ok, true);
  assert.deepStrictEqual(gigUse({ source: 'jamendo', license: '' }), { ok: null, label: '' });
  assert.deepStrictEqual(gigUse({ source: 'audius', license: '' }), { ok: true, label: 'Open Music License di Audius' });
  assert.deepStrictEqual(gigUse({ source: 'audius', license: 'All rights reserved' }), { ok: false, label: 'Tutti i diritti riservati' });
  assert.strictEqual(gigUse({ source: 'audius', license: 'Attribution-NonCommercial-ShareAlike CC BY-NC-SA' }).ok, false);
  assert.deepStrictEqual(gigUse({ source: 'audius', license: 'Attribution ShareAlike CC BY-SA' }), { ok: true, label: 'Attribution ShareAlike CC BY-SA' });
  assert.deepStrictEqual(gigUse({ source: 'audius' }), { ok: null, label: '' }, 'brano di Audius scaricato prima: licenza sconosciuta');
  assert.deepStrictEqual(gigUse({ source: 'local' }), { ok: null, label: '' });
  assert.deepStrictEqual(gigUse({ source: 'youtube', license: '' }), { ok: null, label: '' });
  assert.strictEqual(audiusTrack({ ...raw, stream_conditions: { usdc_purchase: {} } }), null);
  assert.strictEqual(audiusTrack({ ...raw, is_streamable: false }), null);
  assert.strictEqual(audiusTrack({ ...raw, musical_key: null, bpm: null }).key, null);

  // ---------- rete (streaming-main.js) con risposte finte ----------
  const fs = require('fs'), os = require('os'), path = require('path');
  const { createStreaming } = require('../streaming-main.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-stream-'));
  const calls = [];
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  const routes = {
    '/v1/tracks/search': () => json({ data: [raw, { ...raw, id: 'G', stream_conditions: { usdc_purchase: {} } }] }),
    '/v1/tracks/JbKjZ/stream': () => new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4' } }),
    '/v1/tracks/BAD/stream': () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.error(new Error('rete giù')); } })),
    '/v1/tracks/E5/stream': () => new Response('no', { status: 503 }),
    '/v1/resolve': () => json({ data: [{ id: 'P1', playlist_name: 'Pl Audius' }] }),
    '/v1/playlists/P1/tracks': () => json({ data: [raw] }),
  };
  const fetch = async (url) => {
    calls.push(url);
    const u = new URL(url), h = routes[u.pathname];
    if (!h) throw new Error(`richiesta inattesa ${url}`);
    return h(u);
  };
  const st = createStreaming({ fetch, dir, parse: { audiusTrack } });

  const found = await st.search('house music');
  assert.deepStrictEqual(found.map((x) => x.id), ['JbKjZ'], 'i brani riservati non si mostrano');
  assert.ok(/[?&]app_name=Dawnset(&|$)/.test(calls[0]) && /query=house(%20|\+)music/.test(calls[0]), calls[0]);

  const pcts = [];
  const meta = await st.download(audiusTrack(raw), (p) => pcts.push(p));
  assert.strictEqual(meta.path, path.join(dir, 'JbKjZ.mp3'));
  assert.strictEqual(fs.readFileSync(meta.path).length, 4);
  assert.strictEqual(meta.audiusId, 'JbKjZ');
  assert.strictEqual(meta.artist, 'Vincent');
  assert.strictEqual(pcts[pcts.length - 1], 100);
  const before = calls.length;
  assert.strictEqual((await st.download(audiusTrack(raw))).path, meta.path);
  assert.strictEqual(calls.length, before, 'la seconda volta dalla cache, senza rete');

  await assert.rejects(st.download({ ...audiusTrack(raw), id: 'BAD' }), /rete giù/);
  // download riservato dall'artista: non si scarica, neanche dal flusso
  const callsBefore = calls.length;
  await assert.rejects(st.download({ ...audiusTrack(raw), id: 'G2', gated: true }), /l'artista vende o riserva il download/);
  assert.strictEqual(calls.length, callsBefore, 'nessuna richiesta ad Audius');
  assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.startsWith('BAD')), [], 'niente file a metà');
  await assert.rejects(st.download({ ...audiusTrack(raw), id: 'E5' }), /Audius ha risposto 503/);

  // Deezer non permette alle app non approvate di leggere le playlist: niente richieste, si rimanda al CSV
  const dzBefore = calls.length;
  for (const u of ['https://www.deezer.com/it/playlist/123?utm=x', 'https://link.deezer.com/s/30abc', 'https://deezer.page.link/xyz'])
    await assert.rejects(st.playlist(u), /Deezer non permette.*CSV/, u);
  assert.strictEqual(calls.length, dzBefore, 'nessuna richiesta a Deezer');
  let pl = await st.playlist('https://audius.co/x/playlist/y');
  assert.strictEqual(pl.name, 'Pl Audius');
  assert.deepStrictEqual([pl.items[0].title, pl.items[0].artist, pl.items[0].audius.id], ['No Magician', 'Vincent', 'JbKjZ']);
  await assert.rejects(st.playlist('https://example.com/lista'), (e) => /Link non riconosciuto/.test(e.message) && !/Deezer/.test(e.message));
  // senza rete: un messaggio in italiano, non il codice di Chromium
  const offline = createStreaming({ fetch: async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); }, dir, parse: { audiusTrack } });
  await assert.rejects(offline.search('x'), /connessione a internet/);
  await assert.rejects(offline.download({ ...audiusTrack(raw), id: 'OFF' }), /connessione a internet/);
  await assert.rejects(offline.playlist('https://audius.co/x/playlist/y'), /connessione a internet/);
  // classifica di un genere (i brani gratuiti dell'accoglienza)
  routes['/v1/tracks/trending'] = (u) => (u.searchParams.get('genre') === 'House' && u.searchParams.get('time') === 'month' ? json({ data: [raw, { ...raw, id: 'G2', is_streamable: false }] }) : json({ data: [] }));
  assert.deepStrictEqual((await st.trending('House')).map((x) => x.id), ['JbKjZ']);

  // ---------- Jamendo (chiave dell'utente) ----------
  const jraw = { id: '77', name: 'Sunset Groove', duration: 301, artist_name: 'Lia', shareurl: 'https://www.jamendo.com/track/77', license_ccurl: 'http://creativecommons.org/licenses/by-nc-sa/3.0/',
    audiodownload: 'https://prod-1.storage.jamendo.com/download/track/77/mp32/', audiodownload_allowed: true, musicinfo: { tags: { genres: ['house', 'electronic'] } } };
  assert.deepStrictEqual(jamendoTrack(jraw), { id: '77', title: 'Sunset Groove', artist: 'Lia', duration: 301, bpm: null, key: null, genre: 'house', permalink: 'https://www.jamendo.com/track/77',
    license: 'http://creativecommons.org/licenses/by-nc-sa/3.0/', download: 'https://prod-1.storage.jamendo.com/download/track/77/mp32/' });
  assert.strictEqual(jamendoTrack({ ...jraw, audiodownload_allowed: false, audiodownload: '' }), null, 'senza permesso di download non arriva');
  assert.strictEqual(jamendoTrack({ ...jraw, audiodownload: '' }), null);
  assert.strictEqual(licenseName('https://creativecommons.org/licenses/by-nc-sa/3.0/'), 'CC BY-NC-SA');
  assert.strictEqual(licenseName('http://creativecommons.org/licenses/by/4.0/'), 'CC BY');
  assert.strictEqual(licenseName(''), '');
  assert.strictEqual(licenseName('http://creativecommons.org/publicdomain/zero/1.0/'), 'CC0');   // pubblico dominio
  const jdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-jam-'));
  const jcalls = [];
  const jroutes = {
    '/v3.0/tracks/': (u) => {
      const k = u.searchParams.get('client_id');
      if (k === 'sospesa') return json({ headers: { status: 'failed', code: 11, error_message: 'Jamendo Api Suspended Application Error' }, results: [] });
      if (k === 'tante') return json({ headers: { status: 'failed', code: 6, error_message: 'Rate Limit' }, results: [] });
      if (k !== 'abc123') return json({ headers: { status: 'failed', code: 5, error_message: 'Jamendo Api Invalid Client Id Error: Your credential is not authorized.' }, results: [] });
      return json({ headers: { status: 'success', code: 0 }, results: [jraw, { ...jraw, id: '78', audiodownload_allowed: false, audiodownload: '' }] });
    },
    '/download/track/77/mp32/': () => new Response(new Uint8Array([9, 8, 7]), { headers: { 'content-length': '3' } }),
    '/download/track/79/mp32/': () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.error(new Error('rete giù')); } })),
  };
  const jst = createStreaming({ fetch: async (url) => { jcalls.push(url); const u = new URL(url), h = jroutes[u.pathname]; if (!h) throw new Error(`richiesta inattesa ${url}`); return h(u); }, dir, jamendoDir: jdir, parse: { audiusTrack, jamendoTrack } });
  const jfound = await jst.jamendoSearch('deep house', '  abc123 \n');
  assert.deepStrictEqual(jfound.map((x) => x.id), ['77'], 'solo i brani scaricabili');
  const ju = new URL(jcalls[0]);
  assert.strictEqual(ju.host, 'api.jamendo.com');
  assert.deepStrictEqual([ju.searchParams.get('client_id'), ju.searchParams.get('search'), ju.searchParams.get('audiodlformat'), ju.searchParams.get('format')], ['abc123', 'deep house', 'mp32', 'json'], 'chiave ripulita dagli spazi');
  await assert.rejects(jst.jamendoSearch('x', 'sbagliata'), /chiave di Jamendo non è valida.*Impostazioni/);
  await assert.rejects(jst.jamendoSearch('x', 'sospesa'), /sospes.*Impostazioni/);
  await assert.rejects(jst.jamendoSearch('x', 'tante'), /troppe richieste/);
  await assert.rejects(jst.jamendoSearch('x', ''), /chiave di Jamendo.*Impostazioni/);
  const nBefore = jcalls.length;
  await assert.rejects(jst.jamendoSearch('x', '   '), /chiave/);
  assert.strictEqual(jcalls.length, nBefore, 'senza chiave non si chiama Jamendo');
  const jmeta = await jst.jamendoDownload(jamendoTrack(jraw));
  assert.strictEqual(jmeta.path, path.join(jdir, '77.mp3'));
  assert.strictEqual(fs.readFileSync(jmeta.path).length, 3);
  assert.deepStrictEqual([jmeta.jamendoId, jmeta.artist, jmeta.license, jmeta.permalink], ['77', 'Lia', 'http://creativecommons.org/licenses/by-nc-sa/3.0/', 'https://www.jamendo.com/track/77']);
  const jn = jcalls.length;
  assert.strictEqual((await jst.jamendoDownload(jamendoTrack(jraw))).path, jmeta.path);
  assert.strictEqual(jcalls.length, jn, 'la seconda volta dalla cache');
  await assert.rejects(jst.jamendoDownload({ ...jamendoTrack(jraw), id: '79', download: 'https://prod-1.storage.jamendo.com/download/track/79/mp32/' }), /rete giù/);
  assert.deepStrictEqual(fs.readdirSync(jdir).filter((f) => f.startsWith('79')), [], 'niente file a metà');
  await assert.rejects(jst.jamendoDownload({ ...jamendoTrack(jraw), id: '80', download: 'https://example.com/x.mp3' }), /Jamendo/, 'si scarica solo da Jamendo');
  fs.rmSync(jdir, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });

  console.log('streaming: tutti i test passati');
})().catch((e) => { console.error(e); process.exit(1); });
