// Griglia dei beat. Fissa: BPM + istante del beat 0 (offset). Flessibile (come la "flexible beat grid" di
// rekordbox, per i brani suonati dal vivo o con il tempo che cambia): punti fissati { b: beat, t: secondi }
// in ordine; fra due punti il tempo è costante, prima del primo e dopo l'ultimo continua quello vicino.
// Tutte le funzioni lavorano su { bpm, offset, anchors } e non modificano l'oggetto ricevuto.

export const isFlex = (g) => !!(g && g.anchors && g.anchors.length >= 2);

// secondi per beat del tratto i (fra il punto i e il punto i+1)
const segLen = (a, i) => (a[i + 1].t - a[i].t) / (a[i + 1].b - a[i].b);

// ultimo tratto che inizia prima di x (per campo 'b' o 't'), fra 0 e n-2
function segIndex(a, key, x) {
  let lo = 0, hi = a.length - 2;
  if (x <= a[1][key]) return 0;
  if (x >= a[hi][key]) return hi;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (a[m][key] <= x) lo = m; else hi = m - 1;
  }
  return lo;
}

// beat (con la parte frazionaria) all'istante t
export function beatAt(g, t) {
  if (!g || !g.bpm) return 0;
  if (!isFlex(g)) return ((t - g.offset) * g.bpm) / 60;
  const a = g.anchors, i = segIndex(a, 't', t);
  return a[i].b + (t - a[i].t) / segLen(a, i);
}

// istante del beat b (anche frazionario)
export function timeAt(g, b) {
  if (!g || !g.bpm) return 0;
  if (!isFlex(g)) return g.offset + (b * 60) / g.bpm;
  const a = g.anchors, i = segIndex(a, 'b', b);
  return a[i].t + (b - a[i].b) * segLen(a, i);
}

// tratto della griglia che contiene t: beat b0 all'istante t0, lunghezza del beat len (secondi)
export function segmentAt(g, t) {
  if (!isFlex(g)) return { t0: g.offset, b0: 0, len: 60 / g.bpm };
  const a = g.anchors, i = segIndex(a, 't', t);
  return { t0: a[i].t, b0: a[i].b, len: segLen(a, i) };
}

// tempo locale all'istante t
export function bpmAt(g, t) {
  if (!g || !g.bpm) return null;
  return isFlex(g) ? 60 / segmentAt(g, t).len : g.bpm;
}

// BPM medio di una griglia flessibile (per la libreria e come riferimento)
export function meanBpm(a) {
  const f = a[0], l = a[a.length - 1];
  return (60 * (l.b - f.b)) / (l.t - f.t);
}

// da una griglia flessibile si torna a una fissa con il tempo del tratto attorno a t
function toFixed(bpm, anchor) {
  const len = 60 / bpm;
  return { bpm, offset: (((anchor.t - anchor.b * len) % len) + len) % len, anchors: [] };
}

const MIN_GAP = 0.05;   // due punti fissati non possono stare più vicini di 50 ms

// PIN: il beat della griglia più vicino a t viene spostato esattamente su t. Su una griglia fissa il beat 0
// resta dov'è (così si corregge il BPM); su una flessibile cambiano solo i due tratti attorno al punto.
// Restituisce la nuova griglia, o null se il punto non si può mettere lì.
export function pinBeat(g, t) {
  if (!g || !g.bpm) return null;
  const k = Math.round(beatAt(g, t));
  let a;
  if (isFlex(g)) a = g.anchors.map((x) => ({ ...x }));
  else {
    if (k === 0) return { bpm: g.bpm, offset: t, anchors: [] };   // il beat 0: basta spostare la griglia
    a = [{ b: 0, t: g.offset }];
  }
  const same = a.findIndex((x) => x.b === k);
  if (same >= 0) a.splice(same, 1);
  const i = a.findIndex((x) => x.b > k);
  const prev = i < 0 ? a[a.length - 1] : a[i - 1], next = i < 0 ? null : a[i];
  if ((prev && t - prev.t < MIN_GAP) || (next && next.t - t < MIN_GAP)) return null;
  a.splice(i < 0 ? a.length : i, 0, { b: k, t });
  if (a.length < 2) return { bpm: g.bpm, offset: t - (k * 60) / g.bpm, anchors: [] };
  return { bpm: +meanBpm(a).toFixed(2), offset: g.offset, anchors: a };
}

// UNPIN: toglie il punto fissato più vicino a t; con meno di due punti la griglia torna fissa
export function unpinNear(g, t) {
  if (!isFlex(g)) return null;
  const a = g.anchors;
  let j = 0;
  for (let i = 1; i < a.length; i++) if (Math.abs(a[i].t - t) < Math.abs(a[j].t - t)) j = i;
  const rest = a.filter((_, i) => i !== j).map((x) => ({ ...x }));
  if (rest.length >= 2) return { bpm: +meanBpm(rest).toFixed(2), offset: g.offset, anchors: rest };
  return toFixed(+bpmAt(g, t).toFixed(2), rest[0] || a[j]);
}

// griglia fissa con il tempo del punto t (per tornare indietro da una flessibile)
export function flattenAt(g, t) {
  if (!isFlex(g)) return { bpm: g.bpm, offset: g.offset, anchors: [] };
  const s = segmentAt(g, t);
  return toFixed(+(60 / s.len).toFixed(2), { b: s.b0, t: s.t0 });
}
