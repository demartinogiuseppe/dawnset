// File di Serato finti per le prove: database V2, crate, e MP3 / FLAC / M4A con dentro hot cue, loop e griglia.
// Li usa test/import-dj.test.js; da riga di comando scrive una libreria Serato finta per il self-test dell'app:
//   node test/serato-fixture.js <cartella>   → <cartella>\_Serato_ e <cartella>\Music\a.mp3, b.flac, c.m4a
const fs = require('fs');
const path = require('path');

const cat = (...p) => Buffer.concat(p.map((x) => (typeof x === 'string' ? Buffer.from(x, 'latin1') : Buffer.from(x))));
const be32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u16 = (s) => Buffer.from(s, 'utf16le').swap16();
const tlv = (tag, data) => cat(tag, be32(data.length), data);
const otrk = (f) => tlv('otrk', cat(...Object.entries(f).map(([k, v]) => tlv(k, typeof v === 'number' ? be32(v) : u16(v)))));

// Markers2: voci, poi 01 01 + base64 (a capo ogni 72) come lo scrive Serato
const entry = (name, d) => cat(name, [0], be32(d.length), d);
const cue = (i, ms, rgb, name) => entry('CUE', cat([0, i], be32(ms), [0, rgb >> 16, (rgb >> 8) & 255, rgb & 255, 0, 0], name, [0]));
const loop = (i, a, b, name) => entry('LOOP', cat([0, i], be32(a), be32(b), [255, 255, 255, 255, 0, 0x27, 0xaa, 0xe1, 0, 0], name, [0]));
const voci = cat([1, 1], entry('COLOR', [0, 255, 255, 255]), cue(0, 8500, 0xcc0000, 'Drop'), cue(2, 0, 0, ''), cue(1, 16000, 0x88cc00, ''), loop(0, 64000, 72000, 'Giro'), entry('BPMLOCK', [0]), [0]);
const m2 = cat([1, 1], Buffer.from(voci.toString('base64').replace(/=+$/, '').replace(/.{72}/g, '$&\n')), Buffer.alloc(40));
// griglia: un segno a 0,5 s con 16 battiti fino al prossimo (120 BPM), l'ultimo a 8,5 s a 125 BPM
const grid = (() => { const b = Buffer.alloc(23); b[0] = 1; b.writeUInt32BE(2, 2); b.writeFloatBE(0.5, 6); b.writeUInt32BE(16, 10); b.writeFloatBE(8.5, 14); b.writeFloatBE(125, 18); b[22] = 0x42; return b; })();
const wrapped = (name, content) => cat('application/octet-stream', [0, 0], name, [0], content).toString('base64').replace(/.{72}/g, '$&\n');

// MP3: tag ID3 (2.3 o 2.4) con gli oggetti GEOB, poi un fotogramma MPEG1 a 44,1 kHz
const ss = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const geob = (major, desc, data) => { const body = cat([0], 'application/octet-stream', [0], [0], desc, [0], data); return cat('GEOB', major === 4 ? ss(body.length) : be32(body.length), [0, 0], body); };
const mp3 = (major) => {
  const frames = cat(cat('TIT2', major === 4 ? ss(4) : be32(4), [0, 0], [0], 'abc'), geob(major, 'Serato Markers2', m2), geob(major, 'Serato BeatGrid', grid));
  return cat('ID3', [major, 0, 0], ss(frames.length), frames, [0xff, 0xfb, 0x90, 0x64], Buffer.alloc(100));
};
// FLAC: STREAMINFO e commenti (numeri little endian)
const com = (s) => cat(le32(Buffer.byteLength(s)), Buffer.from(s, 'utf8'));
const vc = cat(le32(1), 'x', le32(3), com('TITLE=b'), com(`serato_markers_v2=${wrapped('Serato Markers2', m2)}`), com(`SERATO_BEATGRID=${wrapped('Serato BeatGrid', grid)}`));
const flac = cat('fLaC', [0, 0, 0, 34], Buffer.alloc(34), [0x84, vc.length >> 16, (vc.length >> 8) & 255, vc.length & 255], vc);
// M4A: moov dopo i dati audio; meta con versione e flag
const atom = (type, ...p) => { const d = cat(...p); return cat(be32(d.length + 8), type, d); };
const free = (name, text) => atom('----', atom('mean', [0, 0, 0, 0], 'com.serato.dj'), atom('name', [0, 0, 0, 0], name), atom('data', [0, 0, 0, 1, 0, 0, 0, 0], text));
const m4a = cat(atom('ftyp', 'M4A '), atom('mdat', Buffer.alloc(500)), atom('moov', atom('mvhd', Buffer.alloc(100)), atom('udta', atom('meta', [0, 0, 0, 0], atom('hdlr', Buffer.alloc(25)), atom('ilst', free('markersv2', wrapped('Serato Markers2', m2)), free('beatgrid', wrapped('Serato BeatGrid', grid)))))));

const db = (tracks) => cat(tlv('vrsn', u16('2.0/Serato Scratch LIVE Database')), ...tracks.map(otrk));
const crate = (paths) => cat(tlv('vrsn', u16('1.0/Serato ScratchLive Crate')), ...paths.map((p) => tlv('otrk', tlv('ptrk', u16(p)))));

// una libreria vera su disco: i percorsi di Serato partono dalla radice del disco, senza lettera e con /
function writeLibrary(dir) {
  const music = path.join(dir, 'Music'), ser = path.join(dir, '_Serato_'), rel = (f) => path.relative(path.parse(dir).root, f).split(path.sep).join('/');
  fs.mkdirSync(path.join(ser, 'Subcrates'), { recursive: true });
  fs.mkdirSync(music, { recursive: true });
  const files = { 'a.mp3': mp3(4), 'b.flac': flac, 'c.m4a': m4a };
  for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(music, n), b);
  const p = (n) => rel(path.join(music, n));
  fs.writeFileSync(path.join(ser, 'database V2'), db([
    { ttyp: 'mp3', pfil: p('a.mp3'), tsng: 'Uno', tart: 'Io', tbpm: '124.00', tkey: '8A', tlen: '05:00.50', uadd: 1700000000 },
    { pfil: p('b.flac'), tsng: 'Due' }, { pfil: p('c.m4a'), tsng: 'Tre' },
  ]));
  fs.writeFileSync(path.join(ser, 'Subcrates', 'Serate%%Sabato.crate'), crate([p('c.m4a'), p('a.mp3')]));
  return ser;
}

module.exports = { cat, be32, u16, tlv, otrk, mp3, flac, m4a, m2, grid, db, crate, writeLibrary };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('uso: node test/serato-fixture.js <cartella>'); process.exit(1); }
  console.log(writeLibrary(path.resolve(out)));
}
