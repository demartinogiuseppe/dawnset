// Analisi di un mix registrato, fuori dall'interfaccia: ffmpeg decodifica in 4 bande (basso, medio, alto, intero) a
// 11025 Hz, FeatureStream calcola le caratteristiche e readMix ne ricava la lettura.
//   node tools/mix-analyze.mjs <mix> <out.json> <out.peaks> [maxSec] [--stems <inviluppi>] [--watch-stdin]
// Sullo standard output: righe "P <0..1>" di avanzamento e alla fine "OK <secondi>". Se il mix è troppo lungo esce con
// codice 3. Gli inviluppi STEMS (facoltativi) sono float32 little-endian a 2 righe, basso poi batteria, a 150 al secondo.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FeatureStream, MIX_SR } from '../renderer/js/mix-features.js';
import { readMix, MAX_MIX_SEC } from '../renderer/js/mix-detect.js';

const GRAPH = 'aresample=11025,pan=mono|c0=0.5*c0+0.5*c1,asplit=4[a][b][c][d];[a]lowpass=f=200[l];[b]highpass=f=200,lowpass=f=2000[m];[c]highpass=f=2000[h];[l][m][h][d]amerge=inputs=4';
const hm = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
const ms = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const fmtDur = (s) => (s >= 3600 ? hm(s) : ms(s));   // sotto l'ora minuti:secondi, da un'ora in su ore:minuti

// ffmpeg avviati da questa analisi: si fermano con `signal` (annullamento) o quando il processo finisce
const live = new Set();
function launch(ffmpeg, args) {
  const c = spawn(ffmpeg, args, { windowsHide: true });
  live.add(c);
  c.on('close', () => live.delete(c));
  return c;
}
export function killFfmpeg() { for (const c of live) try { c.kill(); } catch { /* già finito */ } }

// durata dalla riga "Duration:" di ffmpeg, senza decodificare; null se ffmpeg la dà come N/A (registrazioni in streaming)
function probeDuration(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    const c = launch(ffmpeg, ['-hide_banner', '-i', file]);
    let err = '';
    c.stderr.setEncoding('utf8');
    c.stderr.on('data', (s) => { err += s; });
    c.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`${ffmpeg} non trovato nel PATH`) : e));
    c.on('close', () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      if (m) resolve(+m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]));
      else if (/Duration:\s*N\/A/.test(err)) resolve(null);
      else reject(new Error('Non riesco a leggere la durata del mix'));
    });
  });
}

// signal: AbortSignal per annullare (ferma anche ffmpeg). Se la durata non è nota (N/A) si analizza lo stesso e il
// limite si controlla durante la decodifica.
// cuts: i cambi di brano segnati dall'utente (secondi) o null (li trova l'app), vedi readMix
export async function analyzeMixFile(file, { ffmpeg = 'ffmpeg', maxSec = MAX_MIX_SEC, onProgress, stems = null, signal, cuts = null } = {}) {
  if (signal) signal.addEventListener('abort', killFfmpeg, { once: true });
  const dur = await probeDuration(ffmpeg, file);
  const tooLong = (d) => Object.assign(new Error(d == null ? `Il mix dura più di ${fmtDur(maxSec)}: il massimo è ${fmtDur(maxSec)}` : `Il mix dura ${fmtDur(d)}: il massimo è ${fmtDur(maxSec)}`), { code: 'TOO_LONG' });
  if (dur != null && dur > maxSec) throw tooLong(dur);
  if (signal && signal.aborted) throw new Error('analisi annullata');
  const fs4 = new FeatureStream();
  await new Promise((resolve, reject) => {
    const c = launch(ffmpeg, ['-v', 'error', '-i', file, '-vn', '-filter_complex', GRAPH, '-f', 'f32le', '-']);
    let err = '', rest = Buffer.alloc(0), frames = 0, lastP = -1, over = false;
    c.stderr.setEncoding('utf8');
    c.stderr.on('data', (s) => { err += s; });
    c.stdout.on('data', (buf) => {
      if (over) return;
      const b = rest.length ? Buffer.concat([rest, buf]) : buf;
      const n = Math.floor(b.length / 16) * 16;            // 4 canali float32 per frame
      rest = b.subarray(n);
      if (!n) return;
      const chunk = new Float32Array(n / 4);               // copia allineata
      new Uint8Array(chunk.buffer).set(b.subarray(0, n));
      fs4.push(chunk);
      frames += n / 16;
      if (dur == null && frames > maxSec * MIX_SR) { over = true; c.kill(); return; }
      if (dur == null) return;
      const p = Math.min(1, frames / (dur * MIX_SR));
      if (onProgress && p - lastP >= 0.01) { lastP = p; onProgress(p); }
    });
    c.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`${ffmpeg} non trovato nel PATH`) : e));
    c.on('close', (code) => {
      if (over) reject(tooLong(null));
      else if (signal && signal.aborted) reject(new Error('analisi annullata'));
      else if (code === 0) resolve();
      else reject(new Error(err.trim().split(/\r?\n/).filter(Boolean).pop() || `ffmpeg terminato con codice ${code}`));
    });
  });
  const F = fs4.finish();
  if (stems) F.stems = stems;
  const lettura = readMix(F, { file, title: path.basename(file).replace(/\.[^.]+$/, '') }, { cuts });
  const len = F.peaks.low.length;
  lettura.peaksLen = len;
  const peaks = new Float32Array(3 * len);
  peaks.set(F.peaks.low, 0); peaks.set(F.peaks.mid, len); peaks.set(F.peaks.high, 2 * len);
  return { lettura, peaks, features: F };   // features: per il banco di prova (test/mix-bench.js)
}

// inviluppi STEMS: due righe float32 una dopo l'altra (basso, batteria)
export function readEnvelopes(file) {
  const b = fs.readFileSync(file), n = Math.floor(b.length / 8);
  const a = new Float32Array(2 * n);
  new Uint8Array(a.buffer).set(b.subarray(0, 8 * n));
  return { bass: a.subarray(0, n), drums: a.subarray(n) };
}

async function cli() {
  const args = process.argv.slice(2);
  // --watch-stdin: se chi ci ha lanciato chiude lo standard input (annullamento) si ferma anche ffmpeg
  const wi = args.indexOf('--watch-stdin');
  if (wi >= 0) {
    args.splice(wi, 1);
    process.stdin.resume();
    process.stdin.on('end', () => { killFfmpeg(); process.exit(4); });
    process.stdin.on('error', () => { killFfmpeg(); process.exit(4); });
  }
  const si = args.indexOf('--stems');
  const stemsFile = si >= 0 ? args.splice(si, 2)[1] : null;
  // --cuts "s1,s2,…": cambi di brano segnati dall'utente (vuoto = nessun cambio)
  const ci = args.indexOf('--cuts');
  const cuts = ci >= 0 ? (args.splice(ci, 2)[1] || '').split(',').filter((s) => s.trim() !== '').map(Number) : null;
  const [file, outJson, outPeaks, maxArg] = args;
  if (!file || !outJson || !outPeaks) { console.error('uso: mix-analyze.mjs <mix> <out.json> <out.peaks> [maxSec] [--stems <inviluppi>]'); process.exit(2); }
  const t0 = Date.now();
  try {
    const r = await analyzeMixFile(file, {
      ffmpeg: process.env.DAWNSET_FFMPEG || process.env.CUELINE_FFMPEG || 'ffmpeg',
      maxSec: maxArg ? +maxArg : MAX_MIX_SEC,
      stems: stemsFile ? readEnvelopes(stemsFile) : null,
      cuts,
      onProgress: (p) => console.log(`P ${p.toFixed(3)}`),
    });
    fs.writeFileSync(outPeaks, Buffer.from(r.peaks.buffer, r.peaks.byteOffset, r.peaks.byteLength));
    fs.writeFileSync(outJson, JSON.stringify(r.lettura));
    console.log(`OK ${((Date.now() - t0) / 1000).toFixed(1)}`);
    process.stdin.pause();   // con --watch-stdin lo stdin tiene vivo il processo: a lavoro finito lo si lascia andare
  } catch (e) {
    console.error(e.message);
    process.exit(e.code === 'TOO_LONG' ? 3 : 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) cli();
