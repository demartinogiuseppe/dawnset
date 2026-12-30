// Test dell'importazione da Traktor (collection.nml) e da Serato (cartella _Serato_ e dati dentro i file audio).
const assert = require('assert');

const NML = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>
<NML VERSION="19"><HEAD COMPANY="www.native-instruments.com" PROGRAM="Traktor"></HEAD>
<MUSICFOLDERS></MUSICFOLDERS>
<COLLECTION ENTRIES="3">
<ENTRY MODIFIED_DATE="2024/5/6" TITLE="Perch&#233; &amp; Co" ARTIST="Uno">
 <LOCATION DIR="/:Musica/:Città/:" FILE="a.mp3" VOLUME="C:" VOLUMEID="abc"></LOCATION>
 <ALBUM TITLE="Disco"></ALBUM>
 <INFO BITRATE="320000" GENRE="House" COMMENT="bello" KEY="10m" PLAYTIME="300" PLAYTIME_FLOAT="299.5" RANKING="204" IMPORT_DATE="2023/1/2" RELEASE_DATE="2019/1/1"></INFO>
 <TEMPO BPM="124.000000" BPM_QUALITY="100.000000"></TEMPO>
 <MUSICAL_KEY VALUE="21"></MUSICAL_KEY>
 <CUE_V2 NAME="AutoGrid" DISPL_ORDER="0" TYPE="4" START="250.5" LEN="0" REPEATS="-1" HOTCUE="-1"><GRID BPM="124.000000"></GRID></CUE_V2>
 <CUE_V2 NAME="n.n." DISPL_ORDER="0" TYPE="0" START="8500" LEN="0" REPEATS="-1" HOTCUE="0"></CUE_V2>
 <CUE_V2 NAME="Drop" DISPL_ORDER="0" TYPE="0" START="32250" LEN="0" REPEATS="-1" HOTCUE="1" COLOR="#28E214"></CUE_V2>
 <CUE_V2 NAME="Giro" DISPL_ORDER="0" TYPE="5" START="64000" LEN="8000" REPEATS="-1" HOTCUE="2"></CUE_V2>
 <CUE_V2 NAME="n.n." DISPL_ORDER="0" TYPE="3" START="4000" LEN="0" REPEATS="-1" HOTCUE="-1"></CUE_V2>
 <CUE_V2 NAME="n.n." DISPL_ORDER="0" TYPE="1" START="0" LEN="0" REPEATS="-1" HOTCUE="-1"></CUE_V2>
 <CUE_V2 NAME="n.n." DISPL_ORDER="0" TYPE="0" START="16000" LEN="0" REPEATS="-1" HOTCUE="-1"></CUE_V2>
</ENTRY>
<ENTRY TITLE="Mac" ARTIST="Due"><LOCATION DIR="/:Users/:dj/:Music/:" FILE="b.aiff" VOLUME="Macintosh HD" VOLUMEID="Macintosh HD"></LOCATION>
 <INFO KEY="8A"></INFO><TEMPO BPM="99.5"></TEMPO></ENTRY>
<ENTRY TITLE="Senza file"><INFO></INFO></ENTRY>
<ENTRY TITLE="Due griglie"><LOCATION DIR="/:m/:" FILE="c.mp3" VOLUME="D:"></LOCATION><TEMPO BPM="122"></TEMPO>
 <CUE_V2 NAME="AutoGrid" TYPE="4" START="500" LEN="0" HOTCUE="-1"><GRID BPM="120"></GRID></CUE_V2>
 <CUE_V2 NAME="Beat Marker" TYPE="4" START="8500" LEN="0" HOTCUE="-1"><GRID BPM="125"></GRID></CUE_V2></ENTRY>
</COLLECTION>
<SETS ENTRIES="0"></SETS>
<PLAYLISTS><NODE TYPE="FOLDER" NAME="$ROOT"><SUBNODES COUNT="3">
 <NODE TYPE="PLAYLIST" NAME="Preparation"><PLAYLIST ENTRIES="0" TYPE="LIST" UUID="1"></PLAYLIST></NODE>
 <NODE TYPE="FOLDER" NAME="Serate"><SUBNODES COUNT="1">
  <NODE TYPE="PLAYLIST" NAME="Sabato &amp; co"><PLAYLIST ENTRIES="4" TYPE="LIST" UUID="2">
   <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="D:/:m/:c.mp3"></PRIMARYKEY></ENTRY>
   <ENTRY><PRIMARYKEY TYPE="STEM" KEY="C:/:Musica/:Città/:a.mp3"></PRIMARYKEY></ENTRY>
   <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="C:/:non/:c'è.mp3"></PRIMARYKEY></ENTRY>
   <ENTRY><PRIMARYKEY TYPE="TRACK" KEY="D:/:m/:c.mp3"></PRIMARYKEY></ENTRY>
  </PLAYLIST></NODE></SUBNODES></NODE>
 <NODE TYPE="SMARTLIST" NAME="Intelligente"><SMARTLIST UUID="3"><SEARCH_EXPRESSION VERSION="1" QUERY="$GENRE % house"></SEARCH_EXPRESSION></SMARTLIST></NODE>
</SUBNODES></NODE></PLAYLISTS>
<INDEXING></INDEXING></NML>`;

(async () => {
  const { parseTraktor, traktorPath, readFiles } = await import('../renderer/js/import.js');
  const { beatAt, bpmAt } = await import('../renderer/js/grid.js');
  const { camelot } = await import('../renderer/js/analysis-core.js');
  const { HOTCUE_COLORS } = await import('../renderer/js/hotcues.js');
  const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} invece di ${b}`);

  // ---------- Traktor ----------
  assert.strictEqual(traktorPath('C:', '/:Musica/:A/:', 'x.mp3'), 'C:\\Musica\\A\\x.mp3');
  assert.strictEqual(traktorPath('Macintosh HD', '/:Users/:dj/:', 'x.mp3'), '/Volumes/Macintosh HD/Users/dj/x.mp3');
  assert.strictEqual(traktorPath('C:', '/:m/:', ''), null);

  const r = parseTraktor(NML), [a, mac, two] = r.tracks;
  assert.strictEqual(r.tracks.length, 3); assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual([a.path, a.title, a.artist, a.album, a.genre, a.comment, a.rating, a.year, a.duration, camelot(a.key)],
    ['C:\\Musica\\Città\\a.mp3', 'Perché & Co', 'Uno', 'Disco', 'House', 'bello', 4, 2019, 299.5, '8A']);
  assert.strictEqual(a.addedAt, new Date(2023, 0, 2).getTime());
  assert.strictEqual(a.bpm, 124); near(a.offset, 0.2505); assert.deepStrictEqual(a.grid, []);
  assert.deepStrictEqual(a.hotcues, [8.5, 32.25, 64, null, null, null, null, null]);
  assert.deepStrictEqual(a.hotcueTags.slice(0, 3).map((t) => t.name), [undefined, 'Drop', 'Giro']);
  assert.strictEqual(HOTCUE_COLORS[a.hotcueTags[1].color], '#36e07a', 'il colore scritto da Traktor 4');
  assert.strictEqual(HOTCUE_COLORS[a.hotcueTags[0].color], '#3db5ff', 'cue senza colore: blu come in Traktor');
  assert.deepStrictEqual(a.memory, [{ t: 4 }, { t: 16 }, { t: 64, out: 72 }]);
  assert.strictEqual(a.cue, 4, 'il punto di caricamento (load) di Traktor');
  assert.deepStrictEqual([mac.path, mac.bpm, camelot(mac.key), mac.grid], ['/Volumes/Macintosh HD/Users/dj/Music/b.aiff', 99.5, '8A', undefined]);
  const g = { bpm: two.bpm, offset: two.offset, anchors: two.grid };
  near(bpmAt(g, 3), 120); near(bpmAt(g, 100), 125); near(beatAt(g, 8.5), 16);
  assert.deepStrictEqual(r.playlists, [{ name: 'Serate / Sabato & co', items: [2, 0] }]);
  assert.throws(() => parseTraktor('<DJ_PLAYLISTS/>'), /Traktor/);
  // dal tasto ⇩ o trascinata: riconosciuta dal contenuto
  assert.strictEqual(readFiles([{ name: 'collection', dir: 'C:\\', text: NML }]).tracks.length, 3);

  // ---------- Serato ----------
  const S = await import('../renderer/js/serato.js');
  const { cat, u16, tlv, otrk, mp3, flac, m4a } = require('./serato-fixture.js');

  const reader = (b) => ({ read: async (pos, len) => new Uint8Array(b.subarray(pos, pos + len)), size: b.length, close: async () => {} });
  for (const [ext, file, sr] of [['mp3', mp3(4), 44100], ['mp3', mp3(3), 44100], ['flac', flac], ['m4a', m4a]]) {
    const bl = await S.seratoBlobs(reader(file).read, file.length, ext);
    assert.strictEqual(bl.sr, sr, `${ext}: frequenza`);
    const { cues, loops } = S.parseMarkers2(bl.markers2);
    assert.deepStrictEqual(cues.map((c) => [c.i, c.ms, c.rgb, c.name]), [[0, 8500, 0xcc0000, 'Drop'], [2, 0, 0, ''], [1, 16000, 0x88cc00, '']], ext);
    assert.deepStrictEqual(loops.map((l) => [l.ms, l.end, l.name]), [[64000, 72000, 'Giro']], ext);
    assert.deepStrictEqual(S.parseBeatgrid(bl.beatgrid).map((x) => [x.t, x.bpm]), [[0.5, 120], [8.5, 125]], ext);
  }
  // negli MP3 i tempi vanno 26 ms indietro (44,1 kHz), negli altri no
  const sm = S.seratoTrack(await S.seratoBlobs(reader(mp3(4)).read, 0, 'mp3'), 'mp3');
  assert.deepStrictEqual(sm.hotcues, [8.474, 15.974, null, null, null, null, null, null], 'il nero a 0 ms non è un hot cue');
  assert.deepStrictEqual([sm.hotcueTags[0].name, sm.hotcueTags[1].name], ['Drop', undefined]);
  assert.deepStrictEqual([HOTCUE_COLORS[sm.hotcueTags[0].color], HOTCUE_COLORS[sm.hotcueTags[1].color]], ['#ff3d6e', '#36e07a']);
  assert.deepStrictEqual(sm.memory, [{ t: 63.974, out: 71.974 }]);
  const sg = { bpm: sm.bpm, offset: sm.offset, anchors: sm.grid };
  near(bpmAt(sg, 3), 120); near(bpmAt(sg, 100), 125); near(beatAt(sg, 8.474), 16);
  const sf = S.seratoTrack(await S.seratoBlobs(reader(flac).read, flac.length, 'flac'), 'flac');
  assert.deepStrictEqual(sf.hotcues.slice(0, 2), [8.5, 16]);
  assert.deepStrictEqual(S.parseBeatgrid(Buffer.from([1, 0, 0, 0, 0, 0])), [], 'griglia vuota');
  assert.deepStrictEqual(await S.seratoBlobs(reader(Buffer.from('nessun tag qui')).read, 14, 'mp3'), {});

  // libreria: database V2 + crate; la libreria in Musica scrive i percorsi senza disco
  const db = cat(tlv('vrsn', u16('2.0/Serato Scratch LIVE Database')),
    otrk({ ttyp: 'mp3', pfil: 'Users/dj/Music/a.mp3', tsng: 'Uno', tart: 'Io', talb: 'Disco', tgen: 'House', tbpm: '124.00', tkey: '8A', tcom: 'ok', ttyr: '2019', tlen: '05:00.50', uadd: 1700000000 }),
    otrk({ ttyp: 'flac', pfil: 'Music/b.flac', tsng: 'Due' }), otrk({ pfil: 'Music/c.m4a', tsng: 'Tre', tbpm: '99' }), otrk({ tsng: 'senza percorso' }));
  const crate = cat(tlv('vrsn', u16('1.0/Serato ScratchLive Crate')), tlv('otrk', tlv('ptrk', u16('Music/c.m4a'))), tlv('otrk', tlv('ptrk', u16('Users/dj/Music/a.mp3'))),
    tlv('otrk', tlv('ptrk', u16('users/dj/music/A.mp3'))), tlv('otrk', tlv('ptrk', u16('Music/nuovo.wav'))));
  const home = 'C:\\Users\\dj\\Music\\_Serato_';
  const files = { [`${home}\\database V2`]: db, 'C:\\Users\\dj\\Music\\a.mp3': mp3(4), 'D:\\Music\\b.flac': flac, 'C:\\Music\\c.m4a': m4a };
  const io = {
    readFile: async (p) => files[p] || null, crates: async (d) => (d === home ? [{ name: 'Serate%%Sabato.crate', bytes: crate }, { name: 'Vuota.crate', bytes: Buffer.alloc(0) }] : []),
    exists: async (p) => p in files, open: async (p) => (files[p] ? reader(files[p]) : null), drives: ['C:\\', 'D:\\'],
    root: (d) => d.slice(0, 3), home: (d) => d !== `${d.slice(0, 3)}_Serato_`,
  };
  const seen = [];
  const sr = await S.readSerato([home], io, (n, of) => seen.push([n, of]));
  assert.deepStrictEqual(sr.tracks.map((t) => t.path), ['C:\\Users\\dj\\Music\\a.mp3', 'D:\\Music\\b.flac', 'C:\\Music\\c.m4a', 'C:\\Music\\nuovo.wav'], 'b.flac sta sull\'altro disco');
  const [sa, sb, sc] = sr.tracks;
  assert.deepStrictEqual([sa.title, sa.artist, sa.album, sa.genre, sa.comment, sa.year, sa.duration, camelot(sa.key), sa.addedAt], ['Uno', 'Io', 'Disco', 'House', 'ok', 2019, 300.5, '8A', 1700000000000]);
  assert.ok(sa.grid.length && sa.bpm !== 124, 'la griglia nel file vale più del BPM della libreria');
  assert.deepStrictEqual(sa.hotcues.slice(0, 2), [8.474, 15.974]);
  assert.deepStrictEqual([sb.title, sb.hotcues[0], sc.hotcues[0], sc.title], ['Due', 8.5, 8.5, 'Tre']);
  assert.deepStrictEqual(sr.playlists, [{ name: 'Serate / Sabato', items: [2, 0, 3] }]);
  assert.deepStrictEqual(seen[seen.length - 1], [4, 4]);
  assert.strictEqual(S.crateName('A%%B%%C.crate'), 'A / B / C');

  console.log('import-dj: ok');
})().catch((e) => { console.error(e); process.exit(1); });
