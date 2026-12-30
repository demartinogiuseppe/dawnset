// Test dell'analisi del mix da riga di comando (tools/mix-analyze.mjs): ffmpeg, cache dei risultati, inviluppi STEMS.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const S = require('./mix-synth.js');
const stemsSetup = require('../stems-install.js');

const FFMPEG = process.env.DAWNSET_FFMPEG || 'ffmpeg';
if (spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status !== 0) { console.log('SALTATO: ffmpeg non trovato'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mixcli-'));
const CLI = path.join(__dirname, '..', 'tools', 'mix-analyze.mjs');

(async () => {
  const { analyzeMixFile } = await import('../tools/mix-analyze.mjs');
  const BAR = 4 * 60 / 124;
  const mix = S.mixTracks([{ bpm: 124, x: S.synthTrack({ bpm: 124, sec: 75, tonic: 9, seed: 5 }) },
    { bpm: 124, x: S.synthTrack({ bpm: 124, sec: 75, tonic: 2, seed: 6 }) }], [8]);
  const wav = path.join(tmp, 'mix.wav');
  S.writeWav(wav, mix.x);
  const dur = mix.x.length / S.SR;

  // 2 brani, un passaggio, picchi coerenti
  const t0 = Date.now();
  const prog = [];
  const r = await analyzeMixFile(wav, { ffmpeg: FFMPEG, onProgress: (p) => prog.push(p) });
  const secs = (Date.now() - t0) / 1000;
  console.log(`analisi: ${dur.toFixed(0)} s di mix in ${secs.toFixed(2)} s (${(dur / secs).toFixed(0)}x)`);
  assert.strictEqual(r.lettura.tracks.length, 2, JSON.stringify(r.lettura.tracks));
  assert.ok(r.lettura.events.some((e) => e.kind === 'transition'), 'manca il passaggio');
  assert.strictEqual(r.peaks.length, 3 * r.lettura.peaksLen);
  assert.ok(r.lettura.peaksLen > 100 * dur);
  assert.ok(prog.length > 0 && prog[prog.length - 1] <= 1 && prog.every((p, i) => i === 0 || p >= prog[i - 1]));
  assert.strictEqual(r.lettura.stems, false);
  assert.ok(Math.abs(r.lettura.source.duration - dur) < 0.5);

  // troppo lungo: rifiutato prima di decodificare
  const long = path.join(tmp, 'long.wav');
  S.writeWav(long, new Float32Array(150 * S.SR));
  const t1 = Date.now();
  await assert.rejects(analyzeMixFile(long, { ffmpeg: FFMPEG, maxSec: 30 }), (e) => /Il mix dura 2:30: il massimo è 0:30/.test(e.message));
  assert.ok(Date.now() - t1 < 1000, 'ha decodificato prima di rifiutare');

  // due analisi in parallelo dello stesso file: stesso risultato
  const [a, b] = await Promise.all([analyzeMixFile(wav, { ffmpeg: FFMPEG }), analyzeMixFile(wav, { ffmpeg: FFMPEG })]);
  assert.strictEqual(JSON.stringify(a.lettura), JSON.stringify(b.lettura));
  assert.strictEqual(JSON.stringify(a.lettura), JSON.stringify(r.lettura));

  // riga di comando: file scritti, P e OK, codice 3 se troppo lungo
  const env = { ...process.env, DAWNSET_FFMPEG: FFMPEG };
  const out = path.join(tmp, 'o.json'), pk = path.join(tmp, 'o.peaks');
  const so = execFileSync(process.execPath, [CLI, wav, out, pk], { env, encoding: 'utf8' });
  assert.ok(/^P 0\.\d+/m.test(so) && /^OK [\d.]+$/m.test(so), so);
  assert.strictEqual(JSON.parse(fs.readFileSync(out, 'utf8')).tracks.length, 2);
  assert.strictEqual(fs.statSync(pk).size, 4 * 3 * r.lettura.peaksLen);
  const bad = spawnSync(process.execPath, [CLI, long, out, pk, '30'], { env, encoding: 'utf8' });
  assert.strictEqual(bad.status, 3);
  assert.ok(/Il mix dura 2:30: il massimo è 0:30/.test(bad.stderr + bad.stdout));

  // inviluppi STEMS da file (float32, basso poi batteria): la lettura li usa
  const env150 = S.rmsEnvelope(mix.x), n = env150.length;
  const envBuf = Buffer.alloc(8 * n);
  for (let i = 0; i < n; i++) { envBuf.writeFloatLE(env150[i], 4 * i); envBuf.writeFloatLE(env150[i], 4 * (n + i)); }
  const envFile = path.join(tmp, 'o.env');
  fs.writeFileSync(envFile, envBuf);
  execFileSync(process.execPath, [CLI, wav, out, pk, '7200', '--stems', envFile], { env, encoding: 'utf8' });
  assert.strictEqual(JSON.parse(fs.readFileSync(out, 'utf8')).stems, true);

  // cambi di brano segnati dall'utente (--cuts, secondi separati da virgole): la lettura usa quei confini
  const cutAt = r.lettura.tracks[1].from;
  execFileSync(process.execPath, [CLI, wav, out, pk, '7200', '--cuts', cutAt.toFixed(3)], { env, encoding: 'utf8' });
  const lc = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepStrictEqual(lc.cuts, [+cutAt.toFixed(3)]);
  assert.ok(lc.tracks.length === 2 && lc.events.some((e) => e.marked), JSON.stringify(lc.tracks));
  execFileSync(process.execPath, [CLI, wav, out, pk, '7200', '--cuts', ''], { env, encoding: 'utf8' });
  assert.strictEqual(JSON.parse(fs.readFileSync(out, 'utf8')).tracks.length, 1, 'nessun segno: un brano solo');

  // durata non leggibile: messaggio fisso in italiano; durata N/A (registrazione in streaming): si analizza lo stesso,
  // con il limite controllato durante la decodifica
  const junk = path.join(tmp, 'junk.wav');
  fs.writeFileSync(junk, Buffer.from('questo non e un file audio'));
  await assert.rejects(analyzeMixFile(junk, { ffmpeg: FFMPEG }), (e) => e.message === 'Non riesco a leggere la durata del mix');
  const na = path.join(tmp, 'na.webm');
  fs.writeFileSync(na, execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=20', '-c:a', 'libopus', '-f', 'webm', '-'], { maxBuffer: 1e8 }));
  const rna = await analyzeMixFile(na, { ffmpeg: FFMPEG });
  assert.ok(Math.abs(rna.lettura.source.duration - 20) < 0.5);
  await assert.rejects(analyzeMixFile(na, { ffmpeg: FFMPEG, maxSec: 5 }), (e) => /Il mix dura più di 0:05: il massimo è 0:05/.test(e.message));

  // con --watch-stdin e lo stdin tenuto aperto (come fa Electron) il processo deve uscire da solo a lavoro finito
  {
    const child = spawn(process.execPath, [CLI, wav, out, pk, '7200', '--watch-stdin'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let so2 = '';
    child.stdout.on('data', (d) => { so2 += d; });
    const code = await Promise.race([new Promise((res) => child.on('close', res)), new Promise((res) => setTimeout(() => res('timeout'), 15000))]);
    if (code === 'timeout') child.kill();
    assert.strictEqual(code, 0, 'il processo non esce con lo stdin aperto');
    assert.ok(/^OK /m.test(so2));
  }

  // annullamento a metà: il processo esce (codice 4) e non resta nessun ffmpeg di quell'analisi
  if (process.platform === 'win32') {
    // un'ora di silenzio in FLAC (piccolo su disco): l'analisi dura decine di secondi, quindi ffmpeg è ancora vivo quando
    // la ricerca dei processi (PowerShell, qualche secondo) lo cerca. Con 600 s in WAV l'analisi finiva prima.
    const big = path.join(tmp, 'cancelme.flac');
    execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=11025:cl=mono', '-t', '3600', '-c:a', 'flac', big], { windowsHide: true });
    const ffmpegsOf = () => Number(execFileSync('powershell', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_Process -Filter \"Name='ffmpeg.exe'\" | Where-Object { $_.CommandLine -like '*cancelme*' } | Measure-Object).Count"], { encoding: 'utf8' }).trim());
    const child = spawn(process.execPath, [CLI, big, out, pk, '7200', '--watch-stdin'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let started = false;
    child.stdout.on('data', (d) => { if (/^P /m.test(String(d))) started = true; });
    const exited = new Promise((res) => child.on('close', (code) => res(code)));
    for (let i = 0; i < 300 && !started; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(started, 'l analisi non è partita');
    assert.ok(ffmpegsOf() >= 1, 'non vedo ffmpeg in esecuzione');
    child.stdin.end();
    assert.strictEqual(await exited, 4);
    assert.strictEqual(ffmpegsOf(), 0, 'ffmpeg è rimasto in esecuzione');
  }

  // modalità --envelopes di stems.py: solo con l'ambiente STEMS
  const py = stemsSetup.pyOf(stemsSetup.envDir());
  if (!py) console.log('SALTATO: ambiente STEMS non trovato (--envelopes)');
  else {
    const sec = 20, pcm = path.join(tmp, 'in.f32'), eo = path.join(tmp, 'e.env');
    const x = mix.x.subarray(0, sec * S.SR), up = new Float32Array(sec * 48000 * 2);
    for (let i = 0; i < sec * 48000; i++) up[2 * i] = up[2 * i + 1] = x[Math.min(x.length - 1, Math.floor(i * S.SR / 48000))];
    fs.writeFileSync(pcm, Buffer.from(up.buffer));
    const t2 = Date.now();
    execFileSync(py, [path.join(__dirname, '..', 'tools', 'stems.py'), '--envelopes', pcm, eo], { encoding: 'utf8', env: { ...process.env, TORCH_HOME: path.join(path.dirname(path.dirname(py)), 'models'), HF_HOME: path.join(path.dirname(path.dirname(py)), 'models') } });
    console.log(`stems --envelopes: ${sec} s in ${((Date.now() - t2) / 1000).toFixed(1)} s`);
    const nn = Math.floor(sec * 48000 / 320);
    assert.strictEqual(fs.statSync(eo).size, 8 * nn);
    // a blocchi (8 s con margine) quasi uguale a un blocco solo
    const eb = path.join(tmp, 'eb.env');
    execFileSync(py, [path.join(__dirname, '..', 'tools', 'stems.py'), '--envelopes', pcm, eb], { encoding: 'utf8', env: { ...process.env, DAWNSET_ENV_BLOCK_SEC: '8', TORCH_HOME: path.join(path.dirname(path.dirname(py)), 'models'), HF_HOME: path.join(path.dirname(path.dirname(py)), 'models') } });
    const A = new Float32Array(fs.readFileSync(eo).buffer.slice(0)), B = new Float32Array(fs.readFileSync(eb).buffer.slice(0));
    assert.strictEqual(A.length, B.length);
    let d = 0, m = 0;
    for (let i = 0; i < A.length; i++) { d += Math.abs(A[i] - B[i]); m += Math.abs(A[i]); }
    console.log(`inviluppi a blocchi: differenza media ${(100 * d / m).toFixed(1)}%`);
    assert.ok(d / m < 0.1, 'inviluppi a blocchi troppo diversi');
  }
  console.log('mix-cli OK');
})().then(() => fs.rmSync(tmp, { recursive: true, force: true }), (e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); });
