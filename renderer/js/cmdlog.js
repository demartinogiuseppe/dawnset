// Registro dei comandi delle console: quello che arriva dalle console (in) e quello che Dawnset esegue (out).
// Sempre attivo, solo in memoria: gli ultimi 400 eventi. La finestra si apre dal pulsante "Comandi" in alto.
const MAX = 400;
const rows = [];
const subs = new Set();
let seq = 0;

export const cmdlog = {
  // { src: 'MIDI' | 'HID Mk1', dir: 'in' | 'out', text } — text è il testo leggibile della riga
  add(ev) {
    rows.push({ n: ++seq, t: new Date(), ...ev });
    if (rows.length > MAX) rows.shift();
    for (const f of subs) f();
  },
  all() { return rows.slice(); },
  clear() { rows.length = 0; for (const f of subs) f(); },
  subscribe(f) { subs.add(f); return () => subs.delete(f); },
  text() {
    return rows.map((r) => `${r.t.toLocaleTimeString('it-IT')} ${r.dir === 'in' ? '←' : '→'} [${r.src}] ${r.text}`).join('\n');
  },
};

// origine leggibile di un comando: "hid." viene dalla console Mk1 in HID, il resto dal controller MIDI
export const srcOf = (sig) => (String(sig).startsWith('hid.') ? 'HID Mk1' : 'MIDI');
