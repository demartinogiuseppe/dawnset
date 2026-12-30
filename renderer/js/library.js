// Libreria dei brani (locali e scaricati da YouTube) con playlist e cronologia, salvata in library.json nella cartella dati dell'app.
import { $, Emitter, errMsg, escapeHtml, fmtDuration, parseName, toast } from './util.js';
import { analyzeTrack } from './analyzer.js';
import { camelot, camelotRank, keyName, keyCompat } from './analysis-core.js';
import { openSetlist } from './setlist-ui.js';
import { suggest, reorder } from './suggest.js';
import { playStats, smartTracks } from './smart.js';
import { openSmart } from './smart-ui.js';
import { openTrack, stars } from './track-ui.js';
import { fillTrack, readFiles } from './import.js';
import { openImport } from './import-ui.js';
import { openStreamImport } from './playlist-import-ui.js';
import { parseCsv, gigUse } from './streaming.js';
import { HEADPHONE_ICON } from './mixer-ui.js';
import { applyAutoCues } from './hotcues.js';
import { sectionsOf } from './sections.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

const ROW_H = 25;      // altezza fissa delle righe: serve allo scorrimento virtuale
const OVERSCAN = 12;   // righe in più disegnate sopra e sotto la parte visibile
// creato una volta: localeCompare con le opzioni è lento su 10.000 righe
const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });
const HISTORY_MAX = 1000;
const WIDE = [860, 1040];   // larghezza dell'elenco da cui c'è posto per Genere, e poi per Anno e Fonte (sotto: fermando il mouse sul titolo)
const SUGGESTED = 100;      // brani suggeriti mostrati
const MAX_REORDER = 2000;   // Riordina in una playlist nuova: oltre, il calcolo (ogni brano contro tutti) diventa lento
const EMPTY = `${i18n.t('La libreria è vuota.')}<br>${i18n.t('Aggiungi file o una cartella, trascina qui i brani da Esplora risorse, oppure cerca su Audius o Jamendo.')}<br><button class="tbtn" data-a="import">${i18n.t('Importa da rekordbox, Traktor, Serato o M3U…')}</button>`;
// in fondo agli avvisi di Riordina: quanti brani non analizzati sono finiti in fondo (raw = 0: niente)
const rawAtEnd = (raw) => (raw ? `: ${raw === 1 ? i18n.t('1 brano non analizzato è in fondo') : i18n.t('{n} brani non analizzati sono in fondo', { n: raw })}` : '');
const isList = (p) => /\.(xml|nml|m3u8?)$/i.test(p);
const isCsv = (p) => /\.csv$/i.test(p);   // playlist esportata da un servizio di streaming
const isSerato = (p) => /\.crate$/i.test(p) || /(^|[\\/])_Serato_[\\/]?$/i.test(p);   // una crate o la cartella _Serato_

export class Library extends Emitter {
  constructor(root, ctx) {
    super();
    this.ctx = ctx;
    this.tracks = [];
    this.byId = new Map();
    this.byPath = new Map();
    this.sort = { key: 'addedAt', dir: -1 };
    this.loaded = { A: null, B: null };
    this.playing = [];    // brani che suonano: [deck, id del brano] (li imposta app.js con setPlaying)
    this.selected = null;
    this.busy = false;
    this.refKey = null;   // tonalità del deck in onda: evidenzia i brani compatibili
    this.ref = null;      // brano in onda { track, bpm, key }: da lui dipendono i suggeriti (lo imposta app.js con setRef)
    this.match = new Map();   // brani suggeriti: id → { score, why, mixed }
    this.playlists = [];  // { id, name, trackIds }; le intelligenti hanno anche smart (regole, vedi smart.js) e trackIds vuoto
    this.history = [];    // { id, at, end }: brani mandati in onda, dal più vecchio (end: quando il deck si è fermato)
    this.tags = [];       // TAG LIST: brani messi da parte per la serata (id, in ordine di aggiunta)
    this.source = 'all';  // 'all' | 'history' | 'tags' | 'suggest' | id di una playlist
    this.missing = new Set();   // id dei brani il cui file non c'è più
    this.nextId = null;   // brano scelto come prossimo dell'automix (tasto ▶AM acceso; lo imposta app.js con setNext)
    this.engine = null;   // motore audio, per il preascolto in cuffia (lo passa app.js con setEngine)
    this.previewId = null;   // brano in preascolto
    this.previewDur = 0;
    this.pvReq = 0;          // richieste di preascolto: vale solo l'ultima (due clic veloci)
    this.autoCuesOn = true;  // cue automatici anche con il tasto Analizza (impostazione)
    root.innerHTML = `
      <div class="lib-toolbar">
        <input class="lib-search" type="search" placeholder="${i18n.t('Cerca titolo, artista, genere, BPM o tonalità (es. 8A)…')}">
        <button class="tbtn" data-a="files">${i18n.t('+ File')}</button>
        <button class="tbtn" data-a="folder">${i18n.t('+ Cartella')}</button>
        <button class="tbtn hidden" data-a="relocate" title="${i18n.t('Brani spostati o su un disco scollegato: scegli la cartella dove sono adesso')}"></button>
        <button class="tbtn" data-a="analyze" title="${i18n.t('Calcola BPM, tonalità e durata dei brani non ancora analizzati')}">${i18n.t('Analizza')}</button>
        <button class="tbtn hidden" data-a="setlist" title="${i18n.t('La scaletta di una serata, da copiare o salvare con gli orari')}">${i18n.t('Scaletta…')}</button>
        <button class="tbtn hidden" data-a="reorder" title="${i18n.t("Il primo brano (o quello che suona) resta dov'è, poi ogni volta il più adatto a quello prima: tempo, tonalità, brani già mixati uno dopo l'altro, genere e voto. I brani non analizzati vanno in fondo")}">${i18n.t('⇅ Riordina')}</button>
        <button class="tbtn hidden" data-a="unreorder" title="${i18n.t("Rimette l'ordine di prima del riordino")}">${i18n.t('↶ Annulla riordino')}</button>
        <span class="lib-status"></span>
      </div>
      <div class="pv-bar hidden" title="${i18n.t('Preascolto in cuffia: clic sulla barra per saltare lì')}">
        <span class="pv-ico">${HEADPHONE_ICON}</span><span class="pv-name"></span>
        <div class="pv-track"><i></i></div><span class="pv-time"></span>
        <button type="button" class="tbtn" data-pv-stop="1" title="${i18n.t('Ferma il preascolto')}">■</button>
      </div>
      <div class="lib-body">
      <nav class="lib-side"></nav>
      <div class="lib-wrap" tabindex="0">
        <table class="lib">
          <colgroup><col><col style="width:22%"><col class="w1" style="width:110px"><col class="w2" style="width:48px"><col style="width:64px"><col style="width:74px"><col style="width:58px"><col style="width:68px"><col class="w2" style="width:66px"><col style="width:222px"></colgroup>
          <thead><tr>
            <th data-sort="title">${i18n.t('Titolo')}</th><th data-sort="artist">${i18n.t('Artista')}</th><th data-sort="genre" class="w1">${i18n.t('Genere')}</th><th data-sort="year" class="w2 num">${i18n.t('Anno')}</th><th data-sort="bpm" class="num">BPM</th><th data-sort="key" title="${i18n.t('Tonalità sulla ruota Camelot. In verde i brani compatibili con il deck in onda')}">${i18n.t('Tonalità')}</th>
            <th data-sort="duration" class="num">${i18n.t('Durata')}</th><th data-sort="rating">${i18n.t('Voto')}</th><th data-sort="source" class="w2">${i18n.t('Fonte')}</th><th>${i18n.t('Carica')}</th>
          </tr></thead>
          <tbody></tbody>
        </table>
        <div class="lib-empty">${EMPTY}</div>
      </div>
      </div>`;
    this.root = root;
    this.tbody = $('tbody', root);
    this.search = $('.lib-search', root);
    this.status = $('.lib-status', root);
    this.empty = $('.lib-empty', root);
    this.wrap = $('.lib-wrap', root);
    this.side = $('.lib-side', root);
    this.bindSide();
    this.view = [];
    this.range = null;
    // si disegnano solo le righe visibili: la libreria resta fluida anche con decine di migliaia di brani
    this.wrap.addEventListener('scroll', () => {
      if (this.scrollRaf) return;
      this.scrollRaf = root.ownerDocument.defaultView.requestAnimationFrame(() => { this.scrollRaf = 0; this.renderRows(); });
    });
    new ResizeObserver(() => {
      const wide = WIDE.filter((w) => this.wrap.clientWidth >= w).length;
      if (wide !== this.wide) { this.wide = wide; this.wrap.classList.toggle('no-w1', wide < 1); this.wrap.classList.toggle('no-w2', wide < 2); this.range = null; }
      this.renderRows();
    }).observe(this.wrap);
    this.bindReorder();

    this.search.addEventListener('input', () => this.render());
    $('thead', root).addEventListener('click', (e) => {
      const th = e.target.closest('[data-sort]');
      if (!th) return;
      const key = th.dataset.sort;
      // in una playlist il terzo click sulla stessa colonna rimette l'ordine della playlist
      const back = this.source !== 'all' && this.sort.key === key && this.sort.dir === -1;
      this.sort = back ? { key: null, dir: 1 } : { key, dir: this.sort.key === key ? -this.sort.dir : 1 };
      this.render();
    });
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a]');
      if (b?.dataset.a === 'files') this.addPaths(await window.api.openFiles());
      if (b?.dataset.a === 'folder') {
        this.setStatus(i18n.t('Scansione cartella…'));
        const paths = await window.api.openFolder();
        this.setStatus('');
        const before = this.tracks.length;
        this.addPaths(paths);
        if (paths.length) toast(i18n.t('{n} brani aggiunti', { n: this.tracks.length - before }));
      }
      if (b?.dataset.a === 'analyze') this.analyzeAll();
      if (b?.dataset.a === 'relocate') this.relocate();
      if (b?.dataset.a === 'setlist') openSetlist(this);
      if (b?.dataset.a === 'reorder') this.reorderList();
      if (b?.dataset.a === 'unreorder') this.undoReorder();
      if (b?.dataset.a === 'import') this.chooseImport();
      const load = e.target.closest('[data-load]');
      const row = e.target.closest('tr[data-id]');
      if (e.target.closest('[data-pv-stop]')) { this.stopPreview(); return; }
      const pvTrack = e.target.closest('.pv-track');
      if (pvTrack && this.previewId && this.previewDur) {
        const rc = pvTrack.getBoundingClientRect();
        this.engine.previewSeek(Math.max(0, Math.min(1, (e.clientX - rc.left) / rc.width)) * this.previewDur);
        return;
      }
      if (e.target.closest('[data-pv]') && row) { this.preview(row.dataset.id); return; }
      // ✕ della riga: il primo clic chiede conferma ("Elimina?"), il secondo elimina; un clic altrove annulla
      const del = e.target.closest('[data-del]');
      if (del && row) {
        const id = row.dataset.id;
        const confirmed = this.armedDel === id;
        this.armedDel = confirmed ? null : id;
        if (confirmed) this.remove(id);
        this.range = null;
        this.renderRows();
        return;
      }
      if (this.armedDel) { this.armedDel = null; this.range = null; this.renderRows(); }
      if (load && row) { this.emit('load', this.get(row.dataset.id), load.dataset.load); return; }
      if (e.target.closest('[data-next]') && row) { this.emit('next', this.get(row.dataset.id)); return; }
      if (e.target.closest('[data-tag]') && row) { this.toggleTag(row.dataset.id); return; }
      const star = e.target.closest('[data-rate]');
      if (star && row) { const t = this.get(row.dataset.id), n = +star.dataset.rate; this.edit(t, { rating: t.rating === n ? undefined : n }); return; }
      if (row) { this.selected = row.dataset.id; this.render(); }
    });
    this.tbody.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (row) { e.preventDefault(); openTrack(this, this.get(row.dataset.id)); }
    });
    this.tbody.addEventListener('dblclick', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (row && !e.target.closest('[data-rate], button')) this.emit('load', this.get(row.dataset.id), null);   // i tasti della riga hanno il loro clic
    });
    this.tbody.addEventListener('dragend', () => { this.dragRow = null; this.range = null; this.renderRows(); });
    this.tbody.addEventListener('dragstart', (e) => {
      const row = e.target.closest('tr[data-id]');
      if (!row) return;
      e.dataTransfer.setData('application/x-track-id', row.dataset.id);
      this.dragRow = row;
      e.dataTransfer.effectAllowed = 'copyMove';   // copia su un deck o su una playlist, sposta dentro la playlist
    });
    $('.lib-wrap', root).addEventListener('keydown', (e) => {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.selected) {   // Alt + frecce: sposta il brano nella playlist
        e.preventDefault();
        const i = this.view.findIndex((t) => t.id === this.selected), to = this.view[i + (e.key === 'ArrowUp' ? -1 : 1)];
        if (this.order() && to) { this.moveInOrder(this.selected, to.id, e.key === 'ArrowDown'); this.moveSelection(0); }
        return;
      }
      if (e.key !== 'Delete' || !this.selected) return;
      e.preventDefault();
      const pl = this.playlist(this.source);
      if (pl?.smart) toast(i18n.t('"{name}" è una playlist intelligente: per togliere un brano cambia le regole (✎)', { name: pl.name }), 'error');
      else if (pl) this.removeFromPlaylist(pl, this.selected);
      else if (this.source === 'tags') this.toggleTag(this.selected);
      else if (this.source === 'all') this.remove(this.selected);
    });
    root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    root.addEventListener('drop', (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean), lists = paths.filter(isList);
      if (paths.some(isSerato)) { this.importSerato(paths.find(isSerato)); return; }
      if (paths.some(isCsv)) { this.importStream(paths.find(isCsv)); return; }
      if (lists.length) this.importFiles(lists);
      if (paths.length > lists.length) this.addPaths(paths.filter((p) => !isList(p)));
    });
  }

  async init() {
    const data = await window.api.loadLibrary();
    if (data.recovered) toast(i18n.t('La libreria non si leggeva: ho ripreso l\'ultima copia di sicurezza'), 'error');
    if (data.unreadable) toast(i18n.t('La libreria non si leggeva e non ci sono copie: il file è stato messo da parte nella cartella dei dati'), 'error');
    this.byId.clear(); this.byPath.clear();
    this.tracks = Array.isArray(data.tracks) ? data.tracks : [];
    this.playlists = Array.isArray(data.playlists) ? data.playlists : [];
    this.history = Array.isArray(data.history) ? data.history : [];
    this.tags = Array.isArray(data.tags) ? data.tags : [];
    for (const t of this.tracks) this.index(t);
    this.render();
    this.checkMissing().then(() => this.readTags());
  }

  // ---------- dati scritti nei file ----------
  // Titolo, artista, album, genere e anno dei brani locali, in sottofondo, una volta per brano (tagged). Quello che nel
  // file manca resta com'era, ricavato dal nome.
  async readTags() {
    if (this.readingTags) return;
    this.readingTags = true;
    const tried = new Set();
    try {
      for (;;) {
        const todo = this.tracks.filter((t) => t.source === 'local' && !t.tagged && !tried.has(t) && !this.missing.has(t.id)).slice(0, 40);
        if (!todo.length) break;
        const got = await window.api.readTags(todo.map((t) => t.path));
        for (const t of todo) {
          tried.add(t);
          if (got[t.path] && !t.tagged) Object.assign(t, got[t.path], { tagged: 1 });
        }
        this.render();
        this.persist();
        this.emit('tags');
      }
    } finally { this.readingTags = false; }
  }

  // ---------- file spostati ----------
  async checkMissing() {
    const gone = new Set(await window.api.missingFiles(this.tracks.map((t) => t.path)));
    this.missing = new Set(this.tracks.filter((t) => gone.has(t.path)).map((t) => t.id));
    const b = $('[data-a="relocate"]', this.root), n = this.missing.size;
    b.classList.toggle('hidden', !n);
    b.textContent = i18n.t('Ritrova file ({n})', { n });
    this.range = null;
    this.renderRows();
  }

  // cerca i brani spariti nella cartella scelta; BPM, cue, playlist e cronologia restano loro
  async relocate() {
    await this.checkMissing();   // il disco potrebbe essere stato ricollegato
    const lost = this.tracks.filter((t) => this.missing.has(t.id));
    if (!lost.length) { toast(i18n.t('I file ci sono di nuovo tutti')); return; }
    this.setStatus(i18n.t('Cerco i file…'));
    const found = await window.api.relocateFiles(lost.map((t) => t.path)).catch((e) => { toast(errMsg(e), 'error'); return null; });
    this.setStatus('');
    if (!found) return;
    let n = 0;
    for (const t of lost) {
      const p = found[t.path];
      if (!p || this.byPath.has(p)) continue;   // non trovato, o già in libreria come altro brano
      this.byPath.delete(t.path);
      t.path = p;
      this.byPath.set(p, t);
      n++;
    }
    if (n) this.persist();
    await this.checkMissing();
    this.render();
    this.readTags();
    toast(lost.length === 1 ? i18n.t('{n} di 1 brano ritrovato', { n }) : i18n.t('{n} di {tot} brani ritrovati', { n, tot: lost.length }), n ? 'info' : 'error');
  }

  index(t) { this.byId.set(t.id, t); this.byPath.set(t.path, t); }
  get(id) { return this.byId.get(id); }

  newTrack(p) {
    const t = { id: crypto.randomUUID(), path: p, ...parseName(p), bpm: null, offset: 0, duration: 0, cue: 0, hotcues: [null, null, null, null], source: 'local', addedAt: Date.now() };
    this.tracks.push(t);
    this.index(t);
    return t;
  }

  // ---------- importazione da rekordbox, Traktor, Serato e M3U ----------
  // ⇩: da quale programma
  chooseImport() {
    const box = document.createElement('dialog');
    box.className = 'setlist import';
    box.innerHTML = `<h2>${i18n.t('Importa da…')}</h2>
      <div class="up-actions">
        <button type="button" class="tbtn" data-s="rekordbox" title="${i18n.t('Il file XML esportato da rekordbox (File → Esporta raccolta in formato xml) o playlist M3U / M3U8')}">${i18n.t('rekordbox o M3U…')}</button>
        <button type="button" class="tbtn" data-s="traktor" title="${i18n.t('La collection.nml di Traktor: la cerco in Documenti\\Native Instruments')}">Traktor…</button>
        <button type="button" class="tbtn" data-s="serato" title="${i18n.t('La cartella _Serato_: la cerco in Musica e in cima ai dischi')}">Serato…</button>
        <button type="button" class="tbtn" data-s="stream" title="${i18n.t('Spotify, Apple Music, TIDAL, Deezer, SoundCloud…: dal file CSV esportato o dal link; i brani li cerco nei tuoi file e nei servizi online')}">${i18n.t('Playlist di streaming…')}</button></div>
      <p class="hint">${i18n.t('Traktor e Serato li cerco da solo; se non li trovo ti chiedo dove sono. Arrivano anche hot cue, loop, griglia e playlist (le crate di Serato). Dalle playlist di streaming arrivano titoli e ordine: i brani li cerco io.')}</p>
      <div class="up-actions"><button type="button" class="tbtn" data-s="cancel">${i18n.t('Annulla')}</button></div>`;
    this.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
    box.addEventListener('click', (e) => {
      const k = e.target.closest('[data-s]')?.dataset.s;
      if (!k) return;
      box.close();
      if (k === 'rekordbox') this.importFiles(null);
      if (k === 'traktor') this.importFiles(null, 'traktor');
      if (k === 'serato') this.importSerato(null);
      if (k === 'stream') this.importStream(null);
    });
    box.addEventListener('close', () => box.remove());
    box.showModal();
  }

  async importFiles(paths, kind) {
    try {
      const files = await window.api.readLists(paths, kind);
      if (files.length) openImport(this, readFiles(files));
    } catch (e) { toast(i18n.t('Importazione non riuscita: {err}', { err: errMsg(e) }), 'error'); }
  }

  // Serato: p = una crate o la cartella _Serato_ trascinata, null = la si cerca. Hot cue e griglia si leggono dai file audio
  async importSerato(p) {
    this.busy = true;
    this.setStatus(i18n.t('Lettura della libreria di Serato…'));
    try {
      const data = await window.api.readSerato(p);
      if (data) openImport(this, data);
    } catch (e) { toast(i18n.t('Importazione da Serato non riuscita: {err}', { err: errMsg(e) }), 'error'); } finally { this.busy = false; this.render(); }
  }

  // playlist di un servizio di streaming: p = file CSV trascinato, null = si chiede il link o il file nella finestra
  async importStream(p) {
    let data = null;
    if (p) {
      try {
        const [f] = await window.api.readLists([p], 'csv');
        data = parseCsv(f.text, `${f.name}.csv`);
      } catch (e) { toast(i18n.t('File non letto: {err}', { err: errMsg(e) }), 'error'); return; }
    }
    return openStreamImport(this, data);
  }

  // playlist di streaming: crea (o completa) quella con lo stesso nome, con i brani nell'ordine dato
  applyStreamImport(name, ids) {
    let p = this.playlists.find((x) => x.name === name && !x.smart);
    if (!p) this.playlists.push((p = { id: crypto.randomUUID(), name, trackIds: [] }));
    p.trackIds = [...new Set([...p.trackIds, ...ids])];
    this.persist();
    this.setSource(p.id);
    return p;
  }

  // wanted = brani scelti (indici in data.tracks), lists = playlist scelte. Una playlist con lo stesso nome si completa
  async applyImport(data, wanted, lists) {
    const known = new Map(this.tracks.map((t) => [t.path.toLowerCase(), t])), loaded = new Set(Object.values(this.loaded)), ids = new Map();
    let added = 0, filled = 0, busy = 0;
    for (const i of wanted) {
      const r = data.tracks[i], k = r.path.toLowerCase();
      let t = known.get(k);
      const fresh = !t;
      if (fresh) { known.set(k, (t = this.newTrack(r.path))); added++; }
      ids.set(i, t.id);
      if (loaded.has(t.id)) busy += fillTrack(structuredClone(t), r, false);   // il deck ha la sua copia di cue e griglia, e la riscriverebbe
      else if (fillTrack(t, r, fresh) && !fresh) filled++;
    }
    let first = null;
    for (const l of lists) {
      let p = this.playlists.find((x) => x.name === l.name && !x.smart);
      if (!p) this.playlists.push((p = { id: crypto.randomUUID(), name: l.name, trackIds: [] }));
      p.trackIds = [...new Set([...p.trackIds, ...l.items.map((i) => ids.get(i)).filter(Boolean)])];
      first ||= p;
    }
    this.persist();
    await this.checkMissing();
    this.setSource(first ? first.id : 'all');
    const gone = [...ids.values()].filter((id) => this.missing.has(id)).length;
    toast([added === 1 ? i18n.t('1 brano nuovo') : i18n.t('{n} brani nuovi', { n: added }), filled && i18n.t('{n} completati', { n: filled }), lists.length && (lists.length === 1 ? i18n.t('1 playlist') : i18n.t('{n} playlist', { n: lists.length })),
      busy && i18n.t('{n} sui deck non aggiornati (toglili e ripeti)', { n: busy }), gone && i18n.t('{n} senza file: usa Ritrova file', { n: gone })].filter(Boolean).join(', '));
    this.readTags();
  }

  addPaths(paths) {
    const out = [];
    for (const p of paths) {
      const t = this.byPath.get(p) || this.newTrack(p);
      out.push(t);
    }
    if (out.length) { this.render(); this.persist(); this.readTags(); }
    return out;
  }

  // brano scaricato da YouTube, Audius o Jamendo. BPM e tonalità li calcola Dawnset: un BPM già scritto salterebbe l'analisi
  // e la griglia partirebbe da zero
  addStream(meta, source, thumb) {
    let t = this.byPath.get(meta.path);
    if (!t) {
      t = {
        id: crypto.randomUUID(), path: meta.path, title: meta.title, artist: meta.artist, bpm: null, offset: 0,
        duration: meta.duration || 0, cue: 0, hotcues: [null, null, null, null], source,
        ...(source === 'youtube' ? { ytId: meta.ytId, thumb }
          : source === 'jamendo' ? { jamendoId: meta.jamendoId, permalink: meta.permalink, license: meta.license, ...(meta.genre ? { genre: meta.genre } : {}) }
            : { audiusId: meta.audiusId, permalink: meta.permalink, ...(meta.genre ? { genre: meta.genre } : {}), ...(typeof meta.license === 'string' ? { license: meta.license } : {}) }),
        addedAt: Date.now(),
      };
      this.tracks.push(t);
      this.index(t);
      this.render();
      this.persist();
    }
    return t;
  }

  remove(id) {
    const t = this.byId.get(id);
    if (!t) return;
    if (Object.values(this.loaded).includes(id)) { toast(i18n.t('Il brano è caricato su un deck'), 'error'); return; }
    if (this.previewId === id) this.stopPreview();
    this.tracks = this.tracks.filter((x) => x !== t);
    for (const p of this.playlists) p.trackIds = p.trackIds.filter((x) => x !== id);
    this.history = this.history.filter((h) => h.id !== id);
    this.tags = this.tags.filter((x) => x !== id);
    this.byId.delete(id);
    this.byPath.delete(t.path);
    this.selected = null;
    this.render();
    this.persist();
  }

  persist() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 400);
  }

  // salva subito (anche prima di ricaricare la finestra per il cambio di lingua)
  flush() {
    clearTimeout(this.saveTimer);
    return window.api.saveLibrary({ version: 2, tracks: this.tracks, playlists: this.playlists, history: this.history, tags: this.tags }).catch((e) => toast(i18n.t('Libreria non salvata: {err}', { err: errMsg(e) }), 'error'));
  }

  setRefKey(k) {
    const same = (a, b) => (a && b ? a.tonic === b.tonic && a.mode === b.mode : a === b);
    if (same(k, this.refKey)) return;
    this.refKey = k;
    this.render();
  }

  // il deck di riferimento (quello in onda, altrimenti uno carico); si richiama di continuo: si ridisegna solo se cambia
  setRef(d) {
    const t = d && !d.track.mix ? d.track : null, old = this.ref, bpm = t && (d.effBpm || t.bpm), key = t && d.effKey;
    if (t === (old && old.track) && (!t || (Math.abs((bpm || 0) - (old.bpm || 0)) < 0.5 && camelot(key) === camelot(old.key)))) return;
    this.ref = t && { track: t, bpm, key };
    if (this.source === 'suggest') this.render();
  }

  // dati scritti dall'utente nella scheda del brano, o il voto dalle stelle
  edit(t, fields) {
    Object.assign(t, fields);
    if (t.source === 'local') t.tagged = 1;   // da qui in poi valgono questi, non quelli del file
    this.render();
    this.persist();
    this.emit('tags');
  }

  genres() { return [...new Set(this.tracks.map((t) => t.genre).filter(Boolean))].sort(collator.compare); }

  setLoaded(deckId, track) { this.loaded[deckId] = track ? track.id : null; this.render(); }
  setStatus(s) { this.status.textContent = s; }

  render() {
    const q = this.search.value.trim().toLowerCase();
    let list = this.sourceTracks();
    if (q) list = list.filter((t) => `${t.title} ${t.artist} ${t.album || ''} ${t.genre || ''} ${t.year || ''} ${t.comment || ''} ${t.bpm ? t.bpm.toFixed(1) : ''} ${camelot(t.key)} ${keyName(t.key)}`.toLowerCase().includes(q));
    const { key, dir } = this.sort;
    if (key) list = [...list].sort((a, b) => {
      const val = (t) => (key === 'key' ? camelotRank(t.key) : key === 'rating' && this.source === 'suggest' ? this.match.get(t.id)?.score : t[key]);
      const x = val(a) ?? '', y = val(b) ?? '';
      return (typeof x === 'number' && typeof y === 'number' ? x - y : collator.compare(String(x), String(y))) * dir;
    });
    this.view = list;
    this.range = null;
    this.renderRows();
    const hint = this.emptyHint();
    this.empty.style.display = hint ? '' : 'none';
    if (hint) this.empty.innerHTML = hint;
    $('[data-sort="rating"]', this.root).textContent = this.source === 'suggest' ? i18n.t('Adatto') : i18n.t('Voto');
    $('[data-a="setlist"]', this.root).classList.toggle('hidden', this.source !== 'history');
    const toNew = !this.order() && (this.source === 'all' || this.playlist(this.source)?.smart), rb = $('[data-a="reorder"]', this.root);
    rb.classList.toggle('hidden', !(toNew ? list.length > 2 : this.order()?.length > 2));
    rb.title = toNew
      ? i18n.t('Crea una playlist nuova con i brani che vedi, nell\'ordine più adatto per il mix (questo elenco resta com\'è): dopo ogni brano il più adatto per tempo, tonalità, brani già mixati uno dopo l\'altro, genere e voto. I brani non analizzati vanno in fondo')
      : i18n.t('Il primo brano (o quello che suona) resta dov\'è, poi ogni volta il più adatto a quello prima: tempo, tonalità, brani già mixati uno dopo l\'altro, genere e voto. I brani non analizzati vanno in fondo');
    $('[data-a="unreorder"]', this.root).classList.toggle('hidden', !this.order() || this.undoOrder?.source !== this.source);
    this.renderSide();
    if (!this.busy) this.setStatus(`${list.length === 1 ? i18n.t('1 brano') : i18n.t('{n} brani', { n: list.length })}${this.source === 'suggest' && this.todo ? ` · ${i18n.t('{n} da analizzare', { n: this.todo })}` : ''}`);
  }

  emptyHint() {
    if (!this.tracks.length) return EMPTY;
    if (this.source !== 'suggest' || this.match.size) return '';
    if (!this.ref) return i18n.t('Carica un brano su un deck:<br>qui compaiono quelli che stanno bene dopo.');
    return `${i18n.t('Nessun brano adatto dopo "{title}".', { title: escapeHtml(this.ref.track.title) })}${this.todo ? `<br>${i18n.t('Premi Analizza: servono BPM e tonalità dei brani.')}` : ''}`;
  }

  renderRows() {
    const list = this.view;
    const head = this.wrap.querySelector('thead').offsetHeight;
    const first = Math.max(0, Math.floor((this.wrap.scrollTop - head) / ROW_H) - OVERSCAN);
    const last = Math.min(list.length, first + Math.ceil(this.wrap.clientHeight / ROW_H) + 2 * OVERSCAN);
    if (this.range && this.range[0] === first && this.range[1] === last) return;
    this.range = [first, last];
    const spacer = (h) => (h > 0 ? `<tr class="spacer" style="height:${h}px"><td colspan="${[7, 8, 10][this.wide || 0]}"></td></tr>` : '');
    const html = spacer(first * ROW_H) + list.slice(first, last).map((t) => this.rowHtml(t)).join('') + spacer((list.length - last) * ROW_H);
    const held = this.dragRow;
    if (held?.isConnected) {
      // scorrendo mentre si trascina: la riga presa resta la stessa (toglierla interromperebbe il trascinamento), nascosta se è uscita dalla vista
      for (const el of [...this.tbody.children]) if (el !== held) el.remove();
      const tpl = document.createElement('template');
      tpl.innerHTML = `<table><tbody>${html}</tbody></table>`;
      const rows = [...tpl.content.querySelectorAll('tr')], at = rows.findIndex((r) => r.dataset.id === held.dataset.id);
      held.style.display = at < 0 ? 'none' : '';
      held.before(...rows.slice(0, Math.max(at, 0)));
      held.after(...rows.slice(at + 1));
    } else this.tbody.innerHTML = html;
    this.paintPlaying();
  }

  // la riga del brano che suona ha il colore del suo deck (lo stesso brano su due deck: metà e metà). Si cambiano solo
  // le righe già disegnate: rifarle interromperebbe un trascinamento in corso
  setPlaying(list) {
    if (String(list) === String(this.playing)) return;
    this.playing = list;
    this.paintPlaying();
  }

  paintPlaying() {
    for (const tr of this.tbody.querySelectorAll('tr[data-id]')) {
      const cols = this.playing.filter(([, id]) => id === tr.dataset.id).map(([d]) => `color-mix(in srgb, var(--deck-${d.toLowerCase()}) 42%, #0d1016)`);
      tr.classList.toggle('play', cols.length > 0);
      tr.style.background = cols.length > 1 ? `linear-gradient(90deg, ${cols.map((c, i) => `${c} ${(i * 100) / cols.length}% ${((i + 1) * 100) / cols.length}%`).join(', ')})` : cols[0] || '';
    }
  }

  // tasto ▶AM acceso sul brano scelto come prossimo dell'automix (null = nessuno)
  setNext(id) {
    if (this.nextId === id) return;
    this.nextId = id;
    this.range = null;
    this.renderRows();
  }

  // fonte del brano; per Jamendo e Audius anche licenza, artista da citare e se si può suonare a pagamento
  srcCell(t) {
    const g = gigUse(t), online = t.source === 'jamendo' || t.source === 'audius', yes = g.ok ? i18n.t('sì') : i18n.t('no');
    const tip = online && [g.ok !== null && i18n.t('Serate a pagamento: {yes}', { yes }), g.label || (t.source === 'jamendo' ? 'Creative Commons' : ''), i18n.t("cita l'artista: {artist}", { artist: t.artist || '?' }), t.permalink].filter(Boolean).join(' · ');
    return `<span class="src ${t.source}"${tip ? ` title="${escapeHtml(tip)}"` : ''}>${{ youtube: 'YouTube', audius: 'Audius', jamendo: 'Jamendo' }[t.source] || i18n.t('Locale')}</span>${g.ok === null ? ''
      : `<span class="gig ${g.ok ? 'ok' : 'no'}" title="${escapeHtml(`${i18n.t('Serate a pagamento: {yes}', { yes })} · ${g.label}`)}">€ ${yes}</span>`}`;
  }

  rowHtml(t) {
    const cls = [t.id === this.selected ? 'sel' : '', keyCompat(t.key, this.refKey) ? 'compat' : '', this.loaded.A === t.id ? 'on-a' : '', this.loaded.B === t.id ? 'on-b' : '', this.missing.has(t.id) ? 'gone' : ''].join(' ');
    return `<tr data-id="${t.id}" class="${cls}" draggable="true">
        <td title="${this.missing.has(t.id) ? i18n.t('File non trovato: ') : ''}${escapeHtml([t.path, [t.album, t.genre, t.year].filter(Boolean).join(' · '), t.comment, i18n.t('Tasto destro: scheda del brano')].filter(Boolean).join('\n'))}">${escapeHtml(t.title)}</td><td>${escapeHtml(t.artist)}</td>
        <td class="w1">${escapeHtml(t.genre || '')}</td><td class="w2 num">${t.year || ''}</td>
        <td class="num">${t.bpm ? t.bpm.toFixed(1) : ''}</td><td class="key">${t.key ? `<b>${camelot(t.key)}</b> ${keyName(t.key)}` : ''}</td><td class="num">${fmtDuration(t.duration)}</td>
        ${this.source === 'suggest' && this.match.has(t.id) ? this.matchCell(this.match.get(t.id)) : `<td class="stars">${stars(t.rating)}</td>`}
        <td class="w2">${this.srcCell(t)}</td>
        <td class="load"><button data-tag="1" class="tag${this.tags.includes(t.id) ? ' on' : ''}" title="${i18n.t('TAG: aggiungi / togli dalla Tag list')}">●</button><button data-next="1" class="ld nx${this.nextId === t.id ? ' on' : ''}" title="${i18n.t("Prossimo per l'automix: questo brano viene subito dopo quello che suona, anche se non è nella playlist (ripremi per togliere)")}">▶AM</button><button data-pv="1" class="pv${this.previewId === t.id ? ' on' : ''}" title="${i18n.t('Preascolto in cuffia (ripremi per fermare)')}">${HEADPHONE_ICON}</button><button data-load="A" class="ld a">A</button><button data-load="B" class="ld b">B</button><button data-del="1" class="del${this.armedDel === t.id ? ' armed' : ''}" title="${i18n.t('Elimina dalla libreria e dalle playlist (il file resta sul disco)')}">${this.armedDel === t.id ? i18n.t('Elimina?') : '✕'}</button></td></tr>`;
  }

  matchCell(m) {
    return `<td class="match" title="${escapeHtml(m.why)}"><span style="--m:${m.score}%">${m.score}%</span>${m.mixed ? '<b>↻</b>' : ''}</td>`;
  }

  // ---------- TAG LIST e TRACK SEARCH ----------
  toggleTag(id) {
    if (!this.get(id)) return;
    this.tags = this.tags.includes(id) ? this.tags.filter((x) => x !== id) : [...this.tags, id];
    this.persist();
    this.render();
  }

  // brano precedente / successivo nell'elenco mostrato (con filtro e ordinamento attuali)
  // ROTARY SELECTOR del controller: sposta la selezione nell'elenco e la tiene visibile
  moveSelection(steps) {
    const list = this.view;
    if (!list.length) return null;
    const i = list.findIndex((t) => t.id === this.selected);
    const j = Math.max(0, Math.min(list.length - 1, i < 0 ? (steps > 0 ? 0 : list.length - 1) : i + steps));
    this.selected = list[j].id;
    const head = this.wrap.querySelector('thead').offsetHeight;
    const top = head + j * ROW_H;
    if (top < this.wrap.scrollTop + head) this.wrap.scrollTop = top - head;
    else if (top + ROW_H > this.wrap.scrollTop + this.wrap.clientHeight) this.wrap.scrollTop = top + ROW_H - this.wrap.clientHeight;
    this.range = null;
    this.renderRows();
    return list[j];
  }

  neighbor(track, dir) {
    const list = this.view;
    if (!list.length) return null;
    const i = track ? list.indexOf(track) : -1;
    if (i < 0) return dir > 0 ? list[0] : list[list.length - 1];
    return list[i + dir] || null;
  }

  // ---------- playlist e cronologia ----------
  playlist(id) { return this.playlists.find((p) => p.id === id) || null; }

  sourceTracks(source = this.source) {
    if (source === 'history') {
      // ogni brano una sola volta, nella posizione del suo ultimo ascolto (il registro completo resta in history)
      const seen = new Set(), out = [];
      for (let i = this.history.length - 1; i >= 0; i--) {
        const t = this.get(this.history[i].id);
        if (t && !seen.has(t.id)) { seen.add(t.id); out.push(t); }
      }
      return out;
    }
    if (source === 'tags') return this.tags.map((id) => this.get(id)).filter(Boolean);
    if (source === 'suggest') {
      this.match.clear();
      this.todo = 0;
      if (!this.ref) return [];
      const loaded = new Set(Object.values(this.loaded));
      const r = suggest(this.ref, this.tracks, { history: this.history, skip: (t) => loaded.has(t.id) || this.missing.has(t.id) });
      this.todo = r.todo;
      return r.list.slice(0, SUGGESTED).map((m) => { this.match.set(m.track.id, m); return m.track; });
    }
    const pl = this.playlist(source);
    if (pl?.smart) return smartTracks(pl.smart, this.tracks, playStats(this.history));
    if (pl) return pl.trackIds.map((id) => this.get(id)).filter(Boolean);
    return this.tracks;
  }

  // l'elenco aperto ha un ordine suo (playlist o Tag list)? Gli id in quell'ordine, altrimenti null
  order() {
    const pl = this.playlist(this.source);
    return this.source === 'tags' ? this.tags : pl && !pl.smart ? pl.trackIds : null;
  }

  // mette il brano id subito prima o subito dopo il brano ref
  moveInOrder(id, ref, after) {
    const ids = this.order();
    if (!ids || id === ref || !ids.includes(id) || !ids.includes(ref)) return;
    ids.splice(ids.indexOf(id), 1);
    ids.splice(ids.indexOf(ref) + (after ? 1 : 0), 0, id);
    this.selected = id;
    this.persist();
    this.render();
    this.emit('order');
  }

  // ⇅ Riordina: il primo brano resta primo, poi ogni volta il più adatto a quello prima (vedi reorder in suggest.js).
  // Se un brano della lista sta suonando, quelli fino a lui restano come sono e si riordinano solo quelli dopo.
  reorderList() {
    const ids = this.order();
    if (!ids) { this.reorderToNew(); return; }
    if (ids.length < 3) return;
    const before = ids.slice();
    const at = Math.max(0, ...this.playing.map(([, id]) => ids.indexOf(id)));
    const tail = reorder(ids.slice(at).map((id) => this.get(id)).filter(Boolean), this.history).map((t) => t.id);
    const next = [...ids.slice(0, at), ...tail, ...ids.slice(at).filter((id) => !this.get(id))];
    if (next.join() === before.join()) { toast(i18n.t('La playlist è già nell\'ordine più adatto')); return; }
    ids.splice(0, ids.length, ...next);
    this.undoOrder = { source: this.source, ids: before };
    this.sort = { key: null, dir: 1 };
    this.persist();
    this.render();
    this.emit('order');
    const raw = tail.slice(1).filter((id) => !this.get(id).bpm).length;
    toast(`${at ? i18n.t('Playlist riordinata dopo il brano che suona') : i18n.t('Playlist riordinata')}${rawAtEnd(raw)}`);
  }

  // Su Tutti i brani o su una playlist intelligente l'ordine non è tuo: i brani che vedi (anche filtrati con la ricerca)
  // vanno in una playlist normale nuova, già riordinati; se uno di loro sta suonando, la playlist parte da lui
  reorderToNew() {
    const list = this.view, pl = this.playlist(this.source);
    if (list.length < 3 || !(this.source === 'all' || pl?.smart)) return;
    if (list.length > MAX_REORDER) { toast(i18n.t('Troppi brani da riordinare ({n}, al massimo {max}): restringili con la ricerca o con una playlist intelligente', { n: list.length, max: MAX_REORDER }), 'error'); return; }
    const playing = list.find((t) => this.playing.some(([, id]) => id === t.id));
    const tracks = reorder(playing ? [playing, ...list.filter((t) => t !== playing)] : list, this.history);
    const base = `${pl ? pl.name : 'Tutti i brani'} – riordinata`;
    let name = base;
    for (let i = 2; this.playlists.some((x) => x.name === name); i++) name = `${base} ${i}`;
    const p = this.createPlaylist(name);
    p.trackIds = tracks.map((t) => t.id);
    this.persist();
    this.setSource(p.id);
    const raw = tracks.slice(1).filter((t) => !t.bpm).length;
    toast(`${i18n.t('Creata la playlist "{name}"', { name })}${rawAtEnd(raw)}`);
  }

  // ↶ Annulla riordino: l'ordine di prima; i brani aggiunti nel frattempo restano in fondo, quelli tolti restano tolti
  undoReorder() {
    const ids = this.order(), u = this.undoOrder;
    if (!ids || !u || u.source !== this.source) return;
    const now = new Set(ids), old = new Set(u.ids);
    ids.splice(0, ids.length, ...u.ids.filter((id) => now.has(id)), ...ids.filter((id) => !old.has(id)));
    this.undoOrder = null;
    this.persist();
    this.render();
    this.emit('order');
    toast(i18n.t('Rimesso l\'ordine di prima'));
  }

  // trascinare una riga su e giù dentro la playlist: una linea dice dove andrà
  bindReorder() {
    const type = 'application/x-track-id';
    const spot = (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) { const r = tr.getBoundingClientRect(); return [tr, e.clientY > r.top + r.height / 2]; }
      const rows = this.tbody.querySelectorAll('tr[data-id]');   // sotto l'ultima riga: in fondo
      return e.target.closest('thead') || !rows.length ? null : [rows[rows.length - 1], true];
    };
    const clear = () => { for (const x of this.tbody.querySelectorAll('.put-before, .put-after')) x.classList.remove('put-before', 'put-after'); };
    const own = (e) => this.order() && e.dataTransfer.types.includes(type);
    this.wrap.addEventListener('dragover', (e) => {
      if (!own(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clear();
      const at = !this.sort.key && spot(e);
      if (at) at[0].classList.add(at[1] ? 'put-after' : 'put-before');
    });
    this.wrap.addEventListener('dragleave', (e) => { if (!this.wrap.contains(e.relatedTarget)) clear(); });
    this.wrap.addEventListener('drop', (e) => {
      if (!own(e)) return;
      e.preventDefault();
      clear();
      if (this.sort.key) { toast(i18n.t('Qui i brani sono ordinati per colonna: clicca la playlist a sinistra per tornare al suo ordine, poi trascina'), 'error'); return; }
      const at = spot(e);
      if (at) this.moveInOrder(e.dataTransfer.getData(type), at[0].dataset.id, at[1]);
    });
  }

  setSource(src) {
    this.source = this.playlist(src) || ['history', 'tags', 'suggest'].includes(src) ? src : 'all';
    // playlist e cronologia nel loro ordine; la libreria intera per data di aggiunta
    this.sort = this.source === 'all' ? { key: 'addedAt', dir: -1 } : { key: null, dir: 1 };
    this.selected = null;
    this.wrap.scrollTop = 0;
    this.render();
  }

  createPlaylist(name) {
    const p = { id: crypto.randomUUID(), name: name || `Playlist ${this.playlists.length + 1}`, trackIds: [] };
    this.playlists.push(p);
    this.persist();
    this.renderSide();
    return p;
  }

  // regole di una playlist intelligente; p = null: nuova
  saveSmart(p, name, smart) {
    if (!p) p = this.createPlaylist(name || 'Playlist intelligente');
    else if (name) p.name = name;
    p.smart = smart;
    this.persist();
    this.setSource(p.id);
  }

  addToPlaylist(p, ids) {
    const fresh = [...new Set(ids)].filter((id) => this.get(id) && !p.trackIds.includes(id));
    if (!fresh.length) { toast(i18n.t('Già in "{name}"', { name: p.name })); return 0; }
    p.trackIds.push(...fresh);
    this.persist();
    if (this.source === p.id) this.render(); else this.renderSide();
    toast(fresh.length === 1 ? i18n.t('1 brano aggiunto a "{name}"', { name: p.name }) : i18n.t('{n} brani aggiunti a "{name}"', { n: fresh.length, name: p.name }));
    return fresh.length;
  }

  removeFromPlaylist(p, id) {
    p.trackIds = p.trackIds.filter((x) => x !== id);
    this.selected = null;
    this.persist();
    this.render();
  }

  deletePlaylist(p) {
    this.playlists = this.playlists.filter((x) => x !== p);
    if (this.source === p.id) this.setSource('all'); else this.renderSide();
    this.persist();
  }

  renamePlaylist(p, name) {
    name = name.trim();
    if (name) { p.name = name; this.persist(); }
    this.renderSide();
  }

  markPlayed(track) {
    const entry = { id: track.id, at: Date.now() };
    this.history.push(entry);
    if (this.history.length > HISTORY_MAX) this.history.splice(0, this.history.length - HISTORY_MAX);
    this.persist();
    if (this.source === 'history' || this.source === 'suggest' || this.playlist(this.source)?.smart) this.render(); else this.renderSide();
    return entry;
  }

  // il deck si è fermato o è ripartito con lo stesso brano: la scaletta riconosce così le prove di pochi secondi
  markStopped(entry, stopped) {
    if (stopped) entry.end = Date.now(); else delete entry.end;
    this.persist();
  }

  renderSide() {
    const item = (src, label, n, extra = '') =>
      `<div class="src-item${this.source === src ? ' on' : ''}" data-src="${src}"${extra}><span class="nm">${label}</span><span class="cnt">${n}</span></div>`;
    const stats = this.playlists.some((p) => p.smart) && playStats(this.history);
    const del = (p) => `<button class="pl-del" data-del="${p.id}" title="${i18n.t('Elimina playlist (click due volte)')}">✕</button>`;
    this.side.innerHTML =
      item('all', i18n.t('Tutti i brani'), this.tracks.length) +
      item('history', i18n.t('Cronologia'), this.history.length) +
      item('tags', 'Tag list', this.tags.length, ` title="${i18n.t('Brani messi da parte con il pulsante ● (TAG)')}"`) +
      item('suggest', i18n.t('Suggeriti'), '', ` title="${i18n.t('Brani che stanno bene dopo quello in onda: tempo e tonalità vicini, già mixati insieme, stesso genere')}"`) +
      `<div class="side-head">${i18n.t('PLAYLIST')} <button class="pl-new" data-a="newpl" title="${i18n.t('Nuova playlist')}">+</button><button class="pl-new" data-a="newsmart" title="${i18n.t('Nuova playlist intelligente: si riempie da sola con le regole che scegli')}">✦</button><button class="pl-new" data-a="import" title="${i18n.t('Importa da rekordbox, Traktor, Serato o da una playlist M3U')}">⇩</button></div>` +
      this.playlists.map((p) => p.smart
        ? item(p.id, `<i class="smart-mark">✦</i>${escapeHtml(p.name)}<button class="pl-del pl-edit" data-rules="${p.id}" title="${i18n.t('Cambia nome e regole')}">✎</button>${del(p)}`, smartTracks(p.smart, this.tracks, stats).length, ` title="${i18n.t('Playlist intelligente: si riempie da sola. Doppio click per cambiare le regole')}"`)
        : item(p.id, `${escapeHtml(p.name)}${del(p)}`, p.trackIds.length, ` data-pl="1" title="${i18n.t('Doppio click per rinominare; trascina qui i brani per aggiungerli')}"`)).join('') +
      (this.playlists.length ? '' : `<div class="side-hint">${i18n.t('Crea una playlist e trascinaci i brani')}</div>`);
  }

  bindSide() {
    this.side.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        // doppia conferma: il primo click arma, il secondo elimina
        if (!del.classList.contains('armed')) { del.classList.add('armed'); del.textContent = i18n.t('Elimina?'); return; }
        const p = this.playlist(del.dataset.del);
        if (p) this.deletePlaylist(p);
        return;
      }
      const rules = e.target.closest('[data-rules]');
      if (rules || e.target.closest('[data-a="newsmart"]')) { e.stopPropagation(); openSmart(this, rules && this.playlist(rules.dataset.rules)); return; }
      if (e.target.closest('[data-a="newpl"]')) { e.stopPropagation(); const p = this.createPlaylist(); this.setSource(p.id); this.startRename(p); return; }
      const it = e.target.closest('[data-src]');
      if (it && !it.querySelector('input')) this.setSource(it.dataset.src);
    });
    this.side.addEventListener('dblclick', (e) => {
      const it = e.target.closest('[data-pl]');
      const p = it && this.playlist(it.dataset.src);
      if (p) this.startRename(p);
      const s = this.playlist(e.target.closest('[data-src]')?.dataset.src);
      if (s?.smart && !e.target.closest('button')) openSmart(this, s);
    });
    // trascinare righe (o file da Esplora risorse) su una playlist la riempie
    this.side.addEventListener('dragover', (e) => {
      const it = e.target.closest('[data-pl]');
      if (!it) return;
      e.preventDefault();
      e.stopPropagation();
      for (const x of this.side.querySelectorAll('.drop')) if (x !== it) x.classList.remove('drop');
      it.classList.add('drop');
    });
    this.side.addEventListener('dragleave', (e) => { const it = e.target.closest('[data-pl]'); if (it && !it.contains(e.relatedTarget)) it.classList.remove('drop'); });
    this.side.addEventListener('drop', (e) => {
      const it = e.target.closest('[data-pl]');
      const p = it && this.playlist(it.dataset.src);
      if (!p) return;
      e.preventDefault();
      e.stopPropagation();
      it.classList.remove('drop');
      const id = e.dataTransfer.getData('application/x-track-id');
      if (id) { this.addToPlaylist(p, [id]); return; }
      const paths = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
      if (paths.some(isSerato)) { this.importSerato(paths.find(isSerato)); return; }
      if (paths.some(isCsv)) { this.importStream(paths.find(isCsv)); return; }
      if (paths.some(isList)) { this.importFiles(paths.filter(isList)); return; }
      if (paths.length) this.addToPlaylist(p, this.addPaths(paths).map((t) => t.id));
    });
  }

  startRename(p) {
    const it = this.side.querySelector(`[data-src="${p.id}"]`);
    if (!it) return;
    const nm = it.querySelector('.nm');
    nm.innerHTML = `<input class="pl-name" value="${escapeHtml(p.name)}" maxlength="60">`;
    const inp = nm.querySelector('input');
    inp.focus();
    inp.select();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; if (ok) this.renamePlaylist(p, inp.value); else this.renderSide(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
  }

  // ---------- PREASCOLTO in cuffia (lettore P del motore: mai nel master) ----------
  setEngine(engine) {
    this.engine = engine;
    engine.on('status', () => this.paintPreview());
    engine.on('preview-ended', () => this.stopPreview());
  }

  // da dove parte: il cue "Ritornello", altrimenti il primo hot cue, altrimenti un terzo del brano
  previewStart(t) {
    const hc = Array.isArray(t.hotcues) ? t.hotcues : [];
    const i = (t.hotcueTags || []).findIndex((x, k) => x && x.name === 'Ritornello' && hc[k] != null);
    if (i >= 0) return hc[i];
    const first = hc.find((x) => x != null);
    if (first != null) return first;
    return t.duration > 0 ? t.duration / 3 : 0;
  }

  // avvia il preascolto del brano; se è quello che suona già, lo ferma
  async preview(id) {
    if (this.previewId === id) { this.stopPreview(); return; }
    const t = this.get(id);
    if (!t || !this.engine) return;
    if (!this.engine.cueAvailable) { toast(i18n.t('Preascolto spento: scegli l\'uscita cuffie in "Audio e impostazioni"'), 'error'); return; }
    const req = ++this.pvReq;
    this.previewId = id;
    this.range = null;   // ridisegna le righe visibili: il tasto 🎧 si accende
    this.renderRows();
    try {
      const { pcm, sr } = await window.api.engine.decode(t.path);
      if (req !== this.pvReq) return;
      const dur = await this.engine.previewLoad(pcm, sr);
      if (req !== this.pvReq) return;
      this.previewDur = dur;
      this.engine.previewSeek(Math.min(this.previewStart(t), Math.max(0, dur - 1)));
      this.engine.previewPlay();
      this.paintPreview();
    } catch (e) {
      if (req !== this.pvReq) return;
      this.stopPreview();
      toast(i18n.t('Preascolto non riuscito: {err}', { err: errMsg(e) }), 'error');
    }
  }

  stopPreview() {
    this.pvReq++;
    const was = this.previewId;
    this.previewId = null;
    this.previewDur = 0;
    if (this.engine) this.engine.previewStop();
    this.paintPreview();
    if (was) { this.range = null; this.renderRows(); }
  }

  paintPreview() {
    const bar = $('.pv-bar', this.root);
    if (!bar) return;
    const t = this.previewId && this.get(this.previewId);
    bar.classList.toggle('hidden', !t);
    if (!t) return;
    const pos = this.engine ? this.engine.preview.pos : 0, dur = this.previewDur;
    $('.pv-name', bar).textContent = [t.title, t.artist].filter(Boolean).join(' – ');
    $('.pv-track i', bar).style.width = `${dur ? Math.min(100, (pos / dur) * 100) : 0}%`;
    $('.pv-time', bar).textContent = dur ? `${fmtDuration(pos)} / ${fmtDuration(dur)}` : '…';
  }

  // cue automatici dal tasto Analizza; non su un brano caricato su un deck: lì li mette il deck (e i pad restano allineati)
  batchAutoCues(t, r) {
    if (Object.values(this.loaded).includes(t.id)) return [];
    return applyAutoCues(t, sectionsOf(r.peaks, r.peaksRate, { bpm: t.bpm, offset: t.offset, anchors: t.grid || [] }, r.duration), this.autoCuesOn);
  }

  async analyzeAll() {
    if (this.busy) return;
    const todo = this.tracks.filter((t) => t.bpm == null || t.key == null);
    if (!todo.length) { toast(i18n.t('Tutti i brani sono già analizzati')); return; }
    this.busy = true;
    let i = 0;
    for (const t of todo) {
      this.setStatus(i18n.t('Analisi {i}/{n}…', { i: ++i, n: todo.length }));
      try {
        const r = await analyzeTrack(t.path, this.ctx, { useCache: false });
        if (t.bpm == null) { t.bpm = r.bpm; t.offset = r.offset; }
        if (t.key == null) t.key = r.key;
        t.duration = r.duration;
        this.batchAutoCues(t, r);
      } catch (e) {
        console.warn('analisi non riuscita', t.path, e);
      }
      if (i % 5 === 0) this.render();
    }
    this.busy = false;
    this.render();
    this.persist();
    toast(i18n.t('Analisi completata'));
  }
}
