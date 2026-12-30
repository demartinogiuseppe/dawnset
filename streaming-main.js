'use strict';
// Richieste ad Audius e Jamendo per il processo principale: ricerca e download dei brani di Audius e Jamendo
// (in cache, come quelli di YouTube) e lettura delle playlist dai link. fetch = net.fetch di Electron (nei test uno
// finto), parse = { audiusTrack, jamendoTrack } da renderer/js/streaming.js. La chiave di Jamendo è
// dell'utente: arriva con ogni ricerca e non si salva qui.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const API = 'https://api.audius.co/v1';
const APP = 'Dawnset';   // Audius chiede il nome dell'app in ogni richiesta
const JAMENDO = 'https://api.jamendo.com/v3.0';
const JAMENDO_FILES = /^https:\/\/[\w.-]+\.jamendo\.com\//i;   // si scarica solo dai server di Jamendo
const JAMENDO_ERR = { 4: 'manca la chiave di Jamendo: inseriscila nelle Impostazioni (Servizi online)', 5: 'la chiave di Jamendo non è valida: controllala nelle Impostazioni (Servizi online)',
  6: 'Jamendo: troppe richieste, riprova tra un po\'', 11: 'Jamendo ha sospeso questa chiave: creane una nuova e inseriscila nelle Impostazioni (Servizi online)' };

// errori di rete di Chromium o di Node → una frase in italiano
const OFFLINE = /net::ERR_|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network/i;
const netError = (e) => (OFFLINE.test(String((e && e.message) || e)) ? new Error('nessuna connessione a internet, o il servizio non risponde') : e);

function createStreaming({ fetch: rawFetch, dir, jamendoDir = `${dir}-jamendo`, parse }) {
  const fetch = (url, o) => rawFetch(url, o).catch((e) => { throw netError(e); });
  const audius = (p, q = {}) => `${API}${p}?${new URLSearchParams({ ...q, app_name: APP })}`;
  async function getJson(url, who) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${who} ha risposto ${res.status}`);
    return res.json();
  }

  async function search(q) {
    const j = await getJson(audius('/tracks/search', { query: String(q || '').trim(), limit: '30' }), 'Audius');
    return (j.data || []).map(parse.audiusTrack).filter(Boolean);
  }

  // i brani più ascoltati del mese di un genere (i due brani gratuiti dell'accoglienza)
  async function trending(genre) {
    const j = await getJson(audius('/tracks/trending', { genre: String(genre || ''), time: 'month' }), 'Audius');
    return (j.data || []).map(parse.audiusTrack).filter(Boolean);
  }

  // scarica url nel file <folder>/<id>.mp3 (prima in .part, così un file a metà non resta) e scrive accanto i dati
  // per la libreria; la seconda volta li legge dalla cache senza rete. who = nome del servizio nei messaggi
  async function save(folder, id, url, who, onPct, makeMeta, check = () => {}) {
    const file = path.join(folder, `${id}.mp3`), metaFile = path.join(folder, `${id}.json`);
    try {
      const meta = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
      await fsp.access(meta.path);
      return meta;
    } catch { /* non in cache */ }
    await fsp.mkdir(folder, { recursive: true });
    const res = await fetch(url);
    check(res);
    if (!res.ok) throw new Error(`${who} ha risposto ${res.status}`);
    const total = +res.headers.get('content-length') || 0, part = `${file}.part`, out = await fsp.open(part, 'w');
    let got = 0, last = -1;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await out.write(value);
        got += value.length;
        const pct = total ? Math.floor((got * 100) / total) : 0;
        if (pct !== last) { last = pct; onPct(pct); }
      }
    } catch (e) {
      await out.close();
      await fsp.rm(part, { force: true });
      throw netError(e);
    }
    await out.close();
    if (!got) { await fsp.rm(part, { force: true }); throw new Error(`${who} non ha mandato l'audio`); }
    await fsp.rename(part, file);
    if (last !== 100) onPct(100);
    const meta = makeMeta(file);
    await fsp.writeFile(metaFile, JSON.stringify(meta));
    return meta;
  }

  // track = un risultato di search(); torna i dati per la libreria con il percorso del file in cache
  function download(track, onPct = () => {}) {
    if (track.gated) return Promise.reject(new Error('l\'artista vende o riserva il download: compralo dalla sua pagina su Audius'));
    const id = String(track.id).replace(/[^\w-]/g, '');
    return save(dir, id, audius(`/tracks/${id}/stream`), 'Audius', onPct,
      (file) => ({ audiusId: id, path: file, title: track.title, artist: track.artist, duration: track.duration, bpm: track.bpm, key: track.key, genre: track.genre, permalink: track.permalink, license: track.license ?? '' }),
      (res) => { if (res.status === 401 || res.status === 403) throw new Error('il brano è riservato ai fan dell\'artista'); });
  }

  // ricerca su Jamendo con la chiave (client ID) dell'utente; solo i brani che l'artista lascia scaricare
  async function jamendoSearch(q, key) {
    key = String(key || '').trim();
    if (!key) throw new Error(JAMENDO_ERR[4]);
    const url = `${JAMENDO}/tracks/?${new URLSearchParams({ client_id: key, format: 'json', limit: '30', search: String(q || '').trim(), include: 'musicinfo', audiodlformat: 'mp32', type: 'single albumtrack' })}`;
    const j = await getJson(url, 'Jamendo');
    const h = j.headers || {};
    if (h.status !== 'success') throw new Error(JAMENDO_ERR[h.code] || `Jamendo: ${h.error_message || 'errore sconosciuto'}`);
    return (j.results || []).map(parse.jamendoTrack).filter(Boolean);
  }

  // track = un risultato di jamendoSearch()
  function jamendoDownload(track, onPct = () => {}) {
    if (!JAMENDO_FILES.test(track.download || '')) return Promise.reject(new Error('indirizzo che non è di Jamendo'));
    const id = String(track.id).replace(/[^\w-]/g, '');
    return save(jamendoDir, id, track.download, 'Jamendo', onPct,
      (file) => ({ jamendoId: id, path: file, title: track.title, artist: track.artist, duration: track.duration, genre: track.genre, permalink: track.permalink, license: track.license }));
  }

  // link di una playlist → { name, items }: Audius (audius.co/…/playlist/…). Deezer no: le sue condizioni riservano
  // l'API alle app approvate, quindi niente richieste e si rimanda al CSV, come per Spotify
  async function playlist(url) {
    url = String(url || '').trim();
    if (/^https?:\/\/([a-z0-9-]+\.)*(deezer\.com|deezer\.page\.link)\//i.test(url))
      throw new Error('Deezer non permette alle app di leggere le playlist dal link: esportala in CSV con TuneMyMusic o Soundiiz e scegli il file');
    if (/^https?:\/\/(www\.)?audius\.co\/[^/]+\/(playlist|album)\//i.test(url)) {
      const p = ((await getJson(audius('/resolve', { url: url.split('?')[0] }), 'Audius')).data || [])[0];
      if (!p || !p.id) throw new Error('Audius non trova la playlist');
      const j = await getJson(audius(`/playlists/${p.id}/tracks`), 'Audius');
      const items = (j.data || []).map(parse.audiusTrack).filter(Boolean).map((t) => ({ title: t.title, artist: t.artist, duration: t.duration, audius: t }));
      return { name: p.playlist_name || 'Playlist di Audius', items };
    }
    throw new Error('Link non riconosciuto: incolla il link di una playlist di Audius o YouTube');
  }

  return { search, trending, download, playlist, jamendoSearch, jamendoDownload };
}

module.exports = { createStreaming };
