// Aiuti per i test del mix (non è un test): generatori sintetici e filtri a quattro bande come analyzer.js.
const SR = 11025;

function biquad(x, type, fc, q = Math.SQRT1_2) {
  const w = 2 * Math.PI * fc / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  const lp = type === 'lowpass';
  const b0 = lp ? (1 - c) / 2 : (1 + c) / 2, b1 = lp ? 1 - c : -(1 + c), b2 = b0;
  const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

// interleaved a 4 canali: basse (<200 Hz), medie (200-2000), alte (>2000), intero
function bands4(x) {
  const lo = biquad(x, 'lowpass', 200);
  const mi = biquad(biquad(x, 'highpass', 200), 'lowpass', 2000);
  const hi = biquad(x, 'highpass', 2000);
  const out = new Float32Array(x.length * 4);
  for (let i = 0; i < x.length; i++) { out[4 * i] = lo[i]; out[4 * i + 1] = mi[i]; out[4 * i + 2] = hi[i]; out[4 * i + 3] = x[i]; }
  return out;
}

function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}

// Brano a 11025 Hz: cassa su ogni battito, charleston in levare, basso sulla tonica, accordo (tonica, terza,
// quinta) per tutta la battuta. Ogni battuta ha accenti casuali diversi (dal seme), salvo repeatBars > 0:
// allora le battute si ripetono identiche ogni repeatBars. bright: un altro timbro con le stesse note (accordo
// un'ottava sopra, con le armoniche all'ottava e alla doppia ottava). only: 'bass' o 'drums' dà solo la linea di
// basso o solo la batteria (cassa, charleston, rullante) dello stesso brano, come gli inviluppi STEMS.
function synthTrack({ bpm, sec, tonic = 9, minor = true, seed = 1, repeatBars = 0, bright = false, only = null }) {
  const useChord = !only, useBass = !only || only === 'bass', useDrums = !only || only === 'drums';
  const n = Math.floor(sec * SR), x = new Float32Array(n);
  const beat = 60 / bpm, bar = 4 * beat;
  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
  const bassF = hz(36 + tonic), chord = [0, minor ? 3 : 4, 7].map((d) => hz((bright ? 72 : 60) + tonic + d));
  const nBars = Math.ceil(sec / bar);
  for (let b = 0; b < nBars; b++) {
    const key = repeatBars > 0 ? b % repeatBars : b;      // battute con la stessa chiave sono identiche
    const r = rng(seed * 7919 + key + 1);
    const accent = [0, 1, 2, 3].map(() => 0.6 + 0.4 * r());          // forza della cassa e del basso per battito
    const hatAmp = 0.15 + 0.2 * r(), ghost = r() < 0.5 ? 0.3 + 0.3 * r() : 0, ghostAt = Math.floor(r() * 4);
    const chordAmp = 0.12 + 0.06 * r();
    const t0 = b * bar, a = Math.floor(t0 * SR), len = Math.min(n - a, Math.floor(bar * SR));
    for (let j = 0; j < len; j++) {
      const t = j / SR;
      let v = 0;
      if (useChord) for (const f of chord) {
        v += chordAmp * Math.sin(2 * Math.PI * f * t);
        if (bright) v += chordAmp * (0.6 * Math.sin(4 * Math.PI * f * t) + 0.3 * Math.sin(8 * Math.PI * f * t));
      }
      if (useBass) v += 0.25 * Math.sin(2 * Math.PI * bassF * t) * (0.6 + 0.4 * Math.cos(2 * Math.PI * t / beat) ** 2);
      x[a + j] += v;
    }
    for (let k = 0; k < 4 && useDrums; k++) {
      const kt = Math.floor((t0 + k * beat) * SR);
      for (let j = 0; j < 0.18 * SR && kt + j < n; j++) {                      // cassa
        const tt = j / SR;
        x[kt + j] += accent[k] * 0.9 * Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 14);
      }
      const ht = Math.floor((t0 + (k + 0.5) * beat) * SR), hr = rng(seed * 31 + key * 8 + k + 5);
      for (let j = 0; j < 0.05 * SR && ht + j < n; j++) x[ht + j] += hatAmp * (hr() * 2 - 1) * Math.exp(-j / SR * 60);
      if (ghost && k === ghostAt) {                                            // colpo di rullante in più
        const gr = rng(seed * 17 + key * 8 + k + 3);
        for (let j = 0; j < 0.1 * SR && kt + j < n; j++) x[kt + j] += ghost * (gr() * 2 - 1) * Math.exp(-j / SR * 25);
      }
    }
  }
  return x;
}

// spinge x4 allo stream a pezzi di lunghezze `sizes` (ripetute a ciclo; ogni lunghezza è un multiplo di 4)
function feed(stream, x4, sizes) {
  for (let p = 0, k = 0; p < x4.length; k++) {
    const sz = sizes[k % sizes.length];
    stream.push(x4.subarray(p, Math.min(x4.length, p + sz)));
    p += sz;
  }
}

// rumore rosa (filtro di Paul Kellet sul rumore bianco), ampiezza simile a quella dei brani
function pinkNoise(sec, seed = 1) {
  const n = Math.floor(sec * SR), x = new Float32Array(n), r = rng(seed);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.96300 * b1 + w * 0.2965164; b2 = 0.57000 * b2 + w * 1.0526913;
    x[i] = 0.15 * (b0 + b1 + b2 + w * 0.1848);
  }
  return x;
}

// Mix di prova: parts = [{ x, bpm }], joins[i] = battute di sovrapposizione fra parts[i] e parts[i+1]
// (battute del brano che esce; 0 = taglio netto: il brano dopo parte dove finisce quello prima). Nella
// sovrapposizione il brano che esce scende da 1 a 0 e quello che entra sale da 0 a 1 (dissolvenza lineare).
// truth[i].t = metà della sovrapposizione (o istante del taglio); starts[i] = inizio di parts[i] nel mix.
function mixTracks(parts, joins) {
  const starts = [0], truth = [];
  for (let i = 0; i < joins.length; i++) {
    const end = starts[i] + parts[i].x.length / SR;
    const ov = joins[i] > 0 ? joins[i] * 4 * 60 / parts[i].bpm : 0;
    starts.push(Math.round((end - ov) * SR) / SR);                // al campione, così la verità è esatta
    truth.push({ t: (starts[i + 1] + end) / 2, kind: ov > 0 ? 'transition' : 'cut', bars: joins[i] });
  }
  const last = parts.length - 1;
  const x = new Float32Array(Math.round(starts[last] * SR) + parts[last].x.length);
  parts.forEach((p, i) => {
    const a = Math.round(starts[i] * SR), n = p.x.length;
    const fin = i > 0 && joins[i - 1] > 0 ? Math.round((starts[i - 1] * SR + parts[i - 1].x.length) - a) : 0;   // campioni di entrata
    const fout = i < last && joins[i] > 0 ? n - Math.round(starts[i + 1] * SR - a) : 0;                     // campioni di uscita
    for (let j = 0; j < n; j++) {
      let g = 1;
      if (j < fin) g = j / fin;
      if (j >= n - fout) g = Math.min(g, (n - j) / fout);
      x[a + j] += g * p.x[j];
    }
  });
  return { x, truth, starts };
}

// inviluppo RMS a `rate` valori al secondo (finestre come computePeaks), come gli inviluppi STEMS
function rmsEnvelope(x, sr = SR, rate = 150) {
  const hop = sr / rate, n = Math.floor(x.length / hop), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * hop), b = Math.floor((i + 1) * hop);
    let s = 0;
    for (let j = a; j < b; j++) s += x[j] * x[j];
    out[i] = Math.sqrt(s / (b - a));
  }
  return out;
}

// scrive un WAV mono a 16 bit (x in -1..1), per provare gli strumenti da riga di comando
function writeWav(path, x, sr = SR) {
  const n = x.length, b = Buffer.alloc(44 + 2 * n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + 2 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), 44 + 2 * i);
  require('fs').writeFileSync(path, b);
}

module.exports = { SR, biquad, bands4, synthTrack, feed, pinkNoise, mixTracks, rmsEnvelope, writeWav };
