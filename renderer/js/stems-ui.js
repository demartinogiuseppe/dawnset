// Installazione degli STEMS dall'app: riquadro in basso a destra che non blocca la console. Si apre dal pulsante STEMS
// di un deck o da "Audio e impostazioni"; nasconderlo non ferma l'installazione.
import { $, cornerBox, errMsg, escapeHtml, setText, toast } from './util.js';
import { t } from './i18n.js';

const gb = (n) => `${n.toLocaleString('it-IT', { maximumFractionDigits: 1 })} GB`;

export function buildStemsUI(app) {
  const api = window.api.stems;
  const { box, show, fill, paint } = cornerBox();
  let running = false;

  async function offer() {
    const p = await api.plan();
    if (running) return;
    const card = p.oldDriver ? t('Il driver della scheda {gpu} è troppo vecchio: aggiornalo dal sito NVIDIA prima di installare, altrimenti lavora il processore e ci vuole qualche minuto a brano.', { gpu: escapeHtml(p.gpu) })
      : p.gpu ? t('Lavorerà la scheda video {gpu}: di solito meno di un minuto a brano.', { gpu: escapeHtml(p.gpu) })
      : t('Non c\'è una scheda video NVIDIA adatta: lavorerà il processore, qualche minuto a brano.');
    const room = p.partial ? t('L\'installazione si era interrotta: riparte dalle parti già pronte.')
      : t('Da scaricare: {download}. Sul disco: {disk} (liberi {free}, per installare ne servono {need}).', { download: gb(p.download), disk: gb(p.disk), free: gb(p.free), need: gb(p.need) });
    const short = !p.partial && p.free < p.need;
    fill(p.partial ? t('Riprendere l\'installazione degli STEMS?') : t('Installare gli STEMS?'),
      `<p class="hint">${t('Separano voce, strumenti, basso e batteria di ogni brano. Dawnset scarica da solo tutto quello che serve; intanto puoi continuare a suonare.')}</p>
       <p class="hint">${card}</p><p class="hint">${short ? `⚠ ${t('Spazio insufficiente.')} ` : ''}${room}</p>`,
      [...(p.partial ? [[t('Cancella i file scaricati'), async () => { box.close(); await api.cancel(); toast(t('File degli STEMS cancellati')); }]] : []),
        [t('Non ora'), () => box.close()], ...(short ? [] : [[p.partial ? t('Riprendi') : t('Installa'), run, true]])]);
  }

  api.onInstall(paint);

  async function run() {
    if (running) return;
    running = true;
    fill(t('Installo gli STEMS'), `<progress max="100" value="0"></progress><p class="hint">${t('Preparo…')}</p>`, [
      [t('Annulla e cancella'), async (e) => { e.target.disabled = true; setText($('p', box), t('Annullo e cancello i file…')); await api.cancel(); }], [t('Nascondi'), () => box.close()]]);
    try {
      const r = await api.install();
      box.close();
      if (!r) { toast(t('Installazione degli STEMS annullata')); return; }
      await app.checkStems();
      toast(r.device === 'cuda' ? t('STEMS pronti: lavora la scheda video') : t('STEMS pronti: lavora il processore'));
      if (app.stemsAuto) for (const d of Object.values(app.decks)) d.separateStems();   // i brani già caricati
    } catch (e) {
      fill(t('STEMS non installati'), `<p class="hint">${escapeHtml(errMsg(e))}</p>`, [[t('Chiudi'), () => box.close()], [t('Riprova'), run, true]]);
    } finally { running = false; }
  }

  return {
    get running() { return running; },
    open() { if (running) show(); else offer().catch((e) => toast(errMsg(e), 'error')); },
  };
}
