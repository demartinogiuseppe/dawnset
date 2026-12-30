// Playlist dei servizi di streaming (file CSV esportati) e brani di Audius: lettura e confronto tra brani.
// Solo logica, senza rete: le richieste stanno in streaming-main.js. Item = { title, artist, album?, duration? (s), isrc? }
import { parseKey } from './import.js';
import * as i18n from './i18n.js';

// toglie i campi vuoti, così gli elenchi restano puliti
const item = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => k === 'title' || k === 'artist' || (v !== '' && v != null && !Number.isNaN(v))));

// righe di un CSV (virgolette, "" dentro le virgolette, a capo dentro un campo); sep = , ; o tab
function rows(text, sep) {
  const out = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((x) => x.trim()));
}

const COLS = {
  title: ['track name', 'title', 'name', 'song', 'titolo', 'track'],
  artist: ['artist name(s)', 'artist name', 'artist', 'artists', 'artist(s)', 'artista'],
  album: ['album name', 'album'],
  ms: ['duration (ms)', 'duration_ms'],
  duration: ['duration', 'durata', 'length'],
  isrc: ['isrc'],
  playlist: ['playlist name', 'playlist'],
};
// '3:10' → 190, '1:02:03' → 3723, '200' → 200
const seconds = (s) => (/:/.test(s) ? s.split(':').reduce((a, x) => a * 60 + +x, 0) : parseFloat(s));

export function parseCsv(text, fileName = '') {
  text = text.replace(/^\uFEFF/, '');
  const head = text.slice(0, text.search(/\r?\n|$/));
  const sep = [',', ';', '\t'].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a));
  const [h = [], ...body] = rows(text, sep);
  const names = h.map((x) => x.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(COLS).map(([k, keys]) => [k, keys.map((x) => names.indexOf(x)).find((i) => i >= 0) ?? -1]));
  if (col.title < 0) throw new Error(i18n.t('Nel file non trovo la colonna del titolo'));
  const get = (r, k) => (col[k] >= 0 ? (r[col[k]] || '').trim() : '');
  const items = body.filter((r) => get(r, 'title')).map((r) => item({
    title: get(r, 'title'), artist: get(r, 'artist'), album: get(r, 'album'),
    duration: get(r, 'ms') ? +get(r, 'ms') / 1000 : get(r, 'duration') ? seconds(get(r, 'duration')) : null,
    isrc: get(r, 'isrc'),
  }));
  const fromRow = body.map((r) => get(r, 'playlist')).find(Boolean);
  return { name: fromRow || fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '') || i18n.t('Playlist importata'), items };
}

// ---------- confronto ----------
const base = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const words = (s) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();   // lettere di ogni alfabeto, non solo a-z

// 'Delilah (pull me out of this) - Radio Edit' → 'delilah': senza parentesi, feat. e versioni (edit, mix, remaster…).
// Con una libreria grande gli stessi titoli si puliscono migliaia di volte: si ricordano
const cleaned = new Map();
export function clean(s) {
  s = String(s || '');
  let c = cleaned.get(s);
  if (c === undefined) {
    if (cleaned.size > 50000) cleaned.clear();
    cleaned.set(s, (c = cleanOnce(s)));
  }
  return c;
}
function cleanOnce(s) {
  const b = base(s);
  const c = words(b.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s[-–]\s.*\b(edit|mix|remix|remaster(ed)?|version|versione|live|radio|extended|original|instrumental|acoustic|dub)\b.*$/, ' ')
    .replace(/\s(feat|ft|featuring)\b.*$/, ' '));
  return c || words(b);   // titolo tutto tra parentesi: meglio quello che niente
}

export const MATCH_MIN = 0.6;

// i dati puliti di un candidato si preparano una volta (la stessa libreria si confronta con ogni riga della playlist)
const prepared = new WeakMap();
function prep(cand) {
  let p = prepared.get(cand);
  if (!p) {
    const cT = clean(cand.title), all = ` ${cT} ${clean(cand.artist)} `;
    p = { cT, all, tokens: new Set(all.trim().split(' ')) };
    if (typeof cand === 'object') prepared.set(cand, p);
  }
  return p;
}
const artistsOf = (a) => base(a).split(/,|;|&|\s(?:feat|ft|featuring|x|vs)\.?\s/).map(words).filter(Boolean);

// want → funzione che dà il punteggio 0..1 di un candidato: titolo (anche dentro "Artista - Titolo" come su
// YouTube), almeno uno degli artisti, durata se è nota
export function scorer(want) {
  const wT = clean(want.title), w = wT.split(' ').filter(Boolean), artists = artistsOf(want.artist), dur = want.duration > 0 ? want.duration : 0;
  return (cand) => {
    const { cT, all, tokens } = prep(cand);
    let title;
    if (!wT || !cT) title = 0;
    else if (wT === cT) title = 1;
    else if (all.includes(` ${wT} `)) title = 0.85;
    else {
      let n = 0;
      for (const x of w) if (tokens.has(x)) n++;
      title = (0.8 * n) / w.length;
    }
    const artist = !artists.length || artists.some((a) => all.includes(` ${a} `)) ? 1 : 0;
    let score = 0.55 * title + 0.35 * artist;
    if (dur && cand.duration > 0) {
      const d = Math.abs(dur - cand.duration);
      if (d <= 3) score += 0.1; else if (d > 15) score -= 0.3;
    }
    return Math.max(0, Math.min(1, score));
  };
}

export const matchScore = (want, cand) => scorer(want)(cand);

export function bestMatch(want, cands) {
  const score = scorer(want);
  let best = null;
  for (const cand of cands) {
    const s = score(cand);
    if (s >= MATCH_MIN && (!best || s > best.score)) best = { cand, score: s };
  }
  return best;
}

// ---------- dati dei servizi ----------
// brano dell'API di Audius → quello che serve a Dawnset; null per i brani riservati (fan, acquisto, token).
// license: quella scelta dall'artista ('' = la Open Music License di Audius); gated: l'artista vende o riserva il
// download, quindi Dawnset non lo salva (si apre la sua pagina su Audius)
export function audiusTrack(t) {
  if (!t || t.is_streamable === false || t.stream_conditions) return null;
  return {
    id: t.id, title: t.title || '', artist: (t.user && t.user.name) || '', duration: t.duration || 0, bpm: t.bpm || null,
    key: (t.musical_key && parseKey(t.musical_key)) || null, genre: t.genre || '', permalink: t.permalink || '',
    license: t.license || '', gated: !!(t.is_download_gated || t.download_conditions),
  };
}

// brano dell'API di Jamendo → quello che serve a Dawnset; null se l'artista non permette di scaricarlo
export function jamendoTrack(t) {
  if (!t || !t.audiodownload_allowed || !t.audiodownload) return null;
  const genres = (t.musicinfo && t.musicinfo.tags && t.musicinfo.tags.genres) || [];
  return {
    id: String(t.id), title: t.name || '', artist: t.artist_name || '', duration: t.duration || 0, bpm: null, key: null,
    genre: genres[0] || '', permalink: t.shareurl || '', license: t.license_ccurl || '', download: t.audiodownload,
  };
}

// indirizzo di una licenza Creative Commons → il suo nome breve (CC BY-NC-SA); '' se non lo è
export function licenseName(url) {
  if (/creativecommons\.org\/publicdomain\/zero\//i.test(url || '')) return 'CC0';   // pubblico dominio
  const m = /creativecommons\.org\/licenses\/([a-z-]+)\//i.exec(url || '');
  return m ? `CC ${m[1].toUpperCase()}` : '';
}

// si può suonare in una serata a pagamento? ok: true / false, null se non si sa (brani locali, di YouTube, o di Audius
// scaricati prima che Dawnset tenesse la licenza). No: licenze non commerciali (NC) e tutti i diritti riservati
export function gigUse({ source, license } = {}) {
  if (source === 'jamendo') {
    const label = licenseName(license);
    return label ? { ok: !/\bNC\b/.test(label.replace(/-/g, ' ')), label } : { ok: null, label: '' };
  }
  if (source === 'audius' && typeof license === 'string') {
    if (!license) return { ok: true, label: i18n.t('Open Music License di Audius') };
    if (/all rights reserved/i.test(license)) return { ok: false, label: i18n.t('Tutti i diritti riservati') };
    return { ok: !/noncommercial|\bby-nc/i.test(license), label: license };
  }
  return { ok: null, label: '' };
}
export const OML_URL = 'https://audius.org/open-music-license.pdf';
// avviso per chi suona a pagamento (impostazioni, schede Audius e Jamendo, README)
export const GIG_NOTICE = i18n.t("Gratis da ascoltare non vuol dire gratis da suonare a pagamento. Nelle serate a pagamento usa solo i brani con «Serate a pagamento: sì» e cita gli artisti (Cronologia → Scaletta → Crediti). Le licenze Creative Commons e quella di Audius non sostituiscono la SIAE: se l'artista è iscritto a una società di gestione dei diritti, nel locale i diritti si pagano comunque.");

