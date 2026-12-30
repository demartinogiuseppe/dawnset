// Test dell'importazione da rekordbox (XML) e M3U (renderer/js/import.js).
const assert = require('assert');

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox" Version="6.8.5" Company="AlphaTheta"/>
<COLLECTION Entries="5">
 <TRACK TrackID="11" Name="Perch&#233; &amp; &lt;b&gt;" Artist="Uno" Album="Disco" Genre="House" TotalTime="300" Year="2019" AverageBpm="128.00" DateAdded="2021-03-04" Comments="/* a > b */" Rating="204" Tonality="F#m" Location="file://localhost/C:/Musica/Citt%C3%A0%20%231/Perch%C3%A9.mp3">
  <TEMPO Inizio="1.000" Bpm="120.00" Metro="4/4" Battito="3"/>
  <POSITION_MARK Name="" Type="0" Start="8.5" Num="-1"/><POSITION_MARK Name="Drop" Type="0" Start="32.25" Num="1" Red="40" Green="226" Blue="20"/>
  <POSITION_MARK Name="" Type="4" Start="64.0" End="72.0" Num="2"/><POSITION_MARK Name="" Type="4" Start="4.0" End="6.0" Num="-1"/><POSITION_MARK Name="" Type="1" Start="0" End="2" Num="-1"/>
 </TRACK>
 <TRACK TrackID="12" Name="Variabile" Artist="" TotalTime="200" Year="0" AverageBpm="121.00" Rating="0" Tonality="8A" Location="file://localhost/D:/x/100%.wav">
  <TEMPO Inizio="0.500" Bpm="120.00" Metro="4/4" Battito="1"/><TEMPO Inizio="8.500" Bpm="125.00" Metro="4/4" Battito="1"/></TRACK>
 <TRACK TrackID="13" Name="Streaming" Location="file://localhostspotify:track:abc"/>
 <TRACK TrackID="14" Name="Mac" AverageBpm="99.5" Location="file://localhost/Users/dj/Music/a.aiff"/>
 <TRACK TrackID="15" Name="Due righe uguali" AverageBpm="128.00" Location="file://localhost/C:/m/b.mp3"><TEMPO Inizio="0.1" Bpm="128.00" Battito="1"/><TEMPO Inizio="60.1" Bpm="128.00" Battito="1"/></TRACK>
</COLLECTION>
<PLAYLISTS><NODE Type="0" Name="ROOT" Count="2">
 <NODE Name="Vuota" Type="1" KeyType="0" Entries="0"/>
 <NODE Name="Serate" Type="0" Count="1"><NODE Name="Sabato &amp; co" Type="1" KeyType="0" Entries="4"><TRACK Key="15"/><TRACK Key="11"/><TRACK Key="13"/><TRACK Key="15"/></NODE></NODE>
 <NODE Name="Per percorso" Type="1" KeyType="1" Entries="1"><TRACK Key="file://localhost/D:/x/100%.wav"/></NODE>
</NODE></PLAYLISTS></DJ_PLAYLISTS>`;

(async () => {
  const { parseRekordbox, parseM3u, parseKey, gridOf, resolvePath, fillTrack } = await import('../renderer/js/import.js');
  const { beatAt, bpmAt } = await import('../renderer/js/grid.js');
  const { camelot } = await import('../renderer/js/analysis-core.js');
  const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} invece di ${b}`);

  const K = { Am: '8A', C: '8B', 'F#m': '11A', Gbm: '11A', Bb: '6B', Bbm: '3A', Cb: '1B', '08A': '8A', '12b': '12B', '1m': '8A', '1d': '8B', '6m': '1A', 'A minor': '8A', Ebmaj: '5B' };
  for (const [s, c] of Object.entries(K)) assert.strictEqual(camelot(parseKey(s)), c, s);
  for (const s of ['', 'H', '13A', '0A', 'boh']) assert.strictEqual(parseKey(s), null, s);

  const r = parseRekordbox(XML), [a, b, mac, two] = r.tracks;
  assert.strictEqual(r.tracks.length, 4); assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual([a.path, a.title, a.rating, a.year, a.comment, camelot(a.key)], ['C:\\Musica\\Città #1\\Perché.mp3', 'Perché & <b>', 4, 2019, '/* a > b */', '11A']);
  assert.strictEqual(a.addedAt, Date.UTC(2021, 2, 4));
  // il primo battito a 1 s è il 3 della battuta: l'uno era a 0 s
  near(a.offset, 0); assert.deepStrictEqual(a.grid, []); near(beatAt({ ...a, anchors: a.grid }, 1), 2);
  assert.deepStrictEqual(a.hotcues, [null, 32.25, 64, null, null, null, null, null]);
  assert.deepStrictEqual(a.memory, [{ t: 4, out: 6 }, { t: 8.5 }, { t: 64, out: 72 }]); assert.strictEqual(a.cue, 4);
  assert.strictEqual(b.path, 'D:\\x\\100%.wav'); assert.strictEqual(b.year, undefined); assert.strictEqual(b.rating, undefined);
  const g = { bpm: b.bpm, offset: b.offset, anchors: b.grid };
  near(bpmAt(g, 3), 120); near(bpmAt(g, 100), 125); near(beatAt(g, 8.5), 16); near(beatAt(g, 8.5 + 48 * 0.48), 64);
  assert.deepStrictEqual([mac.path, mac.bpm, mac.grid], ['/Users/dj/Music/a.aiff', 99.5, undefined]);
  assert.deepStrictEqual([two.bpm, two.grid], [128, []]);
  assert.deepStrictEqual(r.playlists, [{ name: 'Serate / Sabato & co', items: [3, 0] }, { name: 'Per percorso', items: [1] }]);
  assert.throws(() => parseRekordbox('<plist/>'), /rekordbox/);
  assert.strictEqual(gridOf([]), null);

  // M3U
  assert.strictEqual(resolvePath('C:\\Liste\\2024', '..\\Musica/a.mp3'), 'C:\\Liste\\Musica\\a.mp3');
  assert.strictEqual(resolvePath('D:\\Liste', '\\Musica\\a.mp3'), 'D:\\Musica\\a.mp3');
  assert.strictEqual(resolvePath('D:\\Liste', '\\\\nas\\m\\a.mp3'), '\\\\nas\\m\\a.mp3');
  assert.strictEqual(resolvePath('D:\\', 'file:///E:/a%20b.mp3'), 'E:\\a b.mp3');
  assert.strictEqual(resolvePath('D:\\', 'http://radio/x.mp3'), null);
  const m = parseM3u('#EXTM3U\r\n#PLAYLIST:Estate\r\n#EXTINF:200,Uno - Due - Tre\r\na.mp3\r\nB\\b.flac\r\n\r\nA.MP3\r\nhttps://x/y\r\n', { name: 'file', dir: 'C:\\L' });
  assert.deepStrictEqual(m, { tracks: [{ path: 'C:\\L\\a.mp3', artist: 'Uno', title: 'Due - Tre', duration: 200 }, { path: 'C:\\L\\B\\b.flac', duration: 0 }], playlists: [{ name: 'Estate', items: [0, 1] }], skipped: 1 });

  // quello che c'è già in Dawnset non si tocca
  const mine = { title: 'Mio', artist: 'Io', bpm: 127, offset: 0.3, key: { tonic: 0, mode: 'major' }, hotcues: [1, null], memory: [], rating: 2, cue: 5 };
  assert.ok(fillTrack(mine, a, false));
  assert.deepStrictEqual([mine.title, mine.bpm, mine.offset, mine.grid, mine.hotcues, mine.rating, mine.cue, mine.memory.length, mine.genre], ['Mio', 127, 0.3, undefined, [1, null], 2, 5, 3, 'House']);
  assert.ok(!fillTrack(mine, a, false), 'la seconda volta non cambia niente');
  const nuovo = { title: 'Perché', artist: '', bpm: null, offset: 0, duration: 0, cue: 0, hotcues: [null, null, null, null] };
  fillTrack(nuovo, a, true);
  assert.deepStrictEqual([nuovo.title, nuovo.bpm, nuovo.hotcues[1], nuovo.cue], ['Perché & <b>', 120, 32.25, 4]);

  // collezione grande: tempo ragionevole
  const big = `<DJ_PLAYLISTS><COLLECTION>${Array.from({ length: 20000 }, (_, i) => `<TRACK TrackID="${i}" Name="Brano ${i}" Location="file://localhost/C:/m/${i}.mp3"><TEMPO Inizio="0.1" Bpm="128" Battito="1"/>${'<POSITION_MARK Name="" Type="0" Start="1.5" Num="0"/>'.repeat(4)}</TRACK>`).join('')}</COLLECTION></DJ_PLAYLISTS>`;
  const t0 = Date.now(); assert.strictEqual(parseRekordbox(big).tracks.length, 20000);
  assert.ok(Date.now() - t0 < 5000, 'troppo lento');
  console.log(`import: ok (20.000 brani in ${Date.now() - t0} ms)`);
})().catch((e) => { console.error(e); process.exit(1); });
