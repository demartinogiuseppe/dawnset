// Lettura delle librerie di altri programmi: XML esportato da rekordbox, collection.nml di Traktor e playlist M3U / M3U8
// (Serato sta in serato.js: i suoi dati sono binari e in parte dentro i file audio).
// Tutti diventano { tracks: [{ path, title, ... }], playlists: [{ name, items: [indice in tracks] }], skipped }.
import { KEYS } from './smart.js';
import { meanBpm } from './grid.js';
import { cleanTags, nearestColor, isAutoCue } from './hotcues.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

const HOTCUES = 8;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m));

// 'Am', 'F#m', 'Bb', '8A', '08A' (Camelot) o '1m' / '1d' (Open Key) → { tonic, mode }, null se non si capisce
export function parseKey(s) {
  s = String(s || '').trim();
  let m = /^0?(\d{1,2})([ab])$/i.exec(s);
  if (m) return KEYS.get(m[1] + m[2].toUpperCase()) || null;
  m = /^0?(\d{1,2})([dm])$/.exec(s);
  if (m) return KEYS.get(((+m[1] + 6) % 12) + 1 + (m[2] === 'm' ? 'A' : 'B')) || null;
  m = /^([a-g])([#b♯♭]?)\s*(m|min|minor|maj|major)?$/i.exec(s);
  if (!m) return null;
  const tonic = ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()] + (/[#♯]/.test(m[2]) ? 1 : m[2] ? 11 : 0)) % 12;
  return { tonic, mode: /^m(in|$)/i.test(m[3] || '') && m[3] !== 'M' ? 'minor' : 'major' };
}

// 'file://localhost/C:/Musica/a%20b.mp3' → 'C:\Musica\a b.mp3'; null per i brani in streaming
export function fromUrl(url) {
  let p = url.replace(/^file:\/\/(localhost)?/i, '');
  try { p = decodeURIComponent(p); } catch { /* un % che non è un codice: il percorso è già in chiaro */ }
  if (/^\/?[a-z]:[\\/]/i.test(p)) return p.replace(/^\//, '').replace(/\//g, '\\');
  if (/^\/\/[^/]/.test(p)) return p.replace(/\//g, '\\');   // disco di rete
  return /^\/[^:]*$/.test(p) ? p : null;                      // Mac: si potrà ritrovare per nome
}

// righe TEMPO di rekordbox → { bpm, offset, grid }. offset = il primo "uno" di una battuta
export function gridOf(tempos) {
  const a = tempos.filter((x) => x.bpm > 0 && Number.isFinite(x.t)).sort((x, y) => x.t - y.t);
  if (!a.length) return null;
  const anchors = [{ b: (a[0].beat || 1) - 1, t: a[0].t }];
  for (let i = 1; i < a.length; i++) {
    const last = anchors[anchors.length - 1], from = a[i - 1], b = last.b + Math.round(((a[i].t - last.t) * from.bpm) / 60);
    if (b > last.b && a[i].t - last.t >= 0.05) anchors.push({ b, t: a[i].t });
  }
  // dopo l'ultimo punto continua il tempo dell'ultima riga
  const end = anchors[anchors.length - 1], bpm = a[a.length - 1].bpm;
  anchors.push({ b: end.b + 16, t: end.t + (16 * 60) / bpm });
  const mean = anchors.length > 2 ? +meanBpm(anchors).toFixed(2) : a[0].bpm, len = 60 / mean, bar = 4 * len;
  const first = anchors[0].t - anchors[0].b * len, offset = ((first % bar) + bar) % bar;
  // più righe ma sempre lo stesso tempo (entro 5 ms): è una griglia fissa
  const fixed = anchors.every((p) => Math.abs(first + p.b * len - p.t) < 0.005);
  return { bpm: mean, offset, grid: fixed ? [] : anchors };
}

const TAG = /<(\/?)([\w:]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unescape(m[2] ?? m[3]);
  return out;
}

export function parseRekordbox(text) {
  if (!/<DJ_PLAYLISTS[\s>]/.test(text)) throw new Error(i18n.t('non è un file XML esportato da rekordbox'));
  const tracks = [], byId = new Map(), byLoc = new Map(), playlists = [], path = [];
  let cur = null, list = null, skipped = 0, inLists = false;
  const done = () => {
    if (!cur) return;
    const { a, tempos, marks } = cur;
    cur = null;
    const file = a.Location && fromUrl(a.Location);
    if (!file) { skipped++; return; }
    const sec = (v) => (Number.isFinite(+v) && v !== '' && v != null ? +(+v).toFixed(4) : null);
    const hotcues = new Array(HOTCUES).fill(null), tags = [], memory = [];
    for (const m of marks) {
      const t = sec(m.Start), end = sec(m.End), num = +(m.Num ?? -1);
      if (t == null || (m.Type !== '0' && m.Type !== '4')) continue;   // 0 = cue, 4 = loop (gli altri sono dissolvenze)
      const out = m.Type === '4' && end > t ? end : null;
      if (num >= 0 && num < HOTCUES) { hotcues[num] = t; tags[num] = { name: m.Name, color: m.Red && m.Green && m.Blue ? nearestColor(+m.Red, +m.Green, +m.Blue) : undefined }; }
      if (num < 0 || out) memory.push(out ? { t, out } : { t });      // un hot cue in loop: la partenza sul pad, il loop fra i memory
    }
    memory.sort((x, y) => x.t - y.t);
    const added = Date.parse(a.DateAdded || ''), year = +a.Year;
    const t = {
      path: file, title: a.Name || '', artist: a.Artist || '', album: a.Album, genre: a.Genre, comment: a.Comments,
      year: year > 1000 ? year : undefined, rating: Math.round((+a.Rating || 0) / 51) || undefined, duration: +a.TotalTime || 0,
      key: parseKey(a.Tonality), ...(gridOf(tempos) || (+a.AverageBpm > 0 ? { bpm: +a.AverageBpm } : {})),
      hotcues, hotcueTags: cleanTags(tags), memory, cue: memory.length ? memory[0].t : 0, addedAt: added || undefined, tagged: a.Name ? 1 : undefined,   // vale il titolo di rekordbox, non quello del file
    };
    byId.set(a.TrackID, tracks.length);
    byLoc.set(a.Location, tracks.length);
    tracks.push(t);
  };
  for (const m of text.matchAll(TAG)) {
    const [, close, name, body, self] = m;
    if (name === 'PLAYLISTS') { inLists = !close; continue; }
    if (!inLists) {
      if (name === 'TRACK') { if (close) done(); else { cur = { a: attrs(body), tempos: [], marks: [] }; if (self) done(); } }
      else if (cur && name === 'TEMPO') { const a = attrs(body); cur.tempos.push({ t: +a.Inizio, bpm: +a.Bpm, beat: +a.Battito }); }
      else if (cur && name === 'POSITION_MARK') cur.marks.push(attrs(body));
      continue;
    }
    if (name === 'NODE') {
      if (close) { path.pop(); list = null; continue; }
      const a = attrs(body);
      if (a.Type === '1') playlists.push((list = { name: [...path.slice(1), a.Name].join(' / '), items: [], byLocation: a.KeyType === '1' }));
      if (self) list = null; else path.push(a.Name || '');
    } else if (name === 'TRACK' && list && !close) {
      const k = attrs(body).Key, i = (list.byLocation ? byLoc : byId).get(k);
      if (i !== undefined && !list.items.includes(i)) list.items.push(i);
    }
  }
  return { tracks, playlists: playlists.map(({ name, items }) => ({ name, items })).filter((p) => p.items.length), skipped };
}

// ---------- Traktor: collection.nml ----------
// Traktor non salva il colore degli hot cue (solo Traktor 4 scrive COLOR): lo dà il tipo. cue blu, load giallo, griglia bianca, loop verde
const TRAKTOR_COLOR = { 0: [61, 181, 255], 3: [255, 210, 61], 4: [255, 255, 255], 5: [54, 224, 122] };
const TRAKTOR_NONAME = /^(n\.n\.|AutoGrid|Beat Marker|Unnamed)$/i;

// LOCATION di Traktor: VOLUME="C:" DIR="/:Musica/:House/:" FILE="a.mp3" → 'C:\Musica\House\a.mp3'; su Mac il nome del disco
export function traktorPath(volume, dir, file) {
  if (!file) return null;
  const rel = (dir || '').replace(/\/:/g, '/') + file;
  if (/^[a-z]:$/i.test(volume || '')) return (volume + rel).replace(/\//g, '\\');
  return volume ? `/Volumes/${volume}${rel}` : rel;
}

const traktorDate = (s) => { const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(s || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]).getTime() : undefined; };

export function parseTraktor(text) {
  if (!/<NML[\s>]/.test(text)) throw new Error(i18n.t('non è una collection.nml di Traktor'));
  const tracks = [], byKey = new Map(), playlists = [], path = [];
  let cur = null, list = null, skipped = 0, inColl = false, inLists = false;
  const done = () => {
    if (!cur) return;
    const { a, loc = {}, info = {}, album, bpm, keyValue, cues } = cur;
    cur = null;
    const file = traktorPath(loc.VOLUME, loc.DIR, loc.FILE);
    if (!file) { skipped++; return; }
    const ms = (v) => +(+v / 1000).toFixed(4);
    const hotcues = new Array(HOTCUES).fill(null), tags = [], memory = [], tempos = [];
    let load = null;
    for (const c of cues) {
      const type = +c.TYPE, t = ms(c.START), num = c.HOTCUE == null ? -1 : +c.HOTCUE;
      if (!Number.isFinite(t)) continue;
      if (type === 4 && (c.GRID || bpm) > 0) tempos.push({ t, bpm: c.GRID || bpm, beat: 1 });   // un segno della griglia: è un "uno"
      if (!TRAKTOR_COLOR[type] || (type === 4 && num < 0)) continue;   // 1 e 2 sono dissolvenze
      if (type === 3 && load == null) load = t;
      const out = type === 5 && +c.LEN > 0 ? +(t + ms(c.LEN)).toFixed(4) : null;
      if (num >= 0 && num < HOTCUES) {
        hotcues[num] = t;
        const rgb = /^#[\da-f]{6}$/i.test(c.COLOR || '') ? [1, 3, 5].map((i) => parseInt(c.COLOR.slice(i, i + 2), 16)) : TRAKTOR_COLOR[type];
        tags[num] = { name: c.NAME && !TRAKTOR_NONAME.test(c.NAME) ? c.NAME : undefined, color: nearestColor(...rgb) };
      }
      if (num < 0 || out) memory.push(out ? { t, out } : { t });   // un hot cue in loop: la partenza sul pad, il loop fra i memory
    }
    memory.sort((x, y) => x.t - y.t);
    const kv = keyValue === undefined || keyValue === '' ? -1 : +keyValue, year = parseInt(info.RELEASE_DATE, 10);
    const t = {
      path: file, title: a.TITLE || '', artist: a.ARTIST || '', album, genre: info.GENRE, comment: info.COMMENT,
      year: year > 1000 ? year : undefined, rating: Math.round((+info.RANKING || 0) / 51) || undefined, duration: +info.PLAYTIME_FLOAT || +info.PLAYTIME || 0,
      key: kv >= 0 && kv < 24 ? { tonic: kv % 12, mode: kv >= 12 ? 'minor' : 'major' } : parseKey(info.KEY),   // 0 = Do maggiore … 12 = Do minore
      ...(gridOf(tempos) || (bpm > 0 ? { bpm } : {})),
      hotcues, hotcueTags: cleanTags(tags), memory, cue: load ?? (memory.length ? memory[0].t : 0), addedAt: traktorDate(info.IMPORT_DATE), tagged: a.TITLE ? 1 : undefined,
    };
    byKey.set(`${loc.VOLUME || ''}${loc.DIR || ''}${loc.FILE}`, tracks.length);   // come le PRIMARYKEY delle playlist
    tracks.push(t);
  };
  for (const m of text.matchAll(TAG)) {
    const [, close, name, body, self] = m;
    if (name === 'COLLECTION') { inColl = !close && !self; continue; }
    if (name === 'PLAYLISTS') { inLists = !close && !self; continue; }
    if (inColl) {
      if (name === 'ENTRY') { if (close) done(); else { cur = { a: attrs(body), cues: [] }; if (self) done(); } }
      else if (!cur || close) continue;
      else if (name === 'LOCATION') cur.loc = attrs(body);
      else if (name === 'ALBUM') cur.album = attrs(body).TITLE;
      else if (name === 'INFO') cur.info = attrs(body);
      else if (name === 'TEMPO') cur.bpm = +attrs(body).BPM || 0;
      else if (name === 'MUSICAL_KEY') cur.keyValue = attrs(body).VALUE;
      else if (name === 'CUE_V2') cur.cues.push(attrs(body));
      else if (name === 'GRID' && cur.cues.length) cur.cues[cur.cues.length - 1].GRID = +attrs(body).BPM || 0;
      continue;
    }
    if (!inLists) continue;
    if (name === 'NODE') {
      if (close) { path.pop(); list = null; continue; }
      const a = attrs(body);
      list = a.TYPE === 'PLAYLIST' && !self ? { name: [...path, a.NAME].filter((x) => x && x !== '$ROOT').join(' / '), items: [] } : null;
      if (list) playlists.push(list);
      if (!self) path.push(a.NAME || '');
    } else if (name === 'PRIMARYKEY' && list && !close) {
      const a = attrs(body), i = byKey.get(a.KEY);   // STEM: i file .stem.mp4 di Traktor
      if ((a.TYPE === 'TRACK' || a.TYPE === 'STEM') && i !== undefined && !list.items.includes(i)) list.items.push(i);
    }
  }
  return { tracks, playlists: playlists.filter((p) => p.items.length), skipped };
}

// percorso scritto in una playlist che sta nella cartella dir → percorso completo, null per gli indirizzi web
export function resolvePath(dir, p) {
  if (/^file:/i.test(p)) return fromUrl(p);
  if (/^[a-z]:[\\/]/i.test(p) || /^\\\\/.test(p)) return p.replace(/\//g, '\\');
  if (/^[a-z][\w+.-]+:/i.test(p)) return null;
  const q = p.replace(/\//g, '\\'), drive = /^[a-z]:/i.exec(dir)?.[0] || '';
  if (q[0] === '\\') return drive + q;
  const parts = dir.replace(/\//g, '\\').replace(/\\+$/, '').split('\\');
  for (const s of q.split('\\')) { if (s === '..') { if (parts.length > 1) parts.pop(); } else if (s && s !== '.') parts.push(s); }
  return parts.join('\\');
}

export function parseM3u(text, { name, dir }) {
  const tracks = [], items = [], seen = new Map();
  let info = null, skipped = 0;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] === '#') {
      const m = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/i.exec(line), n = /^#PLAYLIST:\s*(.+)$/i.exec(line);
      if (m) info = { duration: Math.max(0, +m[1] || 0), text: m[2].trim() };
      if (n) name = n[1].trim();
      continue;
    }
    const path = resolvePath(dir, line), i = info;
    info = null;
    if (!path) { skipped++; continue; }
    const key = path.toLowerCase();
    if (!seen.has(key)) {
      const cut = i ? i.text.indexOf(' - ') : -1;
      seen.set(key, tracks.length);
      tracks.push({ path, ...(i?.text ? (cut > 0 ? { artist: i.text.slice(0, cut).trim(), title: i.text.slice(cut + 3).trim() } : { title: i.text }) : {}), duration: i?.duration || 0 });
      items.push(seen.get(key));
    }
  }
  return { tracks, playlists: items.length ? [{ name, items }] : [], skipped };
}

// file letti dal processo principale ({ name, dir, text }) → un solo elenco
export function readFiles(files) {
  const out = { tracks: [], playlists: [], skipped: 0 };
  for (const f of files) {
    const r = /<NML[\s>]/.test(f.text.slice(0, 2000)) ? parseTraktor(f.text) : /<DJ_PLAYLISTS[\s>]/.test(f.text) || f.xml ? parseRekordbox(f.text) : parseM3u(f.text, f), from = out.tracks.length;
    for (const t of r.tracks) out.tracks.push(t);
    for (const p of r.playlists) out.playlists.push({ name: p.name, items: p.items.map((i) => i + from) });
    out.skipped += r.skipped;
  }
  return out;
}

// Completa il brano t di Dawnset con quello che viene da fuori (r). Quello che t ha già non si tocca; su un brano appena
// creato (fresh) valgono anche titolo, artista e data. Torna true se ha cambiato qualcosa.
export function fillTrack(t, r, fresh) {
  const before = JSON.stringify(t);
  if (fresh) { for (const k of ['title', 'artist', 'addedAt', 'tagged']) if (r[k]) t[k] = r[k]; }
  for (const k of ['album', 'genre', 'comment', 'year', 'rating', 'key', 'duration', 'cue']) if (!t[k] && r[k]) t[k] = r[k];
  if (t.bpm == null && r.bpm) { t.bpm = r.bpm; if (r.grid) { t.offset = r.offset; t.grid = r.grid; } }
  // i cue automatici di Dawnset non contano come cue del DJ: quelli preparati in rekordbox, Serato o Traktor li sostituiscono
  if (r.hotcues?.some((x) => x != null) && !(t.hotcues || []).some((x, i) => x != null && !isAutoCue(t, i))) { t.hotcues = r.hotcues; t.hotcueTags = r.hotcueTags; }
  if (r.memory?.length && !t.memory?.length) t.memory = r.memory;
  return JSON.stringify(t) !== before;
}
