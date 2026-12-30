// Finestra SCALETTA (dalla Cronologia): si sceglie la serata, si tolgono i brani che non c'entrano, poi si copia o si salva.
import { $, errMsg, escapeHtml, toast } from './util.js';
import { sessions, clock, name, toText, toCsv, toCredits } from './setlist.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

export function openSetlist(library) {
  const list = sessions(library.history, (id) => library.get(id));
  if (!list.length) { toast(i18n.t('La cronologia è vuota: la scaletta si riempie mentre suoni')); return; }
  const box = document.createElement('dialog');
  box.className = 'setlist';
  const day = (t) => new Date(t).toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  box.innerHTML = `<h2>${i18n.t('Scaletta')}</h2>
    <div class="set-row"><select data-s="when">${list.map((s, i) => `<option value="${i}">${day(s.at)} · ${clock(s.at)}–${clock(s.to)} · ${s.rows.length === 1 ? i18n.t('1 brano') : i18n.t('{n} brani', { n: s.rows.length })}</option>`).join('')}</select>
      <select data-s="what" title="${i18n.t('Crediti: artista, licenza e link di ogni brano, come chiedono Creative Commons e Audius')}"><option value="list">${i18n.t('Scaletta')}</option><option value="credits">${i18n.t('Crediti')}</option></select>
      <select data-s="times"><option value="clock">${i18n.t("Con l'ora")}</option><option value="start">${i18n.t("Con il tempo dall'inizio")}</option><option value="">${i18n.t('Senza orari')}</option></select></div>
    <div class="set-list"></div>
    <p class="hint"></p>
    <div class="up-actions"><button type="button" class="tbtn" data-s="copy">${i18n.t('Copia')}</button><button type="button" class="tbtn primary" data-s="save">${i18n.t('Salva…')}</button><button type="button" class="tbtn" data-s="close">${i18n.t('Chiudi')}</button></div>`;
  library.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
  const el = (k) => $(`[data-s="${k}"]`, box), rows = $('.set-list', box);
  const session = () => list[+el('when').value];
  const draw = () => {
    const { rows: r } = session(), short = r.filter((x) => x.short).length;
    rows.innerHTML = r.map((x, i) => `<label><input type="checkbox" data-i="${i}"${x.short ? '' : ' checked'}><span>${clock(x.at)}</span> ${escapeHtml(name(x.track))}</label>`).join('');
    $('.hint', box).textContent = short ? (short === 1 ? i18n.t('Un brano suonato meno di 45 secondi: è già tolto, spuntalo per rimetterli.') : i18n.t('{n} brani suonati meno di 45 secondi: sono già tolti, spuntali per rimetterli.', { n: short })) : i18n.t('Togli la spunta ai brani che non vuoi nella scaletta.');
  };
  const chosen = () => { const { rows: r } = session(); return [...rows.querySelectorAll('input:checked')].map((c) => r[+c.dataset.i]); };
  const withRows = (fn) => async () => {
    const r = chosen();
    if (!r.length) { toast(i18n.t('Scegli almeno un brano'), 'error'); return; }
    try { await fn(r); } catch (e) { toast(i18n.t('Scaletta non salvata: {err}', { err: errMsg(e) }), 'error'); }
  };
  const credits = () => el('what').value === 'credits';
  const text = (r) => (credits() ? toCredits(r) : toText(r, el('times').value));
  el('what').addEventListener('change', () => { el('times').disabled = credits(); });
  el('when').addEventListener('change', draw);
  el('copy').addEventListener('click', withRows(async (r) => { await window.api.copyText(text(r)); toast(credits() ? i18n.t('Crediti copiati: ora puoi incollarli') : i18n.t('Scaletta copiata: ora puoi incollarla')); }));
  el('save').addEventListener('click', withRows(async (r) => {
    const d = new Date(session().at), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const p = await window.api.saveSetlist({ name: `${credits() ? i18n.t('Crediti') : i18n.t('Scaletta')} ${date}`, txt: text(r), csv: toCsv(r) });
    if (p) { toast(i18n.t('Scaletta salvata in {file}', { file: p })); box.close(); }
  }));
  el('close').addEventListener('click', () => box.close());
  box.addEventListener('close', () => box.remove());
  draw();
  box.showModal();
}
