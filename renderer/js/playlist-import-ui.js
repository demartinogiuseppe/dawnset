// Finestra "Playlist di streaming": un CSV esportato (Spotify, Apple Music, TIDAL… con TuneMyMusic, Exportify o
// Soundiiz) o un link (Audius, YouTube). Ogni brano si cerca nei tuoi file, poi su Audius, poi su Jamendo (solo
// con la chiave dell'utente), poi su YouTube;
// si sceglie riga per riga e alla fine si scarica quello che manca e si crea la playlist con lo stesso nome e ordine.
import { $, errMsg, escapeHtml, toast } from './util.js';
import { confirmRights } from './yt-rights.js';
import { parseCsv, scorer, MATCH_MIN, clean } from './streaming.js';
import * as i18n from './i18n.js';

const LABEL = { local: i18n.t('Nei tuoi file'), audius: 'Audius', jamendo: 'Jamendo', youtube: 'YouTube' };
const isYt = (u) => /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(u);
const who = (x) => [x.artist, x.title].filter(Boolean).join(' – ');

// data = { name, items } già letto (CSV trascinato, autotest); senza, si chiede il link o il file.
// opts.youtube = false: la casella di YouTube parte spenta. Per l'autotest: box.ready (ricerca finita),
// box.finished (playlist creata), box.rows()
export function openStreamImport(library, data = null, opts = {}) {
  const api = opts.api || window.api;   // opts.api: servizi finti dell'autotest
  const box = document.createElement('dialog');
  box.className = 'setlist import stream-import';
  box.innerHTML = `<h2>${i18n.t('Playlist di streaming')}</h2>
    <div class="si-src">
      <p class="hint">${library.youtubeOn?.() ? i18n.t('Spotify, Apple Music, TIDAL, Deezer, SoundCloud e gli altri: esporta la playlist in CSV con TuneMyMusic, Exportify o Soundiiz e sceglila qui. Per Audius e YouTube basta il link.') : i18n.t('Spotify, Apple Music, TIDAL, Deezer, SoundCloud e gli altri: esporta la playlist in CSV con TuneMyMusic, Exportify o Soundiiz e sceglila qui. Per Audius basta il link.')}</p>
      <div class="up-actions"><input class="si-url" type="url" placeholder="${i18n.t('Incolla il link della playlist…')}"><button type="button" class="tbtn" data-s="link">${i18n.t('Leggi il link')}</button><button type="button" class="tbtn" data-s="csv">${i18n.t('File CSV…')}</button></div>
    </div>
    <label class="chk"><input type="checkbox" data-s="yt" checked> ${library.jamendoKey?.() ? i18n.t('Cerca su YouTube i brani che non trovo nei tuoi file, su Audius né su Jamendo') : i18n.t('Cerca su YouTube i brani che non trovo nei tuoi file né su Audius')}</label>
    <p class="hint" data-s="status"></p>
    <div class="si-rows"></div>
    <div class="up-actions"><button type="button" class="tbtn hidden" data-s="copy">${i18n.t("Copia l'elenco dei mancanti")}</button><button type="button" class="tbtn" data-s="cancel">${i18n.t('Annulla')}</button><button type="button" class="tbtn primary" data-s="ok" disabled>${i18n.t('Scarica e crea playlist')}</button></div>`;
  library.root.ownerDocument.body.append(box);   // la libreria può essere in una finestra sua
  const el = (k) => $(`[data-s="${k}"]`, box), list = $('.si-rows', box);
  const status = (s) => { el('status').textContent = s; };
  let rows = [], name = '', closed = false, done = false, missing = [], fails = 0, pausing = false, jamendoErr = '', ytErr = '';
  // YouTube: solo se l'utente l'ha attivato col suo yt-dlp. ffmpeg (unisce audio e video): la domanda d'installarlo sta
  // in un angolo, fuori da questa finestra, e una finestra modale la renderebbe non cliccabile. Per il tempo della
  // domanda questa si chiude, poi si riapre
  const ytOn = !!library.youtubeOn?.();
  async function needYt() {
    const t = library.tools;
    if (!ytOn || !t) return false;
    if (t.has('ffmpeg')) return true;
    pausing = true;
    box.close();
    try { return await t.need('ffmpeg'); } finally { if (!closed) box.showModal(); }
  }
  let ready, finished;
  box.ready = new Promise((r) => { ready = r; });
  box.finished = new Promise((r) => { finished = r; });
  box.rows = () => rows;
  el('yt').checked = ytOn && opts.youtube !== false;
  el('yt').closest('label').classList.toggle('hidden', !ytOn);   // .chk è flex: l'attributo hidden non basterebbe

  const rowHtml = (r, i) => `<div class="si-row ${r.opts ? (r.pick ? 'ok' : 'miss') : ''}">
      <span class="si-n">${i + 1}</span><span class="si-t" title="${escapeHtml(who(r.item))}">${escapeHtml(who(r.item))}</span>
      ${r.opts ? `<select data-i="${i}">${r.opts.map((c, j) => `<option value="${j}"${c === r.pick ? ' selected' : ''}>${LABEL[c.src]}: ${escapeHtml(c.label)}</option>`).join('')}
        <option value="-1"${r.pick ? '' : ' selected'}>${r.opts.length ? i18n.t('— non prendere') : i18n.t('non trovato')}</option></select>` : '<span class="si-wait">…</span>'}</div>`;
  const render = () => { list.innerHTML = rows.map(rowHtml).join(''); };
  const renderRow = (i) => { if (list.children[i]) list.children[i].outerHTML = rowHtml(rows[i], i); };
  const count = () => {
    const ok = rows.filter((r) => r.pick).length;
    const tot = rows.length;
    status((ok < tot ? i18n.t('"{name}": {ok} di {tot} brani trovati, {miss} non trovati.', { name, ok, tot, miss: tot - ok }) : i18n.t('"{name}": {ok} di {tot} brani trovati.', { name, ok, tot }))
      + (fails ? ` ${fails === 1 ? i18n.t('Audius non ha risposto una volta: controlla la connessione a internet.') : i18n.t('Audius non ha risposto {n} volte: controlla la connessione a internet.', { n: fails })}` : '')
      + (ytErr ? ` ${i18n.t('YouTube non ha cercato: {err}. yt-dlp potrebbe essere vecchio: Aggiorna yt-dlp in Audio e impostazioni → YouTube.', { err: ytErr })}` : '')
      + (jamendoErr ? ` ${i18n.t('Jamendo non ha cercato: {err}.', { err: jamendoErr })}` : ''));
    el('ok').disabled = !ok;
  };

  // un brano → candidati delle tre fonti (le due migliori per fonte) e la scelta, se ce n'è una buona
  async function find(item, useYt) {
    const cands = [], score = scorer(item);
    const add = (src, xs, view = (x) => x) => {
      for (const x of xs) { const v = view(x), s = score(v); if (s >= 0.4) cands.push({ src, x, label: who(v), score: s }); }
    };
    add('local', library.tracks);
    if (item.audius && !item.audius.gated) cands.push({ src: 'audius', x: item.audius, label: who(item.audius), score: 1 });   // download in vendita: no
    if (item.yt) cands.push({ src: 'youtube', x: item.yt, label: item.yt.title, score: 1 });
    const good = () => cands.some((c) => c.score >= MATCH_MIN);
    if (!good()) {
      try { add('audius', (await api.audiusSearch(`${item.artist} ${clean(item.title)}`.trim())).filter((x) => !x.gated)); } catch { fails++; }   // Audius non risponde: si prova YouTube
    }
    const jkey = (library.jamendoKey && library.jamendoKey()) || '';
    if (!good() && jkey && !jamendoErr && !closed) {   // Jamendo solo con la chiave dell'utente; al primo errore (chiave sbagliata…) basta
      try { add('jamendo', await api.jamendoSearch(`${item.artist} ${clean(item.title)}`.trim(), jkey)); } catch (e) { jamendoErr = errMsg(e); }
    }
    if (!good() && useYt && !closed) {
      try { add('youtube', await api.ytSearch(`${item.artist} - ${item.title}`), (e) => ({ title: e.title, artist: e.channel, duration: e.duration })); } catch (e) { ytErr ||= errMsg(e); }   // di solito yt-dlp vecchio, non la rete
    }
    const opts = Object.keys(LABEL).flatMap((s) => cands.filter((c) => c.src === s).sort((a, b) => b.score - a.score).slice(0, 2))
      .sort((a, b) => b.score - a.score);
    return { opts, pick: opts.find((c) => c.score >= MATCH_MIN) || null };
  }

  async function start(d) {
    if (!d || !d.items.length) { toast(i18n.t('Nella playlist non ci sono brani'), 'error'); return; }
    $('.si-src', box).classList.add('hidden');
    name = d.name;
    rows = d.items.map((item) => ({ item, opts: null, pick: null }));
    render();
    let useYt = el('yt').checked;
    if (useYt && !(await needYt())) el('yt').checked = useYt = false;   // chiesto una volta sola
    el('yt').disabled = true;
    for (const [i, r] of rows.entries()) {
      if (closed) return;
      status(i18n.t('Cerco {n} di {tot}: {what}', { n: i + 1, tot: rows.length, what: who(r.item) }));
      Object.assign(r, await find(r.item, useYt));
      renderRow(i);
      await new Promise((res) => setTimeout(res, 0));   // la console e il resto dell'interfaccia restano vivi
    }
    count();
    ready();
  }

  async function fetchOne(c) {
    if (c.src === 'local') return c.x;
    if (c.src === 'audius') return library.addStream(await api.audiusDownload(c.x), 'audius');
    if (c.src === 'jamendo') return library.addStream(await api.jamendoDownload(c.x), 'jamendo');
    return library.addStream(await api.ytDownload({ id: c.x.id, url: c.x.url, audioOnly: true }), 'youtube', c.x.thumb);
  }

  // scarica una volta sola anche i brani ripetuti, poi crea (o completa) la playlist
  async function run() {
    el('ok').disabled = true;
    for (const s of list.querySelectorAll('select')) s.disabled = true;
    let want = rows.filter((r) => r.pick);
    const got = new Map(), ids = [];
    missing = rows.filter((r) => !r.pick).map((r) => who(r.item));
    // brani nuovi da YouTube: una sola conferma dei diritti per tutta l'importazione. Senza, quelli restano fuori
    const fromYt = want.filter((r) => r.pick.src === 'youtube' && !library.tracks.some((t) => t.source === 'youtube' && t.ytId === r.pick.x.id));
    const ytCount = new Set(fromYt.map((r) => r.pick.x.id)).size;
    if (ytCount && !(await confirmRights(box.ownerDocument, { count: ytCount, title: fromYt[0].pick.label }))) {
      for (const r of fromYt) missing.push(i18n.t('{what} (da YouTube: diritti non confermati)', { what: who(r.item) }));
      want = want.filter((r) => !fromYt.includes(r));
      if (!want.length) {   // niente da scaricare: nessuna playlist vuota, si può cambiare scelta e riprovare
        status(i18n.t('Nessun brano scaricato: per i brani di YouTube non hai confermato di avere i diritti.'));
        el('ok').disabled = false;
        for (const s of list.querySelectorAll('select')) s.disabled = false;
        return;
      }
    }
    for (const [n, r] of want.entries()) {
      if (closed) return;
      status(i18n.t('Scarico {n} di {tot}: {what}', { n: n + 1, tot: want.length, what: r.pick.label }));
      const key = `${r.pick.src}:${r.pick.x.id}`;
      if (!got.has(key)) got.set(key, fetchOne(r.pick).catch((e) => { missing.push(i18n.t('{what} (download non riuscito: {err})', { what: who(r.item), err: errMsg(e) })); return null; }));
      const t = await got.get(key);
      if (t) ids.push(t.id);
    }
    const p = library.applyStreamImport(name, ids);
    done = true;
    const nIds = new Set(ids).size;
    status(missing.length ? i18n.t('Playlist "{name}" pronta: {n} brani, {m} mancanti.', { name: p.name, n: nIds, m: missing.length }) : i18n.t('Playlist "{name}" pronta: {n} brani.', { name: p.name, n: nIds }));
    el('ok').classList.add('hidden');
    el('cancel').textContent = i18n.t('Chiudi');
    el('copy').classList.toggle('hidden', !missing.length);
    toast(missing.length ? i18n.t('Playlist "{name}": {n} brani, {m} mancanti', { name: p.name, n: nIds, m: missing.length }) : i18n.t('Playlist "{name}": {n} brani', { name: p.name, n: nIds }));
    finished(p);
  }

  el('link').addEventListener('click', async () => {
    const url = $('.si-url', box).value.trim();
    if (!url) return;
    status(i18n.t('Leggo la playlist…'));
    try {
      if (isYt(url)) {
        if (!ytOn) { status(i18n.t('YouTube è spento: attivalo nelle impostazioni con il tuo yt-dlp')); return; }
        if (!(await needYt())) { status(''); return; }
        const res = await api.ytSearch(url);
        await start({ name: (res[0] && res[0].list) || i18n.t('Playlist di YouTube'), items: res.map((e) => ({ title: e.title, artist: e.channel, duration: e.duration, yt: e })) });
      } else await start(await window.api.streamPlaylist(url));
    } catch (e) { status(''); toast(i18n.t('Playlist non letta: {err}', { err: errMsg(e) }), 'error'); }
  });
  el('csv').addEventListener('click', async () => {
    try {
      const [f] = await window.api.readLists(null, 'csv');
      if (f) await start(parseCsv(f.text, `${f.name}.csv`));
    } catch (e) { toast(i18n.t('File non letto: {err}', { err: errMsg(e) }), 'error'); }
  });
  list.addEventListener('change', (e) => {
    const s = e.target.closest('select[data-i]');
    if (!s) return;
    const r = rows[+s.dataset.i];
    r.pick = +s.value >= 0 ? r.opts[+s.value] : null;
    s.closest('.si-row').className = `si-row ${r.pick ? 'ok' : 'miss'}`;
    count();
  });
  el('copy').addEventListener('click', () => {
    if (navigator.clipboard) navigator.clipboard.writeText(missing.join('\n')).then(() => toast(i18n.t('Elenco copiato')), () => {});
  });
  el('cancel').addEventListener('click', () => box.close());
  el('ok').addEventListener('click', () => run());
  box.addEventListener('close', () => {
    if (pausing) { pausing = false; return; }   // chiusa un momento per la domanda su yt-dlp
    closed = !done;
    box.remove();
  });
  box.showModal();
  if (data) start(data);
  return box;
}
