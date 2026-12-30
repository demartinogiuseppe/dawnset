// Finestra IMPORTA: quali playlist (e se tutta la collezione) prendere dai file di rekordbox o M3U appena letti.
import { $, escapeHtml, toast } from './util.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

export function openImport(library, data) {
  if (!data.tracks.length) { toast(i18n.t('Nel file non ci sono brani che si possono importare'), 'error'); return; }
  const inLists = new Set(data.playlists.flatMap((p) => p.items));
  const known = new Set(library.tracks.map((t) => t.path.toLowerCase()));
  const box = document.createElement('dialog');
  box.className = 'setlist import';
  box.innerHTML = `<h2>${i18n.t('Importa nella libreria')}</h2>
    <div class="set-list">
      ${inLists.size < data.tracks.length ? `<label><input type="checkbox" data-s="all" checked>${i18n.t('Tutta la collezione')} <span>${data.tracks.length === 1 ? i18n.t('1 brano') : i18n.t('{n} brani', { n: data.tracks.length })}</span></label>` : ''}
      ${data.playlists.map((p, i) => `<label><input type="checkbox" data-i="${i}" checked>${escapeHtml(p.name)} <span>${p.items.length}</span></label>`).join('')}</div>
    <p class="hint" data-s="count"></p>
    <p class="hint">${i18n.t('Dei brani che hai già si completa solo quello che manca: BPM, cue e voti messi in Dawnset non si toccano.')}${data.skipped ? ` ${data.skipped === 1 ? i18n.t('Lasciati fuori 1 brano in streaming o senza file.') : i18n.t('Lasciati fuori {n} brani in streaming o senza file.', { n: data.skipped })}` : ''}</p>
    <div class="up-actions">${data.playlists.length > 1 ? `<button type="button" class="tbtn" data-s="none">${i18n.t('Togli tutte le playlist')}</button>` : ''}<button type="button" class="tbtn" data-s="cancel">${i18n.t('Annulla')}</button><button type="button" class="tbtn primary" data-s="ok">${i18n.t('Importa')}</button></div>`;
  library.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
  const el = (k) => $(`[data-s="${k}"]`, box);
  const lists = () => [...box.querySelectorAll('[data-i]:checked')].map((c) => data.playlists[+c.dataset.i]);
  const wanted = () => (el('all')?.checked ? data.tracks.map((_, i) => i) : [...new Set(lists().flatMap((p) => p.items))]);
  const count = () => {
    const w = wanted(), old = w.filter((i) => known.has(data.tracks[i].path.toLowerCase())).length, fresh = w.length - old, pl = lists().length;
    el('count').textContent = `${fresh === 1 ? i18n.t('1 brano nuovo') : i18n.t('{n} brani nuovi', { n: fresh })}, ${i18n.t('{n} già in Dawnset', { n: old })}, ${pl === 1 ? i18n.t('1 playlist') : i18n.t('{n} playlist', { n: pl })}.`;
    el('ok').disabled = !w.length;
  };
  box.addEventListener('change', count);
  el('none')?.addEventListener('click', () => { for (const c of box.querySelectorAll('[data-i]')) c.checked = false; count(); });
  el('cancel').addEventListener('click', () => box.close());
  el('ok').addEventListener('click', () => { const w = wanted(), l = lists(); box.close(); library.applyImport(data, w, l); });
  box.addEventListener('close', () => box.remove());
  count();
  box.showModal();
}
