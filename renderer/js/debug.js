// Registro di debug del programma. Spento di default: si accende con dsDebug.on() nella console degli strumenti
// di sviluppo (Ctrl+Shift+I) e resta acceso anche dopo il riavvio, finché non si fa dsDebug.off().
// Tiene gli ultimi 500 eventi: dsDebug.dump() li mostra come testo, dsDebug.copy() li copia negli appunti.
const KEY = 'ds.debug';
const MAX = 500;
const buf = [];
let on = false;
try { on = localStorage.getItem(KEY) === '1'; } catch { /* niente localStorage: resta spento */ }

export const isDebugOn = () => on;

// dlog('HID', 'play', { playing: true }): riga nel registro e in console, solo se il debug è acceso
export function dlog(cat, msg, data) {
  if (!on) return;
  const row = { t: Math.round(performance.now()), cat, msg, data: data === undefined ? undefined : snap(data) };
  buf.push(row);
  if (buf.length > MAX) buf.shift();
  console.log(`[${cat}] ${msg}`, data === undefined ? '' : row.data);
}

// copia "pulita" dei dati (niente riferimenti a oggetti vivi)
function snap(x) {
  try { return JSON.parse(JSON.stringify(x)); } catch { return String(x); }
}

function text() {
  return buf.map((r) => `${r.t} [${r.cat}] ${r.msg}${r.data !== undefined ? ' ' + JSON.stringify(r.data) : ''}`).join('\n');
}

export const dsDebug = {
  on() {
    on = true;
    try { localStorage.setItem(KEY, '1'); } catch { /* ignorato */ }
    console.log('debug acceso: dsDebug.dump() mostra il registro, dsDebug.copy() lo copia');
  },
  off() {
    on = false;
    try { localStorage.removeItem(KEY); } catch { /* ignorato */ }
    console.log('debug spento');
  },
  get enabled() { return on; },
  dump() { const t = text(); console.log(t || '(registro vuoto)'); return t; },
  copy() {
    const t = text();
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => console.log(`copiate ${buf.length} righe`), () => console.log('copia non riuscita: usa dsDebug.dump()'));
    return buf.length;
  },
  clear() { buf.length = 0; },
};

if (typeof window !== 'undefined') window.dsDebug = dsDebug;
