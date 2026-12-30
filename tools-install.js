'use strict';
// ffmpeg installato dall'app, per chi non lo ha già: pacchetti ufficiali scaricati da GitHub, controllati con la
// loro impronta e messi in una cartella dell'app (<nome>-<versione>). Non toccano il PATH né il registro.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const NET = 'connessione a Internet assente o interrotta, riprova quando torna';
const TOOLS = {
  // versione fissa: quella provata con Dawnset. Del pacchetto servono solo i due programmi (e la licenza)
  ffmpeg: {
    exe: 'bin/ffmpeg.exe', check: '-version', mb: 120,
    tar: ['--strip-components=1', '*/bin/ffmpeg.exe', '*/bin/ffprobe.exe', '*/LICENSE'],
    release: async () => ({
      version: '9.1', url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
      sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
    }),
  },
};

// ---------- dove sono ----------
// quelli installati con il nome vecchio (Cueline) valgono ancora finché ci sono
const toolsDir = () => process.env.DAWNSET_TOOLS || process.env.CUELINE_TOOLS
  || ['Dawnset', 'Cueline'].map((n) => path.join(process.env.LOCALAPPDATA || '', n, 'tools')).find((d) => fs.existsSync(d))   // nomi vecchi
  || path.join(process.env.LOCALAPPDATA || '', 'Dawnset', 'tools');
const versions = (dir, name) => {
  let all = [];
  try { all = fs.readdirSync(dir); } catch { /* niente di installato */ }
  return all.filter((d) => d.startsWith(`${name}-`)).sort();
};
// quello installato dall'app, il più recente; null se non c'è
function own(dir, name) {
  const v = versions(dir, name).reverse().find((d) => fs.existsSync(path.join(dir, d, TOOLS[name].exe)));
  return v ? path.join(dir, v, TOOLS[name].exe) : null;
}
const inPath = (name) => (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d.replace(/"/g, ''), `${name}.exe`)));

// ---------- installazione ----------
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');   // c'è in Windows 10 e 11
const exec = (cmd, args, opts) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true, ...opts }, (e, out) => (e ? rej(e) : res(out))));

async function download(url, file, { fetch, signal, onBytes }) {
  const stall = new AbortController(), sum = crypto.createHash('sha256');
  let timer, status = 0, n = 0;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), 30000); };   // mezzo minuto senza ricevere niente
  const out = await fsp.open(file, 'w');
  try {
    alive();
    const r = await fetch(url, { signal: AbortSignal.any([signal, stall.signal]) });
    if (!r.ok) { status = r.status; throw new Error(`download non riuscito (${status}), riprova più tardi`); }
    for await (const chunk of r.body) { alive(); sum.update(chunk); await out.write(chunk); onBytes(n += chunk.length); }
  } catch (e) {
    if (signal.aborted || status) throw e;
    throw new Error(e.code === 'ENOSPC' ? 'il disco è pieno' : NET);
  } finally { clearTimeout(timer); await out.close(); }
  return sum.digest('hex');
}

// say(mb, testo): avanzamento in MB scaricati. Ritorna la versione installata
async function install({ dir, name, fetch, say, signal, run = exec, release = null }) {
  const t = TOOLS[name], temp = path.join(dir, `scarico-${name}`);
  await fsp.rm(temp, { recursive: true, force: true });
  await fsp.mkdir(path.join(temp, 'x'), { recursive: true });
  try {
    const st = await fsp.statfs(dir);
    if (st.bavail * st.bsize < 6e8) throw new Error('servono 600 MB liberi sul disco');
    const p = release || await t.release(fetch, signal);
    const got = await download(p.url, path.join(temp, 'a.zip'), { fetch, signal, onBytes: (n) => say(n / 1e6, `Scarico ${name}`) });
    if (got !== p.sha256) throw new Error(`${name} scaricato male, riprova`);
    say(t.mb, `Installo ${name}`);
    await exec(TAR, ['-xf', 'a.zip', '-C', 'x', ...t.tar], { cwd: temp });   // percorsi relativi: tar non capisce tutti gli alfabeti
    await run(path.join(temp, 'x', t.exe), [t.check], { timeout: 60000 }).catch(() => { throw new Error(`${name} non parte su questo PC: forse lo blocca l'antivirus`); });
    signal.throwIfAborted();
    const to = path.join(dir, `${name}-${p.version}`);
    await fsp.rm(to, { recursive: true, force: true });
    // l'antivirus può tenere occupati per un momento i file appena scritti
    for (let i = 0; ; i++) {
      try { await fsp.rename(path.join(temp, 'x'), to); break; } catch (e) { if (i > 20) throw e; await new Promise((r) => setTimeout(r, 300)); }
    }
    return p.version;
  } finally { await fsp.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {}); }
}

// all'avvio, quando nessuno li usa: via gli scaricamenti interrotti e le versioni superate
async function clean(dir) {
  const old = Object.keys(TOOLS).flatMap((n) => [`scarico-${n}`, ...versions(dir, n).filter((d) => own(dir, n) !== path.join(dir, d, TOOLS[n].exe))]);
  for (const d of old) await fsp.rm(path.join(dir, d), { recursive: true, force: true }).catch(() => {});
}

module.exports = { TOOLS, toolsDir, own, inPath, install, clean };
