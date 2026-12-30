// Un deck: l'audio lo suona il motore nativo (velocità, key lock, loop e scratch calcolati lì);
// il <video> resta muto e serve solo per l'immagine, sincronizzato sulla posizione del motore.
import { Emitter, clamp, errMsg, mediaUrl } from './util.js';
import { analyzeTrack } from './analyzer.js';
import { shiftKey } from './analysis-core.js';
import { STEM_FX, STEM_FX_BEATS, stemFxBeats } from './fx.js';
import { sectionsOf } from './sections.js';
import { beatAt, timeAt, bpmAt, isFlex, pinBeat, unpinNear, flattenAt } from './grid.js';
import { dlog, isDebugOn } from './debug.js';
import { cleanTags, applyAutoCues } from './hotcues.js';
import * as i18n from './i18n.js';   // «t» qui è il tempo: le frasi passano per i18n.t

// STEMS: le 4 parti del brano, nell'ordine dei volumi del motore (A.stem0 … A.stem3)
export const STEM_NAMES = ['VOCAL', 'INST', 'BASS', 'DRUMS'];

// effetti delle parti STEMS di un deck, come li ha lasciati l'utente (ds.stemFx.A …; effetti salvati per nome).
// L'ON/OFF non si salva: si riparte sempre con gli effetti spenti
export function loadStemFx(id) {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(`ds.stemFx.${id}`)) || []; } catch { /* predefiniti */ }
  return ['ECHO', 'REVERB', 'HIGH PASS', 'FLANGER'].map((def, i) => {
    const s = saved[i] || {}, at = STEM_FX.indexOf(s.type);
    return {
      type: at >= 0 ? at : STEM_FX.indexOf(def), on: false,
      amt: Number.isFinite(s.amt) ? clamp(s.amt, 0, 1) : 0.5,
      beats: STEM_FX.map((n, t) => (STEM_FX_BEATS[t] != null && stemFxBeats(t).includes(s.beats?.[n]) ? s.beats[n] : STEM_FX_BEATS[t])),
    };
  });
}

export const PITCH_RANGES = [6, 10, 16, 100];   // 100 = WIDE
export const fmtRange = (r) => (r >= 100 ? 'WIDE' : `±${r}%`);
export const LOOP_SIZES = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16, 32];
export const HOTCUES = 8;                          // A … H
export const BEAT_LOOP_PADS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
export const SLIP_LOOP_PADS = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16];
export const BEAT_JUMP_PADS = [-1, 1, -2, 2, -4, 4, -8, 8];
export const RELEASE_FX = [['echo', 0.5], ['echo', 1], ['brake', 1], ['brake', 2], ['backspin', 1], ['backspin', 2], ['brake', 4], ['echo', 2]];
const SETTLE_MS = 80;   // dopo un comando lo stato del motore arriva entro ~10 ms: fino ad allora vale quello locale
const MAX_RAMP_S = 3;   // VINYL SPEED ADJ al massimo: brake e avvio in 3 s

export class Deck extends Emitter {
  constructor(id, engine) {
    super();
    this.id = id;
    this.engine = engine;
    const v = (this.video = document.createElement('video'));
    v.preload = 'auto';
    v.playsInline = true;
    v.muted = true;
    v.className = `deck-video deck-video-${id.toLowerCase()}`;
    // compatibilità con disco e test: lo scratch vive nel motore
    this.scratch = { ready: false, gateMode: 'both', get pos() { return engine.deck[id].pos; } };
    this.scratching = false;
    this.vinyl = true;
    this._playing = false;
    this.cmdAt = 0;
    this.seekTo = null;
    this.loopSent = 'off';
    engine.on('status', () => this.onStatus());
    engine.on('ended', (d) => { if (d === this.id && this._playing) { this._playing = false; this.video.pause(); this.emit('state'); } });

    this.pitch = 0;
    this.pitchRange = 10;
    this.keylock = true;
    this.bend = 0;
    this.syncCorr = 0;
    this.sync = false;
    this.quantize = true;
    this.taps = [];
    this.effRate = 1;
    this.slip = false;         // SLIP: mentre si fa scratch, loop, reverse… il brano prosegue in sottofondo
    this.shadow = null;        // posizione "fantasma" dello slip: { t, at, rate }
    this.reverse = false;      // DIRECTION REV
    this.vinylSpeed = 0;       // VINYL SPEED ADJ: 0 = fermata e partenza istantanee, 1 = 3 s
    this.jogAdjust = 0.5;      // JOG ADJUST: sensibilità della rotella (0 leggera … 1 pesante)
    this.adjust = null;        // IN / OUT ADJUST: 'in' | 'out' — la rotella sposta quel punto del loop
    this.eoOn = false;         // RELEASE FX ECHO attivo
    this.autoStems = false;    // separa gli STEMS appena il brano è caricato (se il motore STEMS c'è)
    // effetto di ogni parte STEMS: type = indice in STEM_FX, amt = manopola (0…1), beats = durata scelta per ogni
    // effetto; restano da un brano all'altro e alla riapertura, on no
    this.stemFx = loadStemFx(id);
    this.autoCuesOn = true;    // cue automatici sui brani senza hot cue (impostazione)
    this.flexAuto = false;     // analisi dinamica: griglia flessibile automatica per i brani a tempo variabile
    window.api.stems.onProgress((p) => {
      if (p.deck !== this.id || this.stems.state !== 'busy') return;
      this.stems.pct = p.pct;
      this.emit('stems');
    });
    this.reset();
  }

  reset() {
    this.track = null;
    this.bpm = null;
    this.offset = 0;
    this.anchors = [];         // griglia flessibile: punti fissati { b, t } (vuota = griglia fissa)
    this.detectedAnchors = null;
    this.pcmPath = null;
    // STEMS: none (non separato) · busy · ready · error; on = parti accese (VOCAL, INST, BASS, DRUMS)
    this.stems = { state: 'none', pct: 0, on: [true, true, true, true], error: '' };
    this.stems.on.forEach((_, i) => this.engine.param(`${this.id}.stem${i}`, 1));
    this.stemFx.forEach((_, i) => this.setStemFx(i, { on: false }));
    this.key = null;
    this.duration = 0;
    this.peaks = null;
    this.peaksRate = 150;
    this.sections = null;      // intro, strofa, ritornello, ... dall'analisi (sections.js), o null
    this.cuePoint = 0;
    this.hotcues = new Array(HOTCUES).fill(null);
    this.hotcueTags = cleanTags();   // nome e colore di ogni hot cue (hotcues.js)
    this.memory = [];          // memory cue e memory loop: { t, out? } in secondi, in ordine
    this.calledMemory = null;
    this.loop = { on: false, in: null, out: null, beats: 4 };
    this.analyzing = false;
    this.hasVideo = false;
    this.cuePreview = false;
    this.scratch.ready = false;
    this.shadow = null;
    this.adjust = null;
    if (this.reverse) this.setReverse(false);
  }

  get playing() { return this._playing; }
  get time() {
    if (this.seekTo != null) return this.seekTo;
    return this.engine.deckTime(this.id, this.reverse ? -this.effRate : this.effRate);
  }
  get rate() { return 1 + this.pitch / 100; }
  // griglia dei beat (fissa o flessibile): vedi grid.js
  get grid() { return { bpm: this.bpm, offset: this.offset, anchors: this.anchors }; }
  get flex() { return isFlex(this.grid); }
  // tempo del brano nel punto t (con la griglia flessibile cambia lungo il brano)
  localBpm(t = this.time) { return this.bpm ? bpmAt(this.grid, t) : null; }
  get effBpm() { return this.bpm ? this.localBpm() * this.rate : null; }
  // con il key lock spento il tono segue la velocità: un semitono ogni ~5,9 % di pitch
  get effKey() { return this.keylock ? this.key : shiftKey(this.key, Math.round(12 * Math.log2(this.rate))); }
  get beatLen() { return this.bpm ? 60 / this.localBpm() : 0.5; }
  // istante n beat dopo t (n anche negativo o frazionario), seguendo la griglia
  beatsAfter(t, n) { return this.bpm ? timeAt(this.grid, beatAt(this.grid, t) + n) : t + n * 0.5; }
  // quanti beat ci sono fra a e b
  beatsBetween(a, b) { return this.bpm ? beatAt(this.grid, b) - beatAt(this.grid, a) : (b - a) / 0.5; }
  loopBeats(a, b) { return Math.max(0.125, Math.round(this.beatsBetween(a, b) * 8) / 8); }

  send(cmd) { this.engine.send(cmd); }

  // analyze: false per un brano di cui i picchi li mette chi carica (il mix della rilettura); decode: opzioni per
  // engine.decode (per esempio { mix: true }, cache a parte)
  // keepTrim: brano rimesso dopo un blocco, il TRIM è quello del DJ e l'analisi non lo cambia
  async load(track, { analyze = true, decode = {}, keepTrim = false } = {}) {
    this.keepTrim = keepTrim;
    this.abortScratch();
    this.send(`pause ${this.id}`);
    this._playing = false;
    this.video.pause();
    const keepLoopBeats = this.loop.beats;
    this.reset();
    this.loop.beats = keepLoopBeats;
    this.sync = false;
    this.syncCorr = 0;
    this.takeTrack(track);
    this.loading = true;
    this.emit('load');

    const v = this.video;
    v.src = mediaUrl(track.path);
    const meta = this.videoMeta();
    // l'audio: decodifica (con cache su disco) e caricamento nel motore
    // Se nel frattempo è arrivato un altro brano (decodifica lenta, per esempio un mix lungo), questo non va nel motore:
    // arriverebbe dopo l'altro e il deck suonerebbe un brano diverso da quello mostrato.
    const audio = window.api.engine.decode(track.path, decode).then(({ pcm, sr }) => {
      if (this.track !== track) return null;
      this.pcmPath = pcm;
      return this.engine.loadTrack(this.id, pcm, sr);
    });
    let dur;
    try {
      [, dur] = await Promise.all([meta.catch(() => null), audio]);
    } catch (e) {
      if (this.track === track) { this.loading = false; this.reset(); this.emit('load'); }
      throw e;
    }
    if (this.track !== track) return;
    this.loading = false;
    this.duration = dur || v.duration || 0;
    this.hasVideo = v.videoWidth > 0;
    this.scratch.ready = true;
    this.loopSent = 'off';
    this.seek(this.cuePoint);
    this.applyRate();
    this.send(`scr_gate ${this.id} ${this.scratch.gateMode}`);
    if (!track.duration) { track.duration = this.duration; this.emit('meta', track); }
    this.emit('load');
    if (this.autoStems) this.separateStems();
    if (analyze) this.startAnalysis(track);
  }

  // campi del deck presi dal brano (griglia, tonalità, cue, memory)
  takeTrack(track) {
    this.track = track;
    this.bpm = track.bpm ?? null;
    this.offset = track.offset ?? 0;
    this.anchors = Array.isArray(track.grid) ? track.grid.map((a) => ({ ...a })) : [];
    this.key = track.key ?? null;
    this.loudness = null;   // livello del brano dall'analisi: il TRIM automatico lo usa quando arriva
    this.cuePoint = track.cue ?? 0;
    this.mixIn = track.mixIn ?? null;   // AUTO IN: punto d'ingresso dell'automix (secondi del brano), null = automatico
    this.hotcues = Array.from({ length: HOTCUES }, (_, i) => (Array.isArray(track.hotcues) ? track.hotcues[i] ?? null : null));
    this.hotcueTags = cleanTags(track.hotcueTags);
    this.memory = Array.isArray(track.memory) ? track.memory.map((m) => ({ ...m })) : [];
  }

  // il video del brano: si aspetta di sapere durata e misura (o l'errore, file mancante o formato non supportato)
  videoMeta() {
    const v = this.video;
    return new Promise((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const fail = () => { cleanup(); reject(new Error(i18n.t('Formato non supportato o file mancante'))); };
      const cleanup = () => { v.removeEventListener('loadedmetadata', ok); v.removeEventListener('error', fail); };
      v.addEventListener('loadedmetadata', ok);
      v.addEventListener('error', fail);
    });
  }

  // analisi del brano (forma d'onda, BPM, tonalità, parti, cue automatici): non blocca il caricamento
  startAnalysis(track) {
    this.analyzing = true;
    this.emit('analysis');
    this.analysis = analyzeTrack(track.path, this.engine.ctx).then((res) => {
      if (this.track !== track) return;
      this.peaks = res.peaks;
      this.peaksRate = res.peaksRate;
      this.loudness = res.loudness ?? null;
      this.detectedAnchors = res.anchors || null;
      if (track.bpm == null && res.bpm) { this.bpm = res.bpm; this.offset = res.offset; }
      // griglia flessibile trovata dall'analisi: con l'analisi dinamica accesa si usa da sola, se per questo
      // brano non è ancora stata decisa (né dall'utente né prima) e la griglia di partenza è quella dell'analisi;
      // altrimenti resta pronta per il pulsante FLEX
      if (this.flexAuto && track.grid === undefined && res.anchors && this.bpm && Math.abs(this.bpm - res.bpm) < 0.05) this.anchors = res.anchors.map((a) => ({ ...a }));
      if (track.key == null && res.key) this.key = res.key;
      // le parti del brano dopo la griglia: un brano mai analizzato ha il BPM solo da qui
      this.sections = sectionsOf(res.peaks, res.peaksRate, this.grid, res.duration);
      // cue automatici: solo se né il brano né il deck hanno un hot cue (applyAutoCues non tocca un brano con cue)
      if (this.hotcues.every((x) => x == null) && applyAutoCues(track, this.sections, this.autoCuesOn).length) {
        this.hotcues = Array.from({ length: HOTCUES }, (_, i) => track.hotcues[i] ?? null);
        this.hotcueTags = cleanTags(track.hotcueTags);
        this.emit('hotcues');
      }
      this.analyzing = false;
      this.saveMeta();
      this.emit('analysis');
    }).catch((err) => {
      if (this.track !== track) return;
      this.analyzing = false;
      this.emit('analysis', err);
    });
  }

  // Finestra ricaricata mentre il motore suona (ripartenza dopo un blocco): il brano è già nel motore, alla sua posizione,
  // in play o fermo. Il deck lo riprende senza mandare niente (i comandi sono trattenuti fino a engine.release): campi del
  // brano, tempo, loop e STEMS dall'istantanea (st, session.js), posizione e play dallo stato del motore.
  async adopt(track, st) {
    this.reset();
    this.takeTrack(track);
    this.keepTrim = true;   // il TRIM che il motore sta usando è quello del DJ: l'analisi non lo tocca
    this.sync = !!st.sync;
    this.syncCorr = st.syncCorr || 0;   // la correzione che il motore ha già nella velocità
    this.pitchRange = st.pitchRange ?? this.pitchRange;
    this.pitch = st.pitch ?? 0;
    this.keylock = st.keylock ?? this.keylock;
    this.loading = true;
    this.emit('load');
    const v = this.video;
    v.src = mediaUrl(track.path);
    const meta = this.videoMeta().catch(() => null);
    try {
      const { pcm, sr } = await window.api.engine.decode(track.path, {});   // dalla cache: serve per scratch, STEMS e riavvii
      this.pcmPath = pcm;
      this.engine.loadedPcm[this.id] = pcm;
      this.engine.loadedSr = sr;
      await meta;
    } catch (e) {
      this.loading = false;
      this.reset();
      this.emit('load');
      throw e;
    }
    this.loading = false;
    this.duration = track.duration || v.duration || 0;
    this.hasVideo = v.videoWidth > 0;
    this.scratch.ready = true;
    if (st.loop) Object.assign(this.loop, st.loop);
    const l = this.loop;
    this.loopSent = l.on && l.in != null && l.out != null ? `${l.in.toFixed(5)} ${l.out.toFixed(5)}` : 'off';   // tick() non lo rimanda
    if (st.stems && st.stems.ready && st.stems.file) Object.assign(this.stems, { state: 'ready', pct: 100, file: st.stems.file, on: [...st.stems.on] });
    this.applyRate();   // trattenuto: tiene i conti del tempo uguali a quelli del motore
    this._playing = this.engine.deck[this.id].playing === 1;
    this.cmdAt = performance.now();
    for (const ev of ['load', 'pitch', 'stems', 'loop', 'state', 'sync']) this.emit(ev);
    this.startAnalysis(track);
  }

  eject() {
    this.abortScratch();
    this.send(`unload ${this.id}`);
    this._playing = false;
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.reset();
    this.sync = false;
    this.emit('load');
  }

  // il motore è ripartito vuoto: gli si ridanno il brano e le parti (qui), poi velocità, loop, posizione e play
  // (resume(), per tutti i deck insieme: quelli a tempo restano a tempo). Lo scratch in corso è perso.
  async restore() {
    if (this.scratching) { this.scratching = this.scrReleased = false; this._playing = this.wasPlaying; }
    if (!this.track || this.loading) return;
    await this.engine.loadTrack(this.id, this.engine.loadedPcm[this.id], this.engine.loadedSr);
    if (this.stems.state !== 'ready') return;
    const ev = this.engine.wait(`E stems ${this.id}`, 20000);
    this.send(`stems ${this.id} ${this.stems.file}`);
    if (!(await ev).endsWith(' ok')) { Object.assign(this.stems, { state: 'error', error: i18n.t('parti non ricaricate') }); this.emit('stems'); }
  }

  resume() {
    this.keylockSent = null;
    this.applyRate();
    if (!this.track || this.loading) return;
    this.loopSent = 'off';
    this.tick();
    if (this.reverse) this.send(`rev ${this.id} 1`);
    this.send(`scr_gate ${this.id} ${this.scratch.gateMode}`);
    this.seek(this.seekTo ?? this.engine.deck[this.id].pos);
    if (this._playing) this.send(`play ${this.id}`);
    this.cmdAt = performance.now();
    this.emit('state');
  }

  // stato dal motore (100 Hz): fine brano, ripresa dopo lo scratch, video allineato all'audio
  onStatus() {
    const e = this.engine.deck[this.id];
    const now = performance.now();
    if (this.seekTo != null && (Math.abs(e.pos - this.seekTo) < 0.05 || now - this.seekAt > 150)) this.seekTo = null;
    if (this.scratching && this.scrReleased && !e.scr && now - this.scrEndAt > 30) {
      this.scratching = false;
      this.scrReleased = false;
      this._playing = !!e.playing;
      this.cmdAt = now;
      this.emit('state');
    } else if (!this.scratching && !!e.playing !== this._playing && now - this.cmdAt > SETTLE_MS) {
      this._playing = !!e.playing;
      this.emit('state');
    }
    if (this.hasVideo) {
      const v = this.video;
      const t = this.time;
      const run = this._playing && !this.scratching && !this.reverse;   // al contrario il video si riposiziona a scatti
      if (run && v.paused) v.play().catch(() => {});
      if (!run && !v.paused) v.pause();
      if (Math.abs(v.playbackRate - this.effRate) > 0.001) v.playbackRate = clamp(this.effRate, 0.0625, 4);
      if (Math.abs(v.currentTime - t) > (run ? 0.12 : 0.04) && !v.seeking) v.currentTime = t;
    }
  }

  // ---- scratch (modalità VINYL: centro del disco) ----
  scratchStart() {
    if (!this.track || !this.scratch.ready) return false;
    if (!this.scratching) { this.wasPlaying = this._playing && !this.cuePreview; this.slipBegin(); }
    this.scratching = true;
    this.scrReleased = false;
    this.cuePreview = false;
    this._playing = false;
    this.cmdAt = performance.now();
    this.send(`scr_start ${this.id}`);
    return true;
  }

  scratchMove(dSec) { if (this.scratching) this.send(`scr_move ${this.id} ${dSec.toFixed(6)}`); }

  // scratch tenuto (pulsanti SCR, tastiera, MIDI): il disco gira avanti (+1) o indietro (−1) alla velocità data
  // finché il tasto resta premuto; al rilascio si ferma come lo scratch del piatto (scratchEnd)
  scratchHoldStart(dir, speed) {
    if (!this.scratchStart()) return false;
    this.holdDir = dir; this.holdSpeed = speed;
    if (!this.holdTimer) this.holdTimer = setInterval(() => this.scratchMove(this.holdDir * this.holdSpeed * 0.02), 20);
    this.scratchMove(dir * speed * 0.02);
    return true;
  }

  scratchHoldEnd() {
    if (!this.holdTimer) return;
    clearInterval(this.holdTimer); this.holdTimer = null;
    this.scratchEnd();
  }

  // verso in cui lo scratch si sente: both ⇄, rev ◀ (avanti muto), fwd ▶ (indietro muto)
  get scratchGate() { return this.scratch.gateMode; }
  setScratchGate(mode) { this.scratch.gateMode = mode; this.send(`scr_gate ${this.id} ${mode}`); this.emit('scratchgate'); }
  cycleScratchGate() {
    const order = ['both', 'rev', 'fwd'];
    this.setScratchGate(order[(order.indexOf(this.scratchGate) + 1) % order.length]);
  }

  // in play il "motore" del piatto riporta il disco a velocità e la riproduzione riprende senza salti;
  // da fermo il disco si ferma dove l'ha lasciato la mano (resume: lo decide chi chiama; l'automix fa partire così il deck che entra)
  scratchEnd(resume = this.wasPlaying) {
    if (!this.scratching || this.scrReleased) return;
    if (this.shadow) {   // SLIP: si riparte subito da dove il brano sarebbe arrivato
      this.send(`scr_end ${this.id} 2`);
      this.scratching = false;
      this._playing = true;
      this.cmdAt = performance.now();
      this.slipEnd(false);
      this.emit('state');
      return;
    }
    this.send(`scr_end ${this.id} ${resume ? 1 : 0}`);
    this.scrReleased = true;
    this.scrEndAt = performance.now();
  }

  abortScratch() {
    if (!this.scratching) return;
    this.send(`scr_end ${this.id} 0`);
    this.scratching = false;
    this.scrReleased = false;
  }

  // rampSecs: partenza da fermo come un giradischi in quei secondi (l'automix la sceglie lui); di solito quella di VINYL SPEED ADJ
  play(rampSecs = this.vinylSpeed > 0.01 ? this.vinylSpeed * MAX_RAMP_S : 0) {
    if (!this.track || this.scratching || this.loading) return;
    this.cuePreview = false;
    this.emit('beforeplay');
    this.start(rampSecs);
  }

  // rampSecs > 0: partenza come un giradischi, da fermo alla velocità piena in quei secondi
  start(rampSecs = 0) {
    if (this.eoOn) { this.engine.channels[this.id].setEchoOut(false); this.eoOn = false; }
    if (rampSecs > 0) this.send(`ramp ${this.id} 0 1 ${rampSecs.toFixed(3)}`);
    else this.send(`play ${this.id}`);
    this._playing = true;
    this.cmdAt = performance.now();
    this.emit('state');
  }

  pause() {
    if (isDebugOn()) dlog('DECK', 'pause', { id: this.id, stack: new Error().stack.split('\n').slice(2, 6).map((s) => s.trim()) });
    this.send(`pause ${this.id}`);
    this._playing = false;
    this.cmdAt = performance.now();
    this.emit('state');
  }

  // rampa di velocità nel motore fino a fermarsi (brake, backspin): il pulsante va subito in pausa,
  // e lo stato del motore si ignora finché la rampa non è finita
  rampStop(from, secs) {
    if (isDebugOn()) dlog('DECK', 'rampStop', { id: this.id, from, secs, stack: new Error().stack.split('\n').slice(2, 6).map((s) => s.trim()) });
    this.send(`ramp ${this.id} ${from} 0 ${secs.toFixed(3)}`);
    this._playing = false;
    this.cmdAt = performance.now() + secs * 1000;
    this.emit('state');
  }

  togglePlay() {
    if (!(this.playing && !this.cuePreview)) { this.play(); return; }
    if (this.vinylSpeed > 0.01 && !this.scratching) this.rampStop(1, this.vinylSpeed * MAX_RAMP_S);
    else this.pause();
  }

  seek(t) {
    if (!this.track || this.scratching) return;
    t = clamp(t, 0, Math.max(0, this.duration - 0.05));
    this.send(`seek ${this.id} ${t.toFixed(5)}`);
    this.seekTo = t;
    this.seekAt = performance.now();
    if (this.hasVideo) this.video.currentTime = t;
  }

  // CUE stile CDJ: in pausa fissa il punto e lo fa ascoltare finché è premuto; in play torna al punto e si ferma.
  cueDown() {
    if (!this.track || this.scratching) return;
    if (this.playing && !this.cuePreview) { this.pause(); this.seek(this.cuePoint); return; }
    if (Math.abs(this.time - this.cuePoint) > 0.02) {
      this.cuePoint = this.quantizeTime(this.time);
      this.seek(this.cuePoint);
      this.saveMeta();
    }
    this.cuePreview = true;
    this.start();
  }

  cueUp() {
    if (!this.cuePreview) return;
    this.cuePreview = false;
    this.pause();
    this.seek(this.cuePoint);
  }

  hotcue(i) {
    if (!this.track) return;
    if (this.hotcues[i] == null) {
      this.hotcues[i] = this.quantizeTime(this.time);
      this.saveMeta();
    } else {
      // hot cue fuori dal loop attivo: si chiude il loop prima del salto, o il motore riporterebbe il brano dentro
      if (this.loop.on && (this.hotcues[i] < this.loop.in || this.hotcues[i] > this.loop.out)) { this.loop.on = false; this.tick(); }
      this.seek(this.hotcues[i]);
    }
    this.emit('hotcues');
  }

  clearHotcue(i) { this.hotcues[i] = null; this.hotcueTags[i] = null; this.saveMeta(); this.emit('hotcues'); }

  setHotcueTag(i, tag) {
    this.hotcueTags[i] = tag;
    this.hotcueTags = cleanTags(this.hotcueTags);
    this.saveMeta();
    this.emit('hotcues');
  }

  quantizeTime(t) {
    if (!this.quantize || !this.bpm) return t;
    const g = this.grid, k = Math.round(beatAt(g, t));
    const q = timeAt(g, k);
    return q < 0 ? timeAt(g, k + 1) : q;
  }

  // display: posizione nella battuta (bar.beat) e beat che mancano al prossimo memory cue (BEAT COUNTDOWN)
  beatCount(t = this.time) {
    if (!this.bpm) return null;
    const g = this.grid, bt = beatAt(g, t);
    const k = Math.floor(bt + 1e-6);   // beat dall'inizio della griglia
    const next = this.memory.find((m) => m.t > t + 0.02);
    const beatsTo = (x) => Math.max(0, Math.ceil(beatAt(g, x) - bt - 1e-6));
    return { bar: Math.floor(k / 4) + 1, beat: (((k % 4) + 4) % 4) + 1, left: next ? beatsTo(next.t) : null, toEnd: beatsTo(this.duration) };
  }

  beatPhase(t = this.time) {
    if (!this.bpm) return null;
    const x = beatAt(this.grid, t);
    return x - Math.floor(x);
  }

  // ---- loop (il salto al punto IN lo fa il motore, preciso al campione) ----
  autoLoop(beats = this.loop.beats) {
    if (!this.track) return;
    if (this.loop.on && this.loop.beats === beats) { this.exitLoop(); return; }
    let start = this.time;
    if (this.loop.on) start = this.loop.in;
    else if (this.quantize && this.bpm) {
      const g = this.grid, k = Math.floor(beatAt(g, this.time) + 0.05);
      start = timeAt(g, k);
      if (start < 0) start = timeAt(g, k + 1);
    }
    this.slipBegin();
    this.loop = { on: true, in: start, out: this.beatsAfter(start, beats), beats };
    this.emit('loop');
  }

  // IN tenuto premuto (4BEAT): loop di 4 beat dal punto IN appena fissato
  loop4Beat() {
    if (!this.track || this.loop.in == null) return;
    this.slipBegin();
    this.loop = { on: true, in: this.loop.in, out: this.beatsAfter(this.loop.in, 4), beats: 4 };
    this.emit('loop');
  }

  // IN / OUT ADJUST: la rotella sposta il punto scelto del loop
  setAdjust(which) {
    this.adjust = this.adjust === which || this.loop.in == null || this.loop.out == null ? null : which;
    this.emit('loop');
  }

  adjustLoop(dSec) {
    const l = this.loop;
    if (!this.adjust || l.in == null || l.out == null) return;
    if (this.adjust === 'in') l.in = clamp(l.in + dSec, 0, l.out - 0.02);
    else l.out = clamp(l.out + dSec, l.in + 0.02, this.duration);
    if (this.bpm) l.beats = this.loopBeats(l.in, l.out);
    this.emit('loop');
  }

  loopIn() {
    if (!this.track) return;
    this.loop = { ...this.loop, on: false, in: this.quantizeTime(this.time), out: null };
    this.emit('loop');
  }

  loopOut() {
    if (!this.track || this.loop.in == null) return;
    const out = this.quantizeTime(this.time);
    if (out <= this.loop.in + 0.02) return;
    this.slipBegin();
    this.loop.out = out;
    this.loop.on = true;
    if (this.bpm) this.loop.beats = this.loopBeats(this.loop.in, out);
    this.emit('loop');
  }

  exitLoop() {
    this.loop.on = false;
    this.adjust = null;
    if (this.shadow) this.slipEnd();
    this.emit('loop');
  }

  // loop fra due istanti dati (come un memory loop richiamato), senza spostare il brano
  setLoop(inT, outT) {
    if (!this.track || !(outT > inT + 0.02)) return;
    this.loop = { ...this.loop, on: true, in: inT, out: outT, beats: this.bpm ? this.loopBeats(inT, outT) : 4 };
    this.emit('loop');
  }

  reloop() {
    if (this.loop.in == null || this.loop.out == null) return;
    if (this.loop.on) { this.exitLoop(); return; }
    this.slipBegin();
    this.loop.on = true;
    this.seek(this.loop.in);
    this.emit('loop');
  }

  // ---- SLIP: il brano continua "in silenzio" e alla fine dell'azione si riprende da lì ----
  setSlip(on) { this.slip = on; if (!on) this.shadow = null; this.emit('slip'); }

  // force: SLIP LOOP e Release FX funzionano anche con SLIP spento
  slipBegin(force = false) {
    if ((!this.slip && !force) || this.shadow || !this.track || !this._playing || this.cuePreview) return;
    this.shadow = { t: this.time, at: performance.now(), rate: this.effRate };
  }

  get slipTime() {
    const s = this.shadow;
    return s ? Math.min(this.duration, s.t + ((performance.now() - s.at) / 1000) * s.rate) : null;
  }

  slipEnd(resume = true) {
    const t = this.slipTime;
    if (t == null) return;
    this.shadow = null;
    this.tick();   // il motore deve sapere che il loop è chiuso prima del salto, o lo riporterebbe dentro il loop
    this.seek(t);
    if (resume && !this._playing) this.start();
  }

  // ---- DIRECTION REV ----
  setReverse(on) {
    if (on === this.reverse) return;
    if (on) this.slipBegin();
    this.reverse = on;
    this.send(`rev ${this.id} ${on ? 1 : 0}`);
    if (!on && this.shadow && !this.loop.on && !this.scratching) this.slipEnd();
    this.emit('state');
  }

  // ---- SEARCH ◀◀ ▶▶ (tenuto premuto): scorre il brano a 4× ----
  searchStart(dir) {
    this.searchStop();
    if (!this.track) return;
    const step = () => this.seek(this.time + dir * 0.12);
    step();
    this.searchTimer = setInterval(step, 30);
  }

  searchStop() { clearInterval(this.searchTimer); this.searchTimer = null; }

  // ---- memory cue / memory loop (MEMORY, DELETE, CUE/LOOP CALL ◀ ▶) ----
  memoryAdd() {
    if (!this.track) return false;
    const l = this.loop;
    const m = l.on && l.in != null && l.out != null ? { t: l.in, out: l.out } : { t: this.cuePoint };
    if (this.memory.some((x) => Math.abs(x.t - m.t) < 0.01 && (x.out ?? null) === (m.out ?? null))) return false;
    this.memory.push(m);
    this.memory.sort((a, b) => a.t - b.t);
    this.calledMemory = m;
    this.saveMeta();
    this.emit('memory');
    return true;
  }

  // CUE/LOOP CALL ◀ ▶: durante un loop dimezza / raddoppia il loop (½X / 2X, come sull'XDJ-RX3)
  memoryCall(dir) {
    if (this.loop.on) { this.resizeLoop(dir > 0 ? 2 : 0.5); return; }
    if (!this.track || !this.memory.length) { this.emit('flash', 'memory'); return; }
    const t = this.time;
    const m = dir > 0 ? this.memory.find((x) => x.t > t + 0.05) : [...this.memory].reverse().find((x) => x.t < t - 0.05);
    if (!m) { this.emit('flash', 'memory'); return; }
    this.calledMemory = m;
    this.cuePoint = m.t;
    if (m.out != null) this.loop = { on: true, in: m.t, out: m.out, beats: this.bpm ? this.loopBeats(m.t, m.out) : 4 };
    else if (this.loop.on) this.loop.on = false;
    this.seek(m.t);
    this.emit('memory');
    this.emit('loop');
  }

  // DELETE: cancella il punto richiamato (se ci si trova sopra) o quello più vicino alla posizione attuale
  memoryDelete() {
    if (!this.memory.length) return;
    const t = this.time;
    let m = this.calledMemory && this.memory.includes(this.calledMemory) && Math.abs(this.calledMemory.t - t) < 1 ? this.calledMemory : null;
    if (!m) m = this.memory.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
    this.memory = this.memory.filter((x) => x !== m);
    this.calledMemory = null;
    this.saveMeta();
    this.emit('memory');
  }

  // ---- PAD ----
  // HOT CUE tenuto premuto con SLIP acceso: suona dal punto e al rilascio torna dove sarebbe il brano
  hotcueDown(i) {
    if (this.hotcues[i] != null) this.slipBegin();
    this.hotcue(i);
  }

  hotcueUp() { if (this.shadow && !this.loop.on && !this.reverse) this.slipEnd(); }

  // GATE CUE: suona dal hot cue finché il pad è premuto, al rilascio torna lì e si ferma
  gateDown(i) {
    if (!this.track || this.hotcues[i] == null) return;
    this.seek(this.hotcues[i]);
    if (!this._playing) this.start();
  }

  gateUp(i) {
    if (!this.track || this.hotcues[i] == null) return;
    this.pause();
    this.seek(this.hotcues[i]);
  }

  // SLIP LOOP: loop finché il pad è premuto, poi si riprende dalla posizione "fantasma"
  slipLoopDown(beats) {
    if (!this.track || !this._playing) return;
    this.slipBegin(true);
    if (this.loop.on) this.loop.on = false;
    this.autoLoop(beats);
  }

  slipLoopUp() { if (this.loop.on) this.exitLoop(); else if (this.shadow) this.slipEnd(); }

  // BEAT JUMP di n beat (negativo = indietro); il loop attivo si sposta con il brano
  jumpBeats(n) {
    if (!this.track) return;
    if (this.loop.on) { this.loop.in = this.beatsAfter(this.loop.in, n); this.loop.out = this.beatsAfter(this.loop.out, n); this.emit('loop'); }
    this.seek(this.beatsAfter(this.time, n));
  }

  // RELEASE FX: ECHO (resta solo l'eco), VINYL BRAKE, BACKSPIN. Con SLIP, al rilascio si torna al brano.
  releaseFxDown(kind, beats) {
    if (!this.track || !this._playing || this.cuePreview) return;
    this.slipBegin();
    const sec = (beats * 60) / (this.effBpm || 120);
    if (kind === 'echo') {
      this.engine.channels[this.id].setEchoOut(true, Math.min(2.5, (30 / (this.effBpm || 120)) * Math.min(1, beats)));
      this.eoOn = true;
      if (!this.shadow) this.pause();
    } else if (kind === 'brake') this.rampStop(1, sec);
    else this.rampStop(-4, sec);   // backspin: all'indietro veloce, rallentando fino a fermarsi
  }

  releaseFxUp() {
    if (!this.shadow) return;   // senza SLIP il brano resta fermo: l'effetto ha chiuso il pezzo
    if (this.eoOn) { this.engine.channels[this.id].setEchoOut(false); this.eoOn = false; }
    this.slipEnd();
  }

  resizeLoop(factor) {
    const i = LOOP_SIZES.indexOf(this.loop.beats);
    const next = i >= 0 ? LOOP_SIZES[clamp(i + (factor > 1 ? 1 : -1), 0, LOOP_SIZES.length - 1)] : clamp(this.loop.beats * factor, 0.125, 32);
    this.loop.beats = next;
    if (this.loop.on && this.loop.in != null) {
      this.loop.out = this.beatsAfter(this.loop.in, next);
      if (this.time > this.loop.out) this.seek(this.loop.in);
    }
    this.emit('loop');
  }

  beatJump(dir) { this.jumpBeats(dir * this.loop.beats); }

  // chiamato ogni ~10 ms: manda al motore il loop quando cambia
  tick() {
    const l = this.loop;
    const sig = this.track && l.on && l.in != null && l.out != null ? `${l.in.toFixed(5)} ${l.out.toFixed(5)}` : 'off';
    if (sig !== this.loopSent) { this.loopSent = sig; this.send(`loop ${this.id} ${sig}`); }
  }

  // ---- tempo ----
  // muovere il fader annulla un ritorno al centro in corso
  setPitch(p) { this.stopCenter(); this.setPitchNow(p); }
  setPitchNow(p) { this.pitch = clamp(p, -this.pitchRange, this.pitchRange); this.applyRate(); this.emit('pitch'); }

  // CENTER: riporta il pitch a 0 % in secs secondi, con una curva morbida (parte piano, arriva piano)
  centerPitch(secs = 0.8) {
    this.stopCenter();
    const from = this.pitch, t0 = performance.now();
    this.centerTimer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / (secs * 1000));
      this.setPitchNow(from * (1 - (1 - Math.cos(Math.PI * k)) / 2));
      if (k >= 1) this.stopCenter();
    }, 30);
  }
  stopCenter() { if (this.centerTimer) { clearInterval(this.centerTimer); this.centerTimer = null; } }

  setPitchRange(r) {
    this.pitchRange = r;
    this.setPitch(this.pitch);
  }

  cyclePitchRange() {
    const i = PITCH_RANGES.indexOf(this.pitchRange);
    this.setPitchRange(PITCH_RANGES[(i + 1) % PITCH_RANGES.length]);
  }

  setBend(b) { if (b !== this.bend) { this.bend = b; this.applyRate(); } }
  setSyncCorr(c) { if (c !== this.syncCorr) { this.syncCorr = c; this.applyRate(); } }
  setKeylock(on) { this.keylock = on; this.applyRate(); this.emit('pitch'); }

  applyRate() {
    const r = clamp(this.rate * (1 + this.bend) * (1 + this.syncCorr), 0.0625, 4);
    this.effRate = r;
    this.send(`rate ${this.id} ${r.toFixed(6)}`);
    if (this.keylock !== this.keylockSent) { this.keylockSent = this.keylock; this.send(`keylock ${this.id} ${this.keylock ? 1 : 0}`); }
  }

  setBpm(bpm) {
    if (!this.track || !bpm) return;
    if (this.flex && this.bpm) {
      // ÷2 / ×2 su una griglia flessibile: si rinumerano i beat dei punti; un BPM diverso la rende fissa
      const f = bpm / this.bpm;
      if (Math.abs(f - 2) < 0.01 || Math.abs(f - 0.5) < 0.01) this.anchors = this.anchors.map((a) => ({ b: a.b * f, t: a.t }));
      else {
        this.offset = flattenAt(this.grid, this.time).offset;
        this.anchors = [];
      }
    }
    this.bpm = Math.round(bpm * 100) / 100;
    this.saveMeta();
    this.emit('bpm');
  }

  shiftGrid(sec) {
    if (!this.bpm) return;
    if (this.flex) this.anchors = this.anchors.map((a) => ({ b: a.b, t: a.t + sec }));
    else this.offset = (((this.offset + sec) % this.beatLen) + this.beatLen) % this.beatLen;
    this.saveMeta();
  }

  // ---- griglia flessibile ----
  applyGrid(g) {
    this.bpm = g.bpm;
    this.offset = g.offset;
    this.anchors = g.anchors;
    this.saveMeta();
    this.emit('bpm');
  }

  // PIN: il beat della griglia più vicino alla posizione attuale va esattamente qui (si mette sul colpo
  // che si sente e si preme); su una griglia fissa la rende flessibile
  pinGrid() {
    if (!this.track || !this.bpm) { this.emit('flash', 'grid'); return false; }
    const g = pinBeat(this.grid, this.time);
    if (!g) { this.emit('flash', 'grid'); return false; }
    this.applyGrid(g);
    return true;
  }

  // UNPIN: toglie il punto fissato più vicino
  unpinGrid() {
    const g = unpinNear(this.grid, this.time);
    if (!g) { this.emit('flash', 'grid'); return false; }
    this.applyGrid(g);
    return true;
  }

  // FLEX: griglia flessibile trovata dall'analisi ⇄ griglia fissa con il tempo del punto attuale
  setFlex(on) {
    if (!this.track || !this.bpm) return false;
    if (!on) { if (this.flex) this.applyGrid(flattenAt(this.grid, this.time)); return true; }
    if (!this.detectedAnchors) { this.emit('flash', 'grid'); return false; }
    this.applyGrid({ bpm: this.bpm, offset: this.offset, anchors: this.detectedAnchors.map((a) => ({ ...a })) });
    return true;
  }

  // ---- STEMS ----
  // separa il brano (Demucs, nel processo principale; con cache) e carica le parti nel motore
  async separateStems() {
    const track = this.track;
    if (!track || !this.pcmPath || this.stems.state === 'busy' || this.stems.state === 'ready') return;
    Object.assign(this.stems, { state: 'busy', pct: 0, error: '' });
    this.emit('stems');
    try {
      const r = await window.api.stems.separate(this.pcmPath, this.id);
      if (this.track !== track) return;
      const ev = this.engine.wait(`E stems ${this.id}`, 20000);
      this.send(`stems ${this.id} ${r.stems}`);
      if (!(await ev).endsWith(' ok')) throw new Error(i18n.t('le parti non corrispondono al brano'));
      if (this.track !== track) return;
      this.stems.state = 'ready';
      this.stems.file = r.stems;
      this.applyStems();
    } catch (e) {
      if (this.track !== track) return;
      Object.assign(this.stems, { state: 'error', error: errMsg(e) });
      this.emit('stems');
    }
  }

  applyStems() {
    this.stems.on.forEach((v, i) => this.engine.param(`${this.id}.stem${i}`, v ? 1 : 0));
    this.emit('stems');
  }

  // accende / spegne una parte (VOCAL, INST, BASS, DRUMS)
  toggleStem(i) {
    if (this.stems.state !== 'ready') { this.emit('flash', 'stems'); return; }
    this.stems.on[i] = !this.stems.on[i];
    this.applyStems();
  }

  // tutte e quattro insieme: se sono tutte accese si spengono, altrimenti si accendono tutte
  toggleAllStems() {
    if (this.stems.state !== 'ready') { this.emit('flash', 'stems'); return; }
    const allOn = this.stems.on.every(Boolean);
    this.stems.on = this.stems.on.map(() => !allOn);
    this.applyStems();
  }

  // solo quella parte; se è già da sola, si riaccendono tutte
  soloStem(i) {
    if (this.stems.state !== 'ready') { this.emit('flash', 'stems'); return; }
    const alone = this.stems.on.every((v, k) => v === (k === i));
    this.stems.on = this.stems.on.map((_, k) => alone || k === i);
    this.applyStems();
  }

  // effetto della sola parte i: change = { type, amt, on }. Si accende solo con le parti pronte
  setStemFx(i, change) {
    if (change.on && this.stems.state !== 'ready') { this.emit('flash', 'stems'); return; }
    const f = Object.assign(this.stemFx[i], change), p = `${this.id}.sfx${i}`;
    this.engine.param(`${p}.beats`, f.beats[f.type] ?? 1);   // prima del tipo: il nuovo effetto parte già con la sua durata
    this.engine.param(`${p}.type`, f.type);
    this.engine.param(`${p}.amt`, f.amt);
    this.engine.param(`${p}.on`, f.on ? 1 : 0);
    if (change.on == null) this.saveStemFx();
    if (change.type != null) this.emit('stemfx', i);
  }

  saveStemFx() {
    const out = this.stemFx.map((f) => ({ type: STEM_FX[f.type], amt: f.amt, beats: Object.fromEntries(STEM_FX.map((n, t) => [n, f.beats[t]]).filter(([, b]) => b != null)) }));
    try { localStorage.setItem(`ds.stemFx.${this.id}`, JSON.stringify(out)); } catch { /* non salvato */ }
  }

  // effetto successivo (n = 1) o precedente (−1) nel menu della parte i
  stepStemFxType(i, n) { this.setStemFx(i, { type: (this.stemFx[i].type + n + STEM_FX.length) % STEM_FX.length }); }

  // durata dell'effetto della parte i: n passi più lunga (o più corta, n < 0), 0 = predefinita
  stepStemFxBeats(i, n) {
    const { type, beats } = this.stemFx[i], list = stemFxBeats(type);
    this.setStemFxBeats(i, n ? list[clamp(list.indexOf(beats[type]) + n, 0, list.length - 1)] : STEM_FX_BEATS[type]);
  }

  setStemFxBeats(i, b) {
    const f = this.stemFx[i];
    if (f.beats[f.type] != null) { f.beats[f.type] = b; this.setStemFx(i, {}); }   // null = effetto non a tempo
    this.emit('stemfx', i);
  }

  // TAP: il tempo battuto è quello che si sente (già moltiplicato dal pitch)
  tap() {
    if (!this.track) return;
    const now = performance.now();
    if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(now);
    if (this.taps.length > 8) this.taps.shift();
    if (this.taps.length < 4) return;
    const iv = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
    this.bpm = Math.round((60000 / iv / this.rate) * 100) / 100;
    this.anchors = [];   // TAP: griglia fissa
    this.offset = ((this.time % this.beatLen) + this.beatLen) % this.beatLen;
    this.saveMeta();
    this.emit('bpm');
  }

  // AUTO IN: il punto dove questo brano entra nel passaggio dell'automix (sulla posizione attuale, quantizzata);
  // clear = lo toglie, e si torna al punto scelto dall'automix
  setMixIn(clear = false) {
    if (!this.track) return;
    this.mixIn = clear ? null : this.quantizeTime(this.time);
    this.saveMeta();
    this.emit('state');
  }

  saveMeta() {
    if (!this.track) return;
    Object.assign(this.track, { bpm: this.bpm, offset: this.offset, grid: this.anchors.map((a) => ({ ...a })), key: this.key, cue: this.cuePoint, mixIn: this.mixIn, hotcues: [...this.hotcues], hotcueTags: cleanTags(this.hotcueTags), memory: this.memory.map((m) => ({ ...m })) });
    this.emit('meta', this.track);
  }
}
