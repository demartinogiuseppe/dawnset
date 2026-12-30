// Prova di resistenza dell'automix: per DECK_SOAK_MIN minuti l'automix mixa i brani di DECK_SELFTEST_TRACKS (playlist che
// ricomincia quando finisce), a schede mute, cambiando stile a ogni passaggio. Ogni passaggio scrive una riga [soak]; ogni
// 5 minuti una riga con memoria e buchi audio; alla fine un riepilogo. Attiva solo con --selftest e DECK_SOAK_MIN.
// DECK_SOAK_STYLES (es. "rollEcho,cut") limita la rotazione a quegli stili. A ogni buco audio una riga con il battito
// del passaggio e le ultime mosse eseguite, per sapere quale mossa lo provoca.
const ALL_STYLES = ['classic', 'auto', 'brake', 'cut', 'backspin', 'loopRoll', 'introLoop', 'loopFilter', 'scratchIn', 'scratchOut', 'reverbOut', 'rollEcho', 'noiseRise', 'flanger'];

export function installSoak(app) {
  window.__soak = async () => {
    await app.ready;
    const cfg = await window.api.selftest.config();
    const { decks, engine, library } = app, am = app.automix;
    const STYLES = cfg.soakStyles.length ? cfg.soakStyles : ALL_STYLES;
    const log = (msg, info) => console.log(`[soak] ${msg}${info !== undefined ? ` ${JSON.stringify(info)}` : ''}`);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mb = (b) => Math.round(b / 104857.6) / 10;
    const heap = () => (performance.memory ? mb(performance.memory.usedJSHeapSize) : null);
    const nodes = () => document.getElementsByTagName('*').length;
    const t0 = performance.now(), end = t0 + cfg.soakMin * 60000;
    const min = () => +((performance.now() - t0) / 60000).toFixed(1);

    const errors = [];
    window.addEventListener('error', (e) => { errors.push({ min: min(), msg: String(e.message) }); log('ERRORE JS', e.message); });
    window.addEventListener('unhandledrejection', (e) => {
      const msg = String((e.reason && e.reason.message) || e.reason);
      errors.push({ min: min(), msg }); log('PROMESSA RIFIUTATA', msg);
    });
    const deaths = [];
    engine.on('dead', (fatal) => { deaths.push({ min: min(), fatal }); log('MOTORE AUDIO CHIUSO', { fatal }); });
    // buchi audio: dove eravamo nel passaggio (battito dell'orologio dell'automix) e le ultime mosse eseguite
    const recent = [];
    const origExec = am.exec.bind(am);
    am.exec = (step) => {
      recent.push({ at: step.at, c: step.control, arg: step.arg, t: Math.round(performance.now()) });
      if (recent.length > 6) recent.shift();
      return origExec(step);
    };
    let seenX = 0;
    engine.on('status', () => {
      if (engine.xruns === seenX) return;
      const now = Math.round(performance.now());
      seenX = engine.xruns;
      log('BUCO AUDIO', { min: min(), xruns: seenX, stile: am.script && am.script.style, battito: am.script ? +am.clock.toFixed(2) : null,
        mosse: recent.map((r) => ({ ...r, t: r.t - now })) });
    });

    engine.send('set outmute 1');   // non si sente e non toglie l'audio agli altri programmi
    await engine.setExclusive(false);
    const tracks = library.addPaths(cfg.tracks);
    const pl = library.createPlaylist('Prova di resistenza');
    library.addToPlaylist(pl, tracks.map((t) => t.id));
    library.setSource(pl.id);
    log('inizio', { brani: tracks.length, minuti: cfg.soakMin, heap: heap(), nodi: nodes() });

    // ogni passaggio: stile a rotazione, poi una riga con l'esito
    const rows = [];
    let planned = null;
    am.on('change', () => { if (am.script) planned = am.script.style; });
    const orig = am.runTransition.bind(am);
    am.runTransition = async (fromId, toTrack, ...rest) => {
      const style = (am.style = STYLES[rows.length % STYLES.length]);
      const x0 = engine.xruns, s = performance.now();
      planned = null;
      let res = 'errore', err;
      try {
        res = await orig(fromId, toTrack, ...rest);
        return res;
      } catch (e) {
        err = e.message;
        throw e;
      } finally {
        const from = decks[fromId], to = decks[fromId === 'A' ? 'B' : 'A'];
        const row = { n: rows.length + 1, min: min(), stile: style, fatto: planned, esito: res, err, sec: Math.round((performance.now() - s) / 1000),
          brano: toTrack.title, nuovoSuona: to.playing, vecchioFermo: !from.playing, xruns: engine.xruns - x0, heap: heap(), nodi: nodes() };
        rows.push(row);
        log('passaggio', row);
        if (performance.now() > end && am.active) am.stop();   // tempo finito: l'ultimo passaggio è completo, il brano nuovo continua
      }
    };

    // ogni 10 s: il brano che suona va avanti? ogni 5 minuti una riga di stato
    const samples = [], stalls = [];
    let last = null, silent = 0;
    const watch = setInterval(() => {
      const d = ['A', 'B'].map((id) => decks[id]).find((x) => x.playing);
      if (!d) silent++;
      else if (last && last.d === d && last.track === d.track && Math.abs(d.time - last.time) < 1) { stalls.push({ min: min(), deck: d.id, t: d.time }); log('BRANO FERMO', stalls[stalls.length - 1]); }
      last = d ? { d, track: d.track, time: d.time } : null;
    }, 10000);
    const sample = () => {
      const s = { min: min(), heap: heap(), nodi: nodes(), xruns: engine.xruns, passaggi: rows.length };
      samples.push(s); log('stato', s);
    };
    const sampler = setInterval(sample, 300000);

    // l'automix si ferma a fine playlist: il brano che suona va in cima e si riparte da lì
    let rounds = 0, quick = 0;
    while (performance.now() < end) {
      const playing = ['A', 'B'].find((id) => decks[id].playing), ids = library.order();
      if (playing && ids && decks[playing].track && ids[0] !== decks[playing].track.id) library.moveInOrder(decks[playing].track.id, ids[0], false);
      const s = performance.now();
      await am.start('mix');
      rounds++;
      quick = performance.now() - s < 5000 ? quick + 1 : 0;
      if (quick >= 5) { log('L\'AUTOMIX NON PARTE: prova interrotta'); errors.push({ min: min(), msg: 'automix non parte' }); break; }
      await sleep(1000);
    }
    clearInterval(watch); clearInterval(sampler);
    am.stop();
    sample();
    decks.A.pause(); decks.B.pause();

    // memoria: il minimo della prima mezz'ora (dopo i primi 10 minuti) contro quello dell'ultima (il minimo toglie il rumore della pulizia)
    const lo = (arr) => (arr.length ? Math.min(...arr.map((x) => x.heap)) : null);
    const total = samples[samples.length - 1].min;
    const early = lo(samples.filter((x) => x.min >= 10 && x.min <= 40)), late = lo(samples.filter((x) => x.min >= total - 30));
    const failed = rows.filter((r) => r.esito !== 'done' || !r.nuovoSuona || !r.vecchioFermo);
    const styles = {};
    for (const r of rows) styles[r.fatto || r.stile] = (styles[r.fatto || r.stile] || 0) + 1;
    const report = {
      ok: !failed.length && !deaths.length && !stalls.length && !errors.length && engine.xruns === 0,
      minuti: total, giri: rounds, passaggi: rows.length, nonRiusciti: failed, stili: styles,
      xruns: engine.xruns, motoreChiuso: deaths, braniFermi: stalls, secondiSenzaMusica: silent * 10, erroriJs: errors,
      heapMB: { inizio: early, fine: late, max: Math.max(...samples.map((x) => x.heap)) },
      nodi: { inizio: samples[0] && samples[0].nodi, fine: samples[samples.length - 1].nodi },
      campioni: samples,
    };
    log('fine', { ok: report.ok, passaggi: rows.length, xruns: engine.xruns });
    return report;
  };
}
