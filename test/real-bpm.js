// Banco di prova del rilevamento BPM su brani reali: ffmpeg separa le stesse 3 bande usate dall'app.
// Uso: node test/real-bpm.js file1.mp3 file2.m4a ...
const { execFileSync } = require('child_process');
const path = require('path');

const SR = 11025;
const BANDS = { low: 'lowpass=f=200', mid: 'highpass=f=200,lowpass=f=2000', high: 'highpass=f=2000' };

function band(file, filter) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-af', filter, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
}

(async () => {
  const { analyzeBands } = await import('../renderer/js/analysis-core.js');
  for (const file of process.argv.slice(2)) {
    const b = Object.fromEntries(Object.entries(BANDS).map(([k, f]) => [k, band(file, f)]));
    const t0 = Date.now();
    const r = analyzeBands({ ...b, sr: SR });
    const flex = r.anchors ? `FLEX ${r.anchors.length} punti` : 'fissa';
    console.log(`${String(r.bpm).padStart(7)} BPM  offset ${r.offset.toFixed(3)}s  griglia ${flex}  (${Date.now() - t0} ms)  ${path.basename(file)}`);
  }
})();
