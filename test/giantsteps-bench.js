// Banco di prova su GiantSteps Key (604 anteprime Beatport con tonalità annotata a mano e BPM di Beatport).
// Uso: node test/giantsteps-bench.js <cartella giantsteps> [--fresh]
//   la cartella deve contenere audio/, keys_gs+/ (o keys/) e meta/ estratti dagli zip di Zenodo (record 1095691)
// Le analisi vengono messe in cache in <cartella>/cache-ds/ così si possono riprovare i profili senza rifare tutto.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const SR = 11025;
const BANDS = { low: 'lowpass=f=200', mid: 'highpass=f=200,lowpass=f=2000', high: 'highpass=f=2000', full: 'anull' };
const NOTES = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };

function decode(file, filter) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-v', 'error', '-i', file, '-af', filter, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'],
      { encoding: 'buffer', maxBuffer: 1 << 30 }, (err, buf) => {
        if (err) reject(err); else resolve(new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4));
      });
  });
}

function parseKey(s) {
  const m = /^\s*([A-G][#b]?)\s*(major|minor|maj|min)/i.exec(s);
  if (!m) return null;
  return { tonic: NOTES[m[1]], mode: /^min/i.test(m[2]) ? 'minor' : 'major' };
}

// punteggio MIREX: giusta 1, quinta 0.5, relativa 0.3, parallela 0.2
function mirex(est, ref) {
  if (est.tonic === ref.tonic && est.mode === ref.mode) return { s: 1, c: 'correct' };
  if (est.mode === ref.mode && ((est.tonic - ref.tonic + 12) % 12 === 7 || (ref.tonic - est.tonic + 12) % 12 === 7)) return { s: 0.5, c: 'fifth' };
  if (est.mode !== ref.mode) {
    const relMinor = ref.mode === 'major' ? (ref.tonic + 9) % 12 : (ref.tonic + 3) % 12;
    if (est.tonic === relMinor) return { s: 0.3, c: 'relative' };
    if (est.tonic === ref.tonic) return { s: 0.2, c: 'parallel' };
  }
  return { s: 0, c: 'other' };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

async function main() {
  const dir = process.argv[2];
  const fresh = process.argv.includes('--fresh');
  const keyOnly = process.argv.includes('--key-only');   // ricalcola solo la tonalità, tiene i BPM in cache
  const core = await import('../renderer/js/analysis-core.js');
  const keyDir = ['keys_gs+', 'keys'].map((d) => path.join(dir, d)).find((d) => fs.existsSync(d));
  const cacheDir = path.join(dir, 'cache-ds');
  fs.mkdirSync(cacheDir, { recursive: true });
  const audioFiles = fs.readdirSync(path.join(dir, 'audio')).filter((f) => f.endsWith('.mp3'));
  const keyFiles = fs.readdirSync(keyDir);
  const metaFiles = fs.existsSync(path.join(dir, 'meta')) ? fs.readdirSync(path.join(dir, 'meta')) : [];
  const tracks = [];
  for (const af of audioFiles) {
    const id = af.split(/[ .]/)[0];
    const kf = keyFiles.find((f) => f.split(/[ .]/)[0] === id);
    const mf = metaFiles.find((f) => f.split(/[ .]/)[0] === id);
    if (!kf) continue;
    const ref = parseKey(fs.readFileSync(path.join(keyDir, kf), 'utf8'));
    if (!ref) continue;
    // alcuni JSON di Beatport non sono validi ("exclusive": ,): basta il campo bpm
    const bm = mf && /"bpm":\s*([\d.]+)/.exec(fs.readFileSync(path.join(dir, 'meta', mf), 'utf8'));
    tracks.push({ id, ref, refBpm: bm ? Number(bm[1]) : null, file: path.join(dir, 'audio', af) });
  }
  let done = 0;
  const t0 = Date.now();
  await pool(tracks, 6, async (t) => {
    const cf = path.join(cacheDir, t.id + '.json');
    const old = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : null;
    if (!fresh && !keyOnly && old) { Object.assign(t, old); return; }
    const b = {};
    const want = keyOnly && old ? { full: BANDS.full } : BANDS;
    for (const [k, f] of Object.entries(want)) b[k] = await decode(t.file, f);
    const bpm = b.low ? core.analyzeBands({ low: b.low, mid: b.mid, high: b.high, sr: SR }).bpm : old.bpm;
    const h = core.pitchHist(b.full, SR);
    const res = { bpm, chroma: Array.from(core.chromaFromHist(h.hist)), tuning: h.tuning, lin: Array.from(h.hist) };
    fs.writeFileSync(cf, JSON.stringify(res));
    Object.assign(t, res);
    if (++done % 50 === 0) console.error(`${done}/${tracks.length} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  });
  fs.writeFileSync(path.join(dir, 'tracks-ds.json'), JSON.stringify(tracks));
  console.log(JSON.stringify(evaluate(core, tracks, core.KEY_PROFILES), null, 1));
}

function evaluate(core, tracks, profiles) {
  const cats = { correct: 0, fifth: 0, relative: 0, parallel: 0, other: 0 };
  let score = 0, bpmExact = 0, bpmOct = 0, bpmN = 0;
  for (const t of tracks) {
    const est = core.detectKey(t.chroma, profiles);
    const m = mirex(est, t.ref);
    cats[m.c]++; score += m.s;
    if (t.refBpm && t.bpm) {
      bpmN++;
      if (Math.abs(t.bpm - t.refBpm) <= 0.5) bpmExact++;
      if ([1, 2, 0.5, 3, 1 / 3].some((k) => Math.abs(t.bpm * k - t.refBpm) <= 0.04 * t.refBpm)) bpmOct++;
    }
  }
  const n = tracks.length;
  return {
    tracks: n,
    keyWeighted: +(score / n).toFixed(4),
    keyCorrect: +(cats.correct / n).toFixed(4),
    keyCats: cats,
    bpmTracks: bpmN,
    bpmExactWithin05: bpmN ? +(bpmExact / bpmN).toFixed(4) : null,
    bpmAcc2: bpmN ? +(bpmOct / bpmN).toFixed(4) : null,
  };
}

module.exports = { evaluate, mirex, parseKey };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
