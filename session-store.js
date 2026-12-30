'use strict';
// Istantanea della serata su disco (sessione.json): brani sui deck, posizioni, manopole. Il processo principale la riceve
// dall'interfaccia ogni secondo e la scrive al massimo ogni throttleMs, solo se è cambiata. "running" dice se Dawnset è
// ancora aperta: se all'avvio è rimasto true, l'ultima volta si è chiusa male (blocco, errore, PC spento) e i brani si
// rimettono sui deck. Alla chiusura normale markClean() lo porta a false.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const hasTrack = (snap) => !!snap && !!snap.decks && Object.values(snap.decks).some((d) => d && d.trackId);

function sessionStore(dir, { throttleMs = 2000 } = {}) {
  const file = path.join(dir, 'sessione.json');
  let snap = null;          // ultima istantanea ricevuta
  let written = '';         // JSON dell'ultima istantanea scritta
  let lastAt = 0;           // quando è partita l'ultima scrittura
  let timer = null;
  let writing = Promise.resolve();
  let closed = false;       // dopo markClean non si scrive più "in corso"

  const body = (running) => JSON.stringify({ v: 1, running, at: new Date().toISOString(), snap });
  // file temporaneo poi rinomina: una scrittura interrotta non rovina quella di prima
  const writeNow = () => {
    timer = null;
    const json = JSON.stringify(snap);
    if (json === written || closed) return writing;
    written = json;
    lastAt = Date.now();
    const data = body(true), tmp = file + '.tmp';
    writing = writing.then(async () => {
      try {
        await fsp.writeFile(tmp, data);
        if (closed) { await fsp.unlink(tmp).catch(() => {}); return; }
        await fsp.rename(tmp, file);
      } catch { /* un salvataggio non riuscito non ferma la serata: ci riprova il prossimo */ }
    });
    return writing;
  };

  return {
    async boot() {
      let d = null;
      try { d = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { d = null; }   // assente o rovinato: niente da riprendere
      const unclean = !!d && d.running === true && hasTrack(d.snap);
      // chiusa bene: l'istantanea di ieri non si tiene, così un blocco nei primi secondi non la farebbe tornare
      snap = unclean ? d.snap : null;
      written = '';
      await writeNow();
      lastAt = 0;   // il segno "in corso" non conta: la prima istantanea della serata si scrive subito
      return { unclean, snap: unclean ? snap : null };
    },
    save(s) {
      snap = s;
      if (timer || closed) return;
      const wait = throttleMs - (Date.now() - lastAt);
      if (wait <= 0) writeNow(); else timer = setTimeout(writeNow, wait);
    },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      await writeNow();
    },
    markClean() {
      closed = true;
      if (timer) { clearTimeout(timer); timer = null; }
      try {
        const tmp = file + '.chiusa';
        fs.writeFileSync(tmp, body(false));
        fs.renameSync(tmp, file);
      } catch { /* alla prossima apertura sembrerà chiusa male: al peggio si rimettono i brani sui deck */ }
    },
  };
}

// Come parte la finestra. 'ui': si è chiusa da sola e il motore di prima suona ancora, con la scheda aperta: si riprende
// senza fermarlo. Se il motore è ripartito vuoto o la scheda non era mai stata aperta, avvio normale (che la riapre).
// 'app': l'ultima volta Dawnset si è chiuso male (una volta sola).
function bootMode({ uiReload, engineAlive, samePid, openLine, unclean, appBootUsed }) {
  if (uiReload && engineAlive && samePid && typeof openLine === 'string' && openLine.startsWith('E open ok')) return 'ui';
  return unclean && !appBootUsed ? 'app' : null;
}

module.exports = { sessionStore, bootMode };
