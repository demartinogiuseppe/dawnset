'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  setDecks: (n) => ipcRenderer.send('ui:decks', n),   // deck mostrati: da qui dipende la larghezza minima dell'interfaccia
  installerLang: () => ipcRenderer.invoke('i18n:installer'),   // lingua scelta nell'installazione (numero di Windows) o ''
  setLang: (code, reload) => ipcRenderer.send('ui:lang', String(code), !!reload),   // lingua dell'interfaccia; reload = ricarica la finestra
  holdFocus: (on) => ipcRenderer.send('ui:holdFocus', !!on),   // Impostazioni → «Non lasciare il primo piano agli altri programmi»
  lostFocus: (why) => ipcRenderer.send('ui:lostFocus', { alt: !!why.alt, meta: !!why.meta, inside: !!why.inside }),   // primo piano perso
  openFiles: () => ipcRenderer.invoke('files:open'),
  openFile: () => ipcRenderer.invoke('files:openOne'),
  openFolder: () => ipcRenderer.invoke('files:openFolder'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (data) => ipcRenderer.invoke('library:save', data),
  libraryBackups: () => ipcRenderer.invoke('library:backups'),
  restoreLibrary: (name) => ipcRenderer.invoke('library:restore', name),
  missingFiles: (paths) => ipcRenderer.invoke('files:missing', paths),
  relocateFiles: (paths) => ipcRenderer.invoke('files:relocate', paths),
  readLists: (paths, kind) => ipcRenderer.invoke('lists:read', paths, kind),
  readSerato: (p) => ipcRenderer.invoke('serato:read', p),
  readTags: (paths) => ipcRenderer.invoke('tags:read', paths),
  cover: (path) => ipcRenderer.invoke('tags:cover', path),
  copyText: (text) => ipcRenderer.invoke('text:copy', text),
  saveSetlist: (s) => ipcRenderer.invoke('setlist:save', s),
  openLog: () => ipcRenderer.invoke('log:open'),
  aboutRead: (name) => ipcRenderer.invoke('about:read', name),   // LICENSE, THIRD_PARTY_NOTICES.md o PRIVACY.md
  // ffmpeg installato dall'app
  tools: {
    missing: () => ipcRenderer.invoke('tools:missing'),             // nomi di quelli che non ci sono
    install: (names) => ipcRenderer.invoke('tools:install', names),   // true quando sono pronti, false se annullata
    cancel: () => ipcRenderer.invoke('tools:cancel'),
    onProgress: (cb) => { ipcRenderer.on('tools:progress', (_e, d) => cb(d)); },   // { pct, text }
  },
  // YouTube con il yt-dlp scelto dall'utente: stato, scelta del file, accensione (null = spento), aggiornamento (-U)
  yt: {
    state: (opts) => ipcRenderer.invoke('yt:state', opts),   // { version: false }: senza far partire yt-dlp
    choose: (defaultPath) => ipcRenderer.invoke('yt:choose', defaultPath),
    set: (p) => ipcRenderer.invoke('yt:set', p),
    update: () => ipcRenderer.invoke('yt:update'),
  },
  ytSearch: (q) => ipcRenderer.invoke('yt:search', q),
  ytDownload: (opts) => ipcRenderer.invoke('yt:download', opts),
  audiusSearch: (q) => ipcRenderer.invoke('audius:search', q),
  audiusTrending: (genre) => ipcRenderer.invoke('audius:trending', genre),   // i più ascoltati del mese
  audiusDownload: (track) => ipcRenderer.invoke('audius:download', track),   // un risultato di audiusSearch
  onAudiusProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('audius:progress', h);
    return () => ipcRenderer.removeListener('audius:progress', h);
  },
  jamendoSearch: (q, key) => ipcRenderer.invoke('jamendo:search', q, key),   // key = la chiave dell'utente (Impostazioni)
  jamendoDownload: (track) => ipcRenderer.invoke('jamendo:download', track),   // un risultato di jamendoSearch
  onJamendoProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('jamendo:progress', h);
    return () => ipcRenderer.removeListener('jamendo:progress', h);
  },
  openWeb: (url) => ipcRenderer.invoke('web:open', url),   // solo le pagine di Jamendo e di Audius
  streamPlaylist: (url) => ipcRenderer.invoke('stream:playlist', url),   // link di Audius → { name, items }
  setBottom: (on) => ipcRenderer.send('ui:bottom', on),   // false: i pannelli in basso sono tutti staccati
  panelTop: (id, on) => ipcRenderer.invoke('panel:top', id, on),
  panelDone: (id) => ipcRenderer.send('panel:done', id),
  onPanelClose: (cb) => ipcRenderer.on('panel:close', (_e, id) => cb(id)),
  onYtProgress: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('yt:progress', h);
    return () => ipcRenderer.removeListener('yt:progress', h);
  },
  saveRecording: (wavPaths) => ipcRenderer.invoke('rec:save', wavPaths),
  recoverRecordings: () => ipcRenderer.invoke('rec:recover'),   // registrazioni rimaste da una sessione chiusa male
  setBusy: (b) => ipcRenderer.send('ui:busy', b),               // si suona o si registra: chiudere chiede conferma
  recTempPath: () => ipcRenderer.invoke('rec:tempPath'),
  // motore audio nativo: comandi testuali in uscita, righe di stato/eventi in entrata
  engine: {
    send: (line) => ipcRenderer.send('engine:cmd', line),
    onLine: (cb) => {
      const h = (_e, line) => cb(line);
      ipcRenderer.on('engine:line', h);
      return () => ipcRenderer.removeListener('engine:line', h);
    },
    decode: (file, opts) => ipcRenderer.invoke('engine:decode', file, opts),
    writePcm: (name, data) => ipcRenderer.invoke('engine:writePcm', { name, data }),
  },
  // mappe dei controller MIDI: quelle di Mixxx installato, import ed export da file
  midi: {
    mixxxIndex: () => ipcRenderer.invoke('midi:mixxxIndex'),
    readMixxx: (file) => ipcRenderer.invoke('midi:readMixxx', file),
    readMixxxScripts: (file, names) => ipcRenderer.invoke('midi:readMixxxScripts', file, names),
    openFile: () => ipcRenderer.invoke('midi:openFile'),
    saveFile: (name, text) => ipcRenderer.invoke('midi:saveFile', { name, text }),
  },
  // STEMS: separazione delle parti di un brano (Demucs) con avanzamento
  stems: {
    check: () => ipcRenderer.invoke('stems:check'),
    plan: () => ipcRenderer.invoke('stems:plan'),         // cosa serve per installarli su questo PC
    install: () => ipcRenderer.invoke('stems:install'),   // { device } quando sono pronti, null se annullata
    cancel: () => ipcRenderer.invoke('stems:cancel'),     // ferma l'installazione e cancella quello che ha scaricato
    onInstall: (cb) => { ipcRenderer.on('stems:install', (_e, d) => cb(d)); },
    separate: (pcm, deck) => ipcRenderer.invoke('stems:separate', { pcm, deck }),
    onProgress: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('stems:progress', h);
      return () => ipcRenderer.removeListener('stems:progress', h);
    },
  },
  // Impara dai mix: analisi di un mix registrato (in un altro processo, con cache) e picchi per la forma d'onda
  mix: {
    analyze: (file, opts) => ipcRenderer.invoke('mix:analyze', file, opts),
    peaks: (key) => ipcRenderer.invoke('mix:peaks', key),
    setCuts: (key, cuts) => ipcRenderer.invoke('mix:setCuts', key, cuts),   // cambi di brano segnati (secondi) o null
    cancel: () => ipcRenderer.invoke('mix:cancel'),
    onProgress: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('mix:progress', h);
      return () => ipcRenderer.removeListener('mix:progress', h);
    },
    onUpdated: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('mix:updated', h);
      return () => ipcRenderer.removeListener('mix:updated', h);
    },
    // miglioramento con STEMS: { key, pct } mentre lavora, { key, failed } se fallisce, { key, off } se non lavora
    onStems: (cb) => {
      const h = (_e, d) => cb(d);
      ipcRenderer.on('mix:stems', h);
      return () => ipcRenderer.removeListener('mix:stems', h);
    },
  },
  // nuove versioni dell'app: niente si scarica senza che l'utente lo chieda
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onProgress: (cb) => {
      const h = (_e, p) => cb(p);
      ipcRenderer.on('update:progress', h);
      return () => ipcRenderer.removeListener('update:progress', h);
    },
  },
  // ripartenza dopo un blocco: come sta partendo la finestra (sincrono, prima di creare il motore) e istantanea della serata
  session: {
    boot: () => ipcRenderer.sendSync('session:boot'),
    save: (snap) => ipcRenderer.send('session:save', snap),
  },
  selftest: {
    config: () => ipcRenderer.invoke('selftest:config'),
    screenshot: (name) => ipcRenderer.invoke('selftest:screenshot', name),
    killEngine: () => ipcRenderer.invoke('selftest:killEngine'),
    failMixStems: (file) => ipcRenderer.invoke('selftest:failMixStems', file),
  },
});
