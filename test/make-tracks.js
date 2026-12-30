// Genera due tracce WAV di prova (128 e 122 BPM, con il primo beat spostato) e un mix di prova (mix.wav) per il self-test.
// Uso: node test/make-tracks.js <cartella>
const fs = require('fs');
const path = require('path');

function makeTrack(bpm, seconds, offset, seed) {
  const sr = 44100, n = Math.floor(seconds * sr);
  const L = new Float32Array(n), R = new Float32Array(n);
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s / 0x7fffffff) * 2 - 1; };
  const beat = 60 / bpm;
  const add = (i, v, pan = 0) => { if (i >= 0 && i < n) { L[i] += v * (1 - pan); R[i] += v * (1 + pan); } };
  for (let k = 0; offset + k * beat < seconds; k++) {
    const t = offset + k * beat, a = Math.floor(t * sr);
    for (let j = 0; j < sr * 0.25; j++) {                                   // cassa
      const tt = j / sr;
      add(a + j, 0.8 * Math.sin(2 * Math.PI * (48 + 90 * Math.exp(-tt * 28)) * tt) * Math.exp(-tt * 11));
    }
    if (k % 2 === 1) for (let j = 0; j < sr * 0.15; j++) add(a + j, 0.25 * rnd() * Math.exp(-(j / sr) * 22)); // clap
    const h = Math.floor((t + beat / 2) * sr);
    for (let j = 0; j < sr * 0.04; j++) add(h + j, 0.12 * rnd() * Math.exp(-(j / sr) * 90), 0.3);           // charleston
    const bass = 55 * (k % 8 < 4 ? 1 : 1.335);                                                               // basso in levare
    for (let j = 0; j < sr * beat * 0.4; j++) {
      const tt = j / sr;
      add(h + j, 0.22 * Math.sign(Math.sin(2 * Math.PI * bass * tt)) * Math.exp(-tt * 6) * 0.6);
    }
  }
  for (let i = 0; i < n; i++) {                                             // accordo di sottofondo
    const t = i / sr;
    const pad = (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277.2 * t) + Math.sin(2 * Math.PI * 329.6 * t)) * 0.025;
    L[i] = Math.tanh(L[i] + pad); R[i] = Math.tanh(R[i] + pad);
  }
  return { L, R, sr };
}

function writeWav(file, { L, R, sr }) {
  const n = L.length, data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

// Mix di prova per "Impara dai mix" (come nel test della lettura, test/mix.test.js): 3 brani sintetici a 124 BPM,
// La m → passaggio di 16 battute → Re m con un roll → eco in uscita e taglio → Si m, con uno scratch di 2 s alla
// battuta 16 (la lettura lo tiene nascosto: serve a provare "mostra"). Mono a 11025 Hz.
function makeMix(file) {
  const S = require('./mix-synth.js'), X = require('./mix-fx.js'), SR = S.SR;
  const BEAT = 60 / 124, BAR = 4 * BEAT, ov = 16 * BAR;
  const a = S.synthTrack({ bpm: 124, sec: 90, tonic: 9, seed: 5 });
  const s2 = Math.round((90 - ov) * SR) / SR, tRoll = s2 + ov + 8 * BAR, tE = tRoll + 8 * BAR;
  const b = X.rollAt(S.synthTrack({ bpm: 124, sec: 90, tonic: 2, seed: 6 }), SR, tRoll - s2, BEAT);
  const x12 = X.echoOut(S.mixTracks([{ bpm: 124, x: a }, { bpm: 124, x: b }], [16]).x, SR, tE, BEAT / 2, 0.5);
  const c = X.scratch(S.synthTrack({ bpm: 124, sec: 60, tonic: 11, seed: 9 }), SR, 16 * BAR, 2);
  const mix = S.mixTracks([{ bpm: 124, x: x12.slice(0, Math.round((tE + 2 * BAR) * SR)) }, { bpm: 124, x: c }], [0]);
  S.writeWav(file, mix.x);
}

const dir = process.argv[2] || path.join(__dirname, 'out');
fs.mkdirSync(dir, { recursive: true });
const a = path.join(dir, 'Test Artist - Groove 128.wav');
const b = path.join(dir, 'Test Artist - Groove 122.wav');
const m = path.join(dir, 'mix.wav');
writeWav(a, makeTrack(128, 60, 0.25, 1));
writeWav(b, makeTrack(122, 60, 0.4, 7));
makeMix(m);
console.log(a);
console.log(b);
console.log(m);
