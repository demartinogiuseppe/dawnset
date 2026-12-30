// Accoglienza al primo avvio: domanda "Sei già DJ o sei alle prime armi?", poi cinque passi per chi è DJ o il tour
// a fumetti sopra l'interfaccia vera per chi comincia. Tutto non modale: i comandi restano da toccare.
// openOnboarding(app, path?, { music }) → { box, done, step() }; path 'dj' | 'new' salta la domanda;
// music = due brani da usare al posto di quelli di Audius (autotest). done si risolve con 'dj' | 'new' | 'skip'.
import { escapeHtml, errMsg } from './util.js';
import * as i18n from './i18n.js';
import { TOUR, DJ_STEPS, pickPair, pickPairs } from './onboarding-steps.js';

let opened = null;   // una sola accoglienza alla volta: aprirne un'altra chiude quella aperta

export function openOnboarding(app, path = null, opts = {}) {
  opened?.close();
  const { settings } = app;
  const library = app.audiusPanel.library;
  const box = document.createElement('dialog');
  box.className = 'update-box ob-box';
  document.body.append(box);
  // i tasti non prendono il fuoco: la tastiera della console non si ferma su una finestra (keyboard.js ignora i dialog)
  const noFocus = (e) => { if (e.target.closest('button')) e.preventDefault(); };
  box.addEventListener('mousedown', noFocus);
  box.addEventListener('change', (e) => e.target.blur());
  let resolve, ended = false, current = null, bubble = null, ring = null, timer = 0;
  const done = new Promise((r) => { resolve = r; });

  const remember = (v) => { settings.s.onboarded = v; settings.save(); };
  const finish = (v) => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    window.removeEventListener('resize', place);
    for (const el of [box, bubble, ring]) el?.remove();
    current = null;
    if (opened === handle) opened = null;
    resolve(v);
  };
  // corpo della finestra; buttons = [[testo, azione, principale, data-ob]]
  const fill = (title, body, buttons) => {
    box.innerHTML = `<h2>${title}</h2>${body}<div class="up-actions"></div>`;
    for (const [label, fn, main, ob] of buttons) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: `tbtn${main ? ' primary' : ''}`, textContent: label });
      if (ob) b.dataset.ob = ob;
      b.addEventListener('click', fn);
      box.querySelector('.up-actions').append(b);
    }
    if (!box.open) box.show();
    document.activeElement?.blur();   // la tastiera resta alla console
  };

  function welcome() {
    fill(i18n.t('Benvenuto in Dawnset'), `<p class="ob-q">${i18n.t('Sei già DJ o sei alle prime armi?')}</p><p class="hint">${i18n.t('Ti preparo la console nel modo giusto. Puoi rifarlo quando vuoi dalle Impostazioni.')}</p>`, [
      [i18n.t('Salta per ora'), () => { remember('skip'); finish('skip'); }, false, 'skip'],
      [i18n.t('Sono alle prime armi'), () => start('new'), true, 'new'],
      [i18n.t('Sono un DJ'), () => start('dj'), true, 'dj'],
    ]);
  }
  function start(p) {
    remember(p);
    if (p === 'dj') djStep(0); else audioStep(() => music());
  }

  // uscita audio e cuffie con la prova del suono (riempita appena arriva l'elenco delle schede)
  function audioBody() {
    return `<div class="ob-audio"><div class="row"><label>${i18n.t('Casse (master)')}</label><select data-dev="master"><option value="">${i18n.t('Predefinita di Windows')}</option></select><button type="button" class="tbtn" data-tone="master">${i18n.t('Prova suono')}</button></div>
      <div class="row"><label>${i18n.t('Cuffie (preascolto)')}</label><select data-dev="cue"><option value="">${i18n.t('Nessuna')}</option></select><button type="button" class="tbtn" data-tone="cue">${i18n.t('Prova suono')}</button></div>
      <p class="hint">${i18n.t('Senti il suono di prova dalle casse? Le cuffie servono per ascoltare un brano prima che lo senta il pubblico: se non le hai, va bene lo stesso.')}</p></div>`;
  }
  function wireAudio() {
    for (const b of box.querySelectorAll('[data-tone]')) b.addEventListener('click', () => app.engine.testTone(b.dataset.tone));
    const sels = box.querySelectorAll('[data-dev]');
    for (const s of sels) s.addEventListener('change', async () => { await settings.setDevice(s.dataset.dev, s.value); settings.updateHp(); });
    app.engine.listOutputs().then((outs) => {
      settings.outs = outs;
      for (const s of sels) {
        const cur = s.dataset.dev === 'master' ? settings.s.masterDevice : settings.s.cueDevice;
        s.insertAdjacentHTML('beforeend', outs.map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.label)}</option>`).join(''));
        s.value = cur || '';
      }
    }).catch(() => {});
  }
  function audioStep(next) {
    fill(i18n.t('1 · Da dove esce la musica'), audioBody(), [[i18n.t('Chiudi'), () => finish('new'), false, 'close'], [i18n.t('Avanti'), next, true, 'next']]);
    wireAudio();
  }

  // ——— percorso DJ: cinque passi, ognuno saltabile ———
  function djStep(i) {
    if (i >= DJ_STEPS.length) return finish('dj');
    const id = DJ_STEPS[i], n = i18n.t('{i} di {n} · ', { i: i + 1, n: DJ_STEPS.length });
    const nav = (extra = []) => [[i18n.t('Chiudi'), () => finish('dj')], ...extra, [i === DJ_STEPS.length - 1 ? i18n.t('Fine') : i18n.t('Avanti'), () => djStep(i + 1), true, 'next']];
    if (id === 'audio') { fill(`${n}${i18n.t('Uscite audio')}`, audioBody(), nav()); wireAudio(); return; }
    if (id === 'console') {
      const ins = (app.midi.inputs || []).map((x) => escapeHtml(x.name));
      const p = app.midi.active;
      fill(`${n}${i18n.t('La tua console')}`, ins.length
        ? `<p class="hint">${i18n.t('Collegata: {devs}. Mappa in uso: {map}.', { devs: `<b>${ins.join(', ')}</b>`, map: `<b>${escapeHtml(p?.name || '—')}</b>` })}</p><p class="hint">${escapeHtml(app.midi.scripts?.statusOf?.(p) || '')}</p><p class="hint">${i18n.t('Se non risponde, nelle Impostazioni scegli "Mappe di Mixxx…" e cerca il tuo modello.')}</p>`
        : `<p class="hint">${i18n.t('Nessuna console collegata. Collegala quando vuoi: Dawnset la riconosce da solo, e nelle Impostazioni trovi le mappe di Mixxx per centinaia di modelli.')}</p>`,
      nav([[i18n.t('Impostazioni…'), () => settings.open()]]));
      return;
    }
    if (id === 'library') {
      fill(`${n}${i18n.t('La tua musica')}`, `<p class="hint">${i18n.t('Porta qui la libreria che hai già: da rekordbox, Traktor o Serato arrivano anche hot cue, loop, griglia e playlist. Oppure aggiungi una cartella, o una playlist di Spotify, Apple Music, TIDAL o Deezer: i brani li cerco io.')}</p>`,
        nav([[i18n.t('+ Cartella'), () => library.root.querySelector('[data-a="folder"]')?.click()], [i18n.t('Importa…'), () => library.chooseImport()]]));
      return;
    }
    if (id === 'tools') {
      fill(`${n}${i18n.t('Programmi di aiuto')}`, `<p class="hint" data-ob="tools">${i18n.t('Controllo…')}</p><p class="hint">${i18n.t('ffmpeg serve per leggere tutti i formati audio. YouTube è spento: se hai un tuo yt-dlp lo attivi nelle impostazioni. Gli STEMS (voce, basso, batteria) si installano la prima volta che premi STEMS.')}</p>`,
        nav([[i18n.t('Installa…'), () => { const m = app.tools.missing; if (m.length) app.tools.need(...m); }]]));
      app.tools.check().then(() => {
        const el = box.querySelector('[data-ob="tools"]');
        if (el) el.textContent = ['ffmpeg'].map((t) => `${t}: ${app.tools.has(t) ? i18n.t('pronto') : i18n.t('manca')}`).join(' · ');
      }).catch(() => {});
      return;
    }
    fill(`${n}${i18n.t('Pronto')}`, `<ul class="ob-list"><li>${i18n.t('Trascina un brano su un deck (o doppio clic): parte l\'analisi di BPM, tonalità e griglia.')}</li>
      <li>${i18n.t('PLAY, CUE e SYNC come sulla tua console; tasto destro su un hot cue per dargli nome e colore.')}</li>
      <li>${i18n.t('AUTOMIX mixa da solo la playlist aperta; il tasto Riordina la mette in ordine di tonalità e BPM.')}</li>
      <li>${i18n.t('⚙ Impostazioni: audio, tasti, console, aggiornamenti.')}</li></ul>`, nav());
  }

  // ——— percorso alle prime armi ———
  async function music() {
    const T = i18n.t('2 · Due brani per cominciare');
    const close = [i18n.t('Chiudi'), () => finish('new'), false, 'close'], retry = [i18n.t('Riprova'), () => music(), true, 'retry'];
    const stop = (msg) => fill(T, `<p class="hint">${msg}</p>`, [close, retry]);
    // la musica che suona non si tocca: niente brani sostituiti né crossfader spostato
    const busy = ['A', 'B'].filter((k) => app.decks[k].playing);
    if (busy.length) return stop(busy.length > 1 ? i18n.t('Il deck A e B sta suonando: fermalo prima di cominciare il tour, così non tocco la tua musica.') : i18n.t('Il deck {d} sta suonando: fermalo prima di cominciare il tour, così non tocco la tua musica.', { d: busy[0] }));
    fill(T, `<p class="hint">${i18n.t('Cerco due brani gratuiti con lo stesso tempo…')}</p>`, [close]);
    if (!app.tools.has('ffmpeg') && !(await app.tools.need('ffmpeg'))) {
      if (!ended) stop(i18n.t('Per leggere i brani serve ffmpeg, un programma gratuito (la richiesta è in basso a destra): senza non posso caricarli sui deck.'));
      return;
    }
    let pair = opts.music || null, offline = false;
    if (!pair) {
      try {
        for (const p of pickPairs(await window.api.audiusTrending('House')).slice(0, 3)) {
          const got = await Promise.allSettled(p.map((r) => app.audiusPanel.fetchTrack(r)));
          if (ended) return;
          if (got.every((g) => g.status === 'fulfilled' && g.value)) { pair = got.map((g) => g.value); break; }
        }
      } catch (e) { offline = true; console.warn('[accoglienza] Audius:', errMsg(e)); }
    }
    if (ended) return;
    if (!pair) {
      const own = library.tracks;   // anche i brani di Audius e YouTube già scaricati
      pair = pickPair(own) || (own.length >= 2 ? own.slice(0, 2) : null);
    }
    if (!pair) {
      return stop(`${offline ? i18n.t('Non riesco a raggiungere Audius (manca la connessione?).') : i18n.t('Audius non mi ha dato due brani adatti.')} ${i18n.t('Trascina due brani nella libreria, poi premi Riprova.')}`);
    }
    await app.loadToDeck(pair[0], 'A');
    await app.loadToDeck(pair[1], 'B');
    if (ended) return;
    if (app.decks.A.track !== pair[0] || app.decks.B.track !== pair[1]) return stop(i18n.t('Non sono riuscito a caricare i brani sui deck: l\'avviso in alto dice perché.'));
    app.controls.xf.set(0);
    box.remove();
    tour(0);
  }

  const state = () => {
    const d = (id) => ({ playing: !!app.decks[id]?.playing, sync: !!app.decks[id]?.sync, loaded: !!app.decks[id]?.track });
    return { A: d('A'), B: d('B'), xf: app.engine.xfader };
  };
  const shown = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  function place() {
    if (!current || !bubble) return;
    const el = document.querySelector(current.target);
    if (!shown(el)) { bubble.classList.add('center'); ring.hidden = true; bubble.style.left = bubble.style.top = ''; return; }
    bubble.classList.remove('center');
    const r = el.getBoundingClientRect(), pad = 6;
    Object.assign(ring.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    ring.hidden = false;
    const bw = bubble.offsetWidth, bh = bubble.offsetHeight, W = innerWidth, H = innerHeight, gap = 14;
    // sotto il bersaglio se c'è posto, altrimenti sopra; se non c'è posto nemmeno sopra, a destra o a sinistra
    let top = r.bottom + gap + bh <= H ? r.bottom + gap : r.top - gap - bh;
    let left = r.left + r.width / 2 - bw / 2;
    if (top < 8) { top = r.top; left = r.right + gap + bw <= W ? r.right + gap : r.left - gap - bw; }
    bubble.style.left = `${Math.max(8, Math.min(W - bw - 8, left))}px`;
    bubble.style.top = `${Math.max(8, Math.min(H - bh - 8, top))}px`;
  }
  function tour(i) {
    if (i >= TOUR.length) return finish('new');
    current = TOUR[i];
    if (!bubble) {
      bubble = Object.assign(document.createElement('div'), { className: 'ob-bubble' });
      ring = Object.assign(document.createElement('div'), { className: 'ob-ring' });
      bubble.addEventListener('mousedown', noFocus);
      document.body.append(ring, bubble);
      window.addEventListener('resize', place);
    }
    bubble.innerHTML = `<div class="ob-n">${i18n.t('{i} di {n}', { i: i + 1, n: TOUR.length })}</div><h3>${current.title}</h3><p>${current.text}</p><div class="up-actions">
      <button type="button" class="tbtn" data-ob="close">${i18n.t('Chiudi il tour')}</button>
      <button type="button" class="tbtn${current.check ? '' : ' primary'}" data-ob="next">${current.check ? i18n.t('Salta') : i === TOUR.length - 1 ? i18n.t('Fine') : i18n.t('Avanti')}</button></div>`;
    bubble.querySelector('[data-ob="close"]').addEventListener('click', () => finish('new'));
    bubble.querySelector('[data-ob="next"]').addEventListener('click', () => tour(i + 1));
    document.activeElement?.blur();
    place();
    clearInterval(timer);
    // il passo va avanti da solo quando Dawnset vede che è fatto; intanto il fumetto segue il bersaglio
    timer = setInterval(() => {
      if (current !== TOUR[i]) return;
      if (current.check?.(state())) tour(i + 1); else place();
    }, 250);
  }

  const handle = { box, done, step: () => current?.id || null, close: () => finish(settings.s.onboarded || 'skip') };
  opened = handle;
  if (path === 'dj' || path === 'new') start(path); else welcome();
  return handle;
}
