// SCHEDA DELL'HOT CUE (tasto destro sul pad): nome, colore fra gli 8 dei pad, cancellazione.
import { $, $$, escapeHtml, fmtTime, toast } from './util.js';
import { HOTCUE_COLORS, HOTCUE_NAMES, cueColor } from './hotcues.js';
import { t } from './i18n.js';

export function openHotcue(deck, i) {
  if (!deck.track || deck.hotcues[i] == null) return;
  const track = deck.track, tag = deck.hotcueTags[i], box = document.createElement('dialog');
  let color = cueColor(tag, i);
  box.className = 'setlist track-card hotcue-card';
  box.innerHTML = `<h2>Hot cue ${HOTCUE_NAMES[i]} · ${fmtTime(deck.hotcues[i])}</h2>
    <label><span>${t('Nome')}</span><input data-s="name" type="text" maxlength="40" value="${escapeHtml(tag?.name || '')}"></label>
    <div class="hc-row"><span>${t('Colore')}</span><div class="hc-colors">${HOTCUE_COLORS.map((c, k) => `<button type="button" data-color="${k}" style="--hc:${c}" aria-label="${t('Colore {n}', { n: k + 1 })}"></button>`).join('')}</div></div>
    <div class="up-actions"><button type="button" class="tbtn hc-del" data-s="del">${t('Cancella hot cue')}</button><button type="button" class="tbtn" data-s="cancel">${t('Annulla')}</button><button type="button" class="tbtn primary" data-s="ok">${t('Salva')}</button></div>`;
  document.body.append(box);
  const el = (k) => $(`[data-s="${k}"]`, box);
  const mark = () => $$('[data-color]', box).forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.color === color)));
  // da console si può cambiare brano o cancellare il punto mentre la scheda è aperta
  const apply = (fn) => {
    if (deck.track === track && deck.hotcues[i] != null) fn(); else toast(t('L\'hot cue non c\'è più: niente da salvare'), 'error');
    box.close();
  };
  const save = () => apply(() => deck.setHotcueTag(i, { name: el('name').value, color }));
  $('.hc-colors', box).addEventListener('click', (e) => { const b = e.target.closest('[data-color]'); if (b) { color = +b.dataset.color; mark(); } });
  el('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  el('cancel').addEventListener('click', () => box.close());
  el('del').addEventListener('click', () => apply(() => deck.clearHotcue(i)));
  el('ok').addEventListener('click', save);
  box.addEventListener('close', () => box.remove());
  mark();
  box.showModal();
  el('name').select();
}
