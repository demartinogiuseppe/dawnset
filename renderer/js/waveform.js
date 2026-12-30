// Forme d'onda a 3 bande (basse blu, medie ambra, alte bianche): panoramica del brano e vista ingrandita con griglia.
import { clamp } from './util.js';
import { beatAt, timeAt } from './grid.js';
import { HOTCUE_COLORS, HOTCUE_NAMES, cueColor, shownName } from './hotcues.js';
import * as i18n from './i18n.js';

const BANDS = [['low', '#3d6dff', 1], ['mid', '#ffa02e', 0.8], ['high', '#eef2ff', 0.62]];
const FLEX_COLOR = '#facc15';
const MEMORY_COLOR = '#f43f5e';
const AUTOMIX_COLOR = '#22d3ee';   // come il tasto AUTOMIX acceso (--accent)

// segni dell'automix (vedi Automix.marksFor): (id del deck) → { point, from?, to? } in secondi del brano, o null
let automixMarks = () => null;
export function setAutomixMarks(fn) { automixMarks = fn; }

// punto del passaggio: linea azzurra con un triangolo in alto e in basso; sul brano che esce anche la fascia del passaggio
function automixMark(g, X, d, H, dpr) {
  const m = automixMarks(d.id);
  if (!m) return;
  if (m.from != null && m.to != null) {
    g.fillStyle = 'rgba(34,211,238,0.16)';
    g.fillRect(X(m.from), 0, Math.max(2, X(m.to) - X(m.from)), H);
  }
  const x = Math.round(X(m.point)), s = 6 * dpr;
  g.fillStyle = AUTOMIX_COLOR;
  g.fillRect(x - dpr, 0, 2 * dpr, H);
  g.beginPath(); g.moveTo(x - s, 0); g.lineTo(x + s, 0); g.lineTo(x, s * 1.2); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(x - s, H); g.lineTo(x + s, H); g.lineTo(x, H - s * 1.2); g.closePath(); g.fill();
}

// memory cue: triangolo rosso in basso (come sui lettori Pioneer); posizione SLIP: linea tratteggiata
function memoryMarks(g, X, d, H, dpr) {
  g.fillStyle = MEMORY_COLOR;
  const s = 5 * dpr;
  for (const m of d.memory) {
    const x = X(m.t);
    g.beginPath(); g.moveTo(x - s, H); g.lineTo(x + s, H); g.lineTo(x, H - s * 1.3); g.closePath(); g.fill();
    if (m.out != null) g.fillRect(x, H - 2 * dpr, Math.max(2, X(m.out) - x), 2 * dpr);
  }
  const st = d.slipTime;
  if (st != null) {
    g.fillStyle = 'rgba(255,255,255,0.55)';
    for (let y = 0; y < H; y += 6 * dpr) g.fillRect(Math.round(X(st)), y, dpr, 3 * dpr);
  }
}

// struttura del brano (sections.js): tacche in basso ai confini e il nome in alto, con "· VOCE" se c'è la voce
const SECTION_NAMES = { intro: 'INTRO', verse: 'VERSE', chorus: 'CHORUS', break: 'BREAK', outro: 'OUTRO' };
function sectionMarks(g, X, d, H, dpr) {
  if (!d.sections || !d.sections.sections) return;
  g.font = `700 ${9 * dpr}px Bahnschrift, sans-serif`;
  g.textAlign = 'left'; g.textBaseline = 'top';
  for (const s of d.sections.sections) {
    const x0 = Math.round(X(s.start));
    g.fillStyle = 'rgba(255,255,255,0.45)';
    g.fillRect(x0, 0, dpr, H);
    const name = (SECTION_NAMES[s.label] || String(s.label).toUpperCase()) + (s.singing ? ' · VOCAL' : '');
    const w = g.measureText(name).width + 6 * dpr;
    if (X(s.end) - X(s.start) < w + 4 * dpr) continue;
    g.fillStyle = 'rgba(7,9,12,0.78)';
    g.fillRect(x0 + dpr, 2 * dpr, w, 12 * dpr);
    g.fillStyle = s.singing ? AUTOMIX_COLOR : '#e6f9fd';
    g.fillText(name, x0 + 4 * dpr, 3 * dpr);
  }
}

// striscia colorata in cima a ogni tratto, del colore del suo tipo (la forma d'onda resta intera e leggibile):
// intro azzurro, strofa grigio, ritornello arancio, break viola, outro grigio-blu
const SECTION_COLOR = { intro: '#38bdf8', verse: '#94a3b8', chorus: '#f97316', break: '#a855f7', outro: '#64748b' };
function sectionTint(g, X, d, H, dpr = window.devicePixelRatio || 1) {
  if (!d.sections || !d.sections.sections) return;
  const h = 4 * dpr;
  for (const s of d.sections.sections) {
    const x0 = X(s.start), x1 = X(s.end);
    g.fillStyle = SECTION_COLOR[s.label] || SECTION_COLOR.verse;
    g.fillRect(x0, 0, x1 - x0, h);
  }
}

function fit(c) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; return true; }
  return false;
}

// sulla forma d'onda grande del brano che esce: lo stile del passaggio e la mossa del momento, in alto a sinistra
// (dopo la lettera del deck), nel colore del tasto AUTOMIX
function automixLabel(g, d, dpr) {
  const m = automixMarks(d.id);
  if (!m || !m.label) return;
  const lines = [m.label.toUpperCase(), m.move].filter(Boolean);
  const x = 28 * dpr, y = 4 * dpr, pad = 5 * dpr, lh = 14 * dpr;
  const font = (i) => (i ? `600 ${11 * dpr}px Bahnschrift, sans-serif` : `700 ${11 * dpr}px Bahnschrift, sans-serif`);
  let w = 0;
  lines.forEach((l, i) => { g.font = font(i); w = Math.max(w, g.measureText(l).width); });
  g.fillStyle = 'rgba(7,9,12,0.82)';
  g.fillRect(x, y, w + 2 * pad, lines.length * lh + pad);
  g.fillStyle = AUTOMIX_COLOR;
  g.fillRect(x, y, 2 * dpr, lines.length * lh + pad);
  g.textAlign = 'left'; g.textBaseline = 'top';
  lines.forEach((l, i) => { g.font = font(i); g.fillStyle = i ? '#e6f9fd' : AUTOMIX_COLOR; g.fillText(l, x + pad, y + pad / 2 + i * lh); });
}

function marker(g, x, color, label, H, dpr) {
  g.fillStyle = color;
  g.fillRect(Math.round(x), 0, Math.max(1, dpr), H);
  const s = 7 * dpr;
  g.beginPath(); g.moveTo(x - s, 0); g.lineTo(x + s, 0); g.lineTo(x, s * 1.2); g.closePath(); g.fill();
  if (label) {
    g.font = `700 ${9 * dpr}px Bahnschrift, sans-serif`;
    g.fillStyle = '#000';
    g.textAlign = 'center'; g.textBaseline = 'top';
    g.fillText(label, x, 0);
  }
}

// nome dell'hot cue accanto al segno, su fondo scuro per leggerlo sopra la forma d'onda
function cueName(g, x, color, name, dpr) {
  const text = name.length > 24 ? `${name.slice(0, 23)}…` : name;
  g.font = `700 ${10 * dpr}px Bahnschrift, sans-serif`;
  g.textAlign = 'left'; g.textBaseline = 'top';
  const x0 = x + 9 * dpr;
  g.fillStyle = 'rgba(7,9,12,0.75)';
  g.fillRect(x0 - 2 * dpr, 0, g.measureText(text).width + 4 * dpr, 13 * dpr);
  g.fillStyle = color;
  g.fillText(text, x0, 1.5 * dpr);
}

export class Overview {
  constructor(canvas, deck) {
    this.c = canvas;
    this.deck = deck;
    this.cache = null;
    this.builtFor = null;
    const seekAt = (e) => {
      if (!deck.track || !deck.duration) return;
      const r = canvas.getBoundingClientRect();
      deck.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * deck.duration);
    };
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); seekAt(e); });
    canvas.addEventListener('pointermove', (e) => { if (canvas.hasPointerCapture(e.pointerId)) seekAt(e); });
  }

  build(W, H) {
    const p = this.deck.peaks;
    const off = document.createElement('canvas');
    off.width = W; off.height = H;
    const g = off.getContext('2d');
    const n = p.low.length;
    const mid = H / 2;
    for (const [band, color, scale] of BANDS) {
      const arr = p[band];
      g.fillStyle = color;
      for (let x = 0; x < W; x++) {
        const i0 = Math.floor((x / W) * n), i1 = Math.max(i0 + 1, Math.floor(((x + 1) / W) * n));
        let m = 0;
        for (let i = i0; i < i1 && i < n; i++) if (arr[i] > m) m = arr[i];
        const hh = m * mid * 0.95 * scale;
        if (hh > 0.5) g.fillRect(x, mid - hh, 1, hh * 2);
      }
    }
    this.cache = off;
    this.builtFor = p;
  }

  render() {
    const c = this.c;
    const resized = fit(c);
    const g = c.getContext('2d');
    const W = c.width, H = c.height, dpr = window.devicePixelRatio || 1;
    g.fillStyle = '#07090c';
    g.fillRect(0, 0, W, H);
    const d = this.deck;
    if (!d.track) return;
    if (d.peaks && (resized || this.builtFor !== d.peaks || !this.cache)) this.build(W, H);
    if (d.peaks && this.cache) g.drawImage(this.cache, 0, 0);
    if (d.duration) sectionTint(g, (t) => (t / d.duration) * W, d, H, dpr);
    else {
      g.fillStyle = '#4b5366';
      g.font = `${11 * dpr}px Bahnschrift, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(d.analyzing ? i18n.t('Analisi in corso…') : i18n.t('Forma d\'onda non disponibile'), W / 2, H / 2);
    }
    if (!d.duration) return;
    const X = (t) => (t / d.duration) * W;
    const xp = X(d.time);
    g.fillStyle = 'rgba(7,9,12,0.55)';
    g.fillRect(0, 0, xp, H);
    if (d.loop.in != null && d.loop.out != null) {
      g.fillStyle = d.loop.on ? 'rgba(74,222,128,0.35)' : 'rgba(74,222,128,0.15)';
      g.fillRect(X(d.loop.in), 0, Math.max(2, X(d.loop.out) - X(d.loop.in)), H);
    }
    automixMark(g, X, d, H, dpr);
    marker(g, X(d.cuePoint), '#ff9f1c', '', H, dpr);
    d.hotcues.forEach((h, i) => { if (h != null) marker(g, X(h), HOTCUE_COLORS[cueColor(d.hotcueTags[i], i)], HOTCUE_NAMES[i], H, dpr); });
    sectionMarks(g, X, d, H, dpr);
    memoryMarks(g, X, d, H, dpr);
    g.fillStyle = '#ffffff';
    g.fillRect(Math.round(xp) - dpr, 0, 2 * dpr, H);
  }
}

export class ZoomWave {
  constructor(canvas, deck) {
    this.c = canvas;
    this.deck = deck;
    this.secs = 7; // secondi reali visibili
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.secs = clamp(this.secs * (e.deltaY > 0 ? 1.15 : 1 / 1.15), 1.5, 40);
    }, { passive: false });
    let startX = 0, startT = 0;
    canvas.addEventListener('pointerdown', (e) => {
      if (!deck.track) return;
      canvas.setPointerCapture(e.pointerId);
      startX = e.clientX; startT = deck.time;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      deck.seek(startT - ((e.clientX - startX) / canvas.clientWidth) * this.secs * deck.rate);
    });
  }

  render() {
    const c = this.c;
    fit(c);
    const g = c.getContext('2d');
    const W = c.width, H = c.height, dpr = window.devicePixelRatio || 1;
    g.fillStyle = '#07090c';
    g.fillRect(0, 0, W, H);
    const d = this.deck;
    if (!d.track) {
      g.fillStyle = '#353c4b';
      g.font = `${12 * dpr}px Bahnschrift, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(i18n.t('DECK {d} — nessun brano', { d: d.id }), W / 2, H / 2);
      return;
    }
    const spp = (this.secs * d.rate) / W;   // secondi di brano per pixel
    const t = d.time;
    const t0 = t - (W / 2) * spp;
    const X = (tt) => (tt - t0) / spp;

    if (d.loop.in != null && d.loop.out != null) {
      g.fillStyle = d.loop.on ? 'rgba(74,222,128,0.22)' : 'rgba(74,222,128,0.09)';
      g.fillRect(X(d.loop.in), 0, X(d.loop.out) - X(d.loop.in), H);
    }

    const p = d.peaks;
    if (p) {
      const PR = d.peaksRate, n = p.low.length, mid = H / 2;
      for (const [band, color, scale] of BANDS) {
        const arr = p[band];
        g.fillStyle = color;
        for (let x = 0; x < W; x++) {
          const ta = t0 + x * spp;
          let i0 = Math.floor(ta * PR), i1 = Math.floor((ta + spp) * PR);
          if (i1 <= i0) i1 = i0 + 1;
          if (i1 <= 0 || i0 >= n) continue;
          i0 = Math.max(0, i0); i1 = Math.min(n, i1);
          let m = 0;
          for (let i = i0; i < i1; i++) if (arr[i] > m) m = arr[i];
          const hh = m * mid * 0.92 * scale;
          if (hh > 0.5) g.fillRect(x, mid - hh, 1, hh * 2);
        }
      }
      g.fillStyle = 'rgba(7,9,12,0.28)';
      g.fillRect(0, 0, W / 2, H);
      sectionTint(g, X, d, H, dpr);
    } else {
      g.fillStyle = '#4b5366';
      g.font = `${12 * dpr}px Bahnschrift, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(d.analyzing ? i18n.t('Analisi forma d\'onda e BPM…') : '', W / 2, H / 2);
    }

    if (d.bpm) {
      // griglia (anche flessibile): un tratto per beat, più marcato sul primo della battuta
      const grid = d.grid;
      const k0 = Math.ceil(beatAt(grid, t0)), k1 = Math.floor(beatAt(grid, t0 + W * spp));
      for (let k = k0; k <= k1; k++) {
        const down = ((k % 4) + 4) % 4 === 0, x = Math.round(X(timeAt(grid, k)));
        g.fillStyle = down ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.2)';
        g.fillRect(x, 0, down ? 2 * dpr : dpr, down ? H : H * 0.18);
        if (!down) g.fillRect(x, H * 0.82, dpr, H * 0.18);
      }
      // punti fissati della griglia flessibile: rombo giallo in alto
      g.fillStyle = FLEX_COLOR;
      const s = 4 * dpr;
      for (const a of d.anchors) {
        if (a.t < t0 || a.t > t0 + W * spp) continue;
        const x = X(a.t);
        g.beginPath(); g.moveTo(x, 0); g.lineTo(x + s, s); g.lineTo(x, 2 * s); g.lineTo(x - s, s); g.closePath(); g.fill();
      }
    }

    automixMark(g, X, d, H, dpr);
    marker(g, X(d.cuePoint), '#ff9f1c', '', H, dpr);
    d.hotcues.forEach((h, i) => { if (h != null) marker(g, X(h), HOTCUE_COLORS[cueColor(d.hotcueTags[i], i)], HOTCUE_NAMES[i], H, dpr); });
    d.hotcues.forEach((h, i) => { const tag = d.hotcueTags[i]; if (h != null && tag?.name) cueName(g, X(h), HOTCUE_COLORS[cueColor(tag, i)], shownName(tag.name), dpr); });
    memoryMarks(g, X, d, H, dpr);
    g.fillStyle = '#ffffff';
    g.fillRect(Math.round(W / 2) - dpr, 0, 2 * dpr, H);
    automixLabel(g, d, dpr);
  }
}
