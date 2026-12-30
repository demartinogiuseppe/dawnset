// Brani suggeriti: quelli della libreria che stanno bene dopo il brano in onda. Regole semplici e spiegabili:
// tempo vicino (anche doppio o metà), tonalità compatibile, già mixati uno dopo l'altro in passato, stesso genere, voto.
import { camelot, keyCompat } from './analysis-core.js';
import { GAP, isShort } from './setlist.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

const MAX_TEMPO = 0.08;   // oltre l'8 % il cambio di velocità si sente

// di quanto va cambiata la velocità di un brano a `bpm` per andare a tempo con `ref`, contando anche doppio e metà
export function tempoDiff(ref, bpm) {
  return [bpm, bpm * 2, bpm / 2].map((b) => ref / b - 1).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
}

// brani già suonati nella serata in corso (non le prove di pochi secondi)
export function playedTonight(history, now) {
  const out = new Set();
  let next = now;
  for (let i = history.length - 1; i >= 0 && next - (history[i].end || history[i].at) <= GAP; i--) {
    next = history[i].at;
    if (!isShort(history[i])) out.add(history[i].id);
  }
  return out;
}

// ref = { track, bpm, key }: brano in onda con tempo e tonalità di adesso. Torna { list: [{ track, score 0-100, why }], todo }
// dal più adatto; todo = brani che non si possono giudicare perché non ancora analizzati
export function suggest(ref, tracks, { history = [], skip = () => false, now = Date.now() } = {}) {
  const played = playedTonight(history, now), after = new Map(), list = [];
  const real = history.filter((h) => !isShort(h));
  real.forEach((h, i) => { const n = real[i + 1]; if (h.id === ref.track.id && n && n.id !== h.id && n.at - h.at < GAP) after.set(n.id, (after.get(n.id) || 0) + 1); });
  const genre = (ref.track.genre || '').toLowerCase();
  let todo = 0;
  for (const t of tracks) {
    if (t === ref.track || played.has(t.id) || skip(t)) continue;
    if (!t.bpm) { todo++; continue; }
    const mixed = after.get(t.id) || 0;
    const { diff, far, same, ok, sameGenre, score } = fit(ref, t, mixed, genre);
    if (far > MAX_TEMPO && !mixed) continue;
    const pct = `${diff > 0 ? '+' : '−'}${(far * 100).toFixed(1).replace('.', ',')} %`;
    const why = [far < 0.001 ? i18n.t('stesso tempo') : i18n.t('velocità {pct}', { pct }), same ? i18n.t('stessa tonalità') : ok ? i18n.t('tonalità compatibile') : t.key && ref.key ? i18n.t('tonalità lontana') : i18n.t('tonalità da analizzare')];
    if (mixed) why.push(mixed === 1 ? i18n.t('già messo dopo questo brano') : i18n.t('già messo {n} volte dopo questo brano', { n: mixed }));
    if (sameGenre === 1) why.push(i18n.t('stesso genere'));
    list.push({ track: t, score, why: why.join(', '), mixed });
  }
  list.sort((a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title));
  return { list, todo };
}

// quanto sta bene t dopo ref (score 0-100): tempo, tonalità, già messo dopo ref (mixed volte), genere (quello di ref, minuscolo), voto
function fit(ref, t, mixed, genre) {
  const diff = ref.bpm ? tempoDiff(ref.bpm, t.bpm) : 0, far = Math.abs(diff);
  const same = ref.key && t.key && camelot(ref.key) === camelot(t.key), ok = keyCompat(ref.key, t.key);
  const tempo = far <= 0.02 ? 1 : Math.max(0, 1 - (far - 0.02) / (MAX_TEMPO - 0.02));
  const key = same ? 1 : ok ? 0.9 : ref.key && t.key ? 0 : 0.4;
  const sameGenre = genre && t.genre ? +(genre === t.genre.toLowerCase()) : 0.5;
  const score = Math.round(40 * tempo + 35 * key + 10 * Math.min(1, mixed) + 8 * sameGenre + 7 * (t.rating ? t.rating / 5 : 0.5));
  return { diff, far, same, ok, sameGenre, score };
}

// Riordina una playlist: il primo brano resta primo, poi ogni volta il più adatto a quello prima (a parità, l'ordine
// di prima). I brani non ancora analizzati (senza BPM) vanno in fondo, nel loro ordine.
export function reorder(tracks, history = []) {
  const real = history.filter((h) => !isShort(h)), pairs = new Map();
  real.forEach((h, i) => { const n = real[i + 1]; if (n && n.id !== h.id && n.at - h.at < GAP) pairs.set(`${h.id}>${n.id}`, (pairs.get(`${h.id}>${n.id}`) || 0) + 1); });
  const [first, ...rest] = tracks;
  if (!first) return [];
  const left = rest.filter((t) => t.bpm), out = [first];
  for (let cur = first; left.length; ) {
    const ref = { track: cur, bpm: cur.bpm, key: cur.key }, genre = (cur.genre || '').toLowerCase();
    let best = 0, top = -1;
    left.forEach((t, i) => { const s = fit(ref, t, pairs.get(`${cur.id}>${t.id}`) || 0, genre).score; if (s > top) { top = s; best = i; } });
    cur = left.splice(best, 1)[0];
    out.push(cur);
  }
  return out.concat(rest.filter((t) => !t.bpm));
}
