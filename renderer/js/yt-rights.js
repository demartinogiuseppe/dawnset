// Prima che un brano arrivi da YouTube nella libreria, l'utente conferma di avere i diritti su quel brano (testo
// approvato il 2026-12-26). Un brano: col suo titolo; un import di playlist: una volta sola, col numero dei brani.
import { escapeHtml } from './util.js';
import * as i18n from './i18n.js';

export function rightsText({ title, count }) {
  const many = count > 1;
  return {
    head: many ? i18n.t('Prima di aggiungere questi brani') : i18n.t('Prima di aggiungere questo brano'),
    body: [
      many ? i18n.t('Stai per scaricare da YouTube {count} brani nella tua libreria.', { count }) : i18n.t('Stai per scaricare da YouTube «{title}» nella tua libreria.', { title }),
      many
        ? i18n.t("Puoi farlo solo se hai tutti i diritti necessari su questi brani: perché è opera tua, perché è distribuito con una licenza che lo consente, oppure perché il titolare dei diritti ti ha dato il permesso. Scaricare o diffondere musica protetta senza autorizzazione viola il diritto d'autore (in Italia, legge 633/1941) e danneggia gli artisti: non favorire la pirateria. Per suonare un brano in pubblico servono anche le licenze per l'esecuzione pubblica.")
        : i18n.t("Puoi farlo solo se hai tutti i diritti necessari su questo brano: perché è opera tua, perché è distribuito con una licenza che lo consente, oppure perché il titolare dei diritti ti ha dato il permesso. Scaricare o diffondere musica protetta senza autorizzazione viola il diritto d'autore (in Italia, legge 633/1941) e danneggia gli artisti: non favorire la pirateria. Per suonare un brano in pubblico servono anche le licenze per l'esecuzione pubblica."),
      i18n.t("yt-dlp è un programma tuo: Dawnset non ospita, non fornisce e non controlla i contenuti che scarichi, e la responsabilità di come li usi è solo tua. Nei limiti consentiti dalla legge, Dawnset e il suo autore declinano ogni responsabilità per usi impropri o illegali dell'applicazione."),
    ],
  };
}

// apre la conferma nel documento dato (scheda e libreria possono stare in una finestra loro): true solo con
// "Ho i diritti, aggiungi"; Annulla o Esc → false
export function confirmRights(doc, what) {
  const t = rightsText(what);
  const box = doc.createElement('dialog');
  box.className = 'setlist yt-rights';
  box.innerHTML = `<h2>${escapeHtml(t.head)}</h2>
    ${t.body.map((p) => `<p class="hint">${escapeHtml(p)}</p>`).join('')}
    <div class="up-actions"><button type="button" class="tbtn" data-r="no">${i18n.t('Annulla')}</button><button type="button" class="tbtn primary" data-r="yes">${i18n.t('Ho i diritti, aggiungi')}</button></div>`;
  doc.body.append(box);
  return new Promise((resolve) => {
    let yes = false;
    box.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]')?.dataset.r;
      if (!r) return;
      yes = r === 'yes';
      box.close();
    });
    box.addEventListener('close', () => { box.remove(); resolve(yes); });
    box.showModal();
    box.querySelector('[data-r="no"]').focus();   // Invio per sbaglio non conferma
  });
}
