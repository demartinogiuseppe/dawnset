// Pannelli staccabili: Libreria/YouTube, Sampler/Sequencer e Video possono stare ognuno in una finestra di Windows sua,
// da mettere sopra la console, ridurre a icona o portare su un altro schermo. Il pannello non si ricrea: è lo stesso
// elemento che passa da una pagina all'altra, quindi continua a funzionare com'era. Posizione e misura delle finestre le
// ricorda il processo principale (panels.json); quali sono staccate, localStorage.
import { $, toast, toastDocs } from './util.js';
import { t, currentLang } from './i18n.js';

const KEY = 'ds.panels';
const PANELS = { browser: ['#browser', '.tabs', 'Libreria'], pads: ['#pads-panel', '.tabs', 'Sampler e Sequencer'], video: ['#video', '.panel-head', 'Video'] };
const WIDTH = { browser: 'minmax(min(260px, var(--w-br, 0px)), var(--w-br, 2.2fr))', pads: 'minmax(min(200px, var(--w-pads, 356px)), var(--w-pads, 356px))' };   // come in styles.css (#bottom): cedono se la finestra è stretta

export function initPanels(app, video) {
  const bottom = $('#bottom'), splits = [...bottom.querySelectorAll('.split')], panels = {};

  // la riga in basso si divide fra i pannelli rimasti; se non ne resta nessuno, lo spazio va alla console
  const layout = () => {
    const here = Object.keys(PANELS).filter((id) => !panels[id].win);
    splits[0].classList.toggle('hidden', !(here.includes('browser') && here.length > 1));
    splits[1].classList.toggle('hidden', !(here.includes('pads') && here.includes('video')));
    bottom.style.gridTemplateColumns = here.length === 3 ? '' : here.map((id, i) => (i === here.length - 1 ? 'minmax(0, 1fr)' : `${WIDTH[id]} 6px`)).join(' ');
    document.body.classList.toggle('no-bottom', !here.length);
    window.api.setBottom(here.length > 0);
    window.dispatchEvent(new Event('resize'));   // dischi e forme d'onda prendono la nuova misura
  };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(Object.keys(panels).filter((id) => panels[id].win))); } catch { /* memoria non disponibile */ } };

  function undock(id) {
    const p = panels[id];
    if (p.win) { p.win.focus(); return true; }
    const w = window.open('', `dawnset-panel-${id}`);
    if (!w) { toast(t('Impossibile aprire la finestra'), 'error'); return false; }
    const doc = w.document;
    doc.title = `Dawnset – ${t(PANELS[id][2])}`;
    doc.documentElement.lang = currentLang();
    const css = doc.createElement('link');
    css.rel = 'stylesheet';
    css.href = new URL('styles.css', location.href).href;
    doc.head.append(css);
    doc.body.className = 'pan-win';
    const note = doc.createElement('div');
    note.id = 'toast';
    if (id === 'video') video.mirror(true);
    doc.body.replaceChildren(p.el, note);
    toastDocs.add((p.doc = doc));
    app.keymap.listen(w);   // i tasti valgono anche con il cursore su questa finestra
    for (const ev of ['dragover', 'drop']) w.addEventListener(ev, (e) => e.preventDefault());
    p.win = w;
    p.el.classList.add('out');
    window.api.panelTop(id, null).then((on) => p.top.classList.toggle('on', on));
    layout();
    return true;
  }

  function dock(id) {
    const p = panels[id];
    if (!p.win) return;
    toastDocs.delete(p.doc);
    p.win = null;
    p.home.after(p.el);
    p.el.classList.remove('out');
    if (id === 'video') video.mirror(false);
    window.api.panelDone(id);
    layout();
  }

  for (const [id, [sel, head]] of Object.entries(PANELS)) {
    const el = $(sel), home = document.createComment(id), box = document.createElement('span');
    el.before(home);
    box.className = 'pan-tools';
    box.innerHTML = `<button class="tbtn pan-top" title="${t('Tieni questa finestra sempre sopra le altre')}">${t('Sempre sopra')}</button>
      <button class="tbtn pan-back" title="${t('Rimetti il pannello nella finestra principale')}">${t('Riattacca')}</button>
      <button class="tbtn pan-out" title="${t('Stacca in una finestra: si può mettere sopra la console, ridurre a icona o portare su un altro schermo')}">⧉</button>`;
    $(head, el).append(box);
    const p = (panels[id] = { el, home, win: null, top: $('.pan-top', box) });
    $('.pan-out', box).addEventListener('click', () => { if (undock(id)) save(); });
    $('.pan-back', box).addEventListener('click', () => { dock(id); save(); });
    p.top.addEventListener('click', async () => p.top.classList.toggle('on', await window.api.panelTop(id, !p.top.classList.contains('on'))));
  }
  window.api.onPanelClose((id) => { dock(id); save(); });   // la ✕ della finestra
  // finestra sparita senza passare da qui: il pannello non deve andare perso
  setInterval(() => { for (const id in panels) if (panels[id].win?.closed) dock(id); }, 1000);

  return {
    panels, undock, dock,
    any: () => Object.values(panels).some((p) => p.win),
    restore() {
      let ids = [];
      try { ids = JSON.parse(localStorage.getItem(KEY)) || []; } catch { /* niente di salvato */ }
      for (const id of ids) if (panels[id]) undock(id);
    },
  };
}
