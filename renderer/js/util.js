export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const mediaUrl = (p) => `app://local/media?p=${encodeURIComponent(p)}`;

export function fmtTime(s) {
  if (!isFinite(s)) s = 0;
  const neg = s < 0;
  const tenths = Math.floor(Math.abs(s) * 10);
  const m = Math.floor(tenths / 600);
  const sec = Math.floor((tenths % 600) / 10);
  return `${neg ? '-' : ''}${m}:${String(sec).padStart(2, '0')}.${tenths % 10}`;
}

export function fmtDuration(s) {
  if (!s || !isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Emitter {
  constructor() { this._ev = {}; }
  on(ev, fn) { (this._ev[ev] ||= []).push(fn); return () => { this._ev[ev] = this._ev[ev].filter((f) => f !== fn); }; }
  emit(ev, ...args) { for (const fn of this._ev[ev] || []) fn(...args); }
}

// "Artista - Titolo.mp3" -> { artist, title }
export function parseName(p) {
  const base = p.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  const i = base.indexOf(' - ');
  return i > 0 ? { artist: base.slice(0, i).trim(), title: base.slice(i + 3).trim() } : { artist: '', title: base };
}

// pagine in cui mostrare gli avvisi: la console e i pannelli staccati (panels.js)
export const toastDocs = new Set([document]);
let toastTimer = null;
export function toast(msg, type = 'info') {
  if (type === 'error') console.error('[avviso]', msg);   // finisce nel registro errori
  const els = [...toastDocs].map((d) => d.getElementById('toast')).filter(Boolean);
  for (const el of els) { el.textContent = msg; el.className = `show ${type}`; }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { for (const el of els) el.className = ''; }, type === 'error' ? 6000 : 3000);
}

// Messaggio d'errore IPC ripulito ("Error invoking remote method 'x': Error: msg" -> "msg")
export const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Riquadro in basso a destra che non blocca la console. fill(titolo, corpo, [[pulsante, azione, principale]]);
// paint({ pct, text }) muove la barra di avanzamento, se il corpo ne ha una
export function cornerBox() {
  const box = document.createElement('dialog');
  box.className = 'update-box';
  document.body.append(box);
  // show() mette il fuoco sul primo pulsante: tolto, altrimenti la barra spaziatrice lo premerebbe al posto di PLAY
  const show = () => { if (!box.open) box.show(); document.activeElement?.blur(); };
  const fill = (title, body, buttons) => {
    box.innerHTML = `<h2>${title}</h2>${body}<div class="up-actions"></div>`;
    for (const [label, fn, main] of buttons) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `tbtn${main ? ' primary' : ''}`, textContent: label });
      b.addEventListener('click', fn);
      $('.up-actions', box).append(b);
    }
    show();
  };
  const paint = (p) => { const bar = $('progress', box); if (bar) { bar.value = p.pct; setText($('p', box), `${Math.round(p.pct)}% · ${p.text}`); } };
  return { box, show, fill, paint };
}

// Imposta una classe solo se cambia (evita lavoro di stile inutile nel ciclo di disegno)
export function setClass(el, cls, on) {
  if (el.classList.contains(cls) !== !!on) el.classList.toggle(cls, !!on);
}

export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}
