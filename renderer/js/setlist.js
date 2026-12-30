// Scaletta di una serata dalla cronologia. La cronologia è un elenco unico { id, at, end }: una pausa di più di 3 ore
// fra un brano e l'altro separa due serate. end è quando il deck si è fermato (manca nelle cronologie vecchie).
import { camelot } from './analysis-core.js';
import { gigUse, OML_URL } from './streaming.js';

export const GAP = 3 * 3600e3;
const SHORT = 45e3;   // suonato meno di così: probabilmente una prova in cuffia

// serate, dalla più recente: { at, to, rows: [{ track, at, short }] }
export function sessions(history, get) {
  const out = [];
  let prev = -Infinity, last = null;
  for (const h of history) {
    const track = get(h.id);
    if (h.at - prev > GAP) { out.push({ at: h.at, to: h.at, rows: [] }); last = null; }
    prev = h.at;
    const s = out[out.length - 1];
    s.to = Math.max(s.to, h.end || h.at);
    if (!track) continue;
    if (last && last.track === track) { last.short &&= isShort(h); continue; }   // ricaricato subito: una riga sola
    s.rows.push((last = { track, at: h.at, short: isShort(h) }));
  }
  return out.filter((s) => s.rows.length).reverse();
}
export const isShort = (h) => !!h.end && h.end - h.at < SHORT;

const two = (n) => String(n).padStart(2, '0');
export const clock = (t) => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const since = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}`; };
export const name = (t) => (t.artist ? `${t.artist} - ${t.title}` : t.title);

// times: 'clock' = ora vera, 'start' = dall'inizio (il primo brano è 0:00), '' = senza
export function toText(rows, times) {
  return rows.map((r, i) => `${two(i + 1)}. ${times === 'clock' ? `${clock(r.at)}  ` : times === 'start' ? `${since(r.at - rows[0].at)}  ` : ''}${name(r.track)}`).join('\r\n') + '\r\n';
}

const SOURCE = { jamendo: 'Jamendo', audius: 'Audius', youtube: 'YouTube' };
const link = (t) => (t.source === 'audius' && /^\//.test(t.permalink || '') ? `https://audius.co${t.permalink}` : t.permalink || '');

// crediti della serata: chi ha fatto cosa e con che licenza, come chiedono Creative Commons e Audius. I brani locali
// solo con il nome
export function toCredits(rows) {
  return `Crediti musicali\r\n${rows.map(({ track: t }, i) => {
    const g = gigUse(t), lic = g.label && `${g.label}${t.source === 'audius' && !t.license ? ` (${OML_URL})` : t.source === 'jamendo' ? ` (${t.license})` : ''}`;
    return [`${two(i + 1)}. ${name(t)}`, t.source === 'audius' && t.artist && `© ${t.artist}`, SOURCE[t.source], lic, link(t)].filter(Boolean).join(' · ');
  }).join('\r\n')}\r\n`;
}

// per Excel in italiano: punto e virgola, e il segno d'inizio che gli fa capire gli accenti
export function toCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+@-]/.test(s)) s = `'${s}`;   // un titolo che comincia così diventerebbe una formula
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['N', 'Ora', "Dall'inizio", 'Artista', 'Titolo', 'Album', 'Genere', 'Anno', 'BPM', 'Tonalità', 'Fonte', 'Licenza', 'Link', 'Serate a pagamento']];
  rows.forEach(({ track: t, at }, i) => {
    const g = gigUse(t);
    lines.push([i + 1, clock(at), since(at - rows[0].at), t.artist, t.title, t.album, t.genre, t.year, t.bpm ? t.bpm.toFixed(1).replace('.', ',') : '', camelot(t.key),
      SOURCE[t.source] || 'Locale', g.label, link(t), g.ok === null ? '' : g.ok ? 'sì' : 'no']);
  });
  return '\ufeff' + lines.map((l) => l.map(cell).join(';')).join('\r\n') + '\r\n';
}
