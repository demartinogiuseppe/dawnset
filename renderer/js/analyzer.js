// Decodifica il file, lo divide in 3 bande a 11025 Hz più il segnale intero (OfflineAudioContext) e delega l'analisi al worker.
import { mediaUrl } from './util.js';
import { trackLevelDb } from './analysis-core.js';
import { t } from './i18n.js';

const SR = 11025;
const MAX_BYTES = 300e6;
const cache = new Map();
const pending = new Map();
let worker = null;
let reqId = 0;

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { id, result, error } = e.data;
      const p = pending.get(id);
      pending.delete(id);
      if (!p) return;
      if (error) p.reject(new Error(error)); else p.resolve(result);
    };
  }
  return worker;
}

export async function decodeTrack(path, ctx) {
  const res = await fetch(mediaUrl(path));
  if (!res.ok) throw new Error(t('File non leggibile ({status})', { status: res.status }));
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error(t('File troppo grande per l\'analisi'));
  return ctx.decodeAudioData(await res.arrayBuffer());
}

export async function analyzeTrack(path, ctx, { useCache = true } = {}) {
  if (cache.has(path)) return cache.get(path);
  const audio = await decodeTrack(path, ctx);

  const off = new OfflineAudioContext(4, Math.max(1, Math.ceil(audio.duration * SR)), SR);
  const src = off.createBufferSource();
  src.buffer = audio;
  const merger = off.createChannelMerger(4);
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 200;
  const bpHi = off.createBiquadFilter(); bpHi.type = 'highpass'; bpHi.frequency.value = 200;
  const bpLo = off.createBiquadFilter(); bpLo.type = 'lowpass'; bpLo.frequency.value = 2000;
  const hp = off.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2000;
  src.connect(lp).connect(merger, 0, 0);
  src.connect(bpHi).connect(bpLo).connect(merger, 0, 1);
  src.connect(hp).connect(merger, 0, 2);
  src.connect(merger, 0, 3);                       // segnale intero: serve alla tonalità
  merger.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const bands = [0, 1, 2, 3].map((i) => rendered.getChannelData(i).slice());
  // va calcolato prima dell'invio: postMessage trasferisce i buffer di bands e li svuota
  const loudness = trackLevelDb(bands[3], SR);

  const result = await new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, low: bands[0], mid: bands[1], high: bands[2], full: bands[3], sr: SR }, bands.map((b) => b.buffer));
  });
  result.duration = audio.duration;
  result.loudness = loudness;
  if (useCache) {
    cache.set(path, result);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
  }
  return result;
}
