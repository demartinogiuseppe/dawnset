// Monitor video: i video dei due deck sovrapposti, miscelati secondo fader e crossfader.
// Può essere aperto a schermo intero o in una finestra separata (proiettore / secondo schermo).
import { $, setClass, toast } from './util.js';
import { t } from './i18n.js';

export class VideoMixer {
  constructor(root, decks, engine) {
    this.decks = decks;
    this.engine = engine;
    this.ext = null;
    this.mirrors = null;   // pannello staccato: copie dei video nella finestra sua
    root.innerHTML = `
      <div class="panel-head"><span class="panel-title">VIDEO</span><span class="spacer"></span>
        <button class="tbtn" data-a="fs" title="${t('Schermo intero (Esc per uscire)')}">${t('Schermo intero')}</button>
        <button class="tbtn" data-a="ext" title="${t('Apri in una finestra separata da spostare sul proiettore')}">${t('Finestra esterna')}</button>
      </div>
      <div class="video-screen"><div class="video-empty">${t('Nessun video caricato')}<br><small>${t('I video di YouTube e i file MP4 compaiono qui, miscelati dal crossfader')}</small></div></div>`;
    this.screen = $('.video-screen', root);
    this.emptyEl = $('.video-empty', root);
    this.screen.append(decks.A.video, decks.B.video, decks.C.video, decks.D.video);
    $('[data-a="fs"]', root).addEventListener('click', () => this.screen.requestFullscreen().catch(() => {}));
    $('[data-a="ext"]', root).addEventListener('click', () => this.openExternal());
    for (const d of Object.values(decks)) d.on('load', () => this.attachExt());
  }

  opacities() {
    const w = (d) => this.engine.channels[d.id].faderValue * this.engine.xfGain[d.id];
    // il primo deck con video sta sotto, a piena opacità; gli altri si dosano sulla loro quota di peso
    const vids = ['A', 'B', 'C', 'D'].filter((id) => this.decks[id].hasVideo);
    const total = vids.reduce((s, id) => s + w(this.decks[id]), 0);
    const out = { A: 0, B: 0, C: 0, D: 0 };
    vids.forEach((id, i) => { out[id] = i === 0 ? 1 : total < 0.001 ? 0 : w(this.decks[id]) / total; });
    return out;
  }

  render() {
    const o = this.opacities();
    for (const id of ['A', 'B', 'C', 'D']) {
      const v = this.decks[id].video, s = String(o[id]);
      if (v.style.opacity !== s) v.style.opacity = s;
    }
    setClass(this.emptyEl, 'hidden', ['A', 'B', 'C', 'D'].some((id) => this.decks[id].hasVideo));
    if (this.mirrors) for (const id in this.mirrors) this.mirrors[id].style.opacity = String(o[id]);
    if (this.ext && !this.ext.closed) {
      for (const id of ['A', 'B', 'C', 'D']) {
        const v = this.ext.document.getElementById(`v${id}`);
        if (v) v.style.opacity = String(o[id]);
      }
    }
  }

  openExternal() {
    if (this.ext && !this.ext.closed) { this.ext.focus(); return; }
    const w = window.open('', 'dawnset-video', 'width=960,height=540');
    if (!w) { toast(t('Impossibile aprire la finestra video'), 'error'); return; }
    w.document.title = t('Dawnset – Video');
    w.document.body.innerHTML = `
      <style>
        html,body{margin:0;height:100%;background:#000;overflow:hidden;cursor:none}
        video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0}
        #hint{position:absolute;left:12px;bottom:10px;color:#666;font:12px sans-serif;cursor:default}
      </style>
      <video id="vA" muted autoplay></video><video id="vB" muted autoplay></video><video id="vC" muted autoplay></video><video id="vD" muted autoplay></video>
      <div id="hint">${t('Doppio click: schermo intero')}</div>`;
    w.document.body.addEventListener('dblclick', () => {
      const doc = w.document;
      if (doc.fullscreenElement) doc.exitFullscreen(); else doc.documentElement.requestFullscreen();
      const hint = doc.getElementById('hint');
      if (hint) hint.remove();
    });
    this.ext = w;
    this.attachExt();
  }

  // Pannello staccato in una finestra (panels.js). Un video che cambia pagina si ricarica da capo: quelli veri restano
  // qui, in un angolo invisibile, e nella finestra vanno delle copie dal vivo.
  mirror(on) {
    const real = Object.values(this.decks).map((d) => d.video);
    if (on) {
      this.nook ||= Object.assign(document.createElement('div'), { className: 'video-nook' });
      document.body.append(this.nook);
      this.nook.append(...real);
      this.mirrors = Object.fromEntries(Object.keys(this.decks).map((id) => [id, Object.assign(document.createElement('video'), { muted: true, autoplay: true })]));
      this.screen.append(...Object.values(this.mirrors));
      setTimeout(() => this.attachExt());   // quando le copie sono già nella finestra nuova
    } else {
      for (const v of Object.values(this.mirrors)) { v.srcObject = null; v.remove(); }
      this.mirrors = null;
      this.screen.append(...real);
      this.nook.remove();
    }
  }

  attachExt() {
    for (const id of this.mirrors ? ['A', 'B', 'C', 'D'] : []) this.copyTo(this.mirrors[id], id);
    if (!this.ext || this.ext.closed) return;
    for (const id of ['A', 'B', 'C', 'D']) this.copyTo(this.ext.document.getElementById(`v${id}`), id);
  }

  copyTo(v, id) {
    const d = this.decks[id];
    if (!v) return;
    if (d.hasVideo) {
      try {
        v.srcObject = new MediaStream(d.video.captureStream().getVideoTracks());
        v.play().catch(() => {});
      } catch (e) { console.warn('captureStream non disponibile', e); }
    } else v.srcObject = null;
  }
}
