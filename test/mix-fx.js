// Effetti DSP sintetici per i test del mix (non è un test): le mosse di un DJ applicate a un segnale mono a
// frequenza sr. Ogni funzione restituisce un segnale nuovo e non tocca quello ricevuto; i tempi sono in secondi.
// Servono ai test dei rilevatori e al generatore dei mix di prova (Task 6, a 44100 Hz).

// campione alla posizione frazionaria p (interpolazione lineare; 0 fuori dal segnale)
function at(x, p) {
  const i = Math.floor(p), f = p - i;
  if (i < 0 || i >= x.length) return 0;
  return i + 1 < x.length ? x[i] * (1 - f) + x[i + 1] * f : x[i];
}

// biquad RBJ a coefficienti fissi, pendenza 12 dB/ottava
function coefs(type, fc, sr, q = Math.SQRT1_2) {
  const w = 2 * Math.PI * Math.min(fc, 0.45 * sr) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  const lp = type === 'lp', a0 = 1 + al;
  const b0 = (lp ? (1 - c) / 2 : (1 + c) / 2) / a0;
  return { b0, b1: (lp ? 1 - c : -(1 + c)) / a0, b2: b0, a1: -2 * c / a0, a2: (1 - al) / a0 };
}
function filt(x, type, fc, sr) {
  const k = coefs(type, fc, sr), y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = k.b0 * x[i] + k.b1 * x1 + k.b2 * x2 - k.a1 * y1 - k.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
// due biquad in fila (24 dB/ottava): taglio netto come l'EQ di un mixer
const filt4 = (x, type, fc, sr) => filt(filt(x, type, fc, sr), type, fc, sr);

// Loop di periodSec (arrotondato al campione, come un loop dei lettori) da t, ripetuto reps volte; poi il brano
// riprende dalla fine del primo giro. Stessa lunghezza: la coda del brano si perde.
function loopAt(x, sr, t, periodSec, reps) {
  const y = Float32Array.from(x), a = Math.round(t * sr), P = Math.round(periodSec * sr), L = reps * P;
  for (let j = 0; j < L && a + j < y.length; j++) y[a + j] = x[a + (j % P)];
  for (let j = a + L; j < y.length; j++) y[j] = j - L + P < x.length ? x[j - L + P] : 0;
  return y;
}

// Roll (loop che si accorcia) da t: ½ battito per 2 battiti, ¼ per 1, ⅛ per 1; poi il brano riprende dove
// sarebbe arrivato senza il roll (come lo "slip" dei lettori).
function rollAt(x, sr, t, beatSec) {
  const y = Float32Array.from(x), a = Math.round(t * sr);
  let j = a;
  for (const [p, dur] of [[0.5, 2], [0.25, 1], [0.125, 1]]) {
    const P = Math.round(p * beatSec * sr), D = Math.round(dur * beatSec * sr);
    for (let k = 0; k < D && j + k < y.length; k++) y[j + k] = x[a + (k % P)];
    j += D;
  }
  return y;
}

// Eco in uscita: l'eco si accende 8 ritardi prima di t (riceve la sorgente da lì), a t la sorgente si ferma e
// restano le ripetizioni, ognuna `feedback` volte la precedente.
function echoOut(x, sr, t, delaySec, feedback) {
  const y = new Float32Array(x.length), a = Math.round(t * sr), d = Math.round(delaySec * sr), a0 = Math.max(0, a - 8 * d);
  const wet = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const inp = i >= a0 && i < a ? x[i] : 0;
    if (i + d < x.length) wet[i + d] = feedback * (inp + wet[i]);
    y[i] = (i < a ? x[i] : 0) + wet[i];
  }
  return y;
}

// Coda di riverbero: un riverbero di Schroeder (4 filtri a pettine e 2 passa-tutto) riceve la sorgente
// nell'ultimo secondo prima di t; a t la sorgente si ferma e resta la coda, che cala di 60 dB in `sec` secondi.
// Il livello della coda appena dopo t è metà di quello della sorgente appena prima.
function reverbTail(x, sr, t, sec) {
  const a = Math.round(t * sr), a0 = Math.max(0, a - sr);
  const inp = new Float32Array(x.length);
  for (let i = a0; i < a; i++) inp[i] = x[i];
  let wet = new Float32Array(x.length);
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const d = Math.round(ms / 1000 * sr), g = 10 ** (-3 * (ms / 1000) / sec), c = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) { c[i] = inp[i] + (i >= d ? g * c[i - d] : 0); wet[i] += c[i]; }
  }
  for (const ms of [5.0, 1.7]) {
    const d = Math.round(ms / 1000 * sr), g = 0.7, o = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      // passa-tutto: y = -g·x + x[n-d] + g·y[n-d]
      o[i] = -g * wet[i] + (i >= d ? wet[i - d] + g * o[i - d] : 0);
    }
    wet = o;
  }
  const rms = (v, i0, i1) => { let s = 0; for (let i = i0; i < i1; i++) s += v[i] * v[i]; return Math.sqrt(s / Math.max(1, i1 - i0)); };
  const k = 0.5 * rms(x, a0, a) / (rms(wet, a, Math.min(x.length, a + Math.round(0.2 * sr))) || 1);
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = (i < a ? x[i] : 0) + k * wet[i];
  return y;
}

// Filtro che si sposta fra t0 e t1 (24 dB/ottava, frequenza di taglio esponenziale): passa-alto ('hp') fra 30 e
// 3000 Hz, passa-basso ('lp') fra 150 e 5000 Hz; 'up' = la frequenza sale, 'down' = scende. Fuori da [t0, t1]
// il filtro è spento (prima e dopo il segnale è quello originale).
function filterSweep(x, sr, t0, t1, type, dir) {
  const [lo, hi] = type === 'hp' ? [30, 3000] : [150, 5000];
  const [f0, f1] = dir === 'up' ? [lo, hi] : [hi, lo];
  const y = Float32Array.from(x), a = Math.round(t0 * sr), b = Math.min(x.length, Math.round(t1 * sr));
  const st = [[0, 0, 0, 0], [0, 0, 0, 0]];   // x1, x2, y1, y2 dei due stadi
  let k = null;
  for (let i = a; i < b; i++) {
    if ((i - a) % 32 === 0) k = coefs(type, f0 * (f1 / f0) ** ((i - a) / (b - a)), sr);
    let v = x[i];
    for (const s of st) {
      const o = k.b0 * v + k.b1 * s[0] + k.b2 * s[1] - k.a1 * s[2] - k.a2 * s[3];
      s[1] = s[0]; s[0] = v; s[3] = s[2]; s[2] = o; v = o;
    }
    y[i] = v;
  }
  return y;
}

// Flanger fra t0 e t1: il segnale più una sua copia ritardata di 0,5–6 ms, con il ritardo che va avanti e
// indietro (un giro ogni cycleSec secondi); le "righe a pettine" dello spettro si spostano con lo stesso giro.
function flanger(x, sr, t0, t1, cycleSec = 4) {
  const y = Float32Array.from(x), a = Math.round(t0 * sr), b = Math.min(x.length, Math.round(t1 * sr));
  for (let i = a; i < b; i++) {
    const ph = (i - a) / sr / cycleSec, d = (0.5 + 5.5 * (1 - Math.cos(2 * Math.PI * ph)) / 2) / 1000 * sr;
    y[i] = 0.5 * (x[i] + at(x, i - d));
  }
  return y;
}

// Frenata da t: la velocità del disco scende in linea da 1 a 0 in `sec` secondi (tempo e altezza insieme),
// poi silenzio.
function brake(x, sr, t, sec) {
  const y = Float32Array.from(x), a = Math.round(t * sr), D = Math.round(sec * sr);
  for (let j = 0; a + j < y.length; j++) {
    const tau = j / sr;
    y[a + j] = j < D ? at(x, a + (tau - tau * tau / (2 * sec)) * sr) : 0;
  }
  return y;
}

// Cambio di tempo del DJ (pitch senza key lock): la velocità sale (o scende) in linea da 1 a `ratio` fra t0 e
// t1 e poi resta a `ratio`. Il segnale finisce quando finisce il brano, quindi è più corto se ratio > 1.
function tempoRamp(x, sr, t0, t1, ratio) {
  const a = Math.round(t0 * sr), D = Math.round((t1 - t0) * sr), out = [];
  let p = 0;
  for (let j = 0; p < x.length - 1; j++) {
    out.push(j < a ? x[j] : at(x, p));
    const v = j < a ? 1 : j < a + D ? 1 + (ratio - 1) * (j - a) / D : ratio;
    p = j < a ? j + 1 : p + v;
  }
  return Float32Array.from(out);
}

// Disco mosso a mano da t per `sec` secondi: la posizione va avanti e indietro di depthSec (un giro ogni
// 1/rateHz s), poi il brano riprende dove sarebbe arrivato.
function scratch(x, sr, t, sec, rateHz = 3, depthSec = 0.25) {
  const y = Float32Array.from(x), a = Math.round(t * sr), D = Math.round(sec * sr);
  for (let j = 0; j < D && a + j < y.length; j++) {
    const tau = j / sr;
    y[a + j] = at(x, a + depthSec * sr * (1 - Math.cos(2 * Math.PI * rateHz * tau)) / 2);
  }
  return y;
}

// Scambio dei bassi fra a (brano che esce) e b (brano che entra), già messi sulla stessa linea del tempo:
// i bassi (sotto 200 Hz: cassa e basso) di a fino a t, nessun basso per dipSec, poi i bassi di b.
function bassSwap(a, b, sr, t, dipSec) {
  const n = Math.max(a.length, b.length), i0 = Math.round(t * sr), i1 = Math.round((t + dipSec) * sr);
  const pad = (v) => { const p = new Float32Array(n); p.set(v); return p; };
  const A = pad(a), B = pad(b);
  const aLo = filt4(A, 'lp', 200, sr), aHi = filt4(A, 'hp', 200, sr), bLo = filt4(B, 'lp', 200, sr), bHi = filt4(B, 'hp', 200, sr);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = aHi[i] + bHi[i] + (i < i0 ? aLo[i] : 0) + (i >= i1 ? bLo[i] : 0);
  return y;
}

module.exports = { loopAt, rollAt, echoOut, reverbTail, filterSweep, flanger, brake, tempoRamp, scratch, bassSwap, filt4 };
