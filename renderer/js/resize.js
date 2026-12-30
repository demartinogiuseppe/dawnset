// Sezioni ridimensionabili: maniglie (.split) tra le aree principali della finestra.
// Ogni maniglia cambia una variabile CSS sulla radice; le misure si ricordano in localStorage.
// Doppio clic su una maniglia: torna la misura predefinita.
const KEY = 'ds.layout';

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}
function save(obj) {
  try { localStorage.setItem(KEY, JSON.stringify(obj)); } catch { /* memoria del browser non disponibile */ }
}

export function initLayout() {
  const root = document.documentElement;
  const saved = load();
  for (const [name, px] of Object.entries(saved)) root.style.setProperty(name, `${px}px`);

  document.querySelectorAll('.split').forEach((s) => {
    const name = s.dataset.var;
    const sign = s.dataset.sign === '-1' ? -1 : 1;
    const min = +s.dataset.min, max = +s.dataset.max;
    const vertical = s.classList.contains('v');        // maniglia verticale: si trascina in orizzontale
    const measured = document.querySelector(s.dataset.measure);

    s.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !measured) return;
      e.preventDefault();
      const r = measured.getBoundingClientRect();
      const start = vertical ? r.width : r.height;     // misura attuale, così la maniglia segue il puntatore
      const p0 = vertical ? e.clientX : e.clientY;
      s.setPointerCapture(e.pointerId);
      s.classList.add('drag');

      const move = (ev) => {
        const p = vertical ? ev.clientX : ev.clientY;
        const v = Math.round(Math.min(max, Math.max(min, start + sign * (p - p0))));
        root.style.setProperty(name, `${v}px`);
        saved[name] = v;
        window.dispatchEvent(new Event('resize'));     // le forme d'onda e le liste si ridisegnano
      };
      const up = () => {
        s.classList.remove('drag');
        s.removeEventListener('pointermove', move);
        save(saved);
      };
      s.addEventListener('pointermove', move);
      s.addEventListener('pointerup', up, { once: true });
      s.addEventListener('pointercancel', up, { once: true });
    });

    s.addEventListener('dblclick', () => {
      root.style.removeProperty(name);
      delete saved[name];
      save(saved);
      window.dispatchEvent(new Event('resize'));
    });
  });
}
