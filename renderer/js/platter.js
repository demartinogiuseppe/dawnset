// Disco rotante a 33⅓ giri. Con VINYL attivo il centro del disco fa scratch (anche all'indietro);
// il bordo, o tutto il disco con VINYL spento, fa nudge in play e scrub in pausa.
import { clamp } from './util.js';

const OMEGA = (33.333 / 60) * Math.PI * 2; // rad/s del brano a velocità normale
// regolabile nelle impostazioni: radianti di disco per ogni unità di deltaY della rotella (0,002 ≈ 0,2 rad per tacca)
export const platterCfg = { wheelScratch: 0.002 };
const SCRATCH_ZONE = 0.8;                   // frazione del raggio: dentro = scratch, fuori = nudge
// JOG ADJUST: rotella leggera (0) = il doppio della risposta, pesante (1) = la metà; lo scratch resta 1:1
const jogWeight = (deck) => 2 ** ((0.5 - deck.jogAdjust) * 2);

export class Platter {
  constructor(canvas, deck, color, hooks = {}) {
    this.c = canvas;
    this.deck = deck;
    this.color = color;
    this.hooks = hooks;   // xfOn(id) / xfOff(): il crossfader segue lo scratch con la rotella
    this.img = null;
    this.imgUrl = null;
    this.touch = null;
    this.lastMove = 0;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
  }

  setImage(url) {
    if (url === this.imgUrl) return;
    this.imgUrl = url;
    this.img = null;
    if (!url) return;
    const im = new Image();
    im.onload = () => { if (this.imgUrl === url) this.img = im; };
    im.src = url;
  }

  center() {
    const r = this.c.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, R: Math.min(r.width, r.height) / 2 };
  }

  down(e) {
    const g = this.center();
    const r = Math.hypot(e.clientX - g.x, e.clientY - g.y) / g.R;
    if (r > 1) return;
    this.c.setPointerCapture(e.pointerId);
    this.mode = !this.deck.adjust && this.deck.vinyl && r < SCRATCH_ZONE && this.deck.scratchStart() ? 'scratch' : 'jog';
    this.touch = { a: Math.atan2(e.clientY - g.y, e.clientX - g.x), t: performance.now() };
    e.preventDefault();
  }

  move(e) {
    if (!this.touch) return;
    const g = this.center();
    const a = Math.atan2(e.clientY - g.y, e.clientX - g.x);
    let d = a - this.touch.a;
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    const now = performance.now();
    const dt = Math.max(1, now - this.touch.t) / 1000;
    this.touch = { a, t: now };
    this.lastMove = now;
    const deck = this.deck;
    if (!deck.track) return;
    if (this.mode === 'scratch') { deck.scratchMove(d / OMEGA); return; }
    if (deck.adjust) { deck.adjustLoop((d / OMEGA) * 0.25); return; }   // IN / OUT ADJUST: movimento fine
    const k = jogWeight(deck);
    if (deck.playing) deck.setBend(clamp(((d / dt) / OMEGA) * 0.12 * k, -0.35, 0.35));
    else deck.seek(deck.time + (d / OMEGA) * k);
  }

  up(e) {
    if (!this.touch) return;
    if (this.c.hasPointerCapture(e.pointerId)) this.c.releasePointerCapture(e.pointerId);
    this.touch = null;
    if (this.mode === 'scratch') this.deck.scratchEnd();
    else this.deck.setBend(0);
  }

  // rotella sul disco: scratch (su = avanti, giù = indietro). Il disco si ferma quando la rotella tace per un attimo
  wheel(e) {
    e.preventDefault();
    const deck = this.deck;
    if (!deck.track) return;
    const dir = -Math.sign(e.deltaY);
    if (deck.adjust) { deck.adjustLoop(dir * 0.005); return; }
    if (!this.wheelScratch) {
      if (!deck.scratchStart()) return;
      this.wheelScratch = true;
      this.hooks.xfOn?.(deck.id);
    }
    deck.scratchMove((-e.deltaY * platterCfg.wheelScratch) / OMEGA);
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => { this.wheelScratch = false; deck.scratchEnd(); this.hooks.xfOff?.(); }, 120);
  }

  render() {
    if (this.touch && this.mode === 'jog' && performance.now() - this.lastMove > 80) this.deck.setBend(0);
    const c = this.c, dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 3;
    if (!(R > 9)) return;   // deck al minimo: con raggio non positivo createRadialGradient lancia un errore
    const deck = this.deck, dur = deck.duration, t = deck.time;

    // anello di avanzamento
    g.lineWidth = 4;
    g.strokeStyle = '#1a1f29';
    g.beginPath(); g.arc(cx, cy, R - 2, 0, Math.PI * 2); g.stroke();
    if (dur) {
      const warn = dur - t < 30 && Math.floor(performance.now() / 350) % 2;
      g.strokeStyle = warn ? '#f43f5e' : this.color;
      g.beginPath(); g.arc(cx, cy, R - 2, -Math.PI / 2, -Math.PI / 2 + (t / dur) * Math.PI * 2); g.stroke();
    }

    const rv = R - 9;
    g.save();
    g.translate(cx, cy);
    // vinile
    const body = g.createRadialGradient(0, 0, rv * 0.3, 0, 0, rv);
    body.addColorStop(0, '#17191f'); body.addColorStop(1, '#0a0b0e');
    g.fillStyle = body;
    g.beginPath(); g.arc(0, 0, rv, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.045)';
    g.lineWidth = 1;
    for (let r = rv * 0.42; r < rv - 3; r += 3.2) { g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
    // riflesso fisso
    const sheen = g.createConicGradient(-Math.PI / 4, 0, 0);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.07, 'rgba(255,255,255,0.09)');
    sheen.addColorStop(0.14, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.57, 'rgba(255,255,255,0.06)');
    sheen.addColorStop(0.64, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sheen;
    g.beginPath(); g.arc(0, 0, rv, 0, Math.PI * 2); g.fill();

    // parte che ruota
    g.rotate(t * OMEGA);
    const rl = rv * 0.38;
    g.save();
    g.beginPath(); g.arc(0, 0, rl, 0, Math.PI * 2); g.clip();
    if (this.img) {
      const s = Math.max((rl * 2) / this.img.width, (rl * 2) / this.img.height);
      g.drawImage(this.img, (-this.img.width * s) / 2, (-this.img.height * s) / 2, this.img.width * s, this.img.height * s);
    } else {
      const lab = g.createRadialGradient(0, 0, 0, 0, 0, rl);
      lab.addColorStop(0, this.color); lab.addColorStop(1, '#0d1016');
      g.fillStyle = lab;
      g.fillRect(-rl, -rl, rl * 2, rl * 2);
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.font = `700 ${Math.round(rl * 0.62)}px Bahnschrift, "Segoe UI", sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(deck.id, 0, 0);
    }
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.15)';
    g.lineWidth = 1;
    g.beginPath(); g.arc(0, 0, rl, 0, Math.PI * 2); g.stroke();
    // tacca di riferimento
    g.strokeStyle = '#f3f5f9';
    g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0, -rl - 5); g.lineTo(0, -rv + 6); g.stroke();
    g.restore();

    // perno
    g.fillStyle = '#c9ced8';
    g.beginPath(); g.arc(cx, cy, 3.5, 0, Math.PI * 2); g.fill();

    if (deck.vinyl && !this.touch) {   // zona scratch: anello sottile al confine
      g.strokeStyle = 'rgba(255,255,255,0.07)'; g.lineWidth = 1;
      g.beginPath(); g.arc(cx, cy, R * SCRATCH_ZONE, 0, Math.PI * 2); g.stroke();
    }
    if (this.touch) {
      const c = this.mode === 'scratch' ? '#ffffff' : this.color;
      g.strokeStyle = c; g.lineWidth = 2;
      g.shadowColor = c; g.shadowBlur = 14;
      g.beginPath(); g.arc(cx, cy, rv, 0, Math.PI * 2); g.stroke();
      g.shadowBlur = 0;
    }
  }
}
