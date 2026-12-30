// Test dei dati letti dai file (track-tags.js) e della scaletta (renderer/js/setlist.js).
const assert = require('assert');
const { parseTags } = require('../track-tags.js');

(async () => {
  assert.deepStrictEqual(parseTags(';FFMETADATA1\ntitle=Perché no\nartist=Àrtista\\; Due\nalbum=Disco \\= 1\ngenre=House\ndate=2019-05-01\nencoder=x\n[STREAM]\ntitle=altro\n'),
    { title: 'Perché no', artist: 'Àrtista; Due', album: 'Disco = 1', genre: 'House', year: 2019 });
  // OGG: i dati stanno nella sezione della traccia; maiuscole e minuscole non contano
  assert.deepStrictEqual(parseTags(';FFMETADATA1\nencoder=x\n[STREAM]\nTITLE=Uno\nARTIST=Due\n'), { title: 'Uno', artist: 'Due' });
  assert.deepStrictEqual(parseTags('album_artist=Vari\ntitle=Track 01\ndate=0000\n'), { artist: 'Vari' });
  assert.deepStrictEqual(parseTags('comment=riga uno\\\nriga due\ntitle=  A   B \n'), { title: 'A B' });
  assert.deepStrictEqual(parseTags(''), {});

  const { sessions, toText, toCsv, toCredits } = await import('../renderer/js/setlist.js');
  const T = { a: { artist: 'Uno', title: 'Alfa', bpm: 123.4 }, b: { artist: '', title: '=B; "due"' }, c: { artist: 'Tre', title: 'Càpo', genre: 'House', year: 2001 } };
  const t0 = new Date(2026, 11, 20, 23, 50).getTime(), min = 60e3;
  const h = [
    { id: 'a', at: t0 - 86400e3 },                       // la sera prima
    { id: 'a', at: t0, end: t0 + 5 * min }, { id: 'a', at: t0 + 1 * min, end: t0 + 6 * min },
    { id: 'b', at: t0 + 4 * min, end: t0 + 4 * min + 20e3 },   // 20 secondi: una prova
    { id: 'x', at: t0 + 5 * min },                       // brano tolto dalla libreria
    { id: 'c', at: t0 + 75 * min },
  ];
  const s = sessions(h, (id) => T[id]);
  assert.strictEqual(s.length, 2, 'due serate');
  assert.deepStrictEqual(s[0].rows.map((r) => [r.track.title, r.short]), [['Alfa', false], ['=B; "due"', true], ['Càpo', false]]);
  assert.strictEqual(s[1].rows.length, 1);
  assert.deepStrictEqual(sessions([], () => null), []);
  assert.strictEqual(toText(s[0].rows, 'clock'), '01. 23:50  Uno - Alfa\r\n02. 23:54  =B; "due"\r\n03. 01:05  Tre - Càpo\r\n');
  assert.strictEqual(toText(s[0].rows, 'start').split('\r\n')[2], '03. 1:15:00  Tre - Càpo');
  assert.strictEqual(toText(s[0].rows, '').split('\r\n')[0], '01. Uno - Alfa');
  const csv = toCsv(s[0].rows).split('\r\n');
  assert.ok(csv[0].startsWith('\ufeffN;Ora;'));
  assert.ok(csv[1].startsWith('1;23:50;0:00;Uno;Alfa;;;;123,4;'), csv[1]);
  assert.ok(csv[2].includes(`"'=B; ""due"""`), csv[2]);
  // crediti della serata: fonte, licenza, link (Audius: anche il ©); i brani locali solo con il nome
  const cr = [
    { track: { artist: 'Ana', title: 'Uno', source: 'jamendo', license: 'https://creativecommons.org/licenses/by-sa/3.0/', permalink: 'https://www.jamendo.com/track/1' }, at: t0 },
    { track: { artist: 'Bo', title: 'Due', source: 'audius', license: '', permalink: '/bo/due' }, at: t0 },
    { track: { artist: 'Cy', title: 'Tre', source: 'local' }, at: t0 },
  ];
  assert.strictEqual(toCredits(cr),
    'Crediti musicali\r\n'
    + '01. Ana - Uno · Jamendo · CC BY-SA (https://creativecommons.org/licenses/by-sa/3.0/) · https://www.jamendo.com/track/1\r\n'
    + '02. Bo - Due · © Bo · Audius · Open Music License di Audius (https://audius.org/open-music-license.pdf) · https://audius.co/bo/due\r\n'
    + '03. Cy - Tre\r\n');
  const ccsv = toCsv(cr).split('\r\n');
  assert.ok(ccsv[0].endsWith(';Fonte;Licenza;Link;Serate a pagamento'), ccsv[0]);
  assert.ok(ccsv[1].endsWith(';Jamendo;CC BY-SA;https://www.jamendo.com/track/1;sì'), ccsv[1]);
  assert.ok(ccsv[2].endsWith(';Audius;Open Music License di Audius;https://audius.co/bo/due;sì'), ccsv[2]);
  assert.ok(ccsv[3].endsWith(';Locale;;;'), ccsv[3]);
  console.log('tags-setlist: ok');
})().catch((e) => { console.error(e); process.exit(1); });
