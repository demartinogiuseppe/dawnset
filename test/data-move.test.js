// I dati di Cueline passano a Dawnset: le voci di %APPDATA%\Cueline si spostano nella cartella nuova (vuota) e i
// percorsi dei brani nei JSON della libreria puntano alla cartella nuova. Uso: node test/data-move.test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { moveOldData } = require('../data-move');

let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-move-'));
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

// una cartella di Cueline come quella vera: libreria con un brano di YouTube nella cartella dei dati, sessione, backup
function oldData(appData) {
  const old = path.join(appData, 'Cueline'), yt = path.join(old, 'youtube', 'brano.m4a');
  write(yt, 'audio');
  write(path.join(old, 'library.json'), JSON.stringify({ v: 1, tracks: [{ path: yt }, { path: 'D:\\Musica\\mio.mp3' }] }));
  write(path.join(old, 'sessione.json'), JSON.stringify({ v: 1, snap: { decks: { A: { path: yt } } } }));
  write(path.join(old, 'backup', 'library-2026-12-21-184743.json'), JSON.stringify({ v: 1, tracks: [{ path: yt }] }));
  write(path.join(old, 'Local Storage', 'leveldb', '000003.log'), 'impostazioni');
  return { old, yt };
}

{
  // cartella nuova vuota (Electron la crea all'avvio): si sposta tutto e i percorsi puntano alla cartella nuova
  const appData = tmp(), { old, yt } = oldData(appData), now = path.join(appData, 'Dawnset');
  fs.mkdirSync(now);
  const r = moveOldData({ appData, isRunning: () => false });
  const lib = JSON.parse(fs.readFileSync(path.join(now, 'library.json'), 'utf8'));
  const ses = JSON.parse(fs.readFileSync(path.join(now, 'sessione.json'), 'utf8'));
  const bak = JSON.parse(fs.readFileSync(path.join(now, 'backup', 'library-2026-12-21-184743.json'), 'utf8'));
  const ytNew = path.join(now, 'youtube', 'brano.m4a');
  check('cartella nuova vuota: spostato tutto', r.moved === true && fs.existsSync(ytNew) && fs.existsSync(path.join(now, 'Local Storage', 'leveldb', '000003.log')), r);
  check('library.json: il brano di YouTube punta alla cartella nuova, gli altri non cambiano', lib.tracks[0].path === ytNew && lib.tracks[1].path === 'D:\\Musica\\mio.mp3', lib);
  check('sessione.json e backup: percorsi corretti', ses.snap.decks.A.path === ytNew && bak.tracks[0].path === ytNew, { ses, bak });
  check('la vecchia cartella, vuota, non c\'è più', !fs.existsSync(old) && !fs.existsSync(yt));
}
{
  // caso vero del 2026-12-27: all'avvio Electron ha già creato la cache e, dopo un primo avvio senza spostamento, ci sono
  // sessione e impostazioni nuove ma nessuna libreria. Si sposta lo stesso e i dati di Cueline prendono il posto di quelli nuovi
  const appData = tmp(), { old } = oldData(appData), now = path.join(appData, 'Dawnset');
  write(path.join(now, 'Cache', 'Cache_Data', 'index'), 'cache');
  fs.mkdirSync(path.join(now, 'GPUCache'));
  write(path.join(now, 'Local Storage', 'leveldb', '000005.log'), 'salta per ora');
  write(path.join(now, 'sessione.json'), '{"v":1,"snap":{}}');
  write(path.join(now, 'yt-dlp.json'), '{"nuovo":true}');
  write(path.join(old, 'yt-dlp.json'), '{"vecchio":true}');
  const r = moveOldData({ appData, isRunning: () => false });
  const ytNew = path.join(now, 'youtube', 'brano.m4a');
  const ses = JSON.parse(fs.readFileSync(path.join(now, 'sessione.json'), 'utf8'));
  check('cache e prima sessione già create, senza libreria: spostato tutto', r.moved === true && fs.existsSync(path.join(now, 'library.json')) && fs.existsSync(ytNew), r);
  check('le impostazioni, la sessione e yt-dlp di Cueline sostituiscono quelle nuove',
    fs.existsSync(path.join(now, 'Local Storage', 'leveldb', '000003.log')) && !fs.existsSync(path.join(now, 'Local Storage', 'leveldb', '000005.log'))
    && ses.snap.decks.A.path === ytNew && fs.readFileSync(path.join(now, 'yt-dlp.json'), 'utf8') === '{"vecchio":true}', ses);
  check('nessun avanzo: niente cartelle temporanee, la vecchia cartella non c\'è più',
    !fs.readdirSync(now).some((f) => f.startsWith('.')) && !fs.existsSync(old), fs.readdirSync(now));
}
{
  // cartella nuova assente: si crea
  const appData = tmp(); oldData(appData);
  const r = moveOldData({ appData, isRunning: () => false });
  check('cartella nuova assente: spostato tutto', r.moved === true && fs.existsSync(path.join(appData, 'Dawnset', 'library.json')), r);
}
{
  // Dawnset ha già i suoi dati: non si tocca niente
  const appData = tmp(), { old } = oldData(appData), now = path.join(appData, 'Dawnset');
  write(path.join(now, 'library.json'), '{"v":1,"tracks":[]}');
  const r = moveOldData({ appData, isRunning: () => false });
  check('Dawnset con i suoi dati: niente spostamenti', r.moved === false && r.reason === 'pieno' && fs.existsSync(path.join(old, 'library.json')) && fs.readFileSync(path.join(now, 'library.json'), 'utf8') === '{"v":1,"tracks":[]}', r);
}
{
  // Cueline aperta: non si tocca niente e si dice perché
  const appData = tmp(), { old } = oldData(appData);
  fs.mkdirSync(path.join(appData, 'Dawnset'));
  const r = moveOldData({ appData, isRunning: () => true });
  check('Cueline aperta: niente spostamenti', r.moved === false && r.reason === 'aperta' && fs.existsSync(path.join(old, 'library.json')) && fs.readdirSync(path.join(appData, 'Dawnset')).length === 0, r);
}
{
  // nessuna vecchia cartella (utente nuovo): niente da fare, e non si chiede se Cueline è aperta
  const appData = tmp(); let asked = false;
  fs.mkdirSync(path.join(appData, 'Dawnset'));
  const r = moveOldData({ appData, isRunning: () => { asked = true; return true; } });
  check('utente nuovo: niente da fare', r.moved === false && r.reason === 'niente' && !asked, r);
}

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\nspostamento dei dati: tutto OK');
