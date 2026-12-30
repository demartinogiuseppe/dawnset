// Playlist intelligenti: si riempiono da sole con i brani che rispettano le regole.
// smart = { match: 'all' | 'any', rules: [{ field, op, value, value2 }], order, limit }
import { camelot, camelotRank, keyCompat } from './analysis-core.js';
import { isShort } from './setlist.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

const DAY = 86400e3;

export const FIELDS = {
  genre: [i18n.t('Genere'), 'text'], artist: [i18n.t('Artista'), 'text'], title: [i18n.t('Titolo'), 'text'], album: [i18n.t('Album'), 'text'], comment: [i18n.t('Commento'), 'text'],
  bpm: ['BPM', 'num'], key: [i18n.t('Tonalità'), 'key'], year: [i18n.t('Anno'), 'num'], rating: [i18n.t('Voto'), 'num'], minutes: [i18n.t('Durata in minuti'), 'num'],
  plays: [i18n.t('Volte suonato'), 'num'], played: [i18n.t('Suonato'), 'date'], added: [i18n.t('Aggiunto'), 'date'], source: [i18n.t('Fonte'), 'pick'],
};
export const OPS = {
  text: [['has', i18n.t('contiene')], ['not', i18n.t('non contiene')], ['is', i18n.t('è')]],
  num: [['min', i18n.t('almeno')], ['max', i18n.t('al massimo')], ['between', i18n.t('tra')], ['is', i18n.t('è')]],
  key: [['compat', i18n.t('compatibile con')], ['is', i18n.t('è')]],
  date: [['in', i18n.t('negli ultimi giorni:')], ['out', i18n.t('non negli ultimi giorni:')]],
  pick: [['is', i18n.t('è')], ['not', i18n.t('non è')]],
};
export const ORDERS = { added: i18n.t('Aggiunti di recente'), title: i18n.t('Titolo'), artist: i18n.t('Artista'), bpm: 'BPM', key: i18n.t('Tonalità'), rating: i18n.t('Voto più alto'), most: i18n.t('Più suonati'), least: i18n.t('Meno suonati') };
// le 24 tonalità della ruota: '8A' → { tonic, mode }
export const KEYS = new Map(['minor', 'major'].flatMap((mode) => Array.from({ length: 12 }, (_, tonic) => ({ tonic, mode }))).sort((a, b) => camelotRank(a) - camelotRank(b)).map((k) => [camelot(k), k]));

// quante volte e quando è stato suonato ogni brano: Map id → { n, last }
export function playStats(history) {
  const out = new Map();
  for (const h of history) {
    if (isShort(h)) continue;
    const s = out.get(h.id);
    if (s) { s.n++; s.last = Math.max(s.last, h.at); } else out.set(h.id, { n: 1, last: h.at });
  }
  return out;
}

const number = (v) => (v === '' || v == null ? NaN : Number(String(v).replace(',', '.')));

// una regola senza valore non è ancora finita: non conta
export function complete(r) {
  const type = FIELDS[r.field]?.[1];
  if (!type) return false;
  if (type === 'num' || type === 'date') return Number.isFinite(number(r.value)) && (r.op !== 'between' || Number.isFinite(number(r.value2)));
  return type === 'key' ? KEYS.has(r.value) : !!String(r.value ?? '').trim();
}

function test(t, r, stats, now) {
  const type = FIELDS[r.field][1], s = stats.get(t.id);
  if (type === 'text') {
    const a = String(t[r.field] || '').toLowerCase(), b = String(r.value).trim().toLowerCase();
    return r.op === 'is' ? a === b : a.includes(b) === (r.op === 'has');
  }
  if (type === 'pick') return (t[r.field] === r.value) === (r.op === 'is');
  if (type === 'key') return !!t.key && (r.op === 'is' ? camelot(t.key) === r.value : keyCompat(t.key, KEYS.get(r.value)));
  const v = number(r.value);
  if (type === 'date') {
    const at = r.field === 'added' ? t.addedAt : s?.last;
    return (!!at && now - at <= v * DAY) === (r.op === 'in');
  }
  const x = r.field === 'plays' ? s?.n || 0 : r.field === 'rating' ? t.rating || 0 : r.field === 'minutes' ? t.duration / 60 : r.field === 'bpm' ? t.bpm && Math.round(t.bpm * 10) / 10 : t[r.field];
  if (!x && r.field !== 'plays' && r.field !== 'rating') return false;   // valore che non si conosce: la regola non è rispettata
  if (r.op === 'between') { const w = number(r.value2); return x >= Math.min(v, w) && x <= Math.max(v, w); }
  return r.op === 'min' ? x >= v : r.op === 'max' ? x <= v : r.field === 'bpm' || r.field === 'minutes' ? Math.round(x) === Math.round(v) : x === v;
}

export function smartTracks(smart, tracks, stats, now = Date.now()) {
  const rules = smart.rules.filter(complete);
  if (!rules.length) return [];
  const out = tracks.filter((t) => (smart.match === 'any' ? rules.some((r) => test(t, r, stats, now)) : rules.every((r) => test(t, r, stats, now))));
  const n = (t) => stats.get(t.id)?.n || 0, text = (k) => (a, b) => String(a[k] || '').localeCompare(String(b[k] || ''), 'it', { numeric: true });
  const by = {
    added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0), title: text('title'), artist: text('artist'), bpm: (a, b) => (a.bpm || 1e3) - (b.bpm || 1e3),
    key: (a, b) => (camelotRank(a.key) ?? 99) - (camelotRank(b.key) ?? 99), rating: (a, b) => (b.rating || 0) - (a.rating || 0), most: (a, b) => n(b) - n(a), least: (a, b) => n(a) - n(b),
  };
  out.sort(by[smart.order] || by.added);
  return smart.limit > 0 ? out.slice(0, smart.limit) : out;
}
