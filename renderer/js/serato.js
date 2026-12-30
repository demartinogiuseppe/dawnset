// Lettura della libreria di Serato DJ. Nella cartella _Serato_: "database V2" (i brani) e Subcrates/*.crate (le crate, cioè
// le playlist; "Padre%%Figlio.crate" è una crate dentro un'altra). Hot cue, loop e griglia invece Serato li scrive dentro i file
// audio: MP3 (ID3, oggetti GEOB "Serato Markers2" e "Serato BeatGrid"), M4A/MP4 (atomi ----:com.serato.dj:markersv2 / beatgrid)
// e FLAC (commenti SERATO_MARKERS_V2 / SERATO_BEATGRID). Formati descritti da Mixxx (src/track/serato) e da serato-tags.
// Qui niente accesso diretto ai file: chi chiama passa io (vedi readSerato), così si prova tutto con file finti.
import { parseKey, gridOf } from './import.js';
import { cleanTags, nearestColor } from './hotcues.js';

const HOTCUES = 8;
const utf16 = new TextDecoder('utf-16be'), utf8 = new TextDecoder('utf-8'), latin1 = new TextDecoder('latin1');
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

// ---------- database V2 e crate: blocchi tag (4 lettere) + lunghezza (u32) + dati; il tipo dalla prima lettera ----------
function tlv(b) {
  const out = [];
  for (let i = 0; i + 8 <= b.length; ) {
    const tag = ascii(b, i, 4), len = u32(b, i + 4);
    out.push({ tag, data: b.subarray(i + 8, Math.min(b.length, i + 8 + len)) });
    i += 8 + len;
  }
  return out;
}
const fields = (b) => {
  const o = {};
  for (const { tag, data } of tlv(b)) {
    if (tag[0] === 't' || tag[0] === 'p') o[tag] = utf16.decode(data).replace(/\0+$/, '');
    else if (tag[0] === 'u' && data.length >= 4) o[tag] = u32(data, 0);
    else if (tag[0] === 'b') o[tag] = !!data[0];
  }
  return o;
};

// "02:44.65" (minuti:secondi.centesimi) → secondi
const seratoLen = (s) => { const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : 0; };

export const parseSeratoDb = (b) => tlv(b).filter((x) => x.tag === 'otrk').map((x) => fields(x.data)).filter((f) => f.pfil);
export const parseCrate = (b) => tlv(b).filter((x) => x.tag === 'otrk').map((x) => fields(x.data).ptrk).filter(Boolean);
// "Serate%%Sabato.crate" → "Serate / Sabato"
export const crateName = (file) => file.replace(/\.crate$/i, '').split('%%').join(' / ');

// ---------- dentro i file audio ----------
// base64 di Serato: a capo ogni 72 caratteri e a volte un carattere di troppo in fondo
function b64(s) {
  s = s.replace(/[^A-Za-z0-9+/]/g, '');
  if (s.length % 4 === 1) s = s.slice(0, -1);
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4)), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const untilNul = (b, i = 0) => { const j = b.indexOf(0, i); return b.subarray(i, j < 0 ? b.length : j); };

// M4A e FLAC: base64 di "application/octet-stream" 00 00 "Serato Markers2" 00 + contenuto
function unwrap(text) {
  const b = b64(text);
  let i = b.indexOf(0);
  if (i < 0) return null;
  while (b[i] === 0) i++;
  const j = b.indexOf(0, i);
  return j < 0 ? null : b.subarray(j + 1);
}

const syncsafe = (b, i) => ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
function deunsync(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) { out.push(b[i]); if (b[i] === 0xff && b[i + 1] === 0) i++; }
  return Uint8Array.from(out);
}

// ID3 (MP3), versioni 2.3 e 2.4: gli oggetti GEOB per descrizione (minuscola) → dati
function id3Geob(tag, major, flags) {
  const b = major === 3 && flags & 0x80 ? deunsync(tag) : tag;   // 2.3: la sincronizzazione vale per tutto il tag
  let i = 0;
  if (flags & 0x40) i = major === 4 ? syncsafe(b, 0) : u32(b, 0) + 4;   // intestazione estesa
  const out = {};
  while (i + 10 <= b.length && b[i]) {
    const id = ascii(b, i, 4), size = major === 4 ? syncsafe(b, i + 4) : u32(b, i + 4), f2 = b[i + 9];
    let data = b.subarray(i + 10, i + 10 + size);
    i += 10 + size;
    if (id !== 'GEOB' || (major === 4 && f2 & 0x0c)) continue;   // compressi o cifrati: niente
    if (major === 4 && f2 & 0x01) data = data.subarray(4);
    if (major === 4 && f2 & 0x02) data = deunsync(data);
    const enc = data[0], wide = enc === 1 || enc === 2, step = wide ? 2 : 1;
    const end = (p) => { if (!wide) { const j = data.indexOf(0, p); return j < 0 ? data.length : j; } let j = p; while (j + 1 < data.length && (data[j] || data[j + 1])) j += 2; return j; };
    let p = data.indexOf(0, 1) + 1;   // dopo il tipo MIME (latin1)
    p = end(p) + step;                // dopo il nome del file
    const e = end(p), raw = data.subarray(p, e);
    const desc = enc === 0 ? latin1.decode(raw) : enc === 3 ? utf8.decode(raw) : new TextDecoder(enc === 2 || raw[0] === 0xfe ? 'utf-16be' : 'utf-16le').decode(raw);
    const key = desc.replace(/^\uFEFF/, '').toLowerCase();
    if (!(key in out)) out[key] = data.subarray(e + step);
  }
  return out;
}

// MP4: atomi figli (dimensione u32 e tipo di 4 lettere; dimensione 1 = 64 bit)
function atoms(b, from = 0, to = b.length) {
  const out = [];
  for (let i = from; i + 8 <= to; ) {
    let size = u32(b, i), head = 8;
    if (size === 1) { size = u32(b, i + 8) * 2 ** 32 + u32(b, i + 12); head = 16; }
    if (size === 0) size = to - i;
    if (size < head) break;
    out.push({ type: ascii(b, i + 4, 4), from: i + head, to: Math.min(to, i + size) });
    i += size;
  }
  return out;
}
const child = (b, a, type) => a && atoms(b, a.from, a.to).find((x) => x.type === type);

// contenuto di Markers2: 01 01 + base64 (con zeri in fondo) → le voci decodificate (di nuovo 01 01 + voci)
const markers2Content = (b) => (b && b[0] === 1 && b[1] === 1 ? b64(latin1.decode(untilNul(b, 2))) : null);

// Legge solo le parti con i dati di Serato. read(pos, len) → Uint8Array (anche più corto in fondo al file).
// Torna { markers2, beatgrid } già tolti gli involucri e, per gli MP3, la frequenza di campionamento (sr).
export async function seratoBlobs(read, size, ext) {
  ext = ext.toLowerCase();
  if (ext === 'mp3') {
    const h = await read(0, 10);
    if (ascii(h, 0, 3) !== 'ID3' || h[3] < 3 || h[3] > 4) return {};
    const len = syncsafe(h, 6), g = id3Geob(await read(10, len), h[3], h[5]);
    // primo fotogramma audio dopo il tag: la sua frequenza decide la correzione dei tempi (vedi seratoTrack)
    const f = await read(10 + len + (h[5] & 0x10 ? 10 : 0), 4096);
    let sr = 0;
    for (let i = 0; i + 3 < f.length && !sr; i++) {
      if (f[i] !== 0xff || (f[i + 1] & 0xe0) !== 0xe0) continue;
      const v = (f[i + 1] >> 3) & 3, s = (f[i + 2] >> 2) & 3;
      if (v !== 1 && s !== 3) sr = { 0: [11025, 12000, 8000], 2: [22050, 24000, 16000], 3: [44100, 48000, 32000] }[v][s];
    }
    return { markers2: markers2Content(g['serato markers2']), beatgrid: g['serato beatgrid'] || null, sr };
  }
  if (ext === 'm4a' || ext === 'mp4' || ext === 'aac' || ext === 'alac') {
    let moov = null;
    for (let pos = 0; pos + 8 <= size; ) {
      const h = await read(pos, 16);
      let len = u32(h, 0), head = 8;
      if (len === 1) { len = u32(h, 8) * 2 ** 32 + u32(h, 12); head = 16; }
      if (len === 0) len = size - pos;
      if (len < head) break;
      if (ascii(h, 4, 4) === 'moov') { moov = await read(pos + head, Math.min(len - head, 64e6)); break; }
      pos += len;
    }
    const meta = moov && child(moov, atoms(moov).find((x) => x.type === 'udta'), 'meta');
    if (!meta) return {};
    const inner = ascii(moov, meta.from + 4, 4) === 'hdlr' ? meta : { from: meta.from + 4, to: meta.to };   // di solito c'è versione + flag
    const ilst = child(moov, inner, 'ilst'), out = {};
    for (const it of ilst ? atoms(moov, ilst.from, ilst.to) : []) {
      if (it.type !== '----') continue;
      const parts = atoms(moov, it.from, it.to), str = (t) => { const a = parts.find((x) => x.type === t); return a ? utf8.decode(moov.subarray(a.from + 4, a.to)) : ''; };
      const data = parts.find((x) => x.type === 'data');
      if (str('mean') !== 'com.serato.dj' || !data) continue;
      const name = str('name').toLowerCase(), value = latin1.decode(moov.subarray(data.from + 8, data.to));
      if (name === 'markersv2') out.markers2 = markers2Content(unwrap(value));
      if (name === 'beatgrid') out.beatgrid = unwrap(value);
    }
    return out;
  }
  if (ext === 'flac') {
    if (ascii(await read(0, 4), 0, 4) !== 'fLaC') return {};
    for (let pos = 4, last = false; !last && pos + 4 <= size; ) {
      const h = await read(pos, 4), len = (h[1] << 16) | (h[2] << 8) | h[3];
      last = !!(h[0] & 0x80);
      if ((h[0] & 0x7f) === 4) {   // VORBIS_COMMENT, numeri little endian
        const v = await read(pos + 4, len), le = (i) => (v[i] | (v[i + 1] << 8) | (v[i + 2] << 16) | (v[i + 3] << 24)) >>> 0, out = {};
        let i = 4 + le(0);
        const n = le(i);
        i += 4;
        for (let k = 0; k < n && i + 4 <= v.length; k++) {
          const l = le(i), s = utf8.decode(v.subarray(i + 4, i + 4 + l)), eq = s.indexOf('='), key = s.slice(0, eq).toUpperCase();
          i += 4 + l;
          if (key === 'SERATO_MARKERS_V2') out.markers2 = markers2Content(unwrap(s.slice(eq + 1)));
          if (key === 'SERATO_BEATGRID') out.beatgrid = unwrap(s.slice(eq + 1));
        }
        return out;
      }
      pos += 4 + len;
    }
  }
  return {};
}

// colori che Serato salva (CC0000…) → quelli che mostra a schermo
const SAVED = [0xcc0000, 0xcc4400, 0xcc8800, 0xcccc00, 0x88cc00, 0x44cc00, 0x00cc00, 0x00cc44, 0x00cc88, 0x00cccc, 0x0088cc, 0x0044cc, 0x0000cc, 0x4400cc, 0x8800cc, 0xcc00cc, 0xcc0088, 0xcc0044];
const SHOWN = [0xc02626, 0xdb4e27, 0xf8821a, 0xfac313, 0x4eb648, 0x006838, 0x1fad26, 0x8dc63f, 0x2b3673, 0x1dbebd, 0x0f88ca, 0x16308b, 0x173ba2, 0x5c3f97, 0x6823b6, 0xce359e, 0xdc1d49, 0xc71136];

// voci di Markers2 → { cues: [{ i, ms, rgb, name }], loops: [{ i, ms, end, name }] }
export function parseMarkers2(b) {
  const cues = [], loops = [];
  if (!b || b[0] !== 1 || b[1] !== 1) return { cues, loops };
  for (let i = 2; i < b.length; ) {
    const name = latin1.decode(untilNul(b, i));
    if (!name || i + name.length + 5 > b.length) break;
    i += name.length + 1;
    const len = u32(b, i), d = b.subarray(i + 4, i + 4 + len);
    i += 4 + len;
    if (name === 'CUE' && d.length >= 13) cues.push({ i: d[1], ms: u32(d, 2), rgb: (d[7] << 16) | (d[8] << 8) | d[9], name: utf8.decode(untilNul(d, 12)) });
    if (name === 'LOOP' && d.length >= 21) loops.push({ i: d[1], ms: u32(d, 2), end: u32(d, 6), name: utf8.decode(untilNul(d, 20)) });
  }
  return { cues, loops };
}

// griglia: 01 00, quanti segni, poi [posizione float32 in s, battiti fino al prossimo] … e l'ultimo [posizione, BPM]
export function parseBeatgrid(b) {
  if (!b || b.length < 14 || b[0] !== 1 || b[1] !== 0) return [];
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), n = v.getUint32(2), out = [];
  if (!n || 6 + n * 8 > b.length) return [];
  for (let k = 0; k < n; k++) {
    const p = 6 + k * 8;
    out.push(k < n - 1 ? { t: v.getFloat32(p), beats: v.getUint32(p + 4) } : { t: v.getFloat32(p), bpm: v.getFloat32(p + 4) });
  }
  for (let k = 0; k < n - 1; k++) out[k].bpm = (out[k].beats * 60) / (out[k + 1].t - out[k].t);
  return out.every((x, k) => x.bpm > 0 && (k === 0 || x.t > out[k - 1].t)) ? out.map(({ t, bpm }) => ({ t: +t.toFixed(4), bpm, beat: 1 })) : [];
}

// Le posizioni di Serato negli MP3 cadono un po' più avanti di come le legge FFmpeg (che usa anche Dawnset): Mixxx le
// sposta indietro di 26 ms a 44,1 kHz e di 24 ms a 48 kHz; per le altre frequenze non si sa e restano come sono.
const mp3Shift = (sr) => (sr === 44100 ? -0.026 : sr === 48000 ? -0.024 : 0);

// dati dentro il file → { hotcues, hotcueTags, memory } e, se c'è la griglia, { bpm, offset, grid }
export function seratoTrack(blobs, ext) {
  const shift = ext.toLowerCase() === 'mp3' ? mp3Shift(blobs.sr) : 0, at = (s) => +Math.max(0, s + shift).toFixed(4);
  const { cues, loops } = parseMarkers2(blobs.markers2), hotcues = new Array(HOTCUES).fill(null), tags = [];
  for (const c of cues) {
    if (c.i >= HOTCUES || (c.ms === 0 && c.rgb === 0)) continue;   // nero a 0 ms: lo scriveva per errore Mixxx
    const k = SAVED.indexOf(c.rgb), rgb = k >= 0 ? SHOWN[k] : c.rgb;
    hotcues[c.i] = at(c.ms / 1000);
    tags[c.i] = { name: c.name || undefined, color: nearestColor(rgb >> 16, (rgb >> 8) & 255, rgb & 255) };
  }
  const memory = loops.filter((l) => l.end > l.ms).map((l) => ({ t: at(l.ms / 1000), out: at(l.end / 1000) })).sort((x, y) => x.t - y.t);
  const tempos = parseBeatgrid(blobs.beatgrid).map((x) => ({ ...x, t: at(x.t) }));
  return { hotcues, hotcueTags: cleanTags(tags), memory, ...(gridOf(tempos) || {}) };
}

const TAGGED = new Set(['mp3', 'm4a', 'mp4', 'aac', 'alac', 'flac']);

// Una o più cartelle _Serato_ → { tracks, playlists, skipped } come le altre importazioni (vedi import.js). io:
//   readFile(p) → Uint8Array|null · crates(dir) → [{ name, bytes }] · exists(p) · open(p) → { read, size, close }|null
//   drives: ['C:\\', …] · root(dir) → 'C:\\' · home(dir): true se _Serato_ non sta in cima a un disco (allora nei percorsi
//   non c'è il disco: si prova prima quello della cartella, poi gli altri)
export async function readSerato(dirs, io, progress = () => {}) {
  const tracks = [], playlists = [], index = new Map();
  const norm = (p) => p.replace(/^[\\/]+/, '').replace(/\\/g, '/').toLowerCase();
  const resolve = async (dir, p) => {
    const rel = p.replace(/^[\\/]+/, '').replace(/\//g, '\\');
    if (/^[a-z]:\\/i.test(rel)) return rel;
    const first = io.root(dir) + rel;
    if (!io.home(dir) || (await io.exists(first))) return first;
    for (const d of io.drives) { if (d + rel !== first && (await io.exists(d + rel))) return d + rel; }
    return first;
  };
  const add = async (dir, f) => {
    const k = `${dir}|${norm(f.pfil)}`;
    if (index.has(k)) return index.get(k);
    const year = parseInt(f.ttyr, 10), bpm = parseFloat(f.tbpm);
    tracks.push({
      path: await resolve(dir, f.pfil), title: f.tsng || '', artist: f.tart || '', album: f.talb, genre: f.tgen, comment: f.tcom,
      year: year > 1000 ? year : undefined, key: parseKey(f.tkey), duration: seratoLen(f.tlen), ...(bpm > 0 ? { bpm } : {}),
      addedAt: f.uadd ? f.uadd * 1000 : +f.tadd > 0 ? +f.tadd * 1000 : undefined, tagged: f.tsng ? 1 : undefined, cue: 0,
    });
    index.set(k, tracks.length - 1);
    return tracks.length - 1;
  };
  for (const dir of dirs) {
    const db = await io.readFile(`${dir}\\database V2`);
    for (const f of db ? parseSeratoDb(db) : []) await add(dir, f);
    for (const c of await io.crates(dir)) {
      const items = [];
      for (const p of parseCrate(c.bytes)) { const i = await add(dir, { pfil: p }); if (!items.includes(i)) items.push(i); }
      if (items.length) playlists.push({ name: crateName(c.name), items });
    }
  }
  // hot cue, loop e griglia dai file audio
  for (let n = 0; n < tracks.length; n++) {
    const t = tracks[n], ext = (/\.([^.\\/]+)$/.exec(t.path)?.[1] || '').toLowerCase();
    if (n % 50 === 0) progress(n, tracks.length);
    if (!TAGGED.has(ext)) continue;
    const f = await io.open(t.path);
    if (!f) continue;
    try {
      const s = seratoTrack(await seratoBlobs(f.read, f.size, ext), ext);
      Object.assign(t, { hotcues: s.hotcues, hotcueTags: s.hotcueTags, memory: s.memory });
      if (s.bpm) Object.assign(t, { bpm: s.bpm, offset: s.offset, grid: s.grid });
    } catch { /* file rovinato: il brano arriva senza cue */ } finally { await f.close(); }
  }
  progress(tracks.length, tracks.length);
  return { tracks, playlists, skipped: 0 };
}
