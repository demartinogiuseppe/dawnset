// Schermata "Impara dai mix" (Task 10, bozza 1): si apre un mix (file o brano della libreria), l'analisi lavora in
// sottofondo (api.mix), poi la lettura: striscia del mix intero con un colore per brano e i simboli delle mosse
// (pieni = sicuro, tratteggiati = probabile), tabella delle mosse e dettaglio con l'ascolto e la rilettura sulla
// console (app.mixReplay). Le mosse poco sicure restano nascoste finché non si chiede "mostra".
import { $, clamp, escapeHtml, errMsg, setClass, setText, toast } from './util.js';
import { describe, KIND_NAMES } from './mix-text.js';
import { level } from './mix-detect.js';
import { cleanCuts, CUT_GAP, CUT_EDGE } from './mix-segments.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui

// simbolo e colore di ogni tipo di mossa (striscia, legenda, tabella)
const SYM = {
  transition: ['⇄', '#e5e7eb'], cut: ['T', '#e5e7eb'], bassSwap: ['B', '#f43f5e'], loop: ['L', '#a78bfa'], echo: ['E', '#22d3ee'],
  reverb: ['R', '#60a5fa'], filter: ['F', '#fb923c'], flanger: ['≈', '#f472b6'], brake: ['↓', '#facc15'], tempo: ['±', '#4ade80'],
  scratch: ['S', '#94a3b8'],
};
const TRACK_COLORS = ['#3d6dff', '#ffa02e'];   // brani dispari / pari, come i deck A e B della rilettura
const LEVEL_TEXT = { sure: i18n.t('sicuro'), maybe: i18n.t('probabile'), hidden: i18n.t('poco sicuro') };
const joinsOf = (L) => L.events.filter((e) => e.kind === 'transition' || e.kind === 'cut');
const STRIP_TOP = 52;   // px: sopra ci sono i simboli delle mosse, sotto la forma d'onda (come drawStrip)
// cambi di brano della lettura: quelli segnati dall'utente, o dove entra ogni brano trovato dall'app
const marksOf = (L) => (L.cuts ? [...L.cuts] : (L.tracks || []).slice(1).map((t) => +t.from.toFixed(3)));
const sameMarks = (x, y) => x.length === y.length && x.every((t, i) => Math.abs(t - y[i]) < 0.01);

// 4:48 · 1:02:14
function clock(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const symHtml = (ev) => {
  const [ch, c] = SYM[ev.kind] || ['?', '#94a3b8'];
  return `<span class="mv-sym ${level(ev.conf)}" style="--c:${c}">${ch}</span>`;
};

export function buildMixUI(app) {
  const api = window.api.mix, mr = app.mixReplay, btn = $('#btn-mix'), view = $('#mix-view');
  view.innerHTML = `
    <div class="mv-start">
      <h1>${i18n.t('Impara dai mix')}</h1>
      <p>${i18n.t('Apri la registrazione di un mix: leggo i brani, i passaggi e le mosse del DJ (loop, eco, filtri…) e te li faccio rivedere sulla console.')}</p>
      <div class="mv-sources"><button class="tbtn mv-open">${i18n.t('Apri un file…')}</button><button class="tbtn mv-from-lib">${i18n.t('Dal brano selezionato in libreria')}</button></div>
      <div class="mv-busy hidden"><div class="mv-bar"><i></i></div><span class="mv-pct"></span><button class="tbtn mv-cancel">${i18n.t('Annulla')}</button></div>
    </div>
    <div class="mv-read hidden">
      <div class="mv-head"><h1>${i18n.t('Impara dai mix')}</h1><span class="mv-src"></span><span class="spacer"></span>
        <span class="mv-sum"></span><button class="tbtn mv-other">${i18n.t('Apri un altro mix…')}</button></div>
      <div class="mv-strip"><canvas></canvas></div>
      <div class="mv-marks"><span class="mv-marks-label">${i18n.t('Cambi di brano')}</span>
        <button class="tbtn mv-mark-add" title="${i18n.t('Mette un cambio dove sta suonando il mix: premilo quando senti entrare il brano nuovo')}">${i18n.t('＋ Cambio qui')}</button>
        <button class="tbtn mv-mark-del">${i18n.t('Togli')}</button>
        <button class="tbtn primary mv-mark-apply">${i18n.t('Rileggi con i miei cambi')}</button>
        <button class="tbtn mv-mark-auto">${i18n.t('Torna ai cambi trovati dall\'app')}</button>
        <span class="mv-mark-note"></span></div>
      <div class="mv-legend"><span class="mv-kinds"></span><span class="spacer"></span><span class="mv-hidden-note"></span></div>
      <div class="mv-empty hidden">${i18n.t('Nessun passaggio trovato in questo mix')}</div>
      <div class="mv-main">
        <table class="mv-table"><thead><tr><th>${i18n.t('Tempo')}</th><th></th><th>${i18n.t('Mossa')}</th><th>${i18n.t('Dettagli')}</th><th>${i18n.t('Sicurezza')}</th></tr></thead><tbody></tbody></table>
        <div class="mv-detail"></div>
      </div>
    </div>`;
  const q = (sel) => view.querySelector(sel);
  const canvas = q('.mv-strip canvas'), tbody = q('.mv-table tbody'), detail = q('.mv-detail');
  // cur: la lettura mostrata { key, file, title, from, lettura, peaks }; prev: quella da rimettere se l'apertura fallisce
  let cur = null, phase = 'start', pct = 0, req = 0, sel = -1, showHidden = false, improved = false, dirty = true, drawnW = 0;
  let visible = false, opening = null;
  // cambi di brano che l'utente sta correggendo (secondi), quello scelto, quello trascinato; headX: dove sta il punto d'ascolto
  let marks = [], selMark = -1, drag = null, headX = -1;
  // "Rileggi" / "Torna" in corso: i cambi salvati prima, da rimettere se l'analisi si annulla o fallisce
  let restoreCuts = null;
  const undoCuts = () => {
    if (!restoreCuts) return;
    const { key, cuts } = restoreCuts;
    restoreCuts = null;
    api.setCuts(key, cuts).catch(() => {});
  };
  const marksChanged = () => !!cur && !sameMarks(marks, marksOf(cur.lettura));
  const stemsBy = new Map();   // chiave del mix → ultimo stato del miglioramento STEMS da main ({ pct } / { failed } / { off })

  const isShown = (ev) => showHidden || level(ev.conf) !== 'hidden';
  const shownIdx = () => (cur ? cur.lettura.events.map((e, i) => (isShown(e) ? i : -1)).filter((i) => i >= 0) : []);
  const setVisible = (on) => { visible = on; setClass(view, 'hidden', !on); dirty = true; };

  // ---- apertura e analisi: ogni apertura nuova (o Annulla) rende vecchia quella in corso ----
  async function open(file, { title = null, from = null } = {}) {
    const my = ++req, prev = cur;
    phase = 'busy'; pct = 0; opening = file; dirty = true;
    try {
      // si lascia la lettura di prima: se "Ascolta da qui" suonava, la rilettura finisce e il deck A torna com'era
      if (mr.active) await mr.exit();
      if (my !== req) return;
      // STEMS del mix solo con "separa al caricamento" acceso (impostazioni), come per i deck
      const r = await api.analyze(file, { stems: app.stemsAuto });
      if (my !== req) return;
      const raw = await api.peaks(r.key);
      if (my !== req) return;
      const f = new Float32Array(raw.slice().buffer), n = r.lettura.peaksLen || f.length / 3;
      cur = { key: r.key, file, title: title || r.lettura.source.title, from, lettura: r.lettura,
        peaks: { low: f.subarray(0, n), mid: f.subarray(n, 2 * n), high: f.subarray(2 * n, 3 * n) } };
      showHidden = improved = false;
      restoreCuts = null;   // la lettura con i cambi nuovi c'è: restano
      marks = marksOf(r.lettura); selMark = -1; drag = null;
      sel = shownIdx()[0] ?? -1;
      phase = 'read';
    } catch (e) {
      if (my !== req) return;
      undoCuts();
      cur = prev;
      phase = cur ? 'read' : 'start';
      if (!/annullata/.test(errMsg(e))) toast(i18n.t('Impara dai mix: {err}', { err: errMsg(e) }), 'error');
    }
    dirty = true;
  }
  function cancel() {
    req++;
    undoCuts();
    api.cancel().catch(() => {});
    phase = cur ? 'read' : 'start';
    dirty = true;
  }
  // solo l'avanzamento del mix che si sta aprendo (non quello di un'analisi annullata)
  api.onProgress((d) => { if (phase === 'busy' && d.file === opening) { pct = d.pct; dirty = true; } });
  api.onStems((d) => { stemsBy.set(d.key, d); dirty = true; });
  // STEMS finito: la stessa lettura rifatta con gli inviluppi; la mossa scelta resta se c'è ancora
  api.onUpdated(({ key, lettura }) => {
    stemsBy.delete(key);
    if (!cur || key !== cur.key) return;
    // una lettura fatta con altri cambi (miglioramento partito prima di "Rileggi") non vale più
    if (JSON.stringify(lettura.cuts || null) !== JSON.stringify(cur.lettura.cuts || null)) return;
    const old = cur.lettura.events[sel];
    if (!marksChanged() && !drag) { marks = marksOf(lettura); selMark = -1; }
    if (mr.active && mr.lettura === cur.lettura) mr.swapLettura(lettura);   // l'ascolto continua sulla lettura nuova
    cur.lettura = lettura;
    sel = old ? lettura.events.findIndex((e) => e.kind === old.kind && Math.abs(e.t - old.t) < 1) : -1;
    improved = true;
    dirty = true;
  });

  q('.mv-open').addEventListener('click', async () => { const f = await window.api.openFile(); if (f) open(f); });
  q('.mv-other').addEventListener('click', async () => {
    cur = null; phase = 'start'; dirty = true;
    if (mr.active) await mr.exit();   // senza la lettura non c'è più il pulsante "■ Ferma": la rilettura finisce qui
  });
  q('.mv-from-lib').addEventListener('click', () => {
    const t = app.library.selected && app.library.get(app.library.selected);
    if (!t) { toast(i18n.t('Scegli prima un brano nella libreria'), 'error'); return; }
    open(t.path, { title: t.artist ? `${t.artist} — ${t.title}` : t.title, from: t.source });
  });
  q('.mv-cancel').addEventListener('click', cancel);
  q('.mv-legend').addEventListener('click', (e) => { if (e.target.closest('.mv-show-hidden')) { showHidden = !showHidden; dirty = true; } });
  tbody.addEventListener('click', (e) => { const r = e.target.closest('tr[data-i]'); if (r) { sel = +r.dataset.i; dirty = true; } });
  // striscia: sopra (simboli) si sceglie una mossa; sulla forma d'onda una bandierina si sceglie e si trascina,
  // altrove si ascolta il mix da quel punto
  const timeAtX = (x) => clamp(x / canvas.clientWidth, 0, 1) * cur.lettura.source.duration;
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, d = cur && cur.lettura.source.duration;
    if (!d || phase !== 'read' || e.button !== 0) return;
    if (y < STRIP_TOP) {
      let best = -1, bd = 12;
      for (const i of shownIdx()) { const dx = Math.abs((cur.lettura.events[i].t / d) * r.width - x); if (dx < bd) { bd = dx; best = i; } }
      if (best >= 0) { sel = best; dirty = true; }
      return;
    }
    // la bandierina: la linea (±6 px) e la punta, disegnata 9 px a destra
    let k = -1, kd = Infinity;
    marks.forEach((m, i) => { const dx = x - (m / d) * r.width; if (dx >= -6 && dx <= 11 && Math.abs(dx) < kd) { kd = Math.abs(dx); k = i; } });
    if (k >= 0) {
      selMark = k; drag = { k, from: marks[k] };
      try { canvas.setPointerCapture(e.pointerId); } catch { /* puntatore non più attivo: il trascinamento resta sulla striscia */ }
      dirty = true;
      return;
    }
    listenAt(timeAtX(x));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || !cur) return;
    const d = cur.lettura.source.duration;
    marks[drag.k] = +clamp(timeAtX(e.clientX - canvas.getBoundingClientRect().left), CUT_EDGE, d - CUT_EDGE).toFixed(3);
    dirty = true;
  });
  const endDrag = () => {
    if (!drag) return;
    // troppo vicina a un'altra bandierina: torna dov'era (rileggendo sparirebbe)
    if (marks.some((m, i) => i !== drag.k && Math.abs(m - marks[drag.k]) < CUT_GAP)) {
      marks[drag.k] = drag.from;
      toast(i18n.t('Fra due cambi di brano servono almeno {n} secondi', { n: CUT_GAP }), 'error');
    }
    const t = marks[drag.k];
    marks.sort((a, b) => a - b);
    selMark = marks.indexOf(t);
    drag = null;
    dirty = true;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  async function listenAt(t) {
    if (await enterReplay()) mr.listenAt(t);
    dirty = true;
  }

  // cambi di brano: aggiungere dove suona il mix, togliere quello scelto, rileggere con i propri cambi o tornare a
  // quelli dell'app (l'analisi si rifà: la schermata mostra l'avanzamento come alla prima apertura)
  q('.mv-marks').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !cur || phase !== 'read') return;
    const d = cur.lettura.source.duration;
    if (b.classList.contains('mv-mark-add')) {
      if (!(mr.active && mr.lettura === cur.lettura)) return;
      const t = +app.decks.A.time.toFixed(3);
      if (t < CUT_EDGE || t > d - CUT_EDGE || marks.some((m) => Math.abs(m - t) < CUT_GAP)) {
        toast(i18n.t('Qui non metto un cambio: serve almeno {gap} secondi da un altro cambio e {edge} dall\'inizio e dalla fine del mix', { gap: CUT_GAP, edge: CUT_EDGE }), 'error');
        return;
      }
      marks = [...marks, t].sort((x, y) => x - y);
      selMark = marks.indexOf(t);
    } else if (b.classList.contains('mv-mark-del')) {
      if (selMark < 0) return;
      marks.splice(selMark, 1);
      selMark = -1;
    } else if (b.classList.contains('mv-mark-apply') || b.classList.contains('mv-mark-auto')) {
      const cuts = b.classList.contains('mv-mark-apply') ? cleanCuts(marks, d) : null;
      const before = { key: cur.key, cuts: cur.lettura.cuts || null };
      try { await api.setCuts(cur.key, cuts); } catch (err) { toast(i18n.t('Impara dai mix: {err}', { err: errMsg(err) }), 'error'); return; }
      restoreCuts = before;
      open(cur.file, { title: cur.title, from: cur.from });
      return;
    }
    dirty = true;
  });

  // ---- ascolto e rilettura (app.mixReplay): si entra una volta, con la lettura mostrata ----
  async function enterReplay() {
    if (mr.active && mr.lettura === cur.lettura) return true;
    if (mr.active) await mr.exit();
    return mr.enter(cur.lettura, { file: cur.file, peaks: cur.peaks, minLevel: showHidden ? 'hidden' : 'maybe' });
  }
  detail.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !cur || sel < 0) return;
    const i = sel;
    if (b.classList.contains('mv-listen')) {
      if (mr.active) { await mr.exit(); return; }
      if (await enterReplay()) mr.listenFrom(i);
    } else if (await enterReplay()) {
      setVisible(false);
      if (b.classList.contains('mv-review')) mr.show(i); else mr.replayAll(0);
    }
  });

  // pulsante in alto: apre e chiude la schermata; con la rilettura sulla console diventa "Torna alla lettura"
  btn.addEventListener('click', async () => {
    if (visible) { setVisible(false); return; }
    if (mr.active) await mr.exit();
    setVisible(true);
  });

  // ---- disegno ----
  function drawStrip() {
    const L = cur.lettura, dpr = window.devicePixelRatio || 1;
    const W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr);
    if (!W || !H) return;
    canvas.width = W; canvas.height = H;
    drawnW = canvas.clientWidth;
    const g = canvas.getContext('2d'), d = L.source.duration || 1, X = (t) => (t / d) * W;
    const top = 52 * dpr, bot = H - 22 * dpr, mid = (top + bot) / 2, half = (bot - top) / 2;
    g.clearRect(0, 0, W, H);
    // forma d'onda: in ogni colonna il colore del brano che sta suonando (nella sovrapposizione quello che entra)
    const p = cur.peaks, n = p.low.length, tracks = L.tracks || [];
    let k = 0;
    for (let x = 0; x < W; x++) {
      const t = ((x + 0.5) / W) * d;
      while (k + 1 < tracks.length && t >= tracks[k + 1].from) k++;
      const i0 = Math.floor((x / W) * n), i1 = Math.max(i0 + 1, Math.floor(((x + 1) / W) * n));
      let m = 0;
      for (let i = i0; i < i1 && i < n; i++) m = Math.max(m, p.low[i], p.mid[i], p.high[i]);
      g.fillStyle = TRACK_COLORS[k % 2];
      const h = Math.max(dpr, m * half * 0.95);
      g.fillRect(x, mid - h, 1, 2 * h);
    }
    // passaggi: velo chiaro sulla sovrapposizione; etichetta "n · BPM" sotto l'inizio di ogni brano
    g.fillStyle = 'rgba(255,255,255,0.18)';
    for (let j = 1; j < tracks.length; j++) if (tracks[j].from < tracks[j - 1].to) g.fillRect(X(tracks[j].from), top, Math.max(dpr, X(tracks[j - 1].to) - X(tracks[j].from)), bot - top);
    g.font = `${11 * dpr}px Bahnschrift, sans-serif`;
    g.fillStyle = '#8b94a7';
    g.textBaseline = 'top';
    tracks.forEach((tr, j) => g.fillText(`${j + 1} · ${tr.bpm ? Math.round(tr.bpm) : '?'}`, X(tr.from) + 4 * dpr, bot + 6 * dpr));
    // la mossa scelta: una linea sulla forma d'onda
    if (L.events[sel]) { g.fillStyle = '#22d3ee'; g.fillRect(Math.round(X(L.events[sel].t)), top, 2 * dpr, bot - top); }
    // cambi di brano: una bandierina in cima alla forma d'onda (gialla quella scelta)
    marks.forEach((m, k) => {
      const x = Math.round(X(m));
      g.fillStyle = k === selMark ? '#facc15' : 'rgba(255,255,255,0.9)';
      g.fillRect(x, top, Math.max(1, Math.round(dpr)), bot - top);
      g.beginPath(); g.moveTo(x, top); g.lineTo(x + 9 * dpr, top + 5 * dpr); g.lineTo(x, top + 10 * dpr); g.closePath(); g.fill();
    });
    // dove sta suonando il mix
    headX = -1;
    if (mr.active && mr.lettura === L) {
      headX = Math.round((app.decks.A.time / d) * canvas.clientWidth);
      g.fillStyle = '#4ade80';
      g.fillRect(Math.round(X(app.decks.A.time)), top - 4 * dpr, 2 * dpr, bot - top + 8 * dpr);
    }
    // simboli: pieni = sicuro, tratteggiati = probabile (e poco sicuro, più tenue); due file se si sovrappongono
    const s = 18 * dpr, last = [-1e9, -1e9];
    for (const i of shownIdx()) {
      const ev = L.events[i], lv = level(ev.conf), [ch, c] = SYM[ev.kind] || ['?', '#94a3b8'];
      const x = Math.min(W - s, Math.max(0, X(ev.t) - s / 2)), row = x - last[0] >= s + 2 * dpr ? 0 : 1;
      last[row] = x;
      const y = (6 + row * 22) * dpr;
      g.globalAlpha = lv === 'hidden' ? 0.5 : 1;
      g.setLineDash(lv === 'sure' ? [] : [3 * dpr, 2 * dpr]);
      g.fillStyle = lv === 'sure' ? c : '#0f1218';
      g.strokeStyle = c;
      g.lineWidth = 1.5 * dpr;
      g.beginPath(); g.roundRect(x, y, s, s, 4 * dpr); g.fill(); g.stroke();
      g.fillStyle = lv === 'sure' ? '#000' : c;
      g.font = `700 ${10 * dpr}px Bahnschrift, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(ch, x + s / 2, y + s / 2 + dpr);
      g.textAlign = 'left';
      if (i === sel) { g.setLineDash([]); g.strokeStyle = '#fff'; g.strokeRect(x - 2 * dpr, y - 2 * dpr, s + 4 * dpr, s + 4 * dpr); }
    }
    g.setLineDash([]);
    g.globalAlpha = 1;
  }

  function renderRead() {
    const L = cur.lettura, ev = L.events, idx = shownIdx();
    const nShown = ev.filter((e) => level(e.conf) !== 'hidden').length, nHidden = ev.length - nShown, nJoins = joinsOf(L).length;
    const src = [`«${cur.title}»`, clock(L.source.duration), cur.from === 'youtube' ? i18n.t('scaricato da YouTube') : ''].filter(Boolean);
    q('.mv-src').textContent = src.join(' · ');
    // la riga c'è solo finché main dice che il miglioramento lavora (con la sua percentuale)
    const st = stemsBy.get(cur.key);
    const stems = improved ? `<span class="mv-stems done">${i18n.t('Lettura migliorata con STEMS')}</span>`
      : !L.stems && st && st.pct != null ? `<span class="mv-stems">${i18n.t('Miglioro lo scambio dei bassi con STEMS… {pct}%', { pct: st.pct })}</span>` : '';
    const nTracks = (L.tracks || []).length;
    q('.mv-sum').innerHTML = stems + i18n.t('Lettura completata: {tracks}, {joins}, {moves}', {
      tracks: nTracks === 1 ? i18n.t('{n} brano', { n: nTracks }) : i18n.t('{n} brani', { n: nTracks }),
      joins: nJoins === 1 ? i18n.t('{n} passaggio', { n: nJoins }) : i18n.t('{n} passaggi', { n: nJoins }),
      moves: nShown === 1 ? i18n.t('{n} mossa', { n: nShown }) : i18n.t('{n} mosse', { n: nShown }),
    });
    const kinds = [...new Set(idx.map((i) => ev[i].kind))];
    // in tedesco i nomi restano con la maiuscola
    const lower = (s) => (i18n.currentLang() === 'de' ? s : s.toLowerCase());
    q('.mv-kinds').innerHTML = kinds.map((k) => `<span>${symHtml({ kind: k, conf: 1 })} ${escapeHtml(lower(KIND_NAMES[k] || k))}</span>`).join('')
      + (kinds.length ? `<span class="mv-key"><span class="mv-sym sure" style="--c:#a78bfa"></span> ${i18n.t('pieno = sicuro')}</span><span class="mv-key"><span class="mv-sym maybe" style="--c:#a78bfa"></span> ${i18n.t('tratteggiato = probabile')}</span>` : '');
    const hiddenText = nHidden === 1
      ? (showHidden ? i18n.t('{n} mossa poco sicura mostrata', { n: nHidden }) : i18n.t('{n} mossa poco sicura nascosta', { n: nHidden }))
      : (showHidden ? i18n.t('{n} mosse poco sicure mostrate', { n: nHidden }) : i18n.t('{n} mosse poco sicure nascoste', { n: nHidden }));
    q('.mv-hidden-note').innerHTML = nHidden
      ? `${hiddenText} · <a class="mv-show-hidden">${showHidden ? i18n.t('nascondi') : i18n.t('mostra')}</a>`
      : '';
    setClass(q('.mv-empty'), 'hidden', nJoins > 0);
    tbody.innerHTML = idx.map((i) => {
      const e = ev[i], t = describe(e, L), lv = level(e.conf);
      const badge = e.marked ? `<span class="mv-badge mine">${i18n.t('segnato da te')}</span>` : `<span class="mv-badge ${lv}">${LEVEL_TEXT[lv]}</span>`;
      return `<tr data-i="${i}" class="${i === sel ? 'sel' : ''}"><td>${clock(e.t)}</td><td>${symHtml(e)}</td><td>${escapeHtml(t.title)}</td>`
        + `<td class="mv-dt">${escapeHtml(t.detail)}</td><td>${badge}</td></tr>`;
    }).join('');
    const e = ev[sel];
    if (!e || !isShown(e)) { detail.innerHTML = idx.length ? `<p class="mv-dim">${i18n.t('Scegli una mossa nella tabella o sulla striscia.')}</p>` : ''; } else {
      const t = describe(e, L), k = idx.indexOf(sel);
      detail.innerHTML = `<div class="mv-dim">${clock(e.t)} · ${i18n.t('mossa {k} di {n}', { k: k + 1, n: idx.length })}</div><h2>${escapeHtml(t.title)}</h2>`
        + `<p>${escapeHtml(t.body)}</p><div class="mv-acts"><button class="tbtn primary mv-listen"></button>`
        + `<button class="tbtn mv-review">${i18n.t('Rivedi sulla console')}</button><button class="tbtn mv-all">${i18n.t('Rivedi tutto il mix')}</button></div>`;
    }
    drawStrip();
  }

  function render() {
    // pulsante in alto (anche a schermata chiusa)
    setClass(btn, 'on', visible);
    setText(btn, !visible && mr.active ? i18n.t('Torna alla lettura') : i18n.t('Impara dai mix'));
    if (!visible) return;
    if (cur && phase === 'read' && canvas.clientWidth !== drawnW) dirty = true;   // finestra ridimensionata
    const listening = !!cur && mr.active && mr.lettura === cur.lettura;
    if (cur && phase === 'read' && (listening ? Math.round((app.decks.A.time / cur.lettura.source.duration) * canvas.clientWidth) : -1) !== headX) dirty = true;
    if (dirty) draw();
    const listen = q('.mv-listen');   // "Ascolta da qui" diventa "Ferma" finché la rilettura suona
    if (listen) setText(listen, mr.active ? i18n.t('■ Ferma') : i18n.t('▶ Ascolta da qui'));
    if (cur && phase === 'read') marksUi(listening);
  }

  // riga dei cambi di brano: quali tasti valgono e a che punto è la correzione
  function marksUi(listening) {
    const changed = marksChanged();
    q('.mv-mark-add').disabled = !(listening && app.decks.A.playing);
    q('.mv-mark-del').disabled = selMark < 0;
    q('.mv-mark-apply').disabled = !changed;
    setClass(q('.mv-mark-auto'), 'hidden', !cur.lettura.cuts);
    const n = marks.length, one = n === 1;
    const state = changed
      ? (one ? i18n.t('{n} cambio non ancora riletti: premi «Rileggi con i miei cambi»', { n }) : i18n.t('{n} cambi non ancora riletti: premi «Rileggi con i miei cambi»', { n }))
      : cur.lettura.cuts
        ? (one ? i18n.t('{n} cambio segnati da te', { n }) : i18n.t('{n} cambi segnati da te', { n }))
        : (one ? i18n.t('{n} cambio trovati dall\'app', { n }) : i18n.t('{n} cambi trovati dall\'app', { n }));
    setText(q('.mv-mark-note'), `${state} · ${i18n.t('clic sulla forma d\'onda: ascolti da lì · trascina le bandierine per spostarle')}`);
  }

  function draw() {
    dirty = false;
    setClass(q('.mv-start'), 'hidden', phase === 'read');
    setClass(q('.mv-read'), 'hidden', phase !== 'read');
    setClass(q('.mv-busy'), 'hidden', phase !== 'busy');
    setClass(q('.mv-sources'), 'hidden', phase === 'busy');
    q('.mv-bar i').style.width = `${pct}%`;
    setText(q('.mv-pct'), i18n.t('Analizzo il mix… {pct}%', { pct }));
    if (phase === 'read' && cur) renderRead();
  }

  return { render, open, get state() { return { phase, pct, file: cur && cur.file, lettura: cur && cur.lettura, marks: [...marks], selMark }; } };
}
