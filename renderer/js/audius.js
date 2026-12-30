// Schede dei servizi gratuiti (Audius, Jamendo): cerca, A / B / + Libreria. Il brano si scarica in cache come quelli
// di YouTube, così analisi, sync, STEMS ed effetti funzionano uguali. Il nome dell'artista resta sempre in vista (lo
// chiedono le licenze di Audius e Creative Commons). I brani riservati o non scaricabili non arrivano (streaming.js).
// Jamendo vuole la chiave (client ID) dell'utente: senza, la scheda spiega come averla.
import { $, errMsg, escapeHtml, fmtDuration, toast } from './util.js';
import { camelot } from './analysis-core.js';
import { gigUse, GIG_NOTICE } from './streaming.js';
import { t } from './i18n.js';

export const AUDIUS = {
  name: 'Audius', source: 'audius', placeholder: t('Cerca su Audius: artista, titolo, genere…'),
  empty: t("Cerca un brano su Audius: musica gratuita caricata dagli artisti.<br>Il brano intero (MP3 320 kbps) viene scaricato in locale, così BPM, forma d'onda e sync funzionano come con i tuoi file. Se l'artista vende il download, lo compri sulla sua pagina.") + '<br><br>' + GIG_NOTICE,
  search: (q) => window.api.audiusSearch(q), download: (r) => window.api.audiusDownload(r), onProgress: (cb) => window.api.onAudiusProgress(cb),
  sub: (r) => [escapeHtml(r.artist), r.duration && fmtDuration(r.duration), r.bpm && `${Math.round(r.bpm)} BPM`, r.key && camelot(r.key), escapeHtml(r.genre)],
};

// Jamendo: la chiave sta nelle impostazioni dell'utente (settings.s.keys.jamendo) e va solo a Jamendo
export const jamendoService = (settings) => ({
  name: 'Jamendo', source: 'jamendo', placeholder: t('Cerca su Jamendo: artista, titolo, genere…'),
  empty: t("Cerca un brano su Jamendo: musica gratuita con licenza Creative Commons. Cita l'artista quando la suoni.<br>Arrivano solo i brani che l'artista lascia scaricare (MP3), così BPM, forma d'onda e sync funzionano come con i tuoi file.") + '<br><br>' + GIG_NOTICE,
  key: () => ((settings.s.keys || {}).jamendo || '').trim(),
  setKey: (k) => { settings.s.keys = { ...(settings.s.keys || {}), jamendo: String(k || '').trim() }; settings.save(); settings.showKeys?.(); },
  keyHelp: t("Per cercare su Jamendo serve una chiave gratuita, tua (uso non commerciale): su <b>devportal.jamendo.com</b> crei un account, poi un'applicazione, e copi qui il suo <b>Client ID</b>. Resta solo su questo PC e va solo a Jamendo."),
  helpUrl: 'https://devportal.jamendo.com/',
  search: (q) => window.api.jamendoSearch(q, ((settings.s.keys || {}).jamendo || '').trim()), download: (r) => window.api.jamendoDownload(r), onProgress: (cb) => window.api.onJamendoProgress(cb),
  sub: (r) => [escapeHtml(r.artist), r.duration && fmtDuration(r.duration), escapeHtml(r.genre)],
});

export class StreamPanel {
  constructor(root, library, app, svc = AUDIUS) {
    this.library = library;
    this.app = app;
    this.svc = svc;
    this.root = root;
    this.results = [];
    this.inflight = new Map();
    root.innerHTML = `
      <div class="yt-toolbar">
        <input class="yt-q" type="search" placeholder="${svc.placeholder}">
        <button class="tbtn primary" data-a="search">${t('Cerca')}</button>
        <label class="chk gig-only" title="${t('Nasconde i brani con licenza non commerciale o con tutti i diritti riservati')}"><input type="checkbox"> ${t('Solo brani per serate a pagamento')}</label>
        <span class="yt-status"></span>
      </div>
      <div class="yt-results"></div>`;
    this.q = $('.yt-q', root);
    this.status = $('.yt-status', root);
    this.list = $('.yt-results', root);
    this.gigBox = $('.gig-only input', root);
    this.gigBox.addEventListener('change', () => {   // una sola scelta per Audius e Jamendo, che si ricorda
      app.settings.s.gigOnly = this.gigBox.checked;
      app.settings.save?.();
      if (this.results.length) this.render();
    });
    this.q.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.search(); });
    $('[data-a="search"]', root).addEventListener('click', () => this.search());
    this.list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'), row = e.target.closest('.yt-item');
      if (b && row) this.act(this.results[+row.dataset.i], b.dataset.act, row);
      if (e.target.closest('[data-a="buy"]') && row) window.api.openWeb(`https://audius.co${this.results[+row.dataset.i].permalink}`);
      if (e.target.closest('[data-a="key-save"]')) this.saveKey();
      if (e.target.closest('[data-a="key-help"]')) window.api.openWeb(svc.helpUrl);
    });
    this.list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('.key-help input')) this.saveKey(); });
    this.refresh();
    svc.onProgress(({ id, pct }) => {
      for (const bar of this.list.querySelectorAll(`.yt-item[data-id="${CSS.escape(id)}"] .yt-progress i`)) bar.style.width = `${pct}%`;
    });
  }

  // senza chiave, o con una chiave rifiutata (Jamendo): come averla e dove incollarla; altrimenti il testo di benvenuto
  refresh() {
    if (this.results.length) return;
    const { svc } = this;
    this.list.innerHTML = svc.key && (!svc.key() || this.badKey)
      ? `<div class="yt-empty key-help">${this.badKey ? `<p><b>${escapeHtml(this.badKey)}</b></p>` : ''}<p>${svc.keyHelp}</p><div class="up-actions"><input type="text" spellcheck="false" autocomplete="off" placeholder="${t('Incolla qui il Client ID')}" value="${escapeHtml(svc.key())}"><button type="button" class="tbtn primary" data-a="key-save">${t('Salva')}</button><button type="button" class="tbtn" data-a="key-help">${t('Apri devportal.jamendo.com')}</button></div></div>`
      : `<div class="yt-empty">${svc.empty}</div>`;
  }

  // la chiave incollata nella scheda (Salva o Invio)
  saveKey() {
    const k = $('.key-help input', this.list).value.trim();
    if (!k) { toast(t('Incolla prima il Client ID di {svc}', { svc: this.svc.name }), 'error'); return; }
    this.svc.setKey(k);
    this.badKey = '';
    this.refresh();
    if (this.q.value.trim()) this.search();   // la ricerca chiesta prima della chiave
  }

  async search(q = this.q.value.trim()) {
    if (!q) return;
    this.q.value = q;
    if (this.svc.key && !this.svc.key()) { this.results = []; this.refresh(); return; }   // senza chiave non si chiama il servizio
    this.status.textContent = t('Ricerca…');
    try {
      this.results = await this.svc.search(q);
      this.status.textContent = t('{n} risultati', { n: this.results.length });
      this.render();
    } catch (e) {
      this.status.textContent = '';
      toast(t('Ricerca su {svc} non riuscita: {err}', { svc: this.svc.name, err: errMsg(e) }), 'error');
      // chiave mancante, sbagliata o sospesa: il campo per correggerla torna nella scheda
      if (this.svc.key && /chiave/i.test(errMsg(e))) { this.badKey = errMsg(e); this.results = []; this.refresh(); }
    }
  }

  // ogni brano dice se si può suonare in una serata a pagamento; con la casella si vedono solo quelli. I brani di
  // Audius con il download in vendita non si scaricano: si apre la loro pagina
  render() {
    if (!this.results.length) { this.list.innerHTML = `<div class="yt-empty">${t('Nessun risultato.')}</div>`; return; }
    const only = !!this.app.settings?.s?.gigOnly;
    this.gigBox.checked = only;
    const items = this.results.map((r, i) => ({ r, i, g: gigUse({ source: this.svc.source, license: r.license }) }));
    const shown = only ? items.filter((x) => x.g.ok === true) : items, hidden = items.length - shown.length;
    const n = this.results.length;
    this.status.textContent = !hidden ? t('{n} risultati', { n }) : hidden === 1 ? t('{n} risultati, 1 nascosto (non per serate a pagamento)', { n }) : t('{n} risultati, {h} nascosti (non per serate a pagamento)', { n, h: hidden });
    if (!shown.length) { this.list.innerHTML = `<div class="yt-empty">${t('Nessun brano per serate a pagamento: togli la spunta per vederli tutti.')}</div>`; return; }
    this.list.innerHTML = shown.map(({ r, i, g }) => `
      <div class="yt-item au-item" data-i="${i}" data-id="${escapeHtml(r.id)}">
        <div class="au-art ${this.svc.source}">${escapeHtml((r.artist || r.title || '?').trim()[0] || '?')}</div>
        <div class="yt-meta">
          <div class="yt-title" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}</div>
          <div class="yt-sub">${this.svc.sub(r).filter(Boolean).join(' · ')}</div>
          ${g.ok === null ? '' : `<div class="yt-sub"><span class="gig ${g.ok ? 'ok' : 'no'}">${g.ok ? t('Serate a pagamento: sì') : t('Serate a pagamento: no')}</span> ${escapeHtml(g.label)}</div>`}
          <div class="yt-progress"><i></i></div>
        </div>
        <div class="yt-actions">${r.gated
          ? `<span class="au-buy" title="${t("L'artista vende o riserva il download: Dawnset non lo scarica")}">${t("Download a pagamento: compralo dall'artista")}</span><button class="tbtn" data-a="buy" title="${t('La pagina del brano su Audius: lì lo ascolti e lo compri')}">${t('Apri su Audius')}</button>`
          : `<button class="ld a" data-act="A" title="${t('Scarica e carica sul deck {d}', { d: 'A' })}">A</button>
          <button class="ld b" data-act="B" title="${t('Scarica e carica sul deck {d}', { d: 'B' })}">B</button>
          <button class="tbtn" data-act="lib" title="${t('Scarica nella libreria')}">${t('+ Libreria')}</button>`}
        </div>
      </div>`).join('');
  }

  // r = un risultato della ricerca → brano della libreria (una sola richiesta anche se si clicca due volte)
  async fetchTrack(r) {
    if (!this.inflight.has(r.id)) this.inflight.set(r.id, this.svc.download(r).finally(() => this.inflight.delete(r.id)));
    return this.library.addStream(await this.inflight.get(r.id), this.svc.source);
  }

  async act(r, act, row) {
    row.classList.add('busy');
    try {
      const track = await this.fetchTrack(r);
      if (act === 'A' || act === 'B') await this.app.loadToDeck(track, act);
      else toast(t('"{title}" di {artist} aggiunto alla libreria', { title: track.title, artist: track.artist }));
    } catch (e) {
      toast(t('Download da {svc} non riuscito: {err}', { svc: this.svc.name, err: errMsg(e) }), 'error');
    } finally {
      row.classList.remove('busy');
    }
  }
}
