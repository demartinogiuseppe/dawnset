// ffmpeg installato dall'app, quando sul PC non c'è: si propone all'avvio (senza, i brani non si leggono). yt-dlp no:
// è dell'utente e si sceglie nelle impostazioni.
import { cornerBox, errMsg, escapeHtml, toast } from './util.js';
import { t } from './i18n.js';

const ABOUT = {
  ffmpeg: ['120 MB', t('legge i brani e salva le registrazioni. Senza, i brani non si caricano sui deck.')],
};

export function buildToolsUI(app) {
  const api = window.api.tools;
  const { box, show, fill, paint } = cornerBox();
  let missing = new Set();   // vuoto finché non lo si è chiesto: chi carica un brano intanto prova lo stesso
  let job = null;            // { names, promise, end, running }: proposta aperta o installazione in corso
  api.onProgress(paint);

  const check = async () => { missing = new Set(await api.missing()); return missing; };

  function offer() {
    const { names } = job;
    fill(t('Installare {names}?', { names: names.join(' e ') }),
      `<p class="hint">${names.length > 1 ? t('Dawnset ha bisogno di due programmi gratuiti che su questo PC non ci sono: li scarica da GitHub e li tiene in una cartella sua.')
        : t('Dawnset ha bisogno di un programma gratuito che su questo PC non c\'è: lo scarica da GitHub e lo tiene in una cartella sua.')}</p>
       ${names.map((n) => `<p class="hint"><b>${n}</b> (${ABOUT[n][0]}): ${ABOUT[n][1]}</p>`).join('')}`,
      [[t('Non ora'), () => finish(false)], [t('Installa'), run, true]]);
  }
  function finish(ok) { box.close(); const j = job; job = null; j.end(ok); }

  async function run() {
    const { names } = job;
    job.running = true;
    fill(t('Installo {names}', { names: names.join(' e ') }), `<progress max="100" value="0"></progress><p class="hint">${t('Preparo…')}</p>`,
      [[t('Annulla'), () => api.cancel()], [t('Nascondi'), () => box.close()]]);
    try {
      const ok = await api.install(names);
      await check();
      toast(ok ? t('{names}: pronto', { names: names.join(' e ') }) : t('Installazione annullata'));
      if (ok && names.includes('ffmpeg')) app.library.readTags();   // titoli e generi dei brani aggiunti prima
      finish(ok);
    } catch (e) {
      job.running = false;
      fill(t('{names}: installazione non riuscita', { names: names.join(' e ') }), `<p class="hint">${escapeHtml(errMsg(e))}</p>`, [[t('Chiudi'), () => finish(false)], [t('Riprova'), run, true]]);
    }
  }

  // true quando i programmi chiesti ci sono (installandoli se serve), false se si rinuncia
  async function need(...names) {
    const todo = names.filter((n) => missing.has(n));
    if (!todo.length) return true;
    if (!job) { job = { names: todo, running: false }; job.promise = new Promise((r) => { job.end = r; }); offer(); }
    else if (!job.running && todo.some((n) => !job.names.includes(n))) { job.names = Object.keys(ABOUT).filter((n) => job.names.includes(n) || todo.includes(n)); offer(); }
    show();
    return (await job.promise) ? need(...names) : false;
  }

  return { need, check, has: (n) => !missing.has(n), get missing() { return [...missing]; } };
}
