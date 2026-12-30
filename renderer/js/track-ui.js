// SCHEDA DEL BRANO (tasto destro sulla riga della libreria): titolo, artista, album, genere, anno, voto e commento.
// Si salva nella libreria di Dawnset: il file del brano non viene toccato.
import { $, escapeHtml, toast } from './util.js';
import { removeAutoCues } from './hotcues.js';
import * as i18n from './i18n.js';   // «t» qui è il brano: le frasi passano per i18n.t

export const stars = (n) => [1, 2, 3, 4, 5].map((i) => `<i data-rate="${i}"${i <= (n || 0) ? ' class="on"' : ''}>★</i>`).join('');

export function openTrack(library, t) {
  const box = document.createElement('dialog');
  box.className = 'setlist track-card';
  const field = (k, label, extra = '') => `<label><span>${label}</span><input data-s="${k}" type="text" maxlength="300" value="${escapeHtml(String(t[k] ?? ''))}" ${extra}></label>`;
  box.innerHTML = `<h2>${i18n.t('Scheda del brano')}</h2>
    ${field('title', i18n.t('Titolo'))}${field('artist', i18n.t('Artista'))}${field('album', i18n.t('Album'))}${field('genre', i18n.t('Genere'), 'list="track-genres"')}${field('year', i18n.t('Anno'), 'inputmode="numeric"')}
    <label><span>${i18n.t('Voto')}</span><b class="stars">${stars(t.rating)}</b></label>
    <label><span>${i18n.t('Commento')}</span><textarea data-s="comment" rows="3" maxlength="1000">${escapeHtml(t.comment || '')}</textarea></label>
    <datalist id="track-genres">${library.genres().map((g) => `<option value="${escapeHtml(g)}">`).join('')}</datalist>
    ${t.autoCues?.some((i) => t.hotcues?.[i] != null) ? `<p class="hint">${i18n.t('Hot cue messi da Dawnset dalle parti del brano.')} <button type="button" class="tbtn" data-s="auto-off">${i18n.t('Togli i cue automatici')}</button></p>` : ''}
    <p class="hint">${i18n.t('Le modifiche restano in Dawnset: il file non viene toccato.')}</p>
    <div class="up-actions"><button type="button" class="tbtn" data-s="cancel">${i18n.t('Annulla')}</button><button type="button" class="tbtn primary" data-s="ok">${i18n.t('Salva')}</button></div>`;
  library.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
  const el = (k) => $(`[data-s="${k}"]`, box), row = $('.stars', box);
  let rating = t.rating || 0;
  row.addEventListener('click', (e) => {
    const n = +e.target.dataset?.rate;
    if (!n) return;
    rating = n === rating ? 0 : n;   // di nuovo la stessa stella: senza voto
    row.innerHTML = stars(rating);
  });
  el('cancel').addEventListener('click', () => box.close());
  el('auto-off')?.addEventListener('click', (e) => {
    const slots = removeAutoCues(t);
    library.emit('autocues-off', t, slots);
    library.persist();
    e.target.closest('p').remove();
    toast(slots.length ? i18n.t('Cue automatici tolti: non torneranno su questo brano') : i18n.t('Nessun cue automatico da togliere'));
  });
  el('ok').addEventListener('click', () => {
    const v = (k) => el(k).value.trim(), year = /^\d{4}$/.test(v('year')) ? +v('year') : undefined;
    library.edit(t, { title: v('title') || t.title, artist: v('artist'), album: v('album') || undefined, genre: v('genre') || undefined, year, rating: rating || undefined, comment: v('comment') || undefined });
    box.close();
  });
  box.addEventListener('close', () => box.remove());
  box.showModal();
}
