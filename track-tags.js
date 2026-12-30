'use strict';
// Dati scritti dentro i file (titolo, artista, album, genere, anno), letti dal testo che ffmpeg produce con -f ffmetadata.
// In MP3, FLAC, M4A e WAV stanno all'inizio, in OGG e OPUS nella sezione [STREAM]: il primo che si trova vale.

const FIELDS = { title: ['title'], artist: ['artist', 'album_artist', 'albumartist'], album: ['album'], genre: ['genre'], date: ['date', 'year', 'originaldate', 'tyer'] };

function parseTags(text) {
  // "\" protegge = ; # \ e l'a capo: le righe si uniscono e si tolgono le barre
  const raw = {};
  for (const line of String(text).replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    if (/^\s*[;#[]/.test(line)) continue;
    const m = /^((?:\\.|[^=\\])+)=(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].replace(/\\(.)/g, '$1').trim().toLowerCase(), v = m[2].replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (v && !(k in raw)) raw[k] = v;
  }
  const out = {};
  for (const [f, keys] of Object.entries(FIELDS)) { const k = keys.find((x) => raw[x]); if (k) out[f] = raw[k]; }
  const y = /\b(1[89]|20)\d\d\b/.exec(out.date || '');
  delete out.date;
  if (y) out.year = +y[0];
  // un titolo messo dal masterizzatore ("Track 01") non dice niente: meglio il nome del file
  if (/^(track|traccia|audiotrack|titolo|untitled|senza titolo)\s*[\d.]*$/i.test(out.title || '')) delete out.title;
  return out;
}

module.exports = { parseTags };
