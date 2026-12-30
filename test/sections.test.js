// Test della struttura del brano (renderer/js/sections.js) su un brano sintetico a 128 BPM:
// intro 8 battute (senza cassa, piano), strofa 16, ritornello 16 (pieno), strofa 16, ritornello 16, outro 8 (in calo).
import assert from 'node:assert/strict';
import { sectionsOf } from '../renderer/js/sections.js';

const RATE = 150;                       // campioni/s dei picchi (come in analysis-core)
const BPM = 128;
const BAR = (4 * 60) / BPM;             // 1,875 s
const LAYOUT = [
  { bars: 8, low: 0.08, mid: 0.25, high: 0.15, kick: false },   // intro
  { bars: 16, low: 0.45, mid: 0.35, high: 0.25, kick: true },   // strofa
  { bars: 16, low: 0.85, mid: 0.8, high: 0.6, kick: true },     // ritornello
  { bars: 16, low: 0.45, mid: 0.35, high: 0.25, kick: true },   // strofa
  { bars: 16, low: 0.85, mid: 0.8, high: 0.6, kick: true },     // ritornello
  { bars: 8, low: 0.3, mid: 0.25, high: 0.15, kick: true, fade: true }, // outro
];

// piccoli scostamenti deterministici, così le battute non sono identiche
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 0.02 - 0.01;

function makePeaks() {
  const bars = LAYOUT.reduce((s, sec) => s + sec.bars, 0);
  const n = Math.ceil(bars * BAR * RATE);
  const low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n);
  let bar = 0;
  for (const sec of LAYOUT) {
    for (let b = 0; b < sec.bars; b++, bar++) {
      const fade = sec.fade ? 1 - (b / sec.bars) * 0.6 : 1;
      for (let i = Math.floor(bar * BAR * RATE); i < Math.floor((bar + 1) * BAR * RATE) && i < n; i++) {
        const tInBeat = ((i / RATE) % (60 / BPM)) / (60 / BPM);
        const kick = sec.kick && tInBeat < 0.125 ? 1.6 : 1;   // cassa sull'uno di ogni battito
        low[i] = (sec.low * kick * fade) + rnd();
        mid[i] = (sec.mid * fade) + rnd();
        high[i] = (sec.high * fade) + rnd();
      }
    }
  }
  return { low, mid, high };
}

const grid = { bpm: BPM, offset: 0 };
const duration = LAYOUT.reduce((s, sec) => s + sec.bars, 0) * BAR;
const out = sectionsOf(makePeaks(), RATE, grid, duration);

assert.ok(out && out.sections.length >= 2, 'deve trovare almeno due tratti');
const secs = out.sections;
console.log(secs.map((s) => `${s.start.toFixed(1)}-${s.end.toFixed(1)} ${s.label}`).join('\n'));

assert.equal(secs[0].label, 'intro', 'il primo tratto è l\'intro');
assert.equal(secs[secs.length - 1].label, 'outro', "l'ultimo tratto è l'outro");

// i ritornelli cadono dove ci sono davvero (battute 24-40 e 56-72)
const inChorus = (t) => (t >= 24 * BAR && t < 40 * BAR) || (t >= 56 * BAR && t < 72 * BAR);
const choruses = secs.filter((s) => s.label === 'chorus');
assert.ok(choruses.length >= 1, 'almeno un chorus');
for (const s of choruses) {
  const mid = (s.start + s.end) / 2;
  assert.ok(inChorus(mid), `chorus a ${s.start.toFixed(1)} s fuori dal chorus vero`);
}
assert.ok(secs.some((s) => s.label === 'verse'), 'le strofe restano verse');

console.log('sections: OK');
