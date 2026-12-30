// Finestra "Comandi": elenco in tempo reale di quello che le console mandano (←) e di quello che Dawnset esegue (→).
import { cmdlog } from './cmdlog.js';
import * as i18n from './i18n.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hms = (t) => `${t.toLocaleTimeString('it-IT', { hour12: false })}.${String(t.getMilliseconds()).padStart(3, '0')}`;

const CSS = `
#cmdlog { width: min(900px, 94vw); height: min(640px, 88vh); padding: 0; border: 1px solid #444; background: #14161c; color: #ddd; border-radius: 8px; }
#cmdlog::backdrop { background: rgba(0,0,0,.55); }
#cmdlog .cl-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 14px; border-bottom: 1px solid #333; }
#cmdlog .cl-head h3 { margin: 0 auto 0 0; font-size: 15px; }
#cmdlog .cl-hint { margin: 6px 14px; font-size: 12px; opacity: .7; }
#cmdlog .cl-body { overflow: auto; height: calc(100% - 96px); padding: 0 14px 14px; }
#cmdlog table { width: 100%; border-collapse: collapse; font: 12px/1.5 Consolas, monospace; }
#cmdlog th { position: sticky; top: 0; background: #14161c; text-align: left; padding: 4px 6px; border-bottom: 1px solid #333; }
#cmdlog td { padding: 2px 6px; border-bottom: 1px solid #22252d; white-space: nowrap; }
#cmdlog td.txt { white-space: normal; }
#cmdlog tr.cl-in td:nth-child(2) { color: #7fd1ff; }
#cmdlog tr.cl-out td:nth-child(2) { color: #ffb86b; }
#cmdlog .cl-empty { padding: 20px; opacity: .6; }
`;

// crea la finestra (una sola volta) e restituisce { open() }
export function buildCmdLog() {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const dlg = document.createElement('dialog');
  dlg.id = 'cmdlog';
  dlg.innerHTML = `
    <div class="cl-head">
      <h3>${i18n.t('Comandi delle console')}</h3>
      <select id="cl-filter">
        <option value="all">${i18n.t('Tutti')}</option>
        <option value="in">${i18n.t('Ricevuti dalla console')}</option>
        <option value="out">${i18n.t('Eseguiti da Dawnset')}</option>
      </select>
      <label><input type="checkbox" id="cl-pause"> ${i18n.t('Pausa')}</label>
      <button type="button" id="cl-copy">${i18n.t('Copia')}</button>
      <button type="button" id="cl-clear">${i18n.t('Svuota')}</button>
      <button type="button" id="cl-close">${i18n.t('Chiudi')}</button>
    </div>
    <p class="cl-hint">${i18n.t('← ricevuto dalla console · → comando eseguito da Dawnset · ultimi 400 eventi, solo in memoria, più recenti in alto')}</p>
    <div class="cl-body">
      <table>
        <thead><tr><th>${i18n.t('Ora')}</th><th></th><th>${i18n.t('Origine')}</th><th>${i18n.t('Dettaglio')}</th></tr></thead>
        <tbody id="cl-rows"></tbody>
      </table>
    </div>`;
  document.body.appendChild(dlg);

  const tbody = dlg.querySelector('#cl-rows');
  let filter = 'all', paused = false, frame = 0;

  const render = () => {
    frame = 0;
    const list = cmdlog.all().filter((r) => filter === 'all' || r.dir === filter).reverse();
    tbody.innerHTML = list.length
      ? list.map((r) => `<tr class="cl-${r.dir}"><td>${hms(r.t)}</td><td>${r.dir === 'in' ? '←' : '→'}</td><td>${esc(r.src)}</td><td class="txt">${esc(r.text)}</td></tr>`).join('')
      : `<tr><td colspan="4" class="cl-empty">${i18n.t('Nessun comando ancora. Muovi o premi un tasto sulla console collegata.')}</td></tr>`;
  };

  // aggiornamento raggruppato per fotogramma: con molti comandi al secondo non si ridisegna a ogni evento
  cmdlog.subscribe(() => {
    if (!dlg.open || paused || frame) return;
    frame = requestAnimationFrame(render);
  });

  dlg.querySelector('#cl-filter').addEventListener('change', (e) => { filter = e.target.value; render(); });
  dlg.querySelector('#cl-pause').addEventListener('change', (e) => { paused = e.target.checked; if (!paused) render(); });
  dlg.querySelector('#cl-copy').addEventListener('click', () => {
    const text = cmdlog.text();
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
  });
  dlg.querySelector('#cl-clear').addEventListener('click', () => cmdlog.clear());
  dlg.querySelector('#cl-close').addEventListener('click', () => dlg.close());

  return {
    open() { render(); if (!dlg.open) dlg.showModal(); },
  };
}
