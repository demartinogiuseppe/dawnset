// Finestra delle PLAYLIST INTELLIGENTI: nome, regole, ordine e numero massimo di brani; il conteggio si aggiorna mentre si scrive.
import { $, escapeHtml, toast } from './util.js';
import { keyName } from './analysis-core.js';
import { FIELDS, OPS, ORDERS, KEYS, complete, playStats, smartTracks } from './smart.js';
import { t } from './i18n.js';

const options = (list, on) => list.map(([v, l]) => `<option value="${v}"${v === on ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('');

// p = playlist da modificare; null = nuova
export function openSmart(library, p = null) {
  const s = structuredClone(p?.smart || { match: 'all', rules: [{ field: 'genre', op: 'has', value: '' }], order: 'added', limit: 0 });
  const stats = playStats(library.history), box = document.createElement('dialog');
  box.className = 'setlist smart';
  box.innerHTML = `<h2>${p ? t('Regole della playlist') : t('Nuova playlist intelligente')}</h2>
    <div class="set-row"><input data-s="name" type="text" maxlength="60" placeholder="${t('Nome della playlist')}" value="${escapeHtml(p?.name || '')}"></div>
    <div class="set-row"><span>${t('Brani che rispettano')}</span><select data-s="match">${options([['all', t('tutte le regole')], ['any', t('almeno una regola')]], s.match)}</select></div>
    <div class="rules"></div>
    <div class="set-row"><button type="button" class="tbtn" data-s="add">${t('+ Regola')}</button></div>
    <div class="set-row"><span>${t('Ordine')}</span><select data-s="order">${options(Object.entries(ORDERS), s.order)}</select><span>${t('Al massimo')}</span><input data-s="limit" type="number" min="1" placeholder="${t('tutti')}" value="${s.limit || ''}"><span>${t('brani')}</span></div>
    <datalist id="smart-genres">${library.genres().map((g) => `<option value="${escapeHtml(g)}">`).join('')}</datalist>
    <p class="hint"></p>
    <div class="up-actions"><button type="button" class="tbtn" data-s="cancel">${t('Annulla')}</button><button type="button" class="tbtn primary" data-s="ok">${p ? t('Salva') : t('Crea')}</button></div>`;
  library.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
  const el = (k) => $(`[data-s="${k}"]`, box), rules = $('.rules', box);

  const value = (r) => {
    const type = FIELDS[r.field][1], inp = (k, extra = '') => `<input data-k="${k}" ${extra} value="${escapeHtml(String(r[k] ?? ''))}">`;
    if (type === 'pick') return `<select data-k="value">${options([['local', t('Locale')], ['youtube', 'YouTube'], ['audius', 'Audius'], ['jamendo', 'Jamendo']], r.value)}</select>`;
    if (type === 'key') return `<select data-k="value">${options([...KEYS].map(([c, k]) => [c, `${c} · ${keyName(k)}`]), r.value)}</select>`;
    if (type === 'text') return inp('value', `type="text" maxlength="100"${r.field === 'genre' ? ' list="smart-genres"' : ''}`);
    return inp('value', 'type="number" step="any" min="0"') + (r.op === 'between' ? `<span>${t('e')}</span>${inp('value2', 'type="number" step="any" min="0"')}` : '');
  };
  const count = () => {
    s.match = el('match').value; s.order = el('order').value; s.limit = Math.max(0, Math.floor(+el('limit').value) || 0);
    const n = smartTracks(s, library.tracks, stats).length;
    $('.hint', box).textContent = s.rules.some(complete) ? (n === 1 ? t('1 brano adesso. La playlist si aggiorna da sola.') : t('{n} brani adesso. La playlist si aggiorna da sola.', { n })) : t('Completa almeno una regola.');
  };
  const draw = () => {
    rules.innerHTML = s.rules.map((r, i) => `<div class="set-row" data-i="${i}"><select data-k="field">${options(Object.entries(FIELDS).map(([k, [l]]) => [k, l]), r.field)}</select>
      <select data-k="op">${options(OPS[FIELDS[r.field][1]], r.op)}</select>${value(r)}<button type="button" class="tbtn" data-x="1" title="${t('Togli la regola')}"${s.rules.length < 2 ? ' disabled' : ''}>✕</button></div>`).join('');
    count();
  };
  const first = (type) => (type === 'pick' ? 'local' : type === 'key' ? '8A' : '');
  rules.addEventListener('input', (e) => {
    const r = s.rules[+e.target.closest('[data-i]').dataset.i], k = e.target.dataset.k, was = FIELDS[r.field][1];
    r[k] = e.target.value;
    if (k === 'field') {
      const type = FIELDS[r.field][1];
      if (type !== was) { r.op = OPS[type][0][0]; r.value = first(type); delete r.value2; }
    }
    if (k === 'field' || k === 'op') draw(); else count();
  });
  rules.addEventListener('click', (e) => {
    if (!e.target.closest('[data-x]')) return;
    s.rules.splice(+e.target.closest('[data-i]').dataset.i, 1);
    draw();
  });
  for (const k of ['match', 'order', 'limit']) el(k).addEventListener('input', count);
  el('add').addEventListener('click', () => { s.rules.push({ field: 'bpm', op: 'min', value: '' }); draw(); });
  el('cancel').addEventListener('click', () => box.close());
  el('ok').addEventListener('click', () => {
    s.rules = s.rules.filter(complete);
    if (!s.rules.length) { s.rules = [{ field: 'genre', op: 'has', value: '' }]; draw(); toast(t('Completa almeno una regola'), 'error'); return; }
    library.saveSmart(p, el('name').value.trim(), s);
    box.close();
  });
  box.addEventListener('close', () => box.remove());
  draw();
  box.showModal();
}
