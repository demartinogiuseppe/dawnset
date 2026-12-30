'use strict';
const { app, BrowserWindow, ipcMain, dialog, net, protocol, screen, session, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn, spawnSync, execFile } = require('child_process');
const { Readable } = require('stream');
const crypto = require('crypto');
const os = require('os');
const { pathToFileURL } = require('url');
require('./updater');   // aggiornamenti dell'app installata (canali update:*)
const { libraryStore } = require('./library-store');
const { sessionStore, bootMode } = require('./session-store');
const { parseTags } = require('./track-tags');
const stemsSetup = require('./stems-install');
const toolsSetup = require('./tools-install');
const ytChoice = require('./ytdlp-choice');
const { moveOldData } = require('./data-move');
const { whoMovedAway, whyLeaveNow, createPingPongGuard } = require('./focus-guard');
const { installerLang, setMainLang, tm } = require('./i18n-main');
const I18N_DIR = path.join(__dirname, 'renderer', 'i18n');
const pingPong = createPingPongGuard();

const SELFTEST = process.argv.includes('--selftest');
const SELFTEST_OUT = process.env.DECK_SELFTEST_OUT || path.join(__dirname, 'selftest-out');
const RENDERER_DIR = path.join(__dirname, 'renderer');
// programmi esterni: quello indicato a mano, quello installato dall'app (tools-install.js), quello del PC (nel PATH)
const TOOL_ENV = { ffmpeg: process.env.DAWNSET_FFMPEG || process.env.CUELINE_FFMPEG || process.env.DECKSTATION_FFMPEG };
const tool = (name) => TOOL_ENV[name] || toolsSetup.own(toolsSetup.toolsDir(), name) || name;
// yt-dlp invece solo quello scelto dall'utente (ytdlp-choice.js) o indicato a mano: Dawnset non lo procura
const YT_ENV = process.env.DAWNSET_YTDLP || process.env.CUELINE_YTDLP || process.env.DECKSTATION_YTDLP || '';
const ytFile = () => userFile('yt-dlp.json');
const ytTool = () => YT_ENV || ytChoice.loadChoice(ytFile());
const ffmpeg = () => tool('ffmpeg');

const MEDIA_EXT = new Set(['.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.webm', '.mp4', '.m4v', '.mov', '.mkv']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
};

if (SELFTEST) {
  const dir = path.join(app.getPath('temp'), 'dawnset-selftest');
  fs.rmSync(dir, { recursive: true, force: true });
  app.setPath('userData', dir);
}
// un solo Dawnset aperto: due userebbero la stessa scheda audio e si sovrascriverebbero la libreria
if (!app.requestSingleInstanceLock()) app.exit(0);
// dati del nome vecchio: al primo avvio si spostano qui da %APPDATA%\Cueline (data-move.js), prima che si usi la cartella
let oldDataMove = null;
if (!SELFTEST) {
  const oldAppOpen = () => /cueline\.exe/i.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq Cueline.exe', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout || '');   // nome vecchio
  try {
    oldDataMove = moveOldData({ appData: app.getPath('appData'), isRunning: oldAppOpen });
  } catch (e) { oldDataMove = { moved: false, reason: 'errore', error: e.message }; }
  if (oldDataMove.reason === 'aperta') {
    dialog.showErrorBox('Dawnset', 'Chiudi Cueline e riapri Dawnset: porto qui la tua libreria, le playlist e le impostazioni.');   // nome vecchio
    app.exit(0);
  } else if (oldDataMove.reason === 'errore') {
    dialog.showErrorBox('Dawnset', `Non sono riuscito a spostare tutti i dati dalla cartella del nome vecchio (%APPDATA%\\Cueline): ${oldDataMove.error}`);
  }
}
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

let win = null;
const userFile = (...p) => path.join(app.getPath('userData'), ...p);
const ytDir = () => userFile('youtube');

// ---------- registro errori ----------
// log/dawnset.log nella cartella dei dati: avvii, chiusure del motore, errori. Resta sul PC; oltre 1 MB si ricomincia
// tenendo il precedente.
const LOG = () => userFile('log', 'dawnset.log');
function log(kind, msg) {
  try {
    fs.mkdirSync(path.dirname(LOG()), { recursive: true });
    if (fs.existsSync(LOG()) && fs.statSync(LOG()).size > 1e6) fs.renameSync(LOG(), LOG().replace('.log', '.old.log'));
    fs.appendFileSync(LOG(), `${new Date().toLocaleString('sv-SE')} [${kind}] ${msg}\n`);
  } catch { /* senza registro si va avanti lo stesso */ }
}
// un errore imprevisto non deve chiudere l'app durante una serata: si scrive e si continua
process.on('uncaughtException', (e) => { console.error(e); log('errore', e.stack || e); });
process.on('unhandledRejection', (e) => { console.error(e); log('errore', (e && e.stack) || e); });
ipcMain.handle('log:open', () => { log('registro', 'aperto'); return shell.openPath(path.dirname(LOG())); });
// licenza, componenti di terze parti e privacy per Impostazioni → Informazioni e licenze: solo questi file dell'app
ipcMain.handle('about:read', (_e, name) => (['LICENSE', 'THIRD_PARTY_NOTICES.md', 'PRIVACY.md', 'PRIVACY.en.md'].includes(name)
  ? fsp.readFile(path.join(__dirname, name), 'utf8') : Promise.reject(new Error('file non consentito'))));

// ---------- protocollo app:// (interfaccia + file multimediali con supporto Range per lo seek) ----------
async function serveFile(filePath, request) {
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return new Response('Not found', { status: 404 }); }
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const size = stat.size;
  const range = request.headers.get('range');
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (m && !m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })), {
      status: 206,
      headers: {
        'Content-Type': type, 'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes',
      },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
    status: 200,
    headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
  });
}

function handleAppProtocol(request) {
  const url = new URL(request.url);
  if (url.pathname === '/media') {
    const p = url.searchParams.get('p') || '';
    if (!MEDIA_EXT.has(path.extname(p).toLowerCase())) return new Response('Forbidden', { status: 403 });
    return serveFile(p, request);
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(RENDERER_DIR, rel));
  if (!filePath.startsWith(RENDERER_DIR)) return new Response('Forbidden', { status: 403 });
  // il Worker degli script di Mixxx: può valutare codice ma non leggere rete o file (regole sue, non della pagina)
  if (rel === '/js/mixxx-worker.js') {
    return serveFile(filePath, request).then((r) => { r.headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-eval'"); return r; });
  }
  return serveFile(filePath, request);
}

// ---------- processi esterni (yt-dlp, ffmpeg) ----------
function runProcess(cmd, args, onLine, extraEnv = {}, onSpawn = null) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...extraEnv } });
      if (onSpawn) onSpawn(child);
    } catch (e) { reject(e); return; }
    let out = '', err = '';
    const bufs = { out: '', err: '' };
    const feed = (key, s) => {
      if (key === 'out') out += s; else err += s;
      if (!onLine) return;
      const lines = (bufs[key] + s).split(/\r?\n|\r/);
      bufs[key] = lines.pop();
      for (const l of lines) if (l) onLine(l);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (s) => feed('out', s));
    child.stderr.on('data', (s) => feed('err', s));
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`manca ${cmd}: si installa da "Audio e impostazioni"`) : e));
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(err.trim().split(/\r?\n/).filter(Boolean).pop() || `${cmd} terminato con codice ${code}`));
    });
  });
}

// Processi in sottofondo (decodifiche ffmpeg, analisi dei mix, STEMS in python): su Windows non muoiono con l'app, e
// per un mix lungo lavorano minuti e scrivono GB. All'uscita si fermano (con tutto l'albero dei processi) e i file
// .part che stavano scrivendo si cancellano.
const bgChildren = new Map();   // processo → file .part che scrive
let quitting = false;
function trackChild(child, parts) {
  bgChildren.set(child, parts);
  child.once('close', () => bgChildren.delete(child));
}
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function stopBackground() {
  quitting = true;
  stemsJobs.length = 0;   // niente separazioni nuove dopo questa
  for (const [child, parts] of bgChildren) {
    if (child.exitCode === null && !child.signalCode && child.pid) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
      else try { child.kill('SIGKILL'); } catch { /* già finito */ }
    }
    // il file si libera appena il processo è morto: qualche tentativo, al massimo un secondo
    for (const f of parts) {
      for (let i = 0; i < 20; i++) {
        try { fs.unlinkSync(f); break; } catch (e) { if (e.code === 'ENOENT') break; sleepSync(50); }
      }
    }
  }
  bgChildren.clear();
}

// All'avvio: via i .part rimasti da un'uscita brusca (app chiusa a forza, PC spento). Solo quelli fermi da più di 10
// minuti: un'altra istanza dell'app aperta sulla stessa cartella dati potrebbe star scrivendo i suoi (il self-test
// ne usa una sua).
const PART_STALE_MS = 10 * 60 * 1000;
async function cleanStaleParts() {
  for (const dir of [userFile('pcm-mix'), userFile('pcm'), userFile('mixes')]) {
    let names;
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const n of names.filter((x) => x.endsWith('.part'))) {
      const f = path.join(dir, n);
      try { if (Date.now() - (await fsp.stat(f)).mtimeMs > PART_STALE_MS) await fsp.unlink(f); } catch { /* in uso o già tolto */ }
    }
  }
}

async function scanFolder(dir, out = [], depth = 0, max = 20000) {
  if (depth > 12 || out.length > max) return out;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await scanFolder(p, out, depth + 1, max);
    else if (MEDIA_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

const mediaFilter = () => [{ name: tm('Audio e video'), extensions: [...MEDIA_EXT].map((e) => e.slice(1)) }];

// la finestra su cui si sta lavorando: la libreria può essere staccata, e le domande si aprono sopra di lei
const here = () => BrowserWindow.getFocusedWindow() || win;

// Primo piano (Impostazioni → «Non lasciare il primo piano agli altri programmi»): se un altro programma lo prende
// mentre si suona, Dawnset se lo riprende. Non se a toglierlo è stato l'utente (focus-guard.js): per questo si
// contano le finestre di dialogo di Dawnset, si ricordano siti e cartelle appena aperti e quando il mouse si muove.
let holdFocus = false, nativeBusy = 0, externalUntil = 0, cursorMoved = 0, cursorTimer = null, lastCursor = null;
for (const k of ['showOpenDialog', 'showSaveDialog', 'showMessageBox']) {
  const f = dialog[k].bind(dialog);
  dialog[k] = async (...a) => { nativeBusy++; try { return await f(...a); } finally { nativeBusy--; } };
}
for (const k of ['openExternal', 'openPath']) {
  const f = shell[k].bind(shell);
  shell[k] = (...a) => { externalUntil = Date.now() + 15000; return f(...a); };
}
ipcMain.on('ui:holdFocus', (_e, on) => {
  holdFocus = !!on;
  clearInterval(cursorTimer);
  cursorTimer = holdFocus ? setInterval(() => {
    const p = screen.getCursorScreenPoint();
    if (lastCursor && (p.x !== lastCursor.x || p.y !== lastCursor.y)) cursorMoved = Date.now();
    lastCursor = p;
  }, 200) : null;
});
ipcMain.on('ui:lostFocus', (e, why) => {
  if (!holdFocus || !win || win.isDestroyed() || e.sender !== win.webContents) return;
  const reason = whoMovedAway(why || {}, { now: Date.now(), externalUntil, nativeBusy, cursorMoved });
  if (reason === 'aperto da Dawnset') externalUntil = 0;   // era la finestra aperta da Dawnset: le volte dopo si ricontrolla
  if (reason) { log('primo piano', `lasciato: ${reason}`); return; }
  setTimeout(() => {   // un attimo: se il primo piano è andato a un'altra finestra di Dawnset (pannelli, video) si lascia
    if (!win || win.isDestroyed()) return;
    const fw = BrowserWindow.getFocusedWindow();
    if (fw === win) return;   // ce l'ha di nuovo
    const late = whyLeaveNow({ minimized: win.isMinimized(), visible: win.isVisible(), otherDawnset: !!fw, nativeBusy });
    if (late) { log('primo piano', `lasciato: ${late}`); return; }
    if (!pingPong.allow()) {   // un altro programma insiste: per un po' si lascia (focus-guard.js); si scrive una volta
      if (pingPong.startedPause) log('primo piano', 'lasciato: un altro programma insiste (5 volte in 2 secondi), per 10 secondi lascio stare');
      return;
    }
    log('primo piano', 'ripreso da un altro programma');
    // win.focus() da solo non basta, Windows non lo dà: lo fa il motore (comando front in native/engine/engine.cpp)
    if (engine) engine.stdin.write(`front ${win.getNativeWindowHandle().readBigUInt64LE(0)}\n`); else win.focus();
  }, 50);
});

// ---------- IPC ----------
ipcMain.handle('files:open', async () => {
  const r = await dialog.showOpenDialog(here(), { properties: ['openFile', 'multiSelections'], filters: mediaFilter() });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('files:openOne', async () => {
  const r = await dialog.showOpenDialog(here(), { properties: ['openFile'], filters: mediaFilter() });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('files:openFolder', async () => {
  const r = await dialog.showOpenDialog(here(), { properties: ['openDirectory'] });
  return r.canceled ? [] : scanFolder(r.filePaths[0]);
});

// quali di questi file non ci sono più
ipcMain.handle('files:missing', async (_e, paths) => {
  const out = [], todo = [...paths];
  const worker = async () => { for (let p = todo.pop(); p !== undefined; p = todo.pop()) await fsp.access(p).catch(() => out.push(p)); };
  await Promise.all(Array.from({ length: 32 }, worker));
  return out;
});

// RITROVA FILE: si sceglie una cartella e si cercano lì i brani spostati, per nome. Con più file uguali vince quello che
// ha più cartelle in comune con il percorso di prima. Risponde { percorso di prima: percorso nuovo }, null = annullato
ipcMain.handle('files:relocate', async (_e, paths) => {
  const r = await dialog.showOpenDialog(here(), { title: tm('In quale cartella sono adesso i brani?'), properties: ['openDirectory'] });
  if (r.canceled) return null;
  const parts = (p) => p.toLowerCase().split(/[\\/]/).reverse();
  const byName = new Map();
  for (const p of await scanFolder(r.filePaths[0], [], 0, 200000)) { const n = parts(p)[0]; if (!byName.has(n)) byName.set(n, []); byName.get(n).push(p); }
  const found = {};
  for (const old of paths) {
    const a = parts(old), common = (p) => { const b = parts(p); let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
    const best = (byName.get(a[0]) || []).reduce((x, y) => (x && common(x) >= common(y) ? x : y), null);
    if (best) found[old] = best;
  }
  return found;
});

// Traktor: la collection.nml della versione più recente, in Documenti\Native Instruments\Traktor x.y.z
async function findTraktor() {
  const base = path.join(app.getPath('documents'), 'Native Instruments'), found = [];
  for (const d of await fsp.readdir(base).catch(() => [])) {
    const f = path.join(base, d, 'collection.nml');
    if (/^traktor/i.test(d) && fs.existsSync(f)) found.push({ f, v: (/([\d.]+)\s*$/.exec(d)?.[1] || '0').split('.').map(Number) });
  }
  found.sort((a, b) => { for (let i = 0; i < 4; i++) { const x = (b.v[i] || 0) - (a.v[i] || 0); if (x) return x; } return 0; });
  return found[0]?.f || null;
}

// esportazioni di rekordbox (XML), collection.nml di Traktor e playlist M3U da importare: [{ name, dir, xml, text }].
// paths = file trascinati; null = si chiede (kind 'traktor': prima si cerca da solo)
ipcMain.handle('lists:read', async (_e, paths, kind) => {
  if (!paths && kind === 'traktor') { const f = await findTraktor(); if (f) paths = [f]; }
  if (!paths) {
    const r = await dialog.showOpenDialog(here(), kind === 'traktor'
      ? { title: tm('Dov\'è la collection.nml di Traktor?'), defaultPath: app.getPath('documents'), properties: ['openFile'], filters: [{ name: tm('Collezione di Traktor (NML)'), extensions: ['nml'] }] }
      : kind === 'csv'
        ? { title: tm('Playlist esportata da un servizio di streaming'), properties: ['openFile'], filters: [{ name: tm('Playlist esportate (CSV)'), extensions: ['csv', 'txt'] }] }
        : { title: tm('Importa da rekordbox, Traktor o da playlist M3U'), properties: ['openFile', 'multiSelections'], filters: [{ name: tm('rekordbox (XML), Traktor (NML) e playlist (M3U, M3U8)'), extensions: ['xml', 'nml', 'm3u', 'm3u8'] }] });
    paths = r.canceled ? [] : r.filePaths;
  }
  const out = [];
  for (const p of paths) {
    if ((await fsp.stat(p)).size > 300e6) throw new Error(`${path.basename(p)} è troppo grande`);
    const buf = await fsp.readFile(p);
    let text;
    // le M3U vecchie non sono in UTF-8 ma nei caratteri di Windows
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1252').decode(buf); }
    out.push({ name: path.basename(p, path.extname(p)), dir: path.dirname(p), xml: path.extname(p).toLowerCase() === '.xml', text });
  }
  return out;
});

// Serato: cartelle _Serato_ in Musica e in cima ai dischi (quelli esterni hanno la loro). p = file .crate o cartella
// trascinata; null = si cercano da sole e, se non ce ne sono, si chiede. Torna { tracks, playlists, skipped } (vedi serato.js), null se annullato
let seratoP;
const seratoMod = () => seratoP || (seratoP = import(pathToFileURL(path.join(RENDERER_DIR, 'js', 'serato.js')).href));
ipcMain.handle('serato:read', async (_e, p) => {
  const { readSerato } = await seratoMod();
  const drives = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((d) => fs.existsSync(d));
  const asDir = (d) => (/^_serato_$/i.test(path.basename(d)) ? d : path.join(d, '_Serato_'));
  const isLib = (d) => fs.existsSync(path.join(d, 'database V2')) || fs.existsSync(path.join(d, 'Subcrates'));
  let dirs;
  if (p) dirs = [asDir(/\.crate$/i.test(p) ? path.dirname(path.dirname(p)) : p)];
  else {
    dirs = [path.join(app.getPath('music'), '_Serato_'), ...drives.map((d) => `${d}_Serato_`)].filter(isLib);
    if (!dirs.length) {
      const r = await dialog.showOpenDialog(here(), { title: tm('Dov\'è la cartella _Serato_?'), defaultPath: app.getPath('music'), properties: ['openDirectory'] });
      if (r.canceled) return null;
      dirs = [asDir(r.filePaths[0])];
    }
  }
  dirs = [...new Set(dirs.map((d) => path.resolve(d)))].filter(isLib);
  if (!dirs.length) throw new Error('lì non c\'è una libreria di Serato (la cartella _Serato_)');
  return readSerato(dirs, {
    readFile: (f) => fsp.readFile(f).catch(() => null),
    crates: async (d) => {
      const sub = path.join(d, 'Subcrates'), names = (await fsp.readdir(sub).catch(() => [])).filter((n) => /\.crate$/i.test(n)).sort();
      return Promise.all(names.map(async (name) => ({ name, bytes: await fsp.readFile(path.join(sub, name)) })));
    },
    exists: (f) => fsp.access(f).then(() => true, () => false),
    open: async (f) => {
      const fh = await fsp.open(f, 'r').catch(() => null);
      if (!fh) return null;
      const { size } = await fh.stat();
      const read = async (pos, len) => {
        const b = Buffer.alloc(Math.max(0, Math.min(len, size - pos, 64e6)));
        const { bytesRead } = await fh.read(b, 0, b.length, pos);
        return b.subarray(0, bytesRead);
      };
      return { size, read, close: () => fh.close() };
    },
    drives, root: (d) => path.parse(d).root, home: (d) => path.dirname(d) !== path.parse(d).root,
  });
});

// dati scritti nei file: { percorso: { title, artist, album, genre, year } }, null se il file non si legge
ipcMain.handle('tags:read', async (_e, paths) => {
  const out = {}, todo = [...paths];
  const worker = async () => {
    for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
      out[p] = await runProcess(ffmpeg(), ['-v', 'error', '-i', p, '-map', '0:a:0', '-c', 'copy', '-t', '0', '-f', 'ffmetadata', '-']).then(parseTags, () => null);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
});

// copertina dentro un file audio, come immagine quadrata per il disco; null se non c'è
const COVER_EXT = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav']);
ipcMain.handle('tags:cover', (_e, file) => new Promise((resolve) => {
  if (!COVER_EXT.has(path.extname(String(file)).toLowerCase())) { resolve(null); return; }
  execFile(ffmpeg(), ['-v', 'error', '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=240:240:force_original_aspect_ratio=increase,crop=240:240', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'],
    { encoding: 'buffer', maxBuffer: 4e6, timeout: 8000, windowsHide: true },
    (err, img) => resolve(err || !img.length ? null : `data:image/jpeg;base64,${img.toString('base64')}`));
}));

// scaletta della serata: testo da incollare o tabella per Excel, secondo il tipo scelto nel salvataggio
ipcMain.handle('text:copy', (_e, text) => clipboard.writeText(String(text)));
ipcMain.handle('setlist:save', async (_e, { name, txt, csv }) => {
  const r = await dialog.showSaveDialog(here(), {
    title: tm('Salva la scaletta'), defaultPath: path.join(app.getPath('documents'), `${name}.txt`),
    filters: [{ name: tm('Testo'), extensions: ['txt'] }, { name: tm('Tabella per Excel'), extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, path.extname(r.filePath).toLowerCase() === '.csv' ? csv : txt);
  return r.filePath;
});

let store = null;
const library = () => (store ||= libraryStore(app.getPath('userData')));

// ---------- ripartenza dopo un blocco ----------
// L'interfaccia manda ogni secondo un'istantanea della serata (brani, posizioni, manopole). Si tiene qui in memoria: se si
// chiude solo la finestra, quella ricaricata la riprende mentre il motore continua a suonare ('ui'). Su disco porta il segno
// "in corso": se all'avvio è ancora lì, Dawnset si è chiuso male e i brani tornano sui deck, fermi ('app').
const sessionFile = () => (sessionDisk ||= sessionStore(app.getPath('userData')));
let sessionDisk = null;
let sessionBoot = { unclean: false, snap: null };
let lastSnap = null;          // ultima istantanea arrivata dall'interfaccia
let uiReload = false;         // la finestra si sta ricaricando dopo essersi chiusa da sola, col motore vivo
let crashPid = null;          // il motore che suonava quando si è chiusa la finestra: se è ripartito, è vuoto
let langReload = false;       // la finestra si ricarica perché è cambiata la lingua (niente avviso di ripresa)
let appBootUsed = false;      // la ripresa dopo una chiusura sbagliata vale una volta sola
let engineOpen = {};          // ultime risposte del motore alle schede aperte: la finestra ricaricata non le riapre
let statusWatch = null;       // autotest: chi guarda le righe di stato del motore mentre la finestra si ricarica
const sessionListeners = new Set();   // autotest: chi vuole vedere le istantanee in arrivo
ipcMain.on('session:boot', (e) => {
  const mode = bootMode({ uiReload, engineAlive: !!engine, samePid: !!engine && engine.pid === crashPid, openLine: engineOpen.open, unclean: sessionBoot.unclean, appBootUsed });
  e.returnValue = { mode, snap: mode === 'ui' ? lastSnap : mode === 'app' ? sessionBoot.snap : null, engineLines: mode === 'ui' ? Object.values(engineOpen) : [], reason: langReload ? 'lang' : undefined };
  uiReload = false;
  langReload = false;
  appBootUsed = true;
});
ipcMain.on('session:save', (_e, snap) => {
  lastSnap = snap;
  sessionFile().save(snap);
  for (const f of sessionListeners) f(snap);
});
ipcMain.handle('library:load', async () => {
  const d = await library().load();
  if (d.recovered || d.unreadable) log('libreria', d.recovered ? `illeggibile, ripresa la copia ${d.recovered}` : 'illeggibile e senza copie');
  return d;
});
ipcMain.handle('library:save', async (_e, data) => { await library().save(data); return true; });
ipcMain.handle('library:backups', () => library().list());
ipcMain.handle('library:restore', (_e, name) => library().restore(name));

// ---------- ffmpeg installato dall'app ----------
let toolsJob = null;   // installazione in corso: { ctl, done }
ipcMain.handle('tools:missing', () => Object.keys(TOOL_ENV).filter((n) => tool(n) === n && !toolsSetup.inPath(n)));
function installTools(names, release) {
  if (toolsJob) return toolsJob.done;
  const ctl = new AbortController(), total = names.reduce((s, n) => s + toolsSetup.TOOLS[n].mb, 0);
  const run = async () => {
    let before = 0;
    for (const name of names) {
      let last = -1;
      const v = await toolsSetup.install({
        dir: toolsSetup.toolsDir(), name, release, signal: ctl.signal, fetch: (url, o) => net.fetch(url, o),
        say: (mb, text) => {
          const pct = Math.min(99, Math.round(((before + mb) / total) * 100));
          if (pct === last && !/^Inst/.test(text)) return;
          last = pct;
          if (win && !win.isDestroyed()) win.webContents.send('tools:progress', { pct, text });
        },
      });
      before += toolsSetup.TOOLS[name].mb;
      log('programmi', `${name} ${v} installato`);
    }
    return true;
  };
  const done = run().catch((e) => {
    if (ctl.signal.aborted) return false;
    log('programmi', `installazione non riuscita: ${e.message}`);
    throw e;
  }).finally(() => { toolsJob = null; });
  toolsJob = { ctl, done };
  return done;
}
ipcMain.handle('tools:install', (_e, names) => installTools(names.filter((n) => n in TOOL_ENV)));   // false se annullata
ipcMain.handle('tools:cancel', () => { if (toolsJob) toolsJob.ctl.abort(); });

// yt-dlp (quello dell'utente) con il motore JavaScript che YouTube richiede (il Node di Electron) e con il nostro
// ffmpeg, se è nostro. Spento o file sparito: un errore che dice cosa fare
function ytdlp(args, onLine) {
  const yt = ytTool();
  if (!yt) return Promise.reject(new Error('YouTube è spento: attivalo nelle impostazioni con il tuo yt-dlp'));
  if (!fs.existsSync(yt)) return Promise.reject(new Error(ytChoice.missingText(!!YT_ENV)));
  const ff = ffmpeg();
  return runProcess(yt, ['--js-runtimes', `node:${process.execPath}`, ...(ff === 'ffmpeg' ? [] : ['--ffmpeg-location', ff]), ...args], onLine, { ELECTRON_RUN_AS_NODE: '1' })
    .catch((e) => { throw /^manca /.test(e.message) ? new Error(ytChoice.missingText(!!YT_ENV)) : e; });   // yt-dlp non si installa da Dawnset
}
// i file che la finestra di scelta o la ricerca sul PC hanno proposto: yt:set salva solo uno di questi
const ytOffers = ytChoice.createOffers();
// opts.version = false (all'avvio): basta sapere se è acceso, senza far partire yt-dlp
ipcMain.handle('yt:state', async (_e, opts) => {
  const p = ytTool();
  return {
    on: !!p, path: ytOffers.add(p) || null, version: p && opts?.version !== false ? await ytChoice.version(p) : null, env: !!YT_ENV,
    suggest: ytOffers.add(ytChoice.suggest({ toolsDir: toolsSetup.toolsDir(), pathDirs: (process.env.PATH || '').split(path.delimiter) })),
  };
});
ipcMain.handle('yt:choose', async (_e, defaultPath) => {
  const r = await dialog.showOpenDialog(here(), { title: tm('Scegli il tuo yt-dlp'), defaultPath: defaultPath || undefined, properties: ['openFile'], filters: [{ name: 'yt-dlp', extensions: ['exe'] }] });
  return r.canceled || !r.filePaths.length ? null : ytOffers.add(r.filePaths[0]);
});
// null spegne YouTube; un file si salva solo se l'ha proposto Dawnset e risponde come yt-dlp
ipcMain.handle('yt:set', async (_e, p) => {
  if (YT_ENV) return { ok: false, error: 'yt-dlp è indicato dalla variabile DAWNSET_YTDLP' };
  if (p && !ytOffers.has(p)) return { ok: false, error: 'scegli il file con "Scegli…"' };
  const version = p ? await ytChoice.version(p) : null;
  if (p && !version) return { ok: false, error: 'questo file non risponde come yt-dlp' };
  try { ytChoice.saveChoice(ytFile(), p || null); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, version };
});
// yt-dlp si aggiorna da sé (-U), solo quando l'utente lo chiede
ipcMain.handle('yt:update', async () => {
  const yt = ytTool();
  if (!yt || !fs.existsSync(yt)) return { ok: false, text: ytChoice.missingText(!!YT_ENV) };
  const { err, out, errOut } = await ytChoice.runTimed(yt, ['-U'], 120000);
  const text = `${out || ''}\n${errOut || ''}`.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' · ') || (err ? err.message : '');
  return { ok: !err, text };
});

ipcMain.handle('yt:search', async (_e, query) => {
  const q = String(query || '').trim();
  if (!q) return [];
  const isUrl = /^https?:\/\//i.test(q);
  const out = await ytdlp(['--flat-playlist', '-J', '--no-warnings', isUrl ? q : `ytsearch20:${q}`]);
  const j = JSON.parse(out);
  const entries = j.entries ? j.entries : [j];
  return entries.filter((e) => e && e.id).map((e) => ({
    id: e.id,
    title: e.title || e.id,
    channel: e.channel || e.uploader || '',
    duration: e.duration || 0,
    url: e.webpage_url || (e.url && /^https?:/.test(e.url) ? e.url : `https://www.youtube.com/watch?v=${e.id}`),
    thumb: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
    list: j.entries ? j.title || '' : '',   // nome della playlist, se il link è una playlist
  }));
});

ipcMain.handle('yt:download', async (event, { id, url, audioOnly }) => {
  const dir = ytDir();
  await fsp.mkdir(dir, { recursive: true });
  const kind = audioOnly ? 'a' : 'v';
  const metaPath = path.join(dir, `${id}.${kind}.json`);
  try {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
    await fsp.access(meta.path);
    return meta;
  } catch { /* non in cache */ }

  const fmt = audioOnly
    ? 'ba[ext=m4a]/ba'
    : 'bv*[height<=480][vcodec^=avc1]+ba[ext=m4a]/b[height<=480][ext=mp4]/bv*[height<=480]+ba/b';
  const args = [
    '-f', fmt, '--no-playlist', '--newline', '--progress', '--no-warnings',
    '--merge-output-format', 'mp4',
    '-o', path.join(dir, `%(id)s.${kind}.%(ext)s`),
    '--print', 'after_move:%(.{id,title,channel,uploader,duration,filepath})j',
    url,
  ];
  let last = -1;
  const out = await ytdlp(args, (line) => {
    const m = /\[download\]\s+([\d.]+)%/.exec(line);
    if (!m) return;
    const pct = parseFloat(m[1]);
    if (pct !== last) { last = pct; event.sender.send('yt:progress', { id, pct }); }
  });
  const jsonLine = out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  if (!jsonLine) throw new Error('Download non riuscito');
  const info = JSON.parse(jsonLine);
  const meta = {
    ytId: id, path: info.filepath, title: info.title || id,
    artist: info.channel || info.uploader || '', duration: info.duration || 0, audioOnly: !!audioOnly,
  };
  await fsp.writeFile(metaPath, JSON.stringify(meta));
  return meta;
});

// ---------- Audius e playlist di streaming (streaming-main.js) ----------
let streamingP;
const streaming = () => streamingP || (streamingP = import(pathToFileURL(path.join(RENDERER_DIR, 'js', 'streaming.js')).href)
  .then((parse) => require('./streaming-main').createStreaming({ fetch: (url, o) => net.fetch(url, o), dir: userFile('audius'), jamendoDir: userFile('jamendo'), parse })));
ipcMain.handle('audius:search', async (_e, q) => (await streaming()).search(q));
ipcMain.handle('audius:trending', async (_e, genre) => (await streaming()).trending(genre));
ipcMain.handle('audius:download', async (event, track) => (await streaming()).download(track, (pct) => event.sender.send('audius:progress', { id: track.id, pct })));
ipcMain.handle('stream:playlist', async (_e, url) => (await streaming()).playlist(url));
ipcMain.handle('jamendo:search', async (_e, q, key) => (await streaming()).jamendoSearch(q, key));   // key = la chiave dell'utente
ipcMain.handle('jamendo:download', async (event, track) => (await streaming()).jamendoDownload(track, (pct) => event.sender.send('jamendo:progress', { id: track.id, pct })));
// pagine dei servizi aperte nel browser (solo queste: un indirizzo qualsiasi non passa)
ipcMain.handle('web:open', (_e, url) => (/^https:\/\/((devportal|www)\.jamendo\.com|audius\.co)\//.test(String(url)) ? shell.openExternal(url) : false));   // anche la pagina di un brano su Audius, per comprarlo

async function saveRecording(wavPaths) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const r = await dialog.showSaveDialog(here(), {
    title: tm('Salva registrazione del mix'),
    defaultPath: path.join(app.getPath('music'), `mix-${stamp}.mp3`),
    filters: [{ name: 'MP3', extensions: ['mp3'] }, { name: 'WAV', extensions: ['wav'] }],
  });
  if (r.canceled || !r.filePath) {
    // «Annulla» non butta via niente: si decide qui
    const a = await dialog.showMessageBox(win, {
      type: 'question', title: 'Dawnset', message: tm('La registrazione non è ancora salvata.'),
      detail: tm('Se decidi dopo, Dawnset te la ripropone alla prossima apertura.'),
      buttons: [tm('Scegli dove salvarla'), tm('Decidi dopo'), tm('Elimina')], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (a.response === 0) return saveRecording(wavPaths);
    if (a.response === 2) { await dropRecording(wavPaths); return { deleted: true }; }
    return { later: true };
  }
  const target = r.filePath;
  const ext = path.extname(target).toLowerCase();
  let result;
  try {
    // WAV a 16 bit (ascoltabile ovunque, RF64 se supera i 4 GB) o MP3 a 320 kbit/s; più pezzi diventano un file solo
    const codec = ext === '.mp3' ? ['-codec:a', 'libmp3lame', '-b:a', '320k'] : ['-codec:a', 'pcm_s16le', '-rf64', 'auto'];
    const join = wavPaths.length > 1 ? ['-filter_complex', `concat=n=${wavPaths.length}:v=0:a=1`] : [];
    await runProcess(ffmpeg(), ['-y', '-loglevel', 'error', ...wavPaths.flatMap((p) => ['-i', p]), ...join, ...codec, target]);
    result = { path: target };
  } catch (err) {
    const base = target.replace(/\.[^.]+$/, '');
    try {
      for (const [i, p] of wavPaths.entries()) await fsp.copyFile(p, `${base}-float${i ? i + 1 : ''}.wav`);
    } catch (e) { throw new Error(`${e.code === 'ENOSPC' ? 'disco pieno' : e.message}. La ritrovi alla prossima apertura di Dawnset`); }
    result = { path: `${base}-float.wav`, warning: `Conversione non riuscita (${err.message}): salvato il WAV originale` };
  }
  await dropRecording(wavPaths);   // solo adesso: prima la copia salvata, poi via l'originale
  return result;
}
const dropRecording = (wavPaths) => Promise.all(wavPaths.map((p) => fsp.unlink(p).catch(() => {})));
ipcMain.handle('rec:save', (_e, wavPaths) => saveRecording(wavPaths));

// registrazioni rimaste nella cartella temporanea: app chiusa mentre registrava, o «Decidi dopo»
ipcMain.handle('rec:recover', async () => {
  if (SELFTEST) return [];
  const dir = app.getPath('temp');
  const out = [];
  for (const f of (await fsp.readdir(dir).catch(() => [])).filter((x) => /^(dawnset|dawnset)-rec-\d+\.wav$/.test(x))) {
    const p = path.join(dir, f);
    const st = await fsp.stat(p).catch(() => null);
    if (!st) continue;
    if (st.size < 1000) { await dropRecording([p]); continue; }   // solo l'intestazione: non c'è audio
    const min = Math.max(1, Math.round(st.size / (PCM_RATE * 8) / 60));
    const a = await dialog.showMessageBox(win, {
      type: 'question', title: 'Dawnset', message: tm('C\'è una registrazione non salvata del {data}.', { data: st.mtime.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) }),
      detail: min === 1 ? tm('Dura circa 1 minuto.') : tm('Dura circa {n} minuti.', { n: min }), buttons: [tm('Salva…'), tm('Decidi dopo'), tm('Elimina')], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (a.response === 0) out.push(await saveRecording([p]).catch((e) => ({ warning: `Registrazione non salvata: ${e.message}` })));
    if (a.response === 2) await dropRecording([p]);
  }
  return out;
});

// ---------- motore audio nativo ----------
// dawnset-audio.exe fa tutto l'audio (WASAPI esclusivo a bassa latenza). Riceve comandi testuali su
// stdin e manda stato ed eventi su stdout: qui si inoltrano righe fra lui e l'interfaccia.
const ENGINE_EXE = path.join(__dirname, 'native', 'build', 'dawnset-audio.exe');
const PCM_RATE = 48000;
let engine = null;
const crashes = [];   // quando si è chiuso da solo nell'ultimo minuto

function startEngine() {
  const p = (engine = spawn(ENGINE_EXE, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }));
  const toUi = (line) => { if (win && !win.isDestroyed()) win.webContents.send('engine:line', line); };
  let buf = '';
  p.stdin.on('error', () => {});   // si sta scrivendo a un motore appena chiuso: se ne occupa exit
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      if (statusWatch && line.startsWith('S ')) statusWatch(line);
      if (line === 'E front 0') log('primo piano', 'Windows non ha dato il primo piano a Dawnset');
      const m = /^E (open|cueout|boothout|micin|auxin) /.exec(line);
      if (m) engineOpen[m[1]] = line;
      toUi(line);
    }
  });
  p.stderr.on('data', (d) => { console.error('[engine]', String(d).trim()); log('motore', String(d).trim()); });
  p.on('error', (err) => toUi(`E fatal "${err.message}"`));
  p.on('exit', (code) => {
    engine = null;
    engineOpen = {};
    if (quitting) return;
    console.error(`[engine] chiuso da solo, codice ${code}`);
    log('motore', `chiuso da solo, codice ${code}`);
    toUi(`E exit ${code}`);
    // si riavvia, e l'interfaccia gli ridà brani e posizioni; se si chiude di continuo si smette
    const now = Date.now();
    crashes.push(now);
    while (now - crashes[0] > 60000) crashes.shift();
    if (crashes.length <= 3) startEngine(); else toUi('E fatal "si chiude di continuo"');
  });
}

ipcMain.on('engine:cmd', (_e, line) => { if (engine) engine.stdin.write(line + '\n'); });

// Decodifica (ffmpeg) in PCM float 32 stereo a 48 kHz, con cache su disco: un brano si decodifica una volta.
const PCM_DIR = () => userFile('pcm');
const PCM_KEEP = 40;
// opts.mix: un mix registrato per la rilettura: cartella a parte (pcm-mix) che tiene solo 2 file, così
// i brani dei deck non escono dalla cache
const PCM_MIX_DIR = () => userFile('pcm-mix');
const PCM_MIX_KEEP = 2;
const fileKey = (file, st) => crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 20);
const decoding = new Map();   // decodifiche in corso per file di cache: due richieste dello stesso brano condividono la stessa
function decodeToCache(file, mix = false) {
  const id = file + '|' + mix;
  if (!decoding.has(id)) decoding.set(id, decodeOnce(file, mix).finally(() => decoding.delete(id)));
  return decoding.get(id);
}
async function decodeOnce(file, mix) {
  const st = await fsp.stat(file);
  const key = fileKey(file, st);
  const dir = mix ? PCM_MIX_DIR() : PCM_DIR();
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, `${key}.f32`);
  try {
    await fsp.access(out);
    const now = new Date();
    await fsp.utimes(out, now, now);
    return { pcm: out, sr: PCM_RATE };
  } catch { /* da decodificare */ }
  const tmp = out + '.part';
  await runProcess(ffmpeg(), ['-y', '-v', 'error', '-i', file, '-vn', '-f', 'f32le', '-ac', '2', '-ar', String(PCM_RATE), tmp], null, {}, (c) => trackChild(c, [tmp]));
  await fsp.rename(tmp, out);
  pruneCache(dir, mix ? PCM_MIX_KEEP : PCM_KEEP, out).catch(() => {});
  return { pcm: out, sr: PCM_RATE };
}
ipcMain.handle('engine:decode', (_e, file, opts) => decodeToCache(file, !!(opts && opts.mix)));

async function pruneCache(dir, keep, except, ext = '.f32') {
  const files = (await fsp.readdir(dir)).filter((f) => f.endsWith(ext) && !f.startsWith('pad-'));
  const st = await Promise.all(files.map(async (f) => ({ f: path.join(dir, f), t: (await fsp.stat(path.join(dir, f))).mtimeMs })));
  st.sort((a, b) => b.t - a.t);
  for (const x of st.slice(keep)) if (x.f !== except) await fsp.unlink(x.f).catch(() => {});
}

// campioni del sampler generati nell'interfaccia: PCM stereo interleaved scritto su file per il motore
ipcMain.handle('engine:writePcm', async (_e, { name, data }) => {
  await fsp.mkdir(PCM_DIR(), { recursive: true });
  const out = path.join(PCM_DIR(), `pad-${String(name).replace(/[^\w-]/g, '_')}.f32`);
  await fsp.writeFile(out, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  return out;
});

ipcMain.handle('rec:tempPath', () => path.join(app.getPath(SELFTEST ? 'userData' : 'temp'), `cueline-rec-${Date.now()}.wav`));

// ---------- mappe dei controller MIDI ----------
// Le mappe di Mixxx (se è installato): cartella del programma e cartella delle mappe dell'utente.
const MIXXX_DIRS = () => [
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mixxx', 'controllers'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Mixxx', 'controllers'),
  path.join(process.env.LOCALAPPDATA || '', 'Mixxx', 'controllers'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Mixxx', 'controllers'),
].filter((d) => fs.existsSync(d));

ipcMain.handle('midi:mixxxIndex', async () => {
  const out = [];
  for (const dir of MIXXX_DIRS()) {
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (!f.endsWith('.midi.xml')) continue;
      const file = path.join(dir, f);
      const head = (await fsp.readFile(file, 'utf8').catch(() => '')).slice(0, 4000);
      const name = (/<name>\s*([^<]*?)\s*<\/name>/.exec(head) || [])[1] || f.replace(/\.midi\.xml$/, '');
      const controllerId = (/<controller\s+id="([^"]*)"/.exec(head) || [])[1] || '';
      out.push({ file, name: name.replace(/&amp;/g, '&'), controllerId: controllerId.replace(/&amp;/g, '&') });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
});

// si leggono solo file .midi.xml delle cartelle di Mixxx
ipcMain.handle('midi:readMixxx', async (_e, file) => {
  const f = path.resolve(String(file || ''));
  if (!f.endsWith('.midi.xml') || !MIXXX_DIRS().some((d) => f.startsWith(path.resolve(d) + path.sep))) throw new Error('file non consentito');
  return fsp.readFile(f, 'utf8');
});

// script di una mappa di Mixxx: solo file .js (nome semplice), cercati accanto alla mappa e nelle cartelle di
// Mixxx; common-controller-scripts.js va sempre per primo, come in Mixxx
ipcMain.handle('midi:readMixxxScripts', async (_e, xmlFile, names) => {
  const list = ['common-controller-scripts.js', ...(Array.isArray(names) ? names : []).map(String).filter((n) => n !== 'common-controller-scripts.js')];
  const dirs = [...(xmlFile ? [path.dirname(path.resolve(String(xmlFile)))] : []), ...MIXXX_DIRS()];
  const out = [];
  for (const name of list) {
    if (!/^[^\\/:*?"<>|]+\.js$/i.test(name)) throw new Error(`nome di script non consentito: ${name}`);
    let text = null;
    for (const d of dirs) { text = await fsp.readFile(path.join(d, name), 'utf8').catch(() => null); if (text != null) break; }
    if (text == null) throw new Error(`manca lo script ${name} (è nella cartella di Mixxx?)`);
    out.push({ name, text });
  }
  return out;
});

// importa una mappa da file: di Mixxx (.midi.xml) o condivisa da un altro utente Dawnset (.json)
ipcMain.handle('midi:openFile', async () => {
  const r = await dialog.showOpenDialog(here(), {
    title: tm('Importa una mappa per il controller'),
    properties: ['openFile'],
    filters: [{ name: tm('Mappe controller (Mixxx .midi.xml, Dawnset .json)'), extensions: ['xml', 'json'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  if ((await fsp.stat(file)).size > 5e6) throw new Error('file troppo grande per una mappa');
  return { file, text: await fsp.readFile(file, 'utf8') };
});

// esporta la mappa attiva per condividerla
ipcMain.handle('midi:saveFile', async (_e, { name, text }) => {
  const safe = String(name || 'mappa').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'mappa';
  const r = await dialog.showSaveDialog(here(), {
    title: tm('Esporta la mappa del controller'),
    defaultPath: path.join(app.getPath('documents'), `${safe}.cueline-midi.json`),
    filters: [{ name: tm('Mappa Dawnset'), extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await fsp.writeFile(r.filePath, String(text));
  return r.filePath;
});

// ---------- STEMS: separazione in voce / basso / batteria (+ strumenti) con Demucs v4 ----------
// Il motore di separazione è un Python a parte (lo installa l'app: stems-install.js); qui si lancia
// tools\stems.py sul PCM già decodificato. Una separazione alla volta (usa la scheda video), con cache su disco.
const stemsPy = () => { const d = stemsSetup.envDir(); return stemsSetup.ready(d) ? stemsSetup.pyOf(d) : null; };   // null = non installato
const STEMS_SCRIPT = path.join(__dirname, 'tools', 'stems.py');
const STEMS_DIR = () => userFile('stems');
const STEMS_KEEP = 12;
const stemsJobs = [];   // in attesa: { pcm, out, deck, sender, resolve, reject }
let stemsBusy = false;
let stemsCur = null;    // separazione in corso (con il suo processo in job.child)

ipcMain.handle('stems:check', () => ({ ok: !!stemsPy(), env: stemsSetup.envDir() }));

// installazione: una alla volta, in sottofondo a bassa priorità. Chiudendo l'app si ferma e la volta dopo riprende
let stemsInst = null;   // { ctl, child }
ipcMain.handle('stems:plan', () => stemsSetup.plan(stemsSetup.envDir()));
ipcMain.handle('stems:install', async (event) => {
  if (stemsInst) throw new Error('installazione già in corso');
  const dir = stemsSetup.envDir(), inst = (stemsInst = { ctl: new AbortController(), child: null }), { signal } = inst.ctl;
  try {
    const r = await stemsSetup.install({
      dir, signal, script: STEMS_SCRIPT, fetch: (url, o) => net.fetch(url, o),
      say: (pct, text) => { if (!event.sender.isDestroyed()) event.sender.send('stems:install', { pct, text }); },
      run: (cmd, args, onLine, env) => {
        signal.throwIfAborted();
        return runProcess(cmd, args, onLine, env, (child) => {
          inst.child = child;
          trackChild(child, []);
          try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* priorità normale */ }
        });
      },
    });
    log('stems', `installati (${r.device})`);
    return r;
  } catch (e) {
    if (signal.aborted) { await dropStems(dir); return null; }
    log('stems', `installazione non riuscita: ${e.message}`);
    throw e;
  } finally { stemsInst = null; }
});
// solo una cartella con il segno di installazione non finita: mai quella di un motore pronto, mai altro
const dropStems = (dir) => (stemsSetup.partial(dir) ? fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) : null);
ipcMain.handle('stems:cancel', async () => {
  if (!stemsInst) return dropStems(stemsSetup.envDir());
  stemsInst.ctl.abort();
  const c = stemsInst.child;
  if (c && c.exitCode === null) spawn('taskkill', ['/T', '/F', '/PID', String(c.pid)], { windowsHide: true }).on('error', () => {});
  return null;
});

async function stemsNext() {
  if (quitting || stemsBusy || !stemsJobs.length) return;
  stemsBusy = true;
  const job = (stemsCur = stemsJobs.shift());
  const tmp = job.out + '.part', models = path.join(stemsSetup.envDir(), 'models');
  try {
    let last = -1;
    // job.envelopes: solo gli inviluppi di basso e batteria per l'analisi di un mix (avanzamento a job.onPct, non al deck)
    const args = job.envelopes ? [STEMS_SCRIPT, '--envelopes', job.pcm, tmp] : [STEMS_SCRIPT, job.pcm, tmp];
    const out = await runProcess(stemsPy(), args, (line) => {
      const m = /^P ([\d.]+)/.exec(line);
      if (!m || job.sender.isDestroyed()) return;
      const p = Math.round(parseFloat(m[1]) * 100);
      if (p === last) return;
      last = p;
      if (job.envelopes) { if (job.onPct) job.onPct(p); } else job.sender.send('stems:progress', { deck: job.deck, pct: p });
    }, { TORCH_HOME: models, HF_HOME: models }, (child) => {
      job.child = child;
      trackChild(child, [tmp]);
      // la separazione lavora in sottofondo: non deve rallentare l'interfaccia (l'audio ha già la priorità più alta)
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* priorità normale */ }
    });
    await fsp.rename(tmp, job.out);
    if (!job.envelopes) pruneCache(STEMS_DIR(), STEMS_KEEP, job.out, '.stm').catch(() => {});
    const ok = out.split(/\r?\n/).find((l) => l.startsWith('OK ')) || '';
    job.resolve({ stems: job.out, cached: false, secs: +ok.split(' ')[1] || 0, device: ok.split(' ')[2] || '' });
  } catch (err) {
    fsp.unlink(tmp).catch(() => {});
    job.reject(err);
  } finally {
    stemsBusy = false;
    stemsCur = null;
    stemsNext();
  }
}

// pcm: il file della cache di decodifica; deck: chi lo chiede (una richiesta nuova dello stesso deck
// sostituisce quella che non è ancora partita)
ipcMain.handle('stems:separate', async (event, { pcm, deck }) => {
  if (!stemsPy()) throw new Error('motore STEMS non installato');
  await fsp.mkdir(STEMS_DIR(), { recursive: true });
  const out = path.join(STEMS_DIR(), path.basename(pcm).replace(/\.f32$/, '.stm'));
  try {
    await fsp.access(out);
    const now = new Date();
    await fsp.utimes(out, now, now);
    return { stems: out, cached: true };
  } catch { /* da separare */ }
  for (let i = stemsJobs.length - 1; i >= 0; i--) {
    if (stemsJobs[i].deck === deck) stemsJobs.splice(i, 1)[0].reject(new Error('sostituita da un altro brano'));
  }
  return new Promise((resolve, reject) => {
    stemsJobs.push({ pcm, out, deck, sender: event.sender, resolve, reject });
    stemsNext();
  });
});

// ---------- Impara dai mix: analisi di un mix registrato, in un processo a parte, con cache su disco ----------
// tools\mix-analyze.mjs gira con il Node di Electron (ELECTRON_RUN_AS_NODE) a priorità sotto il normale: legge il mix
// con ffmpeg, calcola le caratteristiche e scrive la lettura (<chiave>.json) e i picchi (<chiave>.peaks).
// Gli inviluppi di basso e batteria (STEMS, facoltativi) arrivano dopo, in sottofondo (<chiave>.env), e la lettura si aggiorna.
const MIX_DIR = () => userFile('mixes');
const MIX_SCRIPT = path.join(__dirname, 'tools', 'mix-analyze.mjs');
const validKey = (k) => typeof k === 'string' && /^[0-9a-f]{20}$/.test(k);
// durata massima del mix (MAX_MIX_SEC) e versione della lettura (MIX_VERSION) stanno in mix-detect.js, così le leggono anche i banchi di prova
let mixDetectP = null;
const mixDetect = () => mixDetectP || (mixDetectP = import(pathToFileURL(path.join(RENDERER_DIR, 'js', 'mix-detect.js')).href));
const mixVersion = () => mixDetect().then((m) => m.MIX_VERSION);
let mixCur = null;   // analisi in corso: { key, child, promise, cancel, cancelled }
let mixWanted = null;   // chiave dell'ultimo mix aperto: gli altri non ricevono il miglioramento STEMS
const mixEnhancing = new Map();   // chiave → percentuale del miglioramento STEMS in corso
const mixStemsFailed = new Set();   // chiavi per cui gli inviluppi STEMS sono falliti in questa sessione: non si riprova a ogni apertura
const mixStemsFailTest = new Set();   // self-test: file per cui gli inviluppi STEMS falliscono apposta
let mixRun = 0;

// un mix nuovo lascia gli altri: niente inviluppi STEMS per loro (tolti dalla coda, o fermati se già partiti)
function abandonMixStems(key) {
  for (let i = stemsJobs.length - 1; i >= 0; i--) {
    if (stemsJobs[i].envelopes && stemsJobs[i].deck !== 'mix:' + key) stemsJobs.splice(i, 1)[0].reject(new Error('mix lasciato'));
  }
  if (stemsCur && stemsCur.envelopes && stemsCur.deck !== 'mix:' + key && stemsCur.child) {
    try { stemsCur.child.kill(); } catch { /* già finito */ }
  }
}

// ferma il processo di analisi e il suo ffmpeg: prima chiudendo lo standard input (il processo ferma ffmpeg da sé), poi,
// se è ancora vivo, terminando tutto l'albero dei processi
function stopMixChild(child) {
  try { child.stdin.end(); } catch { /* già chiuso */ }
  setTimeout(() => {
    if (child.exitCode !== null || child.signalCode) return;
    if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }).on('error', () => {});
    else try { child.kill('SIGKILL'); } catch { /* già finito */ }
  }, 3000).unref();
}

// Cambi di brano segnati dall'utente in "Impara dai mix": <chiave>.cuts.json, secondi in ordine ([] = nessun cambio).
// Senza il file, i confini li trova l'app. La lettura in cache vale solo se è stata fatta con gli stessi cambi.
const cutsFile = (key) => path.join(MIX_DIR(), `${key}.cuts.json`);
async function readCuts(key) {
  try {
    const c = JSON.parse(await fsp.readFile(cutsFile(key), 'utf8'));
    return Array.isArray(c) && c.every((x) => Number.isFinite(x)) ? c : null;
  } catch { return null; }
}
const cutsTag = (c) => JSON.stringify(Array.isArray(c) ? c.map((x) => +(+x).toFixed(3)) : null);
const CUTS_CHANGED = 'cambi di brano cambiati durante l\'analisi';
let mixSegmentsP = null;
const mixSegments = () => mixSegmentsP || (mixSegmentsP = import(pathToFileURL(path.join(RENDERER_DIR, 'js', 'mix-segments.js')).href));
// i cambi salvati come li riporta la lettura (cleanCuts sulla durata del mix): per vedere se la cache vale
const cleanStored = async (cuts, duration) => (cuts ? (await mixSegments()).cleanCuts(cuts, duration) : null);

// lancia mix-analyze.mjs su `file`; scrive prima in file .part, poi li rinomina (picchi per primi: il JSON chiude)
async function runMixAnalysis(file, key, { stemsFile = null, onPct = null, onChild = null } = {}) {
  const dir = MIX_DIR();
  await fsp.mkdir(dir, { recursive: true });
  const base = path.join(dir, key), run = `${process.pid}-${++mixRun}`, tj = `${base}.${run}.json.part`, tp = `${base}.${run}.peaks.part`;   // nomi propri di ogni lancio: un lancio annullato non tocca quelli del successivo
  const args = [MIX_SCRIPT, file, tj, tp, String((await mixDetect()).MAX_MIX_SEC), '--watch-stdin'];
  if (stemsFile) args.push('--stems', stemsFile);
  const cuts = await readCuts(key);
  if (cuts) args.push('--cuts', cuts.join(','));
  let last = -1;
  try {
    await runProcess(process.execPath, args, (line) => {
      const m = /^P ([\d.]+)/.exec(line);
      if (!m || !onPct) return;
      const p = Math.round(parseFloat(m[1]) * 100);
      if (p !== last) { last = p; onPct(p); }
    }, { ELECTRON_RUN_AS_NODE: '1', DAWNSET_FFMPEG: ffmpeg() }, (child) => {
      if (onChild) onChild(child);
      trackChild(child, [tj, tp]);
      try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* priorità normale */ }
    });
    // i cambi sono cambiati mentre lavorava ("Rileggi" durante il miglioramento STEMS): questa lettura non vale più
    if (cutsTag(await readCuts(key)) !== cutsTag(cuts)) throw new Error(CUTS_CHANGED);
    await fsp.rename(tp, base + '.peaks');
    await fsp.rename(tj, base + '.json');
  } catch (err) {
    fsp.unlink(tj).catch(() => {});
    fsp.unlink(tp).catch(() => {});
    throw err;
  }
  return JSON.parse(await fsp.readFile(base + '.json', 'utf8'));
}

// Dopo la prima lettura, se l'ambiente STEMS c'è: inviluppi di basso e batteria, poi la lettura rifatta con quelli.
// Al renderer 'mix:stems': { key, pct } mentre lavora (inviluppi 0-90 %, lettura rifatta 90-100 %), { key, failed }
// se fallisce, { key, off } se per questo mix non lavora ("separa al caricamento" spento nelle impostazioni, STEMS
// assente, già fallito, mix lasciato per un altro).
async function enhanceMixWithStems(file, key, sender, auto = true) {
  const say = (d) => { if (!sender.isDestroyed()) sender.send('mix:stems', { key, ...d }); };
  if (!auto) { say({ off: true }); return; }
  if (mixEnhancing.has(key)) { say({ pct: mixEnhancing.get(key) }); return; }
  if (mixStemsFailed.has(key) || !stemsPy()) { say({ off: true }); return; }
  const pct = (p) => { mixEnhancing.set(key, p); say({ pct: p }); };
  const left = () => mixWanted !== key;
  pct(0);
  try {
    if (mixStemsFailTest.has(file)) throw new Error('fallimento di prova del self-test');
    const env = path.join(MIX_DIR(), `${key}.env`);
    if (!fs.existsSync(env)) {
      const { pcm } = await decodeToCache(file, true);
      if (left()) throw new Error('mix lasciato');
      await new Promise((resolve, reject) => {
        stemsJobs.push({ pcm, out: env, deck: 'mix:' + key, envelopes: true, onPct: (p) => pct(Math.round(p * 0.9)), sender, resolve, reject });
        stemsNext();
      });
    }
    if (left()) throw new Error('mix lasciato');
    const lettura = await runMixAnalysis(file, key, { stemsFile: env, onPct: (p) => pct(90 + Math.round(p / 10)) });
    if (left()) throw new Error('mix lasciato');
    if (!sender.isDestroyed()) sender.send('mix:updated', { key, lettura });
  } catch (err) {
    if (left()) { say({ off: true }); return; }   // lasciato: si riprova alla prossima apertura
    if (err.message === CUTS_CHANGED) { say({ off: true }); return; }   // rifatto con altri cambi: si riprova alla prossima apertura
    mixStemsFailed.add(key);
    say({ failed: true });
    console.warn('inviluppi STEMS del mix non disponibili:', err.message);   // la prima lettura resta valida
  } finally { mixEnhancing.delete(key); }
}

// opts.stems === false: "separa al caricamento" è spento, niente miglioramento STEMS automatico
ipcMain.handle('mix:analyze', async (event, file, opts) => {
  const st = await fsp.stat(file);
  const key = fileKey(file, st);
  const sender = event.sender, auto = !(opts && opts.stems === false);
  // un mix nuovo (anche già in cache) ferma l'analisi e il miglioramento STEMS di quello di prima
  mixWanted = key;
  if (mixCur && mixCur.key !== key) mixCur.cancel();
  abandonMixStems(key);
  try {
    const lettura = JSON.parse(await fsp.readFile(path.join(MIX_DIR(), `${key}.json`), 'utf8'));
    await fsp.access(path.join(MIX_DIR(), `${key}.peaks`));
    if (lettura.version === await mixVersion() && cutsTag(lettura.cuts) === cutsTag(await cleanStored(await readCuts(key), lettura.source.duration))) {
      if (!lettura.stems) enhanceMixWithStems(file, key, sender, auto);
      return { key, lettura };
    }
  } catch { /* cache assente, rovinata o vecchia: si rifà in silenzio */ }
  const tag = cutsTag(await readCuts(key));
  if (mixCur && mixCur.key === key && mixCur.tag === tag && !mixCur.cancelled) return mixCur.promise;      // la stessa analisi è già in corso
  if (mixCur) mixCur.cancel();                                  // una nuova annulla quella in corso
  const cur = { key, tag, child: null, cancelled: false };
  cur.cancel = () => { cur.cancelled = true; if (cur.child) stopMixChild(cur.child); };
  cur.promise = (async () => {
    try {
      // gli inviluppi STEMS già fatti per questo mix (una lettura rifatta con i cambi segnati) si usano subito
      const env = path.join(MIX_DIR(), `${key}.env`);
      const lettura = await runMixAnalysis(file, key, {
        stemsFile: fs.existsSync(env) ? env : null,
        onChild: (c) => { cur.child = c; if (cur.cancelled) stopMixChild(c); },
        onPct: (pct) => { if (!sender.isDestroyed() && !cur.cancelled) sender.send('mix:progress', { key, file, pct }); },
      });
      if (cur.cancelled) throw new Error('analisi annullata');
      if (!lettura.stems) enhanceMixWithStems(file, key, sender, auto);
      return { key, lettura };
    } catch (err) {
      throw cur.cancelled ? new Error('analisi annullata') : err;
    } finally { if (mixCur === cur) mixCur = null; }
  })();
  mixCur = cur;
  return cur.promise;
});

ipcMain.handle('mix:peaks', async (_e, key) => {
  if (!validKey(key)) throw new Error('chiave non valida');
  return new Uint8Array(await fsp.readFile(path.join(MIX_DIR(), `${key}.peaks`)));
});

ipcMain.handle('mix:cancel', () => { if (mixCur) mixCur.cancel(); });

// cambi di brano segnati dall'utente per il mix `key` (secondi) o null per tornare a quelli trovati dall'app; la
// prossima analisi (mix:analyze) li usa. Si salvano già sistemati (cleanCuts sulla durata della lettura in cache),
// così la lettura che ne esce li riporta uguali e la cache vale.
ipcMain.handle('mix:setCuts', async (_e, key, cuts) => {
  if (!validKey(key)) throw new Error('chiave non valida');
  if (cuts == null) { await fsp.unlink(cutsFile(key)).catch(() => {}); return null; }
  if (!Array.isArray(cuts) || !cuts.every((x) => Number.isFinite(x))) throw new Error('cambi di brano non validi');
  const L = JSON.parse(await fsp.readFile(path.join(MIX_DIR(), `${key}.json`), 'utf8'));
  const clean = await cleanStored(cuts, L.source.duration);
  await fsp.writeFile(cutsFile(key), JSON.stringify(clean));
  return clean;
});

// self-test: gli inviluppi STEMS di questo file falliscono (per provare che la lettura smette di dire "Miglioro…")
ipcMain.handle('selftest:failMixStems', (_e, file) => { if (SELFTEST) mixStemsFailTest.add(file); });

// ---------- self-test ----------
ipcMain.handle('selftest:killEngine', () => { if (SELFTEST && engine) engine.kill(); });
ipcMain.handle('selftest:config', () => ({
  enabled: SELFTEST,
  tracks: (process.env.DECK_SELFTEST_TRACKS || '').split(';').filter(Boolean),
  yt: process.env.DECK_SELFTEST_YT || '',
  audius: process.env.DECK_SELFTEST_AUDIUS || '',   // ricerca su Audius (serve la rete)
  jamendoKey: process.env.DECK_SELFTEST_JAMENDO_KEY || '',   // chiave di Jamendo per la prova dal vivo (serve la rete)
  mix: process.env.DECK_SELFTEST_MIX || '',   // mix di prova per "Impara dai mix" (test/make-tracks.js scrive mix.wav)
  serato: process.env.DECK_SELFTEST_SERATO || '',   // libreria Serato finta (test/serato-fixture.js scrive la cartella _Serato_)
  soakMin: +process.env.DECK_SOAK_MIN || 0,   // prova di resistenza dell'automix (renderer/js/soak.js): minuti
  soakStyles: (process.env.DECK_SOAK_STYLES || '').split(',').filter(Boolean),   // stili della prova (vuoto = tutti)
}));

ipcMain.handle('selftest:screenshot', async (_e, name) => {
  await fsp.mkdir(SELFTEST_OUT, { recursive: true });
  const img = await win.webContents.capturePage();
  const p = path.join(SELFTEST_OUT, `${name}.png`);
  await fsp.writeFile(p, img.toPNG());
  return p;
});

// ---------- finestra ----------
// Misura minima in cui l'interfaccia sta tutta (px CSS: l'altezza è la somma dei minimi in styles.css, body). In una
// finestra più piccola si rimpicciolisce tutto in proporzione, come lo zoom di un browser
const UI_H = 851, UI_W = { 2: 1150, 3: 1400, 4: 1600 }, MIN_ZOOM = 0.7;
const BOTTOM_H = 206;   // la riga in basso con la sua maniglia: se i pannelli sono tutti staccati non serve
let deckCount = 4, bottomShown = true;
function fitZoom() {
  const [w, h] = win.getContentSize();
  const z = Math.floor(Math.max(MIN_ZOOM, Math.min(1, h / (UI_H - (bottomShown ? 0 : BOTTOM_H)), w / UI_W[deckCount])) * 100) / 100;
  if (Math.abs(win.webContents.getZoomFactor() - z) > 0.001) win.webContents.setZoomFactor(z);
  clearTimeout(zoomCheck);
  zoomCheck = setTimeout(checkZoom, 400);
}
// La pagina deve essere larga quanto la finestra diviso lo zoom. Una volta (finestra stretta, dopo ricariche e cambi di
// misura) è rimasta più larga, con i pulsanti in alto e il deck D tagliati: se succede si rimette lo zoom e si scrive
// nel registro con i numeri
let zoomCheck = null, zoomFixed = 0;
function checkZoom() {
  if (!win || win.isDestroyed()) return;
  const [w] = win.getContentSize(), z = win.webContents.getZoomFactor();
  if (!w || win.isMinimized()) return;   // ridotta a icona la finestra è larga 0: non c'è niente da confrontare
  win.webContents.executeJavaScript('[innerWidth, devicePixelRatio]', true).then(([iw, dpr]) => {
    if (win.isDestroyed() || Math.abs(iw - w / z) <= 4) { zoomFixed = 0; return; }
    if (zoomFixed++ >= 2) return;   // non si insiste all'infinito: due tentativi, poi resta la riga nel registro
    log('finestra', `la pagina è larga ${iw} px invece di ${Math.round(w / z)} (finestra ${w}, zoom ${z}, dpr ${dpr}): rimetto lo zoom`);
    win.webContents.setZoomFactor(z === 1 ? 0.99 : 1);
    win.webContents.setZoomFactor(z);
    clearTimeout(zoomCheck);
    zoomCheck = setTimeout(checkZoom, 400);
  }).catch(() => {});
}
ipcMain.on('ui:decks', (_e, n) => { if (UI_W[n]) { deckCount = n; fitZoom(); } });
ipcMain.on('ui:bottom', (_e, on) => { bottomShown = on; fitZoom(); });

// ---------- pannelli staccati ----------
// Le apre l'interfaccia (renderer/js/panels.js) con window.open: qui si decide dove, e si ricorda la posizione.
const PANELS = { browser: ['Libreria', 900, 520, 520, 240], pads: ['Sampler e Sequencer', 460, 440, 340, 260], video: ['Video', 720, 460, 320, 220] };   // titoli tradotti con tm() in panelOptions
const panelWins = new Map(), childWins = new Set();
const panelsFile = () => path.join(app.getPath('userData'), 'panels.json');
let panelState = null, panelTimer = null, appQuitting = false;
app.on('before-quit', () => { appQuitting = true; });
function savePanels() {
  clearTimeout(panelTimer);
  panelTimer = setTimeout(() => fsp.writeFile(panelsFile(), JSON.stringify(panelState)).catch((e) => log('pannelli', e.message)), 400);
}
function panelOptions(id) {
  if (!panelState) { try { panelState = JSON.parse(fs.readFileSync(panelsFile(), 'utf8')) || {}; } catch { panelState = {}; } }
  const [title, width, height, minWidth, minHeight] = PANELS[id], s = panelState[id], m = win.getBounds(), i = Object.keys(PANELS).indexOf(id);
  // la barra del titolo deve stare su uno schermo collegato adesso, altrimenti la finestra non si potrebbe più prendere
  const seen = s && s.width && screen.getAllDisplays().some(({ workArea: a }) => Math.min(s.x + s.width, a.x + a.width) - Math.max(s.x, a.x) > 120 && s.y >= a.y - 10 && s.y < a.y + a.height - 40);
  const bounds = seen ? { x: s.x, y: s.y, width: s.width, height: s.height } : { x: m.x + 80 + i * 60, y: m.y + 120 + i * 50, width, height };
  return { ...bounds, minWidth, minHeight, backgroundColor: '#0d1016', autoHideMenuBar: true, title: `Dawnset – ${tm(title)}`, icon: path.join(__dirname, 'build', 'icon.ico'), alwaysOnTop: !!s?.top, show: !SELFTEST };
}
function adoptPanel(child, id) {
  const s = (panelState[id] ||= {});
  panelWins.set(id, child);
  child.removeMenu();   // niente ricarica o chiusura da tastiera: il contenuto è dell'altra pagina
  if (s.max) child.maximize();
  const keep = () => {
    if (child.isDestroyed() || child.isMinimized()) return;
    s.max = child.isMaximized();
    Object.assign(s, child.getNormalBounds());
    savePanels();
  };
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize']) child.on(ev, keep);
  // la ✕: prima il pannello torna nella finestra principale (panel:done chiude davvero)
  child.on('close', (e) => {
    if (appQuitting || win.isDestroyed()) return;
    e.preventDefault();
    win.webContents.send('panel:close', id);
    setTimeout(() => { if (!child.isDestroyed()) child.destroy(); }, 2000);   // l'interfaccia non risponde
  });
  child.on('closed', () => { if (panelWins.get(id) === child) panelWins.delete(id); });
}
ipcMain.on('panel:done', (_e, id) => panelWins.get(id)?.destroy());
// sempre sopra le altre: on = null chiede com'è adesso
ipcMain.handle('panel:top', (_e, id, on) => {
  const child = panelWins.get(id);
  if (!child) return false;
  if (on !== null) { child.setAlwaysOnTop(!!on); panelState[id].top = !!on; savePanels(); }
  return child.isAlwaysOnTop();
});
const closeChildren = () => { for (const c of childWins) if (!c.isDestroyed()) c.destroy(); };

// chiudere mentre si suona o si registra: prima si chiede
let busy = { playing: false, rec: false }, closing = false;
ipcMain.on('ui:busy', (_e, b) => { busy = b; });

// lingua: l'interfaccia dice quale usa; cambiata nelle Impostazioni si ricarica la finestra nel modo «ui», come dopo
// una sua chiusura: il motore continua a suonare e i deck si riprendono dov'erano
ipcMain.handle('i18n:installer', () => installerLang(process.resourcesPath));
ipcMain.on('ui:lang', (_e, code, reload) => {
  setMainLang(String(code || 'it'), I18N_DIR);
  if (!reload || !win || win.isDestroyed()) return;
  log('lingua', `cambiata in ${code}: ricarico la finestra`);
  busy = { playing: false, rec: false };
  closeChildren();
  uiReload = !!engine;
  crashPid = engine ? engine.pid : null;
  langReload = true;
  win.webContents.reload();
});
async function confirmClose(e) {
  if (SELFTEST || closing || !(busy.playing || busy.rec || stemsInst)) return;
  e.preventDefault();
  if (closing === null) return;   // la domanda è già aperta
  closing = null;
  const a = await dialog.showMessageBox(win, {
    type: 'warning', title: 'Dawnset', message: `${busy.rec ? tm('Stai registrando il mix') : busy.playing ? tm('Un deck sta suonando') : tm('Sto installando gli STEMS')}. ${tm('Chiudere Dawnset?')}`,
    detail: [busy.playing && tm('La musica si ferma.'), busy.rec && tm('La registrazione fatta fin qui non si perde: la ritrovi alla prossima apertura.'), stemsInst && tm('L\'installazione degli STEMS si interrompe: potrai riprenderla dal pulsante STEMS.')].filter(Boolean).join(' '),
    buttons: [tm('Resta aperto'), tm('Chiudi')], defaultId: 0, cancelId: 0, noLink: true,
  });
  closing = a.response === 1;
  if (!closing) appQuitting = false;
  if (closing) win.close();
}

function createWindow() {
  const wa = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1680, wa.width), height: Math.min(1000, wa.height), minWidth: 1120, minHeight: 640,
    backgroundColor: '#090b0f', title: 'Dawnset', autoHideMenuBar: true, show: !SELFTEST,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: false,   // niente dizionari scaricati da Google
    },
  });
  win.removeMenu();   // niente menu nascosto: Alt resta ai comandi dei deck C e D, Ctrl+R / Ctrl+W non ricaricano né chiudono
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank') {
      const id = /^dawnset-panel-(\w+)$/.exec(frameName)?.[1];
      if (PANELS[id]) return { action: 'allow', overrideBrowserWindowOptions: panelOptions(id) };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { width: 960, height: 540, backgroundColor: '#000000', autoHideMenuBar: true, title: `Dawnset – ${tm('Video')}` },
      };
    }
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child, { frameName }) => {
    childWins.add(child);
    child.on('closed', () => childWins.delete(child));
    const id = /^dawnset-panel-(\w+)$/.exec(frameName)?.[1];
    if (id) adoptPanel(child, id);
  });
  win.on('closed', closeChildren);   // senza la console le altre finestre non servono (e terrebbero aperta l'app)
  win.on('resize', fitZoom);
  win.on('close', confirmClose);
  win.webContents.on('console-message', (e) => { if (e.level === 'error') log('interfaccia', `${e.message} (${e.sourceId}:${e.lineNumber})`); });
  // l'interfaccia si è chiusa da sola: il motore continua a suonare, si ricarica la finestra per riavere i comandi
  const reloads = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    log('interfaccia', `processo chiuso: ${d.reason}, codice ${d.exitCode}`);
    busy = { playing: false, rec: false };
    closeChildren();   // erano della stessa interfaccia: ripartendo si riaprono da sole
    reloads.push(Date.now());
    uiReload = !!engine;   // il motore suona ancora: la finestra ricaricata riprende i deck senza fermarlo
    crashPid = engine ? engine.pid : null;
    if (!quitting && !win.isDestroyed() && reloads.filter((t) => Date.now() - t < 60000).length <= 3) win.webContents.reload();
  });
  win.webContents.on('dom-ready', fitZoom);
  win.loadURL('app://local/index.html');

  if (SELFTEST) {
    // il test non deve rubare il focus né ricevere clic o rotella da chi sta usando il PC
    win.showInactive();
    win.setIgnoreMouseEvents(true);
    win.setFocusable(false);
    win.webContents.on('console-message', (e, ...rest) => {
      const msg = e && e.message !== undefined ? e.message : rest[1];
      console.log('[renderer]', msg);
    });
    // app.exit salta will-quit: i processi in sottofondo si fermano qui
    const exitTest = (code) => { stopBackground(); app.exit(code); };
    // Prova vera della ripartenza quando si chiude solo la finestra: la si fa chiudere apposta mentre il deck A suona, si
    // guardano le righe di stato del motore durante la ricarica (sempre in play, volume che non sale), poi la finestra
    // ricaricata controlla di aver ripreso brano, tempo, mixer e registrazione (window.__crashCheck in selftest.js).
    const crashTest = async (report) => {
      const add = (name, pass, info) => {
        report.checks.push({ name, pass: !!pass, info });
        if (!pass) report.ok = false;
        console.log(`[selftest] ${pass ? 'OK ' : 'ERR'} ${name} ${JSON.stringify(info)}`);
      };
      let prep;
      try { prep = await callRenderer('__crashPrep'); } catch (e) { add('finestra chiusa: preparazione della prova', false, String(e)); return; }
      if (!prep) return;
      const pid = engine && engine.pid;
      const watch = { stopped: false, maxLevel: 0, lines: 0 };
      statusWatch = (line) => {
        const t = line.split(' ');
        watch.lines++;
        if (t[4] === '0') watch.stopped = true;
        watch.maxLevel = Math.max(watch.maxLevel, +t[13] || 0);
      };
      let firstSnap = null;
      const onSnap = (snap) => { firstSnap = snap; sessionListeners.delete(onSnap); };
      win.webContents.once('render-process-gone', () => sessionListeners.add(onSnap));   // solo le istantanee della finestra ricaricata
      const loaded = new Promise((r) => win.webContents.once('did-finish-load', r));
      win.webContents.forcefullyCrashRenderer();
      await loaded;
      let checks = [];
      try { checks = await callRenderer('__crashCheck', JSON.stringify(prep)); } catch (e) { add('finestra chiusa: controllo dopo la ricarica', false, String(e)); }
      statusWatch = null;
      // la finestra ricaricata manda la prima istantanea entro un secondo dalla ripresa
      for (let t0 = Date.now(); !firstSnap && Date.now() - t0 < 3000;) await new Promise((r) => setTimeout(r, 100));
      sessionListeners.delete(onSnap);
      for (const c of checks) { report.checks.push(c); if (!c.pass) report.ok = false; }
      add('finestra chiusa: la musica non si ferma mai durante la ricarica', !watch.stopped && watch.lines > 50, watch);
      add('finestra chiusa: il volume non salta durante la ricarica', watch.maxLevel <= prep.level * 1.3 + 0.02, { max: watch.maxLevel, prima: prep.level });
      add('finestra chiusa: il motore non si è riavviato', !!engine && engine.pid === pid, { pid, ora: engine && engine.pid });
      add('finestra chiusa: la prima istantanea dopo la ricarica ha ancora il brano sul deck A', !!firstSnap && !!firstSnap.decks && !!firstSnap.decks.A && firstSnap.decks.A.trackId === prep.trackId,
        { A: firstSnap && firstSnap.decks && firstSnap.decks.A ? firstSnap.decks.A.trackId : null });
    };
    // l'interfaccia parte dopo aver caricato la lingua (renderer/js/boot.js): le funzioni dell'autotest arrivano dopo il load
    const callRenderer = (fn, arg = '') => win.webContents.executeJavaScript(`new Promise((ok) => { const go = () => (typeof window.${fn} === 'function' ? ok(window.${fn}(${arg})) : setTimeout(go, 50)); go(); })`, true);
    win.webContents.once('did-finish-load', async () => {
      // con DECK_SOAK_MIN al posto del self-test la prova di resistenza dell'automix (15 minuti in più per l'ultimo passaggio)
      const soakMin = +process.env.DECK_SOAK_MIN || 0;
      const timer = setTimeout(() => { console.error('SELFTEST TIMEOUT'); exitTest(2); }, soakMin ? (soakMin + 15) * 60000 : 720000);   // con gli STEMS servono ~30 s in più, con gli stili dell'automix ~2 minuti; il giro intero ormai sta sui 7-8 minuti
      try {
        const report = await callRenderer(soakMin ? '__soak' : '__selftest');
        if (!soakMin && report) await crashTest(report);
        console.log((soakMin ? 'SOAK REPORT ' : 'SELFTEST REPORT ') + JSON.stringify(report, null, 2));
        clearTimeout(timer);
        exitTest(report && report.ok ? 0 : 1);
      } catch (err) {
        console.error('SELFTEST ERROR', err);
        exitTest(1);
      }
    });
  }
}

app.whenReady().then(async () => {
  protocol.handle('app', handleAppProtocol);
  // midi: controller USB (es. XDJ-RX3); Electron chiede l'accesso MIDI come "midiSysex" anche senza messaggi di sistema
  const allowed = new Set(['media', 'speaker-selection', 'fullscreen', 'midi', 'midiSysex']);
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  // HID: solo la Hercules DJ Console Mk1 (06F8:B000), che si legge in HID (renderer/js/hid-mk1.js); scelta da sola
  const isMk1 = (d) => d && d.vendorId === 0x06f8 && d.productId === 0xb000;
  session.defaultSession.setDevicePermissionHandler((details) => details.deviceType === 'hid' && isMk1(details.device));
  session.defaultSession.on('select-hid-device', (event, details, cb) => {
    event.preventDefault();
    const d = details.deviceList.find(isMk1);
    cb(d ? d.deviceId : '');
  });
  cleanStaleParts().catch(() => {});
  toolsSetup.clean(toolsSetup.toolsDir()).catch(() => {});
  log('avvio', `Dawnset ${app.getVersion()}, Electron ${process.versions.electron}, Windows ${os.release()}`);
  startEngine();
  sessionBoot = await sessionFile().boot();
  if (oldDataMove?.moved) log('avvio', `dati del nome vecchio spostati: ${oldDataMove.items} voci, ${oldDataMove.fixed} file con i percorsi corretti${oldDataMove.kept.length ? `; rimaste nella cartella vecchia: ${oldDataMove.kept.join(', ')}` : ''}`);
  else if (oldDataMove && oldDataMove.reason !== 'niente') log('avvio', `dati del nome vecchio non spostati: ${oldDataMove.reason}`);
  if (sessionBoot.unclean) log('avvio', 'l\'ultima volta Dawnset si è chiuso male: si rimettono i brani sui deck');
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  stopBackground();
  if (sessionDisk) sessionDisk.markClean();   // chiusa bene: alla prossima apertura i deck restano vuoti
  if (engine) { engine.stdin.write('quit\n'); setTimeout(() => engine && engine.kill(), 1500); }
});
