// SEQUENCER ritmico, come il Pattern Player dei Remix Deck di Traktor: 8 righe di suoni (kit sintetizzati o
// un tuo file: click destro sul nome) × 16 sedicesimi = una battuta, in loop. Il tempo è quello del deck MASTER
// (o di A / B), agganciato alla sua griglia anche flessibile, oppure un BPM interno. Suona nel motore nativo,
// preciso al campione: i colpi cadono sui beat del brano anche cambiando il pitch.
import { $, $$, clamp, errMsg, escapeHtml, mediaUrl, setClass, setText, toast } from './util.js';
import { knob } from './controls.js';
import { segmentAt } from './grid.js';
import { noiseSource, env, synth } from './sampler.js';
import * as i18n from './i18n.js';

export const SEQ_ROWS = ['KICK', 'SNARE', 'CLAP', 'CL HAT', 'OP HAT', 'TOM', 'RIM', 'PERC'];
export const SEQ_STEPS = 16;
const STORE = 'ds.seq';
const SOURCES = [['master', 'MASTER'], ['A', 'DECK A'], ['B', 'DECK B'], ['int', i18n.t('INTERNO')]];

// ---- kit: [secondi, costruttore] per riga ----
const osc = (o, type, f0, f1, t1) => {
  const s = o.createOscillator(); s.type = type;
  s.frequency.setValueAtTime(f0, 0);
  if (f1) s.frequency.exponentialRampToValueAtTime(f1, t1);
  s.start(0); return s;
};
const filt = (o, type, f, q = 0.7) => { const b = o.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
const noise = (o, secs) => { const n = noiseSource(o, secs); n.start(0); return n; };
// charleston della 808: sei onde quadre "metalliche", filtrate in alto
const hat808 = (o, decay) => {
  const bp = filt(o, 'bandpass', 10000, 1);
  for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) osc(o, 'square', f).connect(bp);
  bp.connect(env(o, [[0.001, 0.22], [decay, 0.001, true]])).connect(filt(o, 'highpass', 7000)).connect(o.destination);
};
const clapBursts = (o, tail) => {
  const g = o.createGain(); g.gain.value = 0;
  for (const t of [0, 0.011, 0.022]) { g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.08, t + 0.01); }
  g.gain.setValueAtTime(0.9, 0.033); g.gain.exponentialRampToValueAtTime(0.001, 0.033 + tail);
  noise(o, 0.05 + tail).connect(filt(o, 'bandpass', 1150, 1.2)).connect(g).connect(o.destination);
};

const KITS = {
  TECH: [
    [0.5, (o) => {
      osc(o, 'sine', 190, 48, 0.11).connect(env(o, [[0.002, 1], [0.45, 0.001, true]])).connect(o.destination);
      noise(o, 0.02).connect(filt(o, 'highpass', 2500)).connect(env(o, [[0.001, 0.35], [0.015, 0.001, true]])).connect(o.destination);
    }],
    [0.3, (o) => {
      noise(o, 0.3).connect(filt(o, 'highpass', 1800)).connect(env(o, [[0.002, 0.6], [0.2, 0.001, true]])).connect(o.destination);
      osc(o, 'triangle', 185).connect(env(o, [[0.002, 0.55], [0.1, 0.001, true]])).connect(o.destination);
    }],
    [0.35, (o) => clapBursts(o, 0.25)],
    [0.08, (o) => noise(o, 0.08).connect(filt(o, 'highpass', 7500)).connect(env(o, [[0.001, 0.5], [0.05, 0.001, true]])).connect(o.destination)],
    [0.45, (o) => noise(o, 0.45).connect(filt(o, 'highpass', 7000)).connect(env(o, [[0.002, 0.42], [0.4, 0.001, true]])).connect(o.destination)],
    [0.4, (o) => osc(o, 'sine', 150, 90, 0.3).connect(env(o, [[0.002, 0.8], [0.35, 0.001, true]])).connect(o.destination)],
    [0.06, (o) => {
      osc(o, 'triangle', 1700).connect(env(o, [[0.001, 0.5], [0.04, 0.001, true]])).connect(o.destination);
      noise(o, 0.03).connect(filt(o, 'bandpass', 3000, 2)).connect(env(o, [[0.001, 0.4], [0.025, 0.001, true]])).connect(o.destination);
    }],
    [0.12, (o) => noise(o, 0.12).connect(filt(o, 'bandpass', 6000, 1.5)).connect(env(o, [[0.012, 0.5], [0.1, 0.001, true]])).connect(o.destination)],
  ],
  808: [
    [1.0, (o) => {
      const sh = o.createWaveShaper(), c = new Float32Array(512);
      for (let i = 0; i < c.length; i++) c[i] = Math.tanh(((i / 511) * 2 - 1) * 1.6);
      sh.curve = c;
      osc(o, 'sine', 70, 44, 0.25).connect(env(o, [[0.003, 1], [0.95, 0.001, true]])).connect(sh).connect(o.destination);
    }],
    [0.3, (o) => {
      noise(o, 0.3).connect(filt(o, 'bandpass', 3500, 0.8)).connect(env(o, [[0.002, 0.5], [0.22, 0.001, true]])).connect(o.destination);
      for (const f of [180, 330]) osc(o, 'sine', f).connect(env(o, [[0.002, 0.35], [0.1, 0.001, true]])).connect(o.destination);
    }],
    [0.45, (o) => clapBursts(o, 0.35)],
    [0.08, (o) => hat808(o, 0.05)],
    [0.5, (o) => hat808(o, 0.45)],
    [0.6, (o) => osc(o, 'sine', 115, 80, 0.4).connect(env(o, [[0.003, 0.8], [0.55, 0.001, true]])).connect(o.destination)],
    [0.06, (o) => osc(o, 'sine', 2500).connect(env(o, [[0.001, 0.6], [0.05, 0.001, true]])).connect(o.destination)],
    [0.35, (o) => {   // cowbell
      const bp = filt(o, 'bandpass', 800, 1.2);
      for (const f of [540, 800]) osc(o, 'square', f).connect(bp);
      bp.connect(env(o, [[0.002, 0.35], [0.3, 0.001, true]])).connect(o.destination);
    }],
  ],
};
export const SEQ_KITS = Object.keys(KITS);

// ---- pattern pronti: una stringa di 16 per riga (x = colpo) ----
const PRESETS = [
  ['HOUSE', { KICK: 'x...x...x...x...', CLAP: '....x.......x...', 'CL HAT': 'xx.xxx.xxx.xxx.x', 'OP HAT': '..x...x...x...x.' }],
  ['TECHNO', { KICK: 'x...x...x...x...', CLAP: '....x.......x...', 'CL HAT': 'xxxxxxxxxxxxxxxx', 'OP HAT': '..x...x...x...x.', RIM: '...x..x....x..x.' }],
  ['BREAKS', { KICK: 'x.........x.x...', SNARE: '....x.......x...', 'CL HAT': 'x.x.x.x.x.x.x.x.', 'OP HAT': '..............x.' }],
  ['HIP HOP', { KICK: 'x......x..x.....', SNARE: '....x.......x...', 'CL HAT': 'x.x.x.x.x.x.x.x.' }],
  ['TRAP', { KICK: 'x.......x.x.....', CLAP: '........x.......', 'CL HAT': 'x.x.x.xxx.x.x.xx', 'OP HAT': '......x.........' }],
  ['DEMBOW', { KICK: 'x...x...x...x...', SNARE: '...x..x....x..x.', 'CL HAT': 'x.x.x.x.x.x.x.x.' }],
  [i18n.t('VUOTO'), {}],
  [i18n.t('VUOTO'), {}],
];
const maskOf = (s) => [...(s || '')].reduce((m, c, i) => (c === 'x' ? m | (1 << i) : m), 0);
const presetRows = (i) => SEQ_ROWS.map((r) => maskOf(PRESETS[i][1][r]));

export class Sequencer {
  constructor(app, root) {
    this.app = app;
    this.engine = app.engine;
    this.playing = false;
    this.cue = false;
    this.src = 'master';
    this.bpm = 124;             // tempo interno (sorgente INTERNO, o quando nessun deck suona)
    this.swing = 0;             // 0 … 0,5 di sedicesimo
    this.vol = 0.8;
    this.kit = 'TECH';
    this.slot = 0;
    this.patterns = PRESETS.map((_, i) => presetRows(i));
    this.names = PRESETS.map(([n]) => n);
    this.mute = new Array(SEQ_ROWS.length).fill(false);
    this.custom = {};           // riga → file tuo
    this.rowName = [...SEQ_ROWS];
    this.restore();
    this.clockSig = '';
    this.srcSent = null;
    this.liveBpm = null;
    this.lastDeckBpm = null;
    this.shownStep = -1;
    this.build(root);
    this.engine.param('seq.on', 0);
    this.engine.param('seq.cue', 0);
    this.setVolume(this.vol);
    this.setSwing(this.swing);
    this.mute.forEach((m, r) => this.engine.param(`seq.g${r}`, m ? 0 : 1));
    this.pushPattern();
  }

  // ---- stato salvato ----
  restore() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* predefiniti */ }
    if (Array.isArray(s.patterns) && s.patterns.length === PRESETS.length) this.patterns = s.patterns.map((p, i) => (Array.isArray(p) && p.length === SEQ_ROWS.length ? p.map((m) => m & 0xffff) : presetRows(i)));
    if (KITS[s.kit]) this.kit = s.kit;
    if (SOURCES.some(([k]) => k === s.src)) this.src = s.src;
    if (s.bpm > 0) this.bpm = clamp(s.bpm, 40, 220);
    if (s.swing >= 0) this.swing = clamp(s.swing, 0, 0.5);
    if (s.vol >= 0) this.vol = clamp(s.vol, 0, 1);
    if (s.slot >= 0 && s.slot < PRESETS.length) this.slot = s.slot;
    if (s.custom && typeof s.custom === 'object') this.custom = s.custom;
  }

  save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ patterns: this.patterns, kit: this.kit, src: this.src, bpm: this.bpm, swing: this.swing, vol: this.vol, slot: this.slot, custom: this.custom }));
    } catch { /* non salvato */ }
  }

  // ---- suoni ----
  async init() {
    await this.setKit(this.kit);
    for (const [r, p] of Object.entries(this.custom)) await this.loadPath(+r, p).catch(() => { delete this.custom[r]; });
  }

  // il motore è ripartito vuoto: suoni, pattern e tempo (volumi e acceso/spento sono parametri, li rimanda il motore)
  async restore() {
    await this.init();
    this.pushPattern();
    this.clockSig = '';
  }

  async setKit(name) {
    if (!KITS[name]) return;
    this.kit = name;
    const bufs = await Promise.all(KITS[name].map(([secs, build]) => synth(secs, build)));
    await Promise.all(bufs.map((b, r) => (this.custom[r] ? null : this.setBuffer(r, b, `seq-${name}-${r}`, SEQ_ROWS[r]))));
    this.save();
    this.paint();
  }

  async setBuffer(r, buffer, file, label) {
    const n = buffer.length, l = buffer.getChannelData(0), rr = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
    const data = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) { data[k * 2] = l[k]; data[k * 2 + 1] = rr[k]; }
    const path = await window.api.engine.writePcm(file, data);
    this.engine.send(`seqload ${r} ${buffer.sampleRate} ${path}`);
    this.rowName[r] = label;
  }

  async loadPath(r, path) {
    const res = await fetch(mediaUrl(path));
    if (!res.ok) throw new Error(i18n.t('file non trovato'));
    const buffer = await this.engine.ctx.decodeAudioData(await res.arrayBuffer());
    await this.setBuffer(r, buffer, `seqfile-${r}`, path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').slice(0, 12).toUpperCase());
    this.custom[r] = path;
    this.save();
    this.paint();
  }

  async pickFile(r) {
    const path = await window.api.openFile();
    if (!path) return;
    try { await this.loadPath(r, path); } catch (e) { toast(i18n.t('Suono non caricato: {err}', { err: errMsg(e) }), 'error'); }
  }

  // click destro sul nome: carica un tuo suono; se c'è già un tuo suono, torna quello del kit
  async resetRow(r) {
    if (!this.custom[r]) { this.pickFile(r); return; }
    delete this.custom[r];
    const [secs, build] = KITS[this.kit][r];
    await this.setBuffer(r, await synth(secs, build), `seq-${this.kit}-${r}`, SEQ_ROWS[r]);
    this.save();
    this.paint();
  }

  // ---- pattern ----
  get pattern() { return this.patterns[this.slot]; }
  pushPattern() { this.pattern.forEach((m, r) => this.engine.send(`seqpat ${r} ${m}`)); }

  toggleStep(r, s) {
    this.pattern[r] ^= 1 << s;
    this.engine.send(`seqpat ${r} ${this.pattern[r]}`);
    this.save();
    this.paintCells();
  }

  selectSlot(i) {
    this.slot = clamp(i, 0, PRESETS.length - 1);
    this.pushPattern();
    this.save();
    this.paint();
  }

  stepPattern(d) { this.selectSlot((this.slot + d + PRESETS.length) % PRESETS.length); }

  // CLEAR svuota il pattern; se è già vuoto torna quello pronto
  clearPattern() {
    const empty = this.pattern.every((m) => !m);
    this.patterns[this.slot] = empty ? presetRows(this.slot) : this.pattern.map(() => 0);
    this.pushPattern();
    this.save();
    this.paint();
  }

  toggleMute(r) {
    this.mute[r] = !this.mute[r];
    this.engine.param(`seq.g${r}`, this.mute[r] ? 0 : 1);
    this.paint();
  }

  // ---- trasporto e tempo ----
  setPlaying(on) {
    this.playing = on;
    if (on) { this.clockSig = ''; this.srcSent = null; this.tick(); }
    this.engine.param('seq.on', on ? 1 : 0);
    this.paint();
  }

  setCue(on) { this.cue = on; this.engine.param('seq.cue', on ? 1 : 0); this.paint(); }
  setVolume(v) { this.vol = v; this.engine.param('seq.vol', v * v); this.save(); }
  setSwing(v) { this.swing = v; this.engine.param('seq.swing', v); this.save(); }
  setSource(src) { this.src = src; this.srcSent = null; if (this.el) this.el.src.value = src; this.save(); this.paint(); }
  setBpm(v) { this.bpm = Math.round(clamp(v, 40, 220) * 10) / 10; this.save(); }

  // deck da cui prendere il tempo: quello scelto, o il MASTER, o quello che suona; null = tempo interno
  clockDeck() {
    const { decks, sync } = this.app;
    const ok = (d) => d && d.track && d.bpm && d.playing && !d.scratching && !d.reverse;
    if (this.src === 'int') return null;
    if (this.src === 'A' || this.src === 'B') return ok(decks[this.src]) ? decks[this.src] : null;
    if (ok(sync.master)) return sync.master;
    return Object.values(decks).find(ok) || null;
  }

  // 100 volte al secondo: manda al motore il tratto di griglia del deck (cambia solo con la griglia flessibile
  // o con un salto) e il tempo da usare se il deck si ferma, così il ritmo continua senza perdere la fase
  tick() {
    if (!this.playing) return;
    const d = this.clockDeck();
    let src = -1, bpm = this.src === 'int' ? this.bpm : this.lastDeckBpm || this.bpm;
    if (d) {
      src = d.id === 'A' ? 0 : 1;
      const s = segmentAt(d.grid, d.time);
      const sig = `${s.t0.toFixed(5)} ${s.b0} ${s.len.toFixed(7)}`;
      if (sig !== this.clockSig) { this.clockSig = sig; this.engine.send(`seqclock ${sig}`); }
      bpm = this.lastDeckBpm = d.effBpm;
    }
    if (src !== this.srcSent) { this.srcSent = src; this.engine.param('seq.src', src); }
    if (this.liveBpm == null || Math.abs(bpm - this.liveBpm) > 0.005) { this.liveBpm = bpm; this.engine.param('seq.bpm', bpm); }
    this.clockFrom = d ? d.id : null;
  }

  // ---- interfaccia ----
  build(root) {
    root.innerHTML = `
      <div class="seq-ctl">
        <button class="btn mini seq-play" data-q="play" title="${i18n.t('SEQUENCER play/stop: parte dal passo del beat in corso')}">▶</button>
        <button class="btn mini seq-cue" data-q="cue" title="${i18n.t('Ascolta il sequencer anche in cuffia')}">CUE</button>
        <select class="seq-src" title="${i18n.t('Da dove prende il tempo')}">${SOURCES.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select>
        <span class="seq-bpm" title="${i18n.t('Tempo del sequencer (− + passano al tempo INTERNO; Maiusc = 0,1)')}">124.0</span>
        <button class="btn mini" data-q="bpm-" title="${i18n.t('Tempo interno −1 (Maiusc: −0,1)')}">−</button><button class="btn mini" data-q="bpm+" title="${i18n.t('Tempo interno +1 (Maiusc: +0,1)')}">+</button>
        <select class="seq-kit" title="${i18n.t('Kit di suoni')}">${SEQ_KITS.map((k) => `<option value="${k}">${k}</option>`).join('')}</select>
        <span class="spacer"></span><div class="seq-swing"></div><div class="seq-vol"></div>
      </div>
      <div class="seq-slots">${PRESETS.map((_, i) => `<button class="seq-slot" data-slot="${i}"></button>`).join('')}<button class="seq-slot clr" data-q="clear" title="${i18n.t('CLEAR: svuota il pattern (premuto di nuovo: torna quello pronto)')}">CLR</button></div>
      <div class="seq-grid">${SEQ_ROWS.map((_, r) => `
        <div class="seq-row" data-r="${r}"><button class="seq-name" title="${i18n.t('Click: muto · click destro: carica un tuo suono (di nuovo: torna quello del kit)')}"></button>${
          Array.from({ length: SEQ_STEPS }, (__, s) => `<i class="seq-cell${s % 4 === 0 ? ' beat' : ''}" data-s="${s}"></i>`).join('')}</div>`).join('')}</div>`;
    this.el = {
      play: $('.seq-play', root), cue: $('.seq-cue', root), src: $('.seq-src', root), bpm: $('.seq-bpm', root), kit: $('.seq-kit', root),
      slots: $$('.seq-slot[data-slot]', root), rows: $$('.seq-row', root), names: $$('.seq-name', root),
    };
    this.cells = this.el.rows.map((row) => $$('.seq-cell', row));
    const C = (this.app.controls = this.app.controls || {});   // per il controller MIDI
    C['seq.vol'] = knob($('.seq-vol', root), { label: 'VOL', min: 0, max: 1, value: this.vol, def: 0.8, size: 22, color: '#f472b6', onChange: (v) => this.setVolume(v), format: (v) => i18n.t('Volume del sequencer {n}%', { n: Math.round(v * 100) }) });
    C['seq.swing'] = knob($('.seq-swing', root), { label: 'SWING', min: 0, max: 0.5, value: this.swing, def: 0, size: 22, color: '#f472b6', onChange: (v) => this.setSwing(v), format: (v) => `Swing ${Math.round(50 + v * 50)}%` });
    this.el.src.value = this.src;
    this.el.kit.value = this.kit;
    this.el.src.addEventListener('change', () => this.setSource(this.el.src.value));
    this.el.kit.addEventListener('change', () => this.setKit(this.el.kit.value).catch((e) => toast(i18n.t('Kit non caricato: {err}', { err: errMsg(e) }), 'error')));
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]');
      if (b) {
        const a = b.dataset.q;
        if (a === 'play') this.setPlaying(!this.playing);
        else if (a === 'cue') this.setCue(!this.cue);
        else if (a === 'clear') this.clearPattern();
        else if (a === 'bpm-' || a === 'bpm+') {
          if (this.src !== 'int') { this.setBpm(this.liveBpm || this.bpm); this.setSource('int'); }
          this.setBpm(this.bpm + (a === 'bpm+' ? 1 : -1) * (e.shiftKey ? 0.1 : 1));
        }
        return;
      }
      const sl = e.target.closest('[data-slot]');
      if (sl) { this.selectSlot(+sl.dataset.slot); return; }
      const row = e.target.closest('.seq-row');
      if (!row) return;
      const r = +row.dataset.r;
      if (e.target.closest('.seq-name')) { this.toggleMute(r); return; }
      const cell = e.target.closest('.seq-cell');
      if (cell) this.toggleStep(r, +cell.dataset.s);
    });
    root.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.seq-row');
      if (!row || !e.target.closest('.seq-name')) return;
      e.preventDefault();
      this.resetRow(+row.dataset.r);
    });
    this.paint();
  }

  paintCells() {
    this.cells.forEach((cs, r) => cs.forEach((c, s) => setClass(c, 'on', !!(this.pattern[r] & (1 << s)))));
  }

  paint() {
    if (!this.el) return;
    setClass(this.el.play, 'on', this.playing);
    setText(this.el.play, this.playing ? '■' : '▶');
    setClass(this.el.cue, 'on', this.cue);
    this.el.slots.forEach((b, i) => { setText(b, `${i + 1} ${this.names[i]}`); setClass(b, 'on', i === this.slot); });
    this.el.names.forEach((n, r) => { n.innerHTML = escapeHtml(this.rowName[r]); setClass(n, 'muted', this.mute[r]); setClass(n, 'custom', !!this.custom[r]); });
    this.paintCells();
  }

  // a ogni frame: passo in corso e tempo
  render() {
    const step = this.playing ? this.engine.seqStep : -1;
    if (step !== this.shownStep) {
      if (this.shownStep >= 0) this.cells.forEach((cs) => cs[this.shownStep].classList.remove('now'));
      if (step >= 0) this.cells.forEach((cs) => cs[step].classList.add('now'));
      this.shownStep = step;
    }
    const d = this.src === 'int' ? null : this.clockDeck();
    const bpm = this.playing && this.liveBpm ? this.liveBpm : d ? d.effBpm : this.bpm;
    setText(this.el.bpm, `${bpm.toFixed(1)}${this.playing && this.clockFrom ? ` ${this.clockFrom}` : ''}`);
  }
}
