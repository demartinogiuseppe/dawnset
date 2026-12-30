'use strict';
// Installazione del motore STEMS (Demucs v4) dall'app, senza niente da preparare: scarica un Python tutto suo, PyTorch
// adatto alla scheda video, Demucs e il modello, poi separa un suono di prova. Sta tutto in una cartella sola, che si può
// cancellare: non tocca il Python del PC, il PATH né il registro. Le versioni sono fisse: quelle provate con Dawnset.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

// Python ufficiale nel formato NuGet: uno zip che non va installato
const PYTHON = {
  url: 'https://api.nuget.org/v3-flatcontainer/python/3.13.17/python.3.13.17.nupkg',
  sha256: 'dce409744b088f94c6e37ba41f8100c384c27e029e843237364c602d30d475e5',
};
const TORCH = '2.11.0';
const PACKAGES = ['demucs==4.1.0', 'msvc-runtime==14.51.36231', 'numpy==2.5.4', 'anyio==4.16.0', 'click==8.5.1', 'colorama==0.4.6', 'einops==0.8.2',
  'filelock==4.2.4', 'fsspec==2026.9.0', 'h11==0.16.0', 'hf_xet==1.8.0', 'httpcore2==2.16.0', 'httpx2==2.16.0', 'huggingface_hub==2.4.0',
  'idna==3.20', 'jinja2==3.1.6', 'julius==0.2.8', 'lameenc==1.9.0', 'markupsafe==3.0.3', 'mpmath==1.3.0', 'networkx==3.7', 'packaging==26.3',
  'pyyaml==6.0.3', 'safetensors==0.8.0', 'setuptools==78.1.0', 'sphn==0.2.1', 'sympy==1.14.0', 'tqdm==4.70.1', 'truststore==0.10.5',
  'typing_extensions==4.16.0'];
// GB da scaricare, occupati alla fine e liberi per cominciare (durante l'installazione serve anche il file scaricato)
const SIZE = { gpu: { download: 2.8, disk: 4.7, need: 8 }, cpu: { download: 0.3, disk: 1, need: 2 } };

// ---------- dove sta e se è pronto ----------
const MARK = 'installazione-in-corso';   // file presente finché l'installazione non è finita
const pyOf = (dir) => ['python', 'Scripts'].map((d) => path.join(dir, d, 'python.exe')).find((f) => fs.existsSync(f)) || null;   // Scripts: ambienti fatti a mano
const partial = (dir) => fs.existsSync(path.join(dir, MARK));
const ready = (dir) => !!pyOf(dir) && !partial(dir);
// chi ha installato gli STEMS con i nomi vecchi (Cueline, DeckStation) usa ancora quelli
function envDir() {
  const own = process.env.DAWNSET_STEMS_ENV || process.env.CUELINE_STEMS_ENV || process.env.DECKSTATION_STEMS_ENV;
  if (own) return own;
  const dirs = ['Dawnset', 'Cueline', 'DeckStation'].map((n) => path.join(process.env.LOCALAPPDATA || '', n, 'stems-env'));   // nomi vecchi
  return dirs.find(ready) || dirs[0];
}

// ---------- scheda video ----------
// compute_cap è la generazione: da 10 in su (RTX 50) serve CUDA 12.8, che però non va più con le GTX 900 e 1000;
// sotto 5 PyTorch non la usa. Con un driver prima del 528 CUDA 12 non parte.
function pickTorch(smi) {
  const cards = String(smi || '').split(/\r?\n/).map((l) => l.split(',').map((x) => x.trim())).filter((c) => c.length === 3 && parseFloat(c[1]) >= 5);
  const [name, cap, driver] = cards.sort((a, b) => parseFloat(b[1]) - parseFloat(a[1]))[0] || [];
  if (!name) return { build: 'cpu', gpu: '', oldDriver: false };
  if (parseInt(driver, 10) < 528) return { build: 'cpu', gpu: name, oldDriver: true };
  return { build: parseFloat(cap) >= 10 ? 'cu128' : 'cu126', gpu: name, oldDriver: false };
}
const nvidia = () => new Promise((res) => execFile('nvidia-smi', ['--query-gpu=name,compute_cap,driver_version', '--format=csv,noheader'],
  { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? '' : out)));

async function plan(dir) {
  const t = pickTorch(await nvidia());
  let up = dir;
  while (!fs.existsSync(up) && path.dirname(up) !== up) up = path.dirname(up);
  const st = await fsp.statfs(up);
  return { ...t, ...SIZE[t.build === 'cpu' ? 'cpu' : 'gpu'], free: (st.bavail * st.bsize) / 1e9, partial: partial(dir), dir };
}

// ---------- installazione ----------
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');   // c'è in Windows 10 e 11
const NET = 'connessione a Internet assente o interrotta. Le parti già installate restano: riprova quando torna';
const mb = (n) => Math.round(n / 1e6);

// fetch: quello di Electron (passa dal proxy di Windows); run(cmd, args, onLine, env): lancia un processo e ne dà l'uscita;
// say(percento, testo): avanzamento. I pezzi già finiti si tengono: se si interrompe, la volta dopo si riparte da lì.
async function install({ dir, script, fetch, run, say, signal, build }) {
  const p = await plan(dir);
  build = build || p.build;
  if (!partial(dir)) {
    if ((await fsp.readdir(dir).catch(() => [])).length) throw new Error(`la cartella ${dir} contiene già altro: svuotala o spostala, poi riprova`);
    if (p.free < p.need) throw new Error(`servono ${p.need} GB liberi sul disco, ce ne sono ${p.free.toFixed(1)}`);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, MARK), '');
  }
  // l'ultima riga di errore di pip non dice perché: si guarda se prima ha parlato di rete o di disco
  const go = async (cmd, args, onLine, env) => {
    let net = false, full = false;
    try {
      return await run(cmd, args, (l) => {
        if (/NewConnection|NameResolution|resolve host|getaddrinfo|ConnectionError|ConnectError|ConnectionReset|Connection (aborted|broken)|timed out|IncompleteRead/i.test(l)) net = true;
        if (/No space left/i.test(l)) full = true;
        if (onLine) onLine(l);
      }, env);
    } catch (e) { throw full ? new Error('il disco è pieno') : net ? Object.assign(new Error(NET), { net }) : e; }
  };
  const temp = path.join(dir, 'temp'), home = path.join(dir, 'python'), py = path.join(home, 'python.exe'), models = path.join(dir, 'models');
  await fsp.rm(temp, { recursive: true, force: true });
  await fsp.mkdir(temp);
  // tutto dentro la cartella, senza farsi influenzare da un altro Python del PC
  const env = { TEMP: temp, TMP: temp, PYTHONHOME: undefined, PYTHONPATH: undefined, PYTHONNOUSERSITE: '1', TORCH_HOME: models, HF_HOME: models };

  if (!fs.existsSync(py)) {
    say(0, 'Scarico Python');
    const [status, zip] = await fetch(PYTHON.url, { signal }).then(async (r) => [r.status, Buffer.from(await r.arrayBuffer())]).catch(() => { throw new Error(NET); });
    if (status !== 200) throw new Error(`Python non scaricato (${status})`);
    if (crypto.createHash('sha256').update(zip).digest('hex') !== PYTHON.sha256) throw new Error('Python scaricato male, riprova');
    await fsp.writeFile(path.join(temp, 'python.zip'), zip);
    await go(TAR, ['-xf', path.join(temp, 'python.zip'), '-C', temp, 'tools'], null, env);
    await fsp.rename(path.join(temp, 'tools'), home);
  }

  // pip dice «Progress <fatti> of <totale>» in byte per ogni pacchetto
  const pip = (what, from, to, args) => {
    let got = 0;
    say(from, `Scarico ${what}`);
    return go(py, ['-m', 'pip', '--isolated', '--disable-pip-version-check', 'install', '--no-cache-dir', '--no-warn-script-location', '--only-binary', ':all:',
      '--progress-bar', 'raw', '--retries', '8', '--resume-retries', '20', '--timeout', '30', ...args], (line) => {
      const m = /^Progress (\d+) of (\d+)/.exec(line);
      if (m && +m[2] > 5e6) { got = Math.max(got, +m[1] / +m[2]); say(from + (to - from) * 0.85 * got, `Scarico ${what}: ${mb(+m[1])} di ${mb(+m[2])} MB`); }
      else if (/^Installing collected/.test(line)) say(from + (to - from) * 0.87, `Installo ${what}`);
    }, env);
  };
  const torch = (b, from, to) => pip(b === 'cpu' ? 'PyTorch' : 'PyTorch per la scheda video', from, to,
    ['--no-deps', '--index-url', `https://download.pytorch.org/whl/${b}`, `torch==${TORCH}+${b}`]);
  // due secondi di suono separati davvero (la prima volta scarica anche il modello, 80 MB): dice se lavora la scheda video
  const trial = async () => {
    const frames = 96000, src = path.join(temp, 'prova.f32'), out = path.join(temp, 'prova.stm');
    await fsp.writeFile(src, Buffer.from(Float32Array.from({ length: frames * 2 }, (_, i) => 0.3 * Math.sin((i >> 1) * 0.0288)).buffer));
    const said = await go(py, [script, src, out], null, env);
    if ((await fsp.stat(out)).size !== frames * 12) throw new Error('la separazione di prova non è riuscita');
    return / cuda\s*$/.test(said) ? 'cuda' : 'cpu';
  };

  await torch(build, 2, 84);
  await pip('Demucs', 84, 92, PACKAGES);
  say(93, 'Scarico il modello e faccio una prova');
  let device;
  try {
    device = await trial();
    if (build !== 'cpu' && device !== 'cuda') throw new Error('la scheda video non risponde a CUDA');
  } catch (e) {
    if (signal.aborted || build === 'cpu' || e.net) throw e;
    // la scheda video non va d'accordo con PyTorch: meglio più lenti sul processore che niente
    say(93, 'La scheda video non è adatta: passo al processore');
    await torch('cpu', 93, 97);
    device = await trial();
  }
  await fsp.rm(temp, { recursive: true, force: true });
  await fsp.rm(path.join(dir, MARK));
  return { device };
}

module.exports = { envDir, pyOf, ready, partial, pickTorch, plan, install };
