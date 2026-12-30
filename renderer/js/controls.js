// Manopole e fader trascinabili. Doppio click = valore predefinito, rotella = passo fine, Shift = trascinamento fine.
// Con shift = { on(e), step(n) } la manopola con SHIFT cambia invece un secondo valore, a passi (n = 0: predefinito).
import { clamp } from './util.js';

export function knob(parent, { label = '', min = 0, max = 1, value = 0, def = value, bipolar = false, size = 38, color, onChange, format, shift }) {
  const root = document.createElement('div');
  root.className = 'knob';
  root.innerHTML = `<div class="knob-dial" style="--ks:${size}px"><div class="knob-cap"><div class="knob-ind"></div></div></div>${label ? `<div class="knob-label">${label}</div>` : ''}`;
  if (color) root.style.setProperty('--accent', color);
  parent.appendChild(root);
  const dial = root.firstElementChild;
  const cap = dial.firstElementChild;
  const range = max - min;

  const ctl = {
    el: root, value, min, max,
    set(v, emit = true) {
      v = clamp(v, min, max);
      if (bipolar && Math.abs(v - def) < range * 0.02) v = def; // fermo al centro
      ctl.value = v;
      draw();
      if (emit && onChange) onChange(v);
    },
  };

  function draw() {
    const a = ((ctl.value - min) / range) * 270;
    const c0 = bipolar ? ((def - min) / range) * 270 : 0;
    const a0 = Math.min(a, c0), a1 = Math.max(a, c0);
    dial.style.background = `conic-gradient(from 225deg, var(--knob-track) 0deg ${a0}deg, var(--accent) ${a0}deg ${a1}deg, var(--knob-track) ${a1}deg 270deg, transparent 270deg)`;
    cap.style.transform = `rotate(${a - 135}deg)`;
    root.title = `${label}: ${format ? format(ctl.value) : ctl.value.toFixed(2)}`;
  }

  let startY = 0, startV = 0, shifted = false;
  dial.addEventListener('pointerdown', (e) => {
    dial.setPointerCapture(e.pointerId);
    startY = e.clientY; startV = ctl.value;
    shifted = !!shift && shift.on(e);
    root.classList.add('active');
    e.preventDefault();
  });
  dial.addEventListener('pointermove', (e) => {
    if (!dial.hasPointerCapture(e.pointerId)) return;
    if (shift && (shifted || e.shiftKey)) {   // un passo ogni 14 px
      const n = Math.trunc((startY - e.clientY) / 14);
      if (n) { startY -= n * 14; shift.step(n); }
      return;
    }
    ctl.set(startV + (startY - e.clientY) * (e.shiftKey ? 0.0015 : 0.006) * range);
  });
  const end = (e) => { if (dial.hasPointerCapture(e.pointerId)) dial.releasePointerCapture(e.pointerId); root.classList.remove('active'); };
  dial.addEventListener('pointerup', end);
  dial.addEventListener('pointercancel', end);
  dial.addEventListener('dblclick', (e) => (shift && e.shiftKey ? shift.step(0) : ctl.set(def)));
  dial.addEventListener('wheel', (e) => {
    e.preventDefault();
    // con Maiusc Windows manda la rotella in orizzontale (deltaX)
    if (shift && shift.on(e)) { shift.step(-Math.sign(e.deltaY || e.deltaX)); return; }
    ctl.set(ctl.value - Math.sign(e.deltaY) * range * 0.03);
  }, { passive: false });
  draw();
  return ctl;
}

export function fader(parent, { orient = 'v', min = 0, max = 1, value = 0, def = value, invert = false, cls = '', onChange }) {
  const root = document.createElement('div');
  root.className = `fader ${orient} ${cls}`;
  root.innerHTML = '<div class="fader-slot"></div><div class="fader-cap"></div>';
  parent.appendChild(root);
  const cap = root.lastElementChild;
  const range = max - min;
  const toFrac = (v) => { const f = (v - min) / range; return invert ? 1 - f : f; };
  const fromFrac = (f) => min + (invert ? 1 - f : f) * range;

  const ctl = {
    el: root, value, min, max,
    set(v, emit = true) {
      ctl.value = clamp(v, min, max);
      root.style.setProperty('--f', toFrac(ctl.value));
      if (emit && onChange) onChange(ctl.value);
    },
  };

  const posFrac = (e) => {
    const r = root.getBoundingClientRect();
    if (orient === 'v') { const c = cap.offsetHeight; return 1 - (e.clientY - r.top - c / 2) / (r.height - c); }
    const c = cap.offsetWidth;
    return (e.clientX - r.left - c / 2) / (r.width - c);
  };

  let grab = 0;
  root.addEventListener('pointerdown', (e) => {
    root.setPointerCapture(e.pointerId);
    grab = e.target === cap ? posFrac(e) - toFrac(ctl.value) : 0;
    ctl.set(fromFrac(clamp(posFrac(e) - grab, 0, 1)));
    e.preventDefault();
  });
  root.addEventListener('pointermove', (e) => {
    if (!root.hasPointerCapture(e.pointerId)) return;
    ctl.set(fromFrac(clamp(posFrac(e) - grab, 0, 1)));
  });
  root.addEventListener('pointerup', (e) => { if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId); });
  root.addEventListener('dblclick', () => ctl.set(def));
  root.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dir = orient === 'v' ? -Math.sign(e.deltaY) : Math.sign(e.deltaY);
    ctl.set(fromFrac(clamp(toFrac(ctl.value) + dir * 0.02, 0, 1)));
  }, { passive: false });
  ctl.set(value, false);
  return ctl;
}
