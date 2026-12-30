// Misura dei mix lunghi (non è un test di npm): concatena brani GiantSteps (solo sul PC dell'utente, mai nel repository)
// in un mix di 1 ora e uno di 2 ore, ne misura tempo e memoria di analisi, poi prova che il motore nativo li carichi
// e li suoni.
//   node test/mix-long.js <cartella giantsteps> <cartella uscita> [--hours 1,2] [--seed 1]
// La cartella giantsteps può essere quella che contiene audio/ oppure la cartella dei file audio stessa.
// Dura molti minuti e scrive diversi GB nella cartella di uscita (WAV di 0,6 e 1,2 GB, PCM fino a 2,8 GB). Mix e PCM si
// cancellano a fine prova, anche se fallisce; restano solo le letture (.json) e risultati.json.
// Il motore si prende da native/build, o da DAWNSET_ENGINE.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const FFMPEG = process.env.DAWNSET_FFMPEG || 'ffmpeg';
const EXE = process.env.DAWNSET_ENGINE || path.join(__dirname, '..', 'native', 'build', 'dawnset-audio.exe');
// file da molti GB (mix WAV, PCM): si tolgono sempre, a fine prova, in caso di errore e con Ctrl+C
const cleanup = [];
const clean = () => { for (const f of cleanup) try { fs.unlinkSync(f); } catch { /* non c'è */ } };
process.on('SIGINT', () => { clean(); process.exit(130); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (b) => (b / 1048576).toFixed(0) + ' MB';

function rng(seed) {   // Mulberry32: stesso seme, stesso mix
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 1 << 26, windowsHide: true }, (err, out, errOut) => (err ? reject(new Error(`${cmd}: ${String(errOut).trim().split('\n').pop()}`)) : resolve(out)));
  });
}

// concatena i brani in <out> (WAV 44,1 kHz stereo) fino a `sec` secondi
async function buildMix(files, out, sec) {
  const list = out + '.txt';
  fs.writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  await run(FFMPEG, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-vn', '-af', 'aresample=44100', '-ac', '2', '-t', String(sec), '-c:a', 'pcm_s16le', out]);
  fs.unlinkSync(list);
}

async function duration(file) {
  const e = await new Promise((resolve) => execFile(FFMPEG, ['-hide_banner', '-i', file], { windowsHide: true }, (_e, _o, se) => resolve(String(se))));
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(e);
  return m ? +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]) : NaN;
}

async function analyze(mix, outDir, label) {
  const { analyzeMixFile } = await import(pathToFileURL(path.join(__dirname, '..', 'tools', 'mix-analyze.mjs')).href);
  const det = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'mix-detect.js')).href);
  const seg = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'mix-segments.js')).href);
  const con = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'js', 'mix-console.js')).href);
  let peak = process.memoryUsage().rss, ffPeak = 0, ffBusy = false;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 200);
  // memoria di ffmpeg (processo figlio, non contata nell'rss di node): si guarda ogni secondo, quindi è un minimo del picco
  const ffTimer = setInterval(async () => {
    if (ffBusy) return;
    ffBusy = true;
    try { for (const l of String(await run('tasklist', ['/FI', 'IMAGENAME eq ffmpeg.exe', '/FO', 'CSV', '/NH'])).split('\n')) ffPeak = Math.max(ffPeak, (+(l.split('","')[4] || '').replace(/[^\d]/g, '') || 0) * 1024); } catch { /* non misurabile */ }
    ffBusy = false;
  }, 1000);
  const t0 = Date.now();
  let r;
  // la durata massima è quella vera dell'app (MAX_MIX_SEC in mix-detect.js, la stessa che main.js passa all'analisi)
  try { r = await analyzeMixFile(mix, { ffmpeg: FFMPEG, maxSec: det.MAX_MIX_SEC }); } finally { clearInterval(timer); clearInterval(ffTimer); }
  const sec = (Date.now() - t0) / 1000;
  peak = Math.max(peak, process.memoryUsage().rss);
  const out = { sec, peakRss: peak, ffmpegPeak: ffPeak, events: r.lettura.events.length, tracks: r.lettura.tracks.length };
  const json = JSON.stringify(r.lettura);
  out.jsonBytes = Buffer.byteLength(json);
  out.peaksBytes = r.peaks.byteLength;
  fs.writeFileSync(path.join(outDir, `${label}.json`), json);
  out.stops = { maybe: con.replayStops(r.lettura, 'maybe').length, sure: con.replayStops(r.lettura, 'sure').length };
  // ogni rilevatore da solo sulle caratteristiche (stesso contesto di readMix); il totale è quello dell'analisi intera
  const F = r.features;
  let t = process.hrtime.bigint();
  const { tracks, joins } = seg.segmentMix(F), grid = seg.mixGrid(tracks), ctx = { grid, tracks, joins };
  const ns = () => { const n = process.hrtime.bigint(), d = Number(n - t) / 1e6; t = n; return d; };
  out.detectMs = { segmenti: ns() };
  for (const d of det.DETECTORS) { d(F, ctx); out.detectMs[d.name] = ns(); }
  return out;
}

// avvia il motore, carica il PCM, aspetta `E loaded` (fino a 120 s) e suona 2 s
async function engineTry(pcm, expectSec) {
  if (!fs.existsSync(EXE)) throw new Error(`motore audio non trovato: ${EXE} (si compila con npm run build:engine)`);
  const p = spawn(EXE, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  let dead = null;   // motore non partito, uscito o con lo standard input rotto
  p.on('error', (e) => { dead = e; });
  p.on('exit', (c) => { dead = dead || new Error(`il motore è uscito con codice ${c}`); });
  p.stdin.on('error', (e) => { dead = dead || e; });
  let buf = '', lvl = 0, pos = 0;
  const events = [];
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('S ')) { const t = line.split(' '); pos = +t[3]; lvl = Math.max(lvl, +t[6]); } else events.push(line);
    }
  });
  const send = (s) => { if (dead) throw dead; p.stdin.write(s + '\n'); };
  const waitEv = async (prefix, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (dead) throw dead; const e = events.find((x) => x.startsWith(prefix)); if (e) return e; await sleep(20); } return null; };
  const res = { loaded: false };
  try {
    if (!(await waitEv('E hello', 5000))) throw new Error('il motore non parte');
    send('open 0 3 -');
    await waitEv('E open', 5000);
    send('set master 0');   // in silenzio: il livello si legge prima del master
    const t0 = Date.now();
    send(`load A 48000 ${pcm}`);
    const ld = await waitEv('E loaded A', 120000);
    res.loadSec = (Date.now() - t0) / 1000;
    if (ld) {
      const m = /E loaded A (\d+) ([\d.]+)/.exec(ld);
      res.loaded = true; res.engineSec = m ? +m[2] : NaN;
      res.durationOk = Math.abs(res.engineSec - expectSec) < 2;
      send('keylock A 0'); send('rate A 1'); send('seek A 0'); send('play A');
      lvl = 0; await sleep(2000);
      res.playedSec = pos; res.level = lvl;
      res.sound = lvl > 0;
      send('pause A');
      // la fine del mix: salta a 5 s dalla coda e controlla che suoni
      send(`seek A ${Math.max(0, res.engineSec - 5)}`); lvl = 0; send('play A'); await sleep(1500);
      res.tailLevel = lvl;
      try { res.engineRssMb = +(String(await run('tasklist', ['/FI', `PID eq ${p.pid}`, '/FO', 'CSV', '/NH'])).split('","')[4] || '').replace(/[^\d]/g, '') / 1024 | 0; } catch { /* non misurabile */ }
    } else res.err = events.filter((e) => e.startsWith('E ')).slice(-3).join(' | ');
  } finally {
    try { send('quit'); } catch { /* chiuso */ }
    await sleep(300);
    try { p.kill(); } catch { /* già uscito */ }
  }
  return res;
}

(async () => {
  const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
  const hours = opt('--hours', '1,2').split(',').map(Number), seed = +opt('--seed', 1);
  const [gs, outDir] = args;
  if (!gs || !outDir) { console.error('uso: node test/mix-long.js <cartella giantsteps> <cartella uscita> [--hours 1,2] [--seed 1]'); process.exit(2); }
  const audio = fs.existsSync(path.join(gs, 'audio')) ? path.join(gs, 'audio') : gs;
  const files = fs.readdirSync(audio).filter((f) => /\.(mp3|wav|flac|m4a)$/i.test(f)).sort().map((f) => path.join(audio, f));
  if (!files.length) { console.error('nessun file audio in ' + audio); process.exit(2); }
  const rnd = rng(seed);
  for (let i = files.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [files[i], files[j]] = [files[j], files[i]]; }
  fs.mkdirSync(outDir, { recursive: true });
  console.log(`brani: ${files.length} in ${audio}; uscita: ${outDir}`);
  const results = {};
  for (const h of hours) {
    const sec = h * 3600, label = `${h}h`, mix = path.join(outDir, `mix-${label}.wav`), pcm = path.join(outDir, `mix-${label}.f32`);
    cleanup.push(mix, mix + '.txt', pcm);
    const perTrack = 120;
    // i brani si ripetono se non bastano (l'ordine è quello mescolato)
    const picked = []; for (let i = 0; picked.length < Math.ceil(sec / perTrack) + 5; i++) picked.push(files[i % files.length]);
    console.log(`\n== ${label}: costruzione del mix (${picked.length} brani)`);
    await buildMix(picked, mix, sec);
    const dur = await duration(mix);
    console.log(`mix ${label}: ${dur.toFixed(1)} s, ${mb(fs.statSync(mix).size)}`);
    console.log(`== ${label}: analisi`);
    const a = await analyze(mix, outDir, label);
    console.log(`analisi: ${a.sec.toFixed(1)} s (${(dur / a.sec).toFixed(1)}x il tempo reale), memoria massima del processo node ${mb(a.peakRss)} (ffmpeg, figlio, almeno ${mb(a.ffmpegPeak)}), ${a.tracks} brani, ${a.events} mosse`);
    console.log(`lettura: ${a.jsonBytes} byte, picchi: ${a.peaksBytes} byte; soste della rilettura: probabile+ ${a.stops.maybe}, sicuro ${a.stops.sure}`);
    console.log('rilevatori (ms): ' + Object.entries(a.detectMs).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', '));
    console.log(`== ${label}: motore`);
    await run(FFMPEG, ['-v', 'error', '-y', '-i', mix, '-f', 'f32le', '-ac', '2', '-ar', '48000', pcm]);
    const e = await engineTry(pcm, dur);
    console.log(`motore: ${e.loaded ? 'caricato' : 'NON caricato'} in ${(e.loadSec || 0).toFixed(1)} s` + (e.loaded ? `; durata ${e.engineSec.toFixed(1)} s (${e.durationOk ? 'giusta' : 'SBAGLIATA'}); suono all'inizio: livello ${e.level.toFixed(3)} (${e.sound ? 'sì' : 'NO'}), in coda ${e.tailLevel.toFixed(3)}; memoria del motore ${e.engineRssMb || '?'} MB` : `; ${e.err || ''}`));
    fs.unlinkSync(pcm);   // subito: il PCM pesa fino a 2,8 GB
    results[label] = { durata: dur, ...a, motore: e };
  }
  clean();
  fs.writeFileSync(path.join(outDir, 'risultati.json'), JSON.stringify(results, null, 1));
  const bad = Object.values(results).some((r) => !r.motore.loaded || !r.motore.durationOk || !r.motore.sound);
  console.log(bad ? '\nALMENO UN MIX NON REGGE' : '\nTutti i mix reggono');
  process.exit(bad ? 1 : 0);
})().catch((e) => { clean(); console.error('ERRORE: ' + (e && e.message || e)); process.exit(1); });
