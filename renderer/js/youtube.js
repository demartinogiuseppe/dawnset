// Ricerca e download da YouTube con yt-dlp: il file viene salvato in locale per poter calcolare BPM,
// forma d'onda e sync come per qualsiasi altro brano.
import { $, errMsg, escapeHtml, fmtDuration, toast } from './util.js';
import { confirmRights } from './yt-rights.js';
import * as i18n from './i18n.js';

export class YouTubePanel {
  constructor(root, library, app) {
    this.library = library;
    this.app = app;
    this.results = [];
    this.inflight = new Map();
    this.api = window.api;   // l'autotest lo sostituisce con un download finto
    root.innerHTML = `
      <div class="yt-toolbar">
        <input class="yt-q" type="search" placeholder="${i18n.t('Cerca su YouTube o incolla un link…')}">
        <button class="tbtn primary" data-a="search">${i18n.t('Cerca')}</button>
        <label class="chk" title="${i18n.t("Scarica solo l'audio: più veloce, niente video nel monitor")}"><input type="checkbox" class="yt-audio"> ${i18n.t('Solo audio')}</label>
        <span class="yt-status"></span>
      </div>
      <div class="yt-results"><div class="yt-empty">${i18n.t("Cerca un brano o incolla un link di YouTube.<br>Il video viene scaricato in locale (yt-dlp), così BPM, forma d'onda e sync funzionano come con i file MP3.")}</div></div>`;
    this.q = $('.yt-q', root);
    this.audioOnly = $('.yt-audio', root);
    this.status = $('.yt-status', root);
    this.list = $('.yt-results', root);

    this.q.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.search(); });
    $('[data-a="search"]', root).addEventListener('click', () => this.search());
    this.list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      const row = e.target.closest('.yt-item');
      if (b && row) this.act(this.results[+row.dataset.i], b.dataset.act, row);
    });
    window.api.onYtProgress(({ id, pct }) => {
      for (const row of this.list.querySelectorAll(`.yt-item[data-id="${CSS.escape(id)}"] .yt-progress i`)) row.style.width = `${pct}%`;
    });
  }

  async search() {
    const q = this.q.value.trim();
    if (!q) return;
    if (!(await this.app.tools.need('ffmpeg'))) return;   // ffmpeg: unisce audio e video scaricati (yt-dlp è dell'utente)
    this.status.textContent = i18n.t('Ricerca…');
    try {
      this.results = await window.api.ytSearch(q);
      this.status.textContent = i18n.t('{n} risultati', { n: this.results.length });
      this.render();
    } catch (e) {
      this.failed(i18n.t('Ricerca non riuscita'), e);
    }
  }

  // errore di yt-dlp: spesso è vecchio perché YouTube è cambiato. Aggiornarlo lo fa yt-dlp stesso, solo su clic
  failed(what, e) {
    const msg = errMsg(e);
    toast(i18n.t('{what}: {err}', { what, err: msg }), 'error');
    this.status.textContent = '';
    if (/spento|non trovato/.test(msg)) return;
    this.status.innerHTML = `${i18n.t('yt-dlp potrebbe essere vecchio.')} <button type="button" class="tbtn" data-a="yt-update">${i18n.t('Aggiorna yt-dlp')}</button>`;
    this.status.querySelector('[data-a="yt-update"]').addEventListener('click', async () => {
      this.status.textContent = i18n.t('Aggiorno yt-dlp…');
      const r = await window.api.yt.update();
      this.status.textContent = '';
      toast(r.text || (r.ok ? i18n.t('yt-dlp aggiornato') : i18n.t('Aggiornamento non riuscito')), r.ok ? undefined : 'error');
    });
  }

  render() {
    if (!this.results.length) { this.list.innerHTML = `<div class="yt-empty">${i18n.t('Nessun risultato.')}</div>`; return; }
    this.list.innerHTML = this.results.map((r, i) => `
      <div class="yt-item" data-i="${i}" data-id="${escapeHtml(r.id)}">
        <img src="${escapeHtml(r.thumb)}" alt="" loading="lazy">
        <div class="yt-meta">
          <div class="yt-title" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}</div>
          <div class="yt-sub">${escapeHtml(r.channel)}${r.duration ? ` · ${fmtDuration(r.duration)}` : ''}</div>
          <div class="yt-progress"><i></i></div>
        </div>
        <div class="yt-actions">
          <button class="ld a" data-act="A" title="${i18n.t('Scarica e carica sul deck {d}', { d: 'A' })}">A</button>
          <button class="ld b" data-act="B" title="${i18n.t('Scarica e carica sul deck {d}', { d: 'B' })}">B</button>
          <button class="tbtn" data-act="lib" title="${i18n.t('Scarica nella libreria')}">${i18n.t('+ Libreria')}</button>
        </div>
      </div>`).join('');
  }

  async fetchTrack(item) {
    const audioOnly = this.audioOnly.checked;
    const key = `${item.id}:${audioOnly}`;
    if (!this.inflight.has(key)) {
      // un brano nuovo entra in libreria solo dopo che l'utente ha confermato di avere i diritti
      const known = this.library.tracks.some((t) => t.source === 'youtube' && t.ytId === item.id);
      if (!known && !(await confirmRights(this.list.ownerDocument, { title: item.title }))) return null;
      this.inflight.set(key, this.api.ytDownload({ id: item.id, url: item.url, audioOnly }).finally(() => this.inflight.delete(key)));
    }
    const meta = await this.inflight.get(key);
    return this.library.addStream(meta, 'youtube', item.thumb);
  }

  async act(item, act, row) {
    row.classList.add('busy');
    try {
      const track = await this.fetchTrack(item);
      if (!track) return;   // diritti non confermati
      if (act === 'A' || act === 'B') await this.app.loadToDeck(track, act);
      else toast(i18n.t('"{title}" aggiunto alla libreria', { title: track.title }));
    } catch (e) {
      this.failed(i18n.t('Download non riuscito'), e);
    } finally {
      row.classList.remove('busy');
    }
  }
}
