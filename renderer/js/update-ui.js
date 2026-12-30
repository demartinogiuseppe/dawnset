// Avviso di una nuova versione: riquadro in basso a destra che non blocca la console. Scarica e installa solo se
// l'utente lo chiede; il riavvio aspetta che i deck siano fermi e che non si stia registrando.
import { $, errMsg, escapeHtml, setText, toast } from './util.js';
import { t } from './i18n.js';

const SKIP_KEY = 'ds.updateSkip';
// le note di GitHub arrivano in HTML: se ne mostra solo il testo
const plain = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent.trim();

export function buildUpdateUI(app) {
  const box = document.createElement('dialog');
  box.className = 'update-box';
  document.body.append(box);
  let busy = false;   // scaricamento in corso o già finito: l'avviso non si rifà da capo

  // show() mette il fuoco sul primo pulsante: tolto, altrimenti la barra spaziatrice lo premerebbe al posto di PLAY
  const show = () => { if (!box.open) box.show(); document.activeElement?.blur(); };
  const inUse = () => (Object.values(app.decks).some((d) => d.playing) ? t('Ferma i deck prima di riavviare')
    : $('#btn-rec').classList.contains('on') ? t('Ferma la registrazione prima di riavviare') : '');

  function offer(u) {
    const notes = plain(u.notes);
    box.innerHTML = `<h2>${t('Dawnset {v} è disponibile', { v: escapeHtml(u.version) })}</h2>
      ${notes ? `<div class="up-notes">${escapeHtml(notes)}</div>` : ''}
      <div class="up-actions"><button type="button" class="tbtn" data-u="skip">${t('Salta questa versione')}</button><button type="button" class="tbtn" data-u="later">${t('Più tardi')}</button><button type="button" class="tbtn primary" data-u="get">${t('Scarica e installa')}</button></div>`;
    $('[data-u="skip"]', box).addEventListener('click', () => { try { localStorage.setItem(SKIP_KEY, u.version); } catch { /* non salvato */ } box.close(); });
    $('[data-u="later"]', box).addEventListener('click', () => box.close());
    $('[data-u="get"]', box).addEventListener('click', () => download(u));
    show();
  }

  async function download(u) {
    busy = true;
    box.innerHTML = `<h2>${t('Scarico Dawnset {v}', { v: escapeHtml(u.version) })}</h2><progress max="100" value="0"></progress><p class="hint">0%</p>`;
    const off = window.api.update.onProgress((p) => { $('progress', box).value = p; setText($('p', box), `${Math.round(p)}%`); });
    try {
      await window.api.update.download();
      box.innerHTML = `<h2>${t('Dawnset {v} è pronto', { v: escapeHtml(u.version) })}</h2><p class="hint">${t('Se non riavvii ora, si installa da solo quando chiudi l\'app.')}</p>
        <div class="up-actions"><button type="button" class="tbtn" data-u="later">${t('Alla chiusura')}</button><button type="button" class="tbtn primary" data-u="restart">${t('Riavvia ora')}</button></div>`;
      $('[data-u="later"]', box).addEventListener('click', () => box.close());
      $('[data-u="restart"]', box).addEventListener('click', () => {
        const why = inUse();
        if (why) toast(why, 'error'); else window.api.update.install();
      });
      show();
    } catch (e) {
      busy = false;
      box.close();
      toast(t('Aggiornamento non scaricato: {err}', { err: errMsg(e) }), 'error');
    } finally { off(); }
  }

  // manual: chiesto dalle impostazioni, quindi risponde sempre e ignora "Salta questa versione"
  return {
    async check(manual = false) {
      if (busy) { show(); return; }
      try {
        const u = await window.api.update.check();
        if (!u) { if (manual) toast(t('Hai già l\'ultima versione')); return; }
        let skip = null;
        try { skip = localStorage.getItem(SKIP_KEY); } catch { /* niente da saltare */ }
        if (manual || skip !== u.version) offer(u);
      } catch (e) {
        if (manual) toast(t('Controllo non riuscito: {err}', { err: errMsg(e) }), 'error');
      }
    },
  };
}
