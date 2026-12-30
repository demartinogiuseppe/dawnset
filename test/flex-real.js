// Banco di prova della griglia flessibile su musica vera: un brano a tempo costante viene "suonato" a velocità
// variabile (pezzi di 4 s, ognuno con la sua velocità, come un giradischi: interpolazione lineare sul PCM), così
// il tempo cambia in modo noto al campione. Si sa dove finisce ogni beat originale e si misura quanto la griglia
// trovata gli sta vicino. È un banco di misura (non fa parte di npm test): stampa, per ogni profilo, se la
// griglia flessibile è stata trovata e quanti beat cadono entro 20 ms.
// Uso: node test/flex-real.js brano1.mp3 [brano2.mp3 …]
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SR = 11025, PCM_SR = 44100;
const BANDS = { low: 'lowpass=f=200', mid: 'highpass=f=200,lowpass=f=2000', high: 'highpass=f=2000' };
const run = (args) => { const b = execFileSync('ffmpeg', args, { maxBuffer: 1 << 30 }); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
// le 3 bande dell'app da un file PCM mono float a 44,1 kHz
const bands = (raw) => Object.fromEntries(Object.entries(BANDS).map(([k, f]) => [k,
  run(['-v', 'error', '-f', 'f32le', '-ar', String(PCM_SR), '-ac', '1', '-i', raw, '-af', f, '-ar', String(SR), '-f', 'f32le', '-'])]));
const SEG = 4;

// profili di tempo: fattore atempo per il pezzo i di n
const PROFILES = {
  'nessuna deformazione': () => 1,   // controllo del banco: deve restare a griglia fissa, sui beat
  'rampa −3 % → +3 %': (i, n) => 0.97 + (0.06 * i) / (n - 1),
  'dal vivo ±2,5 %': (i) => 1 + 0.025 * Math.sin((2 * Math.PI * i) / 8),
  'cambio +4 % a metà': (i, n) => (i < n / 2 ? 1 : 1.04),
};

(async () => {
  const { analyzeBands } = await import('../renderer/js/analysis-core.js');
  const G = await import('../renderer/js/grid.js');
  let failed = 0;
  const tmp = path.join(os.tmpdir(), `ds-flexreal-${process.pid}.f32`);
  for (const file of process.argv.slice(2)) {
    const pcm = run(['-v', 'error', '-i', file, '-ac', '1', '-ar', String(PCM_SR), '-f', 'f32le', '-']);
    fs.writeFileSync(tmp, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    const orig = analyzeBands({ ...bands(tmp), sr: SR });
    if (!orig.bpm || orig.anchors) { console.log(`--  ${path.basename(file)}: originale senza griglia fissa, saltato`); continue; }
    const n = Math.floor(pcm.length / PCM_SR / SEG);
    for (const [name, prof] of Object.entries(PROFILES)) {
      const f = Array.from({ length: n }, (_, i) => prof(i, n));
      // dove finisce ogni pezzo dopo la deformazione
      const outStart = [0];
      for (let i = 0; i < n; i++) outStart.push(outStart[i] + SEG / f[i]);
      // lettura a velocità variabile: il campione d'uscita j viene dal punto del brano originale che gli corrisponde
      const out = new Float32Array(Math.floor(outStart[n] * PCM_SR));
      for (let j = 0, i = 0; j < out.length; j++) {
        const tau = j / PCM_SR;
        while (i < n - 1 && tau >= outStart[i + 1]) i++;
        const x = (i * SEG + (tau - outStart[i]) * f[i]) * PCM_SR, k = Math.floor(x), fr = x - k;
        out[j] = (pcm[k] || 0) * (1 - fr) + (pcm[k + 1] || 0) * fr;
      }
      fs.writeFileSync(tmp, Buffer.from(out.buffer));
      const r = analyzeBands({ ...bands(tmp), sr: SR });
      const map = (t) => { const i = Math.min(n - 1, Math.floor(t / SEG)); return outStart[i] + (t - i * SEG) / f[i]; };
      const g = { bpm: r.bpm, offset: r.offset, anchors: r.anchors || [] };
      // battere o levare: la fase scelta dall'analisi del tempo può cadere sull'uno o sull'altro (è un problema
      // a parte), quindi si confronta con entrambi e si tiene il migliore per tutto il brano
      const len = 60 / orig.bpm;
      const score = (shift) => {
        let worst = 0, within = 0, total = 0;
        for (let t = orig.offset + shift * len; t < n * SEG - 1; t += len) {
          if (t < 2) continue;
          const tt = map(t), err = Math.abs(G.timeAt(g, Math.round(G.beatAt(g, tt))) - tt);
          worst = Math.max(worst, err); total++;
          if (err < 0.02) within++;
        }
        return { worst, within, total };
      };
      const [s0, s1] = [score(0), score(0.5)];
      const { worst, within, total } = s0.within >= s1.within ? s0 : s1;
      const ok = G.isFlex(g) === f.some((x) => x !== 1) && within / total >= 0.95;
      if (!ok) failed++;
      console.log(`${ok ? 'OK ' : 'ERR'} ${path.basename(file).slice(0, 40).padEnd(40)} ${name.padEnd(20)} ${G.isFlex(g) ? `FLEX ${g.anchors.length} punti` : 'fissa'}, beat entro 20 ms: ${((100 * within) / total).toFixed(1)} % (peggiore ${(worst * 1000).toFixed(0)} ms)`);
    }
  }
  fs.rmSync(tmp, { force: true });
  if (failed) { console.error(`${failed} casi falliti`); process.exit(1); }
  console.log('Tutti i casi superati');
})();
