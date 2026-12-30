'use strict';
// yt-dlp scelto dall'utente. Dawnset non lo scarica né lo aggiorna: YouTube non permette di prendere i suoi contenuti
// fuori dal suo lettore, quindi lo usa solo chi lo ha installato da sé e lo indica nelle impostazioni (yt-dlp.json).
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

function loadChoice(file) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d && typeof d.path === 'string' && d.path ? d.path : null;
  } catch { return null; }   // assente o rovinato: YouTube spento
}

function saveChoice(file, p) {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, path: p || null }));
    fs.renameSync(tmp, file);
  } catch (e) { throw new Error(`non riesco a salvare la scelta di yt-dlp (${e.code || e.message})`); }
}

// yt-dlp risponde a --version con la data della versione (2026.12.12): così un altro programma non passa per lui
const isYtdlpVersion = (out) => /^\d{4}\.\d{2}\.\d{2}/.test(String(out || '').trim());

// il yt-dlp già sul PC, da proporre nella scelta: quello che Dawnset installava una volta (il più recente), poi il PATH
function suggest({ toolsDir, pathDirs }) {
  let dirs = [];
  try { dirs = fs.readdirSync(toolsDir).filter((d) => /^yt-dlp-/.test(d)).sort().reverse(); } catch { /* nessuna cartella */ }
  for (const d of dirs) { const f = path.join(toolsDir, d, 'yt-dlp.exe'); if (fs.existsSync(f)) return f; }
  for (const d of pathDirs) { if (!d) continue; const f = path.join(d.replace(/"/g, ''), 'yt-dlp.exe'); if (fs.existsSync(f)) return f; }
  return null;
}

// yt-dlp sparito: se l'ha indicato la variabile DAWNSET_YTDLP, le impostazioni sono bloccate e non servono
const missingText = (fromEnv) => (fromEnv
  ? 'yt-dlp non trovato: controlla il percorso nella variabile DAWNSET_YTDLP'
  : 'yt-dlp non trovato: sceglilo di nuovo nelle impostazioni');

// i file che Dawnset stesso ha proposto (scelti nella finestra o trovati sul PC): solo questi si possono salvare
function createOffers() {
  const key = (p) => path.resolve(p).toLowerCase();
  const set = new Set();
  return {
    add(p) { if (p) set.add(key(p)); return p; },
    has(p) { return !!p && set.has(key(p)); },
  };
}

// lancia un programma e aspetta al massimo ms; scaduto il tempo ferma tutto l'albero dei processi (yt-dlp.exe ne lancia
// un altro, che con un semplice kill resterebbe vivo). Risponde sempre: { err, out, errOut }
function runTimed(file, args, ms) {
  return new Promise((resolve) => {
    let child, timer;
    try {
      child = execFile(file, args, { windowsHide: true }, (err, out, errOut) => { clearTimeout(timer); resolve({ err: err || null, out, errOut }); });
    } catch (e) { resolve({ err: e, out: '', errOut: '' }); return; }   // un file che non è un programma fallisce qui
    timer = setTimeout(() => {
      if (!child.pid) return;
      if (process.platform === 'win32') spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }).on('error', () => {});
      else try { child.kill('SIGKILL'); } catch { /* già finito */ }
    }, ms);
  });
}

// la versione di un yt-dlp, o null se il file non è yt-dlp (o non parte). Si ricorda finché il file non cambia,
// così le impostazioni non aspettano yt-dlp a ogni apertura
const versions = new Map();
async function version(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const k = `${file}|${st.size}|${st.mtimeMs}`;
  if (versions.has(k)) return versions.get(k);
  const r = await runTimed(file, ['--version'], 15000);
  const v = !r.err && isYtdlpVersion(r.out) ? String(r.out).trim().split(/\r?\n/)[0] : null;
  versions.set(k, v);
  return v;
}

module.exports = { loadChoice, saveChoice, isYtdlpVersion, suggest, missingText, createOffers, runTimed, version };
