// Sampler a 16 pad, con le funzioni del DJS-1000: pad sensibili alla velocità (conta dove si preme: in alto = forte),
// tre modalità per pad (ONE SHOT, LOOP, HOLD), TEMPO ±8 % con SYNC al BPM del master, effetti ECHO, TIME, REVERB
// e FILTER sul bus dei pad, e uno step sequencer a 16 passi registrato dal vivo (REC) o riprodotto a tempo.
// Suoni pronti sintetizzati all'avvio; click destro su un pad per caricare un tuo file.
import { $, $$, errMsg, mediaUrl, setClass, setText, toast } from './util.js';
import { knob } from './controls.js';
import { segmentAt } from './grid.js';
import { analyzeTrack } from './analyzer.js';
import * as i18n from './i18n.js';

export const NPADS = 16;
export const PAD_KEYS = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Pause', '', '', '', '', '', '', ''];
const KEY_LABELS = ['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', i18n.t('PAUSA'), '', '', '', '', '', '', ''];
const MODES = ['one', 'loop', 'hold'];
const MODE_SHORT = { one: 'ONE', loop: 'LOOP', hold: 'HOLD' };
const MODE_LONG = { one: 'ONE SHOT', loop: 'LOOP', hold: 'HOLD' };
const STORE = 'ds.sampler';
const STORE_MODES = 'ds.sampler.modes';
const SEQ_STEPS = 16;
const CAPTURE_SEC = 8;                          // CATTURA: secondi che suonano sul deck, copiati nel pad
const TEMPO_RANGE = 0.08;                       // TEMPO: ±8 %
const ECHO_TIME = { min: 0.1, max: 2.0 };       // secondi, da 0 a 1 sulla manopola TIME
const hue = (i) => `hsl(${Math.round((i * 360) / NPADS)} 85% 60%)`;

// TIME: da 0 a 1 → da 0,1 a 2 secondi di eco
const echoSeconds = (v) => ECHO_TIME.min + v * (ECHO_TIME.max - ECHO_TIME.min);

// ---- suoni sintetizzati (usati anche dai kit del sequencer) ----
export function noiseSource(o, seconds) {
  const b = o.createBuffer(1, Math.ceil(seconds * o.sampleRate), o.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = o.createBufferSource();
  s.buffer = b;
  return s;
}

export function env(o, points) {
  const g = o.createGain();
  g.gain.setValueAtTime(0, 0);
  for (const [t, v, exp] of points) {
    if (exp) g.gain.exponentialRampToValueAtTime(Math.max(v, 0.0001), t);
    else g.gain.linearRampToValueAtTime(v, t);
  }
  return g;
}

const SOUNDS = [
  ['AIR HORN', 1.4, (o) => {
    const g = o.createGain(); g.gain.value = 0;
    for (const [t, d] of [[0, 0.13], [0.17, 0.13], [0.34, 0.95]]) {
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.32, t + 0.015);
      g.gain.setValueAtTime(0.32, t + d - 0.03); g.gain.linearRampToValueAtTime(0, t + d);
    }
    const shaper = o.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / 1023) * 2 - 1) * 3);
    shaper.curve = curve;
    const bp = o.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 0.6;
    for (const f of [440, 444, 554, 660]) { const s = o.createOscillator(); s.type = 'sawtooth'; s.frequency.value = f; s.connect(shaper); s.start(0); }
    shaper.connect(bp).connect(g).connect(o.destination);
  }],
  [i18n.t('SIRENA'), 2.4, (o) => {
    const s = o.createOscillator(); s.type = 'square'; s.frequency.value = 900;
    const lfo = o.createOscillator(); lfo.frequency.value = 2.4;
    const depth = o.createGain(); depth.gain.value = 350;
    lfo.connect(depth).connect(s.frequency);
    const lp = o.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
    s.connect(lp).connect(env(o, [[0.03, 0.25], [2.2, 0.25], [2.4, 0]])).connect(o.destination);
    s.start(0); lfo.start(0);
  }],
  [i18n.t('CASSA'), 0.6, (o) => {
    const s = o.createOscillator();
    s.frequency.setValueAtTime(150, 0); s.frequency.exponentialRampToValueAtTime(45, 0.35);
    s.connect(env(o, [[0.004, 1], [0.55, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
  ['CLAP', 0.45, (o) => {
    const n = noiseSource(o, 0.45);
    const bp = o.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1200; bp.Q.value = 1.1;
    const g = o.createGain(); g.gain.value = 0;
    for (const t of [0, 0.012, 0.024]) { g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.1, t + 0.011); }
    g.gain.setValueAtTime(0.9, 0.036); g.gain.exponentialRampToValueAtTime(0.001, 0.4);
    n.connect(bp).connect(g).connect(o.destination);
    n.start(0);
  }],
  [i18n.t('RULLANTE'), 0.35, (o) => {
    const n = noiseSource(o, 0.35);
    const hp = o.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
    n.connect(hp).connect(env(o, [[0.003, 0.7], [0.22, 0.001, true]])).connect(o.destination);
    const t = o.createOscillator(); t.type = 'triangle'; t.frequency.value = 190;
    t.connect(env(o, [[0.003, 0.6], [0.12, 0.001, true]])).connect(o.destination);
    n.start(0); t.start(0);
  }],
  ['LASER', 0.5, (o) => {
    const s = o.createOscillator(); s.type = 'square';
    s.frequency.setValueAtTime(2400, 0); s.frequency.exponentialRampToValueAtTime(80, 0.45);
    s.connect(env(o, [[0.005, 0.25], [0.48, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
  ['REWIND', 1.0, (o) => {
    const s = o.createOscillator(); s.type = 'sawtooth';
    s.frequency.setValueAtTime(90, 0); s.frequency.exponentialRampToValueAtTime(1400, 0.9);
    const n = noiseSource(o, 1);
    const bp = o.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(300, 0); bp.frequency.exponentialRampToValueAtTime(5000, 0.9);
    const g = env(o, [[0.05, 0.35], [0.85, 0.3], [1.0, 0]]);
    s.connect(bp); n.connect(bp); bp.connect(g).connect(o.destination);
    s.start(0); n.start(0);
  }],
  ['RISER', 4.0, (o) => {
    const n = noiseSource(o, 4);
    const bp = o.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
    bp.frequency.setValueAtTime(250, 0); bp.frequency.exponentialRampToValueAtTime(9000, 3.8);
    n.connect(bp).connect(env(o, [[3.6, 0.9], [4.0, 0]])).connect(o.destination);
    n.start(0);
  }],
  // altri otto suoni, per riempire la griglia da 16
  [i18n.t('CHIUSO'), 0.12, (o) => {
    const n = noiseSource(o, 0.12);
    const hp = o.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
    n.connect(hp).connect(env(o, [[0.002, 0.5], [0.06, 0.001, true]])).connect(o.destination);
    n.start(0);
  }],
  [i18n.t('APERTO'), 0.5, (o) => {
    const n = noiseSource(o, 0.5);
    const hp = o.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 6500;
    n.connect(hp).connect(env(o, [[0.002, 0.45], [0.42, 0.001, true]])).connect(o.destination);
    n.start(0);
  }],
  ['TOM', 0.6, (o) => {
    const s = o.createOscillator(); s.type = 'sine';
    s.frequency.setValueAtTime(220, 0); s.frequency.exponentialRampToValueAtTime(90, 0.4);
    s.connect(env(o, [[0.004, 0.9], [0.5, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
  ['SHAKER', 0.2, (o) => {
    const n = noiseSource(o, 0.2);
    const bp = o.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 5000; bp.Q.value = 1.4;
    n.connect(bp).connect(env(o, [[0.01, 0.4], [0.18, 0.001, true]])).connect(o.destination);
    n.start(0);
  }],
  ['BLIP', 0.25, (o) => {
    const s = o.createOscillator(); s.type = 'square'; s.frequency.value = 880;
    s.connect(env(o, [[0.003, 0.3], [0.2, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
  ['STAB', 0.8, (o) => {
    const lp = o.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
    lp.connect(env(o, [[0.01, 0.35], [0.7, 0.001, true]])).connect(o.destination);
    for (const f of [220, 277, 330]) { const s = o.createOscillator(); s.type = 'sawtooth'; s.frequency.value = f; s.connect(lp); s.start(0); }
  }],
  ['SUB DROP', 2.0, (o) => {
    const s = o.createOscillator(); s.type = 'sine';
    s.frequency.setValueAtTime(120, 0); s.frequency.exponentialRampToValueAtTime(30, 1.8);
    s.connect(env(o, [[0.01, 0.9], [1.9, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
  [i18n.t('VINILE STOP'), 1.2, (o) => {
    const s = o.createOscillator(); s.type = 'sawtooth';
    s.frequency.setValueAtTime(300, 0); s.frequency.exponentialRampToValueAtTime(30, 1.1);
    const lp = o.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200;
    s.connect(lp).connect(env(o, [[0.01, 0.3], [1.1, 0.001, true]])).connect(o.destination);
    s.start(0);
  }],
];

export async function synth(seconds, build) {
  const sr = 44100;
  const o = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
  build(o);
  return o.startRendering();
}

export class Sampler {
  constructor(engine, root, app) {
    this.engine = engine;
    this.app = app;
    this.ctx = engine.ctx;
    this.pads = Array.from({ length: NPADS }, () => ({ name: '—', buffer: null, path: null, mode: 'one', bpm: null, send: 1 }));
    this.rate = 1;                 // TEMPO: velocità di riproduzione dei pad (1 = 100 %)
    this.last = -1;                // ultimo pad toccato (per il display)
    this.seq = { steps: Array.from({ length: SEQ_STEPS }, () => []), on: false, rec: false, timer: null, t0: 0, next: null, step: -1, stepMs: 500 };
    // i campioni suonano nel motore nativo; lo stato dice quali pad stanno suonando
    this.mask = 0;
    engine.on('status', () => {
      if (engine.padMask === this.mask) return;
      const changed = engine.padMask ^ this.mask;
      this.mask = engine.padMask;
      for (let i = 0; i < NPADS; i++) if (changed & (1 << i)) this.paint(i);
      this.paintInfo();
    });
    root.innerHTML = `
      <div class="panel-head"><span class="panel-title">SAMPLER</span><span class="hint">${i18n.t('click destro = carica file · tasto sul pad (in basso a destra): ONE / LOOP / HOLD')}</span><span class="spacer"></span><div class="smp-vol"></div></div>
      <div class="smp-disp"><span class="smp-name">—</span><span class="smp-info"></span></div>
      <div class="smp-body"><div class="pads">${this.pads.map((_, i) => `
        <div class="pad empty" data-i="${i}" style="--pc:${hue(i)}">
          <span class="pad-key">${KEY_LABELS[i]}</span><span class="pad-cap"><button data-deck="A" title="${i18n.t('Cattura gli ultimi {s} s che suonano sul deck {d}', { s: CAPTURE_SEC, d: 'A' })}">A</button><button data-deck="B" title="${i18n.t('Cattura gli ultimi {s} s che suonano sul deck {d}', { s: CAPTURE_SEC, d: 'B' })}">B</button></span><button class="pad-del" title="${i18n.t('Cancella il campione assegnato a questo pad')}">DELETE</button><button class="pad-loop" title="${i18n.t('Modo del pad: ONE SHOT (suona tutto) · LOOP (ripete, ripremi per fermare) · HOLD (suona finché tieni premuto)')}">ONE</button>
          <span class="pad-name">—</span>
        </div>`).join('')}</div><div class="smp-knobs"></div></div>
      <div class="smp-bar">
        <div class="smp-row">
          <button class="btn mini smp-sync" title="${i18n.t("SYNC: porta la velocità del campione al BPM del master (cambia anche l'intonazione)")}">SYNC</button>
          <button class="btn mini smp-nud" data-d="-1" title="${i18n.t("TEMPO −: rallenta un po'")}">−</button>
          <button class="btn mini smp-nud" data-d="1" title="${i18n.t("TEMPO +: accelera un po'")}">+</button>
          <span class="smp-sec">STEP</span>
          <button class="btn mini smp-play" title="${i18n.t('Riproduce il pattern a 16 passi')}">▶</button>
          <button class="btn mini smp-rec" title="${i18n.t('REC: registra i colpi dei pad nel pattern (quantizzati ai 16esimi)')}">REC</button>
          <button class="btn mini smp-clr" title="${i18n.t('Cancella il pattern')}">CLR</button>
        </div>
        <div class="smp-steps">${Array.from({ length: SEQ_STEPS }, (_, s) => `<span class="smp-step" data-s="${s}"></span>`).join('')}</div>
      </div>`;
    this.els = $$('.pad', root);
    this.nameEl = $('.smp-name', root);
    this.infoEl = $('.smp-info', root);
    this.stepEls = $$('.smp-step', root);
    this.playBtn = $('.smp-play', root);
    this.recBtn = $('.smp-rec', root);

    // ---- volume e manopole ----
    knob($('.smp-vol', root), { label: '', min: 0, max: 1, value: 0.8, def: 0.8, size: 24, color: '#a78bfa', onChange: (v) => engine.setSamplerVolume(v), format: (v) => i18n.t('Volume {n}%', { n: Math.round(v * 100) }) });
    engine.setSamplerVolume(0.8);
    const kn = $('.smp-knobs', root);
    this.tempoKnob = knob(kn, { label: 'TEMPO', min: -1, max: 1, value: 0, def: 0, bipolar: true, size: 26, color: '#a78bfa', onChange: (v) => this.setRate(1 + v * TEMPO_RANGE), format: (v) => `${((1 + v * TEMPO_RANGE) * 100).toFixed(1)} %` });
    knob(kn, { label: 'ECHO', min: 0, max: 1, value: 0, def: 0, size: 26, color: '#22d3ee', onChange: (v) => engine.param('sfx.echo', v), format: (v) => i18n.t('Eco {n}%', { n: Math.round(v * 100) }) });
    knob(kn, { label: 'TIME', min: 0, max: 1, value: 0.145, def: 0.145, size: 26, color: '#22d3ee', onChange: (v) => engine.param('sfx.echoT', echoSeconds(v)), format: (v) => i18n.t('Tempo eco {s} s', { s: echoSeconds(v).toFixed(2) }) });
    knob(kn, { label: 'REVERB', min: 0, max: 1, value: 0, def: 0, size: 26, color: '#3d6dff', onChange: (v) => engine.param('sfx.rev', v), format: (v) => i18n.t('Riverbero {n}%', { n: Math.round(v * 100) }) });
    knob(kn, { label: 'FILTER', min: -1, max: 1, value: 0, def: 0, bipolar: true, size: 26, color: '#facc15', onChange: (v) => engine.param('sfx.filt', v), format: (v) => (Math.abs(v) < 0.02 ? i18n.t('Filtro spento') : v < 0 ? i18n.t('Passa-basso {n}%', { n: Math.round(-v * 100) }) : i18n.t('Passa-alto {n}%', { n: Math.round(v * 100) })) });
    // SEND: quanto del pad selezionato va in eco e riverbero (il ritorno lo dosano ECHO e REVERB)
    this.sendKnob = knob(kn, { label: 'SEND', min: 0, max: 1, value: 1, def: 1, size: 26, color: '#22d3ee', onChange: (v) => { const p = this.pads[this.last]; if (p) { p.send = v; this.paintInfo(); } }, format: (v) => i18n.t('Invio pad {n}%', { n: Math.round(v * 100) }) });
    engine.param('sfx.echo', 0); engine.param('sfx.echoT', echoSeconds(0.145)); engine.param('sfx.rev', 0); engine.param('sfx.filt', 0);

    // ---- pad: velocità dalla posizione del colpo (in alto = forte); HOLD suona finché il pad è premuto ----
    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const pad = e.target.closest('.pad');
      if (!pad) return;
      const i = +pad.dataset.i;
      if (e.target.closest('.pad-loop')) { this.cycleMode(i); return; }
      if (e.target.closest('.pad-del')) { this.clearPad(i); return; }
      const cap = e.target.closest('.pad-cap button');
      if (cap) { this.captureFromDeck(i, cap.dataset.deck); return; }
      if (pad.setPointerCapture) pad.setPointerCapture(e.pointerId);
      const r = pad.getBoundingClientRect();
      const y = r.height ? Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) : 0;
      this.trigger(i, 1 - 0.6 * y);
    });
    const up = (e) => {
      const pad = e.target.closest && e.target.closest('.pad');
      if (pad) this.release(+pad.dataset.i);
    };
    root.addEventListener('pointerup', up);
    root.addEventListener('pointercancel', up);
    root.addEventListener('contextmenu', (e) => {
      const pad = e.target.closest('.pad');
      if (!pad) return;
      e.preventDefault();
      this.pickFile(+pad.dataset.i);
    });

    // ---- trascinamento: un brano della libreria (o un file da Esplora risorse) su un pad lo carica ----
    root.addEventListener('dragover', (e) => {
      const pad = e.target.closest('.pad');
      const types = e.dataTransfer.types;
      if (!pad || !(types.includes('application/x-track-id') || types.includes('Files'))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      for (const x of this.els) setClass(x, 'drop', x === pad);
    });
    root.addEventListener('dragleave', (e) => {
      if (!root.contains(e.relatedTarget)) this.els.forEach((x) => x.classList.remove('drop'));
    });
    root.addEventListener('drop', (e) => {
      this.els.forEach((x) => x.classList.remove('drop'));
      const pad = e.target.closest('.pad');
      if (!pad) return;
      e.preventDefault();
      const i = +pad.dataset.i;
      const id = e.dataTransfer.getData('application/x-track-id');
      if (id) {
        const track = this.app.library.get(id);
        if (!track) return;
        this.loadFile(i, track.path);
        return;
      }
      const path = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)[0];
      if (path) this.loadFile(i, path);
    });

    // ---- SYNC, TEMPO ±, step sequencer ----
    $('.smp-sync', root).addEventListener('click', () => this.sync());
    $$('.smp-nud', root).forEach((b) => b.addEventListener('click', () => this.setRate(this.rate + (+b.dataset.d) * 0.005)));
    this.playBtn.addEventListener('click', () => (this.seq.on ? this.stopSeq() : this.startSeq()));
    this.recBtn.addEventListener('click', () => { this.seq.rec = !this.seq.rec; if (this.seq.rec) this.startSeq(); this.paintSeq(); });
    $('.smp-clr', root).addEventListener('click', () => { this.seq.steps.forEach((c) => (c.length = 0)); this.paintSeq(); });

    try { this.modes = JSON.parse(localStorage.getItem(STORE_MODES)) || []; } catch { this.modes = []; }
    this.pads.forEach((p, i) => { if (MODES.includes(this.modes[i])) p.mode = this.modes[i]; });
    this.pads.forEach((_, i) => this.paint(i));
    this.paintInfo(); this.paintSeq();
  }

  async init() {
    const bufs = await Promise.all(SOUNDS.map(([, secs, build]) => synth(secs, build)));
    await Promise.all(bufs.map((b, i) => { this.pads[i].name = SOUNDS[i][0]; return this.setBuffer(i, b, `synth${i}`); }));
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* nessun sample salvato */ }
    for (const [i, path] of Object.entries(saved)) await this.loadPath(+i, path).catch(() => {});
  }

  async loadPath(i, path) {
    const res = await fetch(mediaUrl(path));
    if (!res.ok) throw new Error(i18n.t('file non trovato'));
    const buffer = await this.ctx.decodeAudioData(await res.arrayBuffer());
    this.stop(i);
    Object.assign(this.pads[i], { path, name: path.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), bpm: null });
    await this.setBuffer(i, buffer, `file${i}`);
    this.analyze(i);
  }

  // BPM del campione (per SYNC): analisi in background, senza bloccare il caricamento
  analyze(i) {
    const path = this.pads[i].path;
    if (!path) return;
    analyzeTrack(path, this.ctx).then((r) => {
      if (!r || !r.bpm || this.pads[i].path !== path) return;
      this.pads[i].bpm = Math.round(r.bpm * 10) / 10;
      this.paintInfo();
    }).catch(() => {});
  }

  // passa il campione al motore: stereo interleaved float 32 su file
  async setBuffer(i, buffer, name) {
    const n = buffer.length, l = buffer.getChannelData(0), r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
    const data = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) { data[k * 2] = l[k]; data[k * 2 + 1] = r[k]; }
    const file = await window.api.engine.writePcm(name, data);
    this.engine.send(`sload ${i} ${buffer.sampleRate} ${file}`);
    this.pads[i].buffer = buffer;
    this.pads[i].captured = false;
    this.paint(i);
  }

  // il motore è ripartito vuoto: si rimandano i campioni. Quelli catturati da un deck stavano solo nel motore: persi.
  async restore() {
    await Promise.all(this.pads.map((p, i) => {
      if (!p.buffer) return null;
      if (!p.captured) return this.setBuffer(i, p.buffer, `file${i}`);
      Object.assign(p, { name: '—', buffer: null, captured: false });
      this.paint(i);
      return null;
    }));
  }

  playing(i) { return !!(this.engine.padMask & (1 << i)); }

  async pickFile(i) {
    const path = await window.api.openFile();
    if (path) await this.loadFile(i, path);
  }

  // carica un file nel pad i e lo ricorda per la prossima sessione
  async loadFile(i, path) {
    try {
      await this.loadPath(i, path);
      const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
      saved[i] = path;
      localStorage.setItem(STORE, JSON.stringify(saved));
    } catch (e) { toast(i18n.t('Sample non caricato: {err}', { err: errMsg(e) }), 'error'); }
  }

  // CATTURA: copia nel pad gli ultimi secondi che suonano sul deck A o B (il motore li tiene in memoria)
  captureFromDeck(i, deck) {
    const d = this.app.decks[deck];
    if (!d || !d.track) { toast(i18n.t('Il deck {d} è vuoto', { d: deck }), 'error'); return; }
    this.stop(i);
    this.engine.send(`cap ${deck} ${CAPTURE_SEC} ${i}`);
    const pad = this.pads[i];
    Object.assign(pad, { name: `DECK ${deck}`, path: null, bpm: null, captured: true, buffer: this.ctx.createBuffer(2, Math.round(CAPTURE_SEC * this.ctx.sampleRate), this.ctx.sampleRate) });
    // un pad catturato non è un file: non lo si ricarica al riavvio
    try { const saved = JSON.parse(localStorage.getItem(STORE) || '{}'); delete saved[i]; localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* non salvato */ }
    this.paint(i); this.paintInfo();
    toast(i18n.t('Catturati {s} s del deck {d} nel pad {n}', { s: CAPTURE_SEC, d: deck, n: i + 1 }));
  }

  // DELETE: toglie il campione dal pad (nome, file salvato e BPM); il pad torna vuoto
  clearPad(i) {
    const pad = this.pads[i];
    if (!pad.buffer) return;
    this.stop(i);
    Object.assign(pad, { name: '—', buffer: null, path: null, bpm: null });
    try { const saved = JSON.parse(localStorage.getItem(STORE) || '{}'); delete saved[i]; localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* non salvato */ }
    this.paint(i); this.paintInfo();
    toast(i18n.t('Pad {n} svuotato', { n: i + 1 }));
  }

  // ONE SHOT → LOOP → HOLD → ONE
  cycleMode(i) {
    const pad = this.pads[i];
    const next = MODES[(MODES.indexOf(pad.mode) + 1) % MODES.length];
    if (pad.mode === 'loop' && next !== 'loop') this.stop(i);
    pad.mode = next;
    this.modes = this.pads.map((p) => p.mode);
    try { localStorage.setItem(STORE_MODES, JSON.stringify(this.modes)); } catch { /* non salvato */ }
    this.paint(i);
  }

  // colpo da un pad (tastiera, mouse o sequencer). vel 0,4…1: quanto forte
  trigger(i, vel = 1) {
    const pad = this.pads[i];
    if (!pad.buffer) return;
    this.last = i;
    // in loop il secondo colpo ferma
    if (pad.mode === 'loop' && this.playing(i)) { this.stop(i); this.paintInfo(); return; }
    this.fire(i, vel);
    if (this.seq.rec) this.record(i, vel);
    this.paintInfo();
  }

  // suona il pad con velocità di riproduzione (TEMPO) e guadagno (forza del colpo)
  fire(i, vel = 1) {
    const pad = this.pads[i];
    if (!pad.buffer) return;
    this.engine.send(`splay ${i} ${pad.mode === 'loop' ? 1 : 0} ${this.rate.toFixed(4)} ${Math.max(0.05, Math.min(1, vel)).toFixed(3)} ${pad.send.toFixed(3)}`);
  }

  // HOLD: il rilascio ferma il pad
  release(i) { if (this.pads[i].mode === 'hold') this.stop(i); }

  stop(i) { this.engine.send(`sstop ${i}`); }

  // TEMPO: la manopola si aggiorna senza rimandare il valore (niente ciclo)
  setRate(r) {
    const v = Math.max(-1, Math.min(1, (r - 1) / TEMPO_RANGE));
    this.rate = 1 + v * TEMPO_RANGE;
    this.tempoKnob.set(v, false);
    this.paintInfo();
  }

  // SYNC: la velocità del campione diventa BPM master / BPM campione (limitata al ±8 %)
  sync() {
    const pad = this.pads[this.last];
    const master = this.app && this.app.sync && this.app.sync.master && this.app.sync.master.effBpm;
    if (!master) { toast(i18n.t('SYNC: avvia un deck per avere il BPM del master'), 'error'); return; }
    if (!pad || !pad.bpm) { toast(i18n.t('SYNC: il campione non ha un BPM noto (i suoni sintetici e i file senza tempo non ne hanno)'), 'error'); return; }
    const r = master / pad.bpm;
    if (Math.abs(r - 1) > TEMPO_RANGE) toast(i18n.t('SYNC: {from} → {to} BPM è fuori dal ±8 % del TEMPO; limitato', { from: pad.bpm, to: master.toFixed(1) }));
    this.setRate(r);
  }

  bpm() { return (this.app && this.app.sync && this.app.sync.master && this.app.sync.master.effBpm) || 120; }

  // ---- step sequencer: 16 passi da un sedicesimo; il tempo è quello del master (120 se non c'è) ----
  startSeq() {
    const s = this.seq;
    if (s.on) return;
    s.on = true;
    s.stepMs = 60000 / this.bpm() / 4;
    s.t0 = performance.now();
    s.next = null;
    s.timer = setInterval(() => this.tick(), 5);
    this.tick();
    this.paintSeq();
  }

  stopSeq() {
    const s = this.seq;
    clearInterval(s.timer);
    Object.assign(s, { timer: null, on: false, rec: false, step: -1 });
    this.paintSeq();
  }

  // deck master che suona con la griglia: il pattern segue il suo beat, come il sequencer dei deck
  lockDeck() {
    const d = this.app && this.app.sync && this.app.sync.master;
    return d && d.track && d.grid && d.playing && !d.scratching && !d.reverse && d.time != null ? d : null;
  }

  // posizione in sedicesimi: dal beat del deck master se c'è, altrimenti dal tempo interno
  seqPos() {
    const d = this.lockDeck();
    if (d) {
      const s = segmentAt(d.grid, d.time);
      return { pos: (s.b0 + (d.time - s.t0) / s.len) * 4, locked: true };
    }
    return { pos: (performance.now() - this.seq.t0) / this.seq.stepMs, locked: false };
  }

  tick() {
    const s = this.seq;
    const { pos } = this.seqPos();
    // partenza o salto (loop, ricerca, cambio di deck): riparte dal passo attuale senza suonare quelli saltati
    if (s.next == null || pos < s.next - 2 || pos > s.next + 4) s.next = Math.ceil(pos);
    while (pos >= s.next) {
      const step = ((s.next % SEQ_STEPS) + SEQ_STEPS) % SEQ_STEPS;
      s.step = step;
      for (const h of s.steps[step]) this.fire(h.i, h.vel);
      s.next++;
    }
    this.paintSteps();
  }

  // colpo registrato nel passo più vicino (quantizzato ai 16esimi del pattern)
  record(i, vel) {
    if (!this.seq.on) this.startSeq();
    const s = this.seq;
    const pos = this.seqPos().pos;
    const step = ((Math.round(pos) % SEQ_STEPS) + SEQ_STEPS) % SEQ_STEPS;
    const cell = s.steps[step];
    if (!cell.some((h) => h.i === i)) cell.push({ i, vel });
    this.paintSteps();
  }

  paint(i) {
    const el = this.els[i], pad = this.pads[i];
    el.querySelector('.pad-name').textContent = pad.name;
    setClass(el, 'empty', !pad.buffer);
    setClass(el, 'playing', this.playing(i));
    const b = el.querySelector('.pad-loop');
    b.textContent = MODE_SHORT[pad.mode];
    setClass(b, 'on', pad.mode !== 'one');
  }

  paintInfo() {
    const pad = this.pads[this.last];
    setText(this.nameEl, pad ? pad.name : '—');
    if (pad && this.sendKnob) this.sendKnob.set(pad.send, false);
    const st = (this.seq.rec ? 'REC' : this.seq.on ? 'PLAY' : 'OFF') + (this.seq.on && this.lockDeck() ? ' · DECK' : '');
    setText(this.infoEl, `${pad ? MODE_LONG[pad.mode] : '—'} · ${(this.rate * 100).toFixed(1)} % · ${pad && pad.bpm ? `${pad.bpm} BPM` : 'BPM ?'} · STEP ${st}`);
  }

  paintSteps() {
    const s = this.seq;
    this.stepEls.forEach((el, k) => {
      setClass(el, 'on', s.steps[k].length > 0);
      setClass(el, 'cur', s.step === k);
    });
  }

  paintSeq() {
    setClass(this.playBtn, 'on', this.seq.on);
    setClass(this.recBtn, 'on', this.seq.rec);
    this.paintSteps();
    this.paintInfo();
  }
}
