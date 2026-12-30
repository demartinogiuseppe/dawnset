// Motore audio: facciata sul motore nativo (dawnset-audio.exe, WASAPI esclusivo a bassa latenza).
// Stessa interfaccia del vecchio motore Web Audio: canali A/B/C/D (trim, EQ con kill, filtro, FX, fader,
// crossfader), master con limiter, cuffia (seconda scheda o split), sampler, registrazione.
// I comandi partono come righe di testo; lo stato (posizioni, livelli) arriva 100 volte al secondo.
import { clamp, Emitter } from './util.js';
import { BeatFx, COLOR_FILTER } from './fx.js';
import * as i18n from './i18n.js';

const PCM_RATE = 48000;
const SIDE = { cueout: 'cue', boothout: 'booth', micin: 'mic', auxin: 'aux' };   // schede oltre al master

export class ChannelStrip {
  constructor(engine, id) {
    this.engine = engine;
    this.id = id;
    this.faderValue = 1;
    this.cueOn = false;
    this.lvl = 0;
    this.colorValue = 0;
    this.colorTime = 0.5;
  }

  // manopola COLOR: dosa il COLOR FX scelto; con FILTER comanda i filtri del canale, senza effetto non fa nulla
  setColor(v) {
    this.colorValue = v;
    const t = this.engine.colorType;
    this.set('color', t == null ? 0 : v);
    this.setFilter(t === COLOR_FILTER ? v : 0);
  }

  setColorTime(sec) {
    if (!sec || Math.abs(sec - this.colorTime) < 0.0005) return;
    this.colorTime = sec;
    this.set('ctime', sec);
  }

  // RELEASE FX ECHO: toglie il brano e lascia le ripetizioni (intervallo in secondi)
  setEchoOut(on, sec = 0.25) {
    if (on) this.set('eotime', sec);
    this.set('eo', on ? 1 : 0);
  }

  set(name, v) { this.engine.param(`${this.id}.${name}`, v); }

  setTrim(v) { this.set('trim', Math.pow(10, (v * 12) / 20)); }                          // v ∈ [-1,1] → ±12 dB

  setEq(band, v) {                                                                         // v ∈ [-1,1]: -1 = kill, +1 = +6 dB
    const db = v < 0 ? Math.max(-60, 20 * Math.log10(Math.max(1e-3, 1 + v))) : v * 6;
    this.set(`eq${band}`, db);
  }

  setFilter(v) {                                                                           // v<0 passa-basso, v>0 passa-alto
    if (Math.abs(v) < 0.02) { this.set('hpf', 10); this.set('lpf', 20000); return; }
    if (v < 0) { this.set('lpf', 20000 * Math.pow(120 / 20000, -v)); this.set('hpf', 10); }
    else { this.set('hpf', 20 * Math.pow(6000 / 20, v)); this.set('lpf', 20000); }
  }

  setFader(v) { this.faderValue = v; this.set('fader', v * v); }

  setCue(on) { this.cueOn = on; this.set('cue', on ? 1 : 0); }

  level() { return this.lvl; }
}

// Finestra ricaricata mentre il motore suona: finché i deck non sono ripresi passano solo le richieste che non cambiano
// il suono. Sampler e sequencer all'avvio mandano i loro suoni (sload, seqload, seqpat) senza aspettare risposta: il
// motore li ha già, si possono trattenere.
const HOLD_PASS = /^(devices|capdevices)\b/;

export class AudioEngine extends Emitter {
  // boot: come sta partendo la finestra (window.api.session.boot). mode 'ui' = il motore sta già suonando la serata
  constructor(boot = {}) {
    super();
    this.hold = boot.mode === 'ui';            // comandi trattenuti fino a release()
    this.adoptLines = [...(boot.engineLines || [])];   // risposte delle schede già aperte: non si riaprono
    // solo per decodificare (analisi, sampler): l'audio non passa più da Chromium
    this.ctx = new OfflineAudioContext(2, 1, PCM_RATE);
    this.params = new Map();      // ultimo valore di ogni parametro: si rimandano tutti se si riapre la scheda
    this.loadedPcm = {};          // ultimo PCM mandato a ogni deck: è quello che il motore suona
    this.waiters = [];
    this.info = { ok: false, mode: '', sr: PCM_RATE, frames: 0, periodMs: 0, latencyMs: 0, note: '' };
    this.deck = {
      A: { pos: 0, playing: 0, scr: 0, at: 0 }, B: { pos: 0, playing: 0, scr: 0, at: 0 },
      C: { pos: 0, playing: 0, scr: 0, at: 0 }, D: { pos: 0, playing: 0, scr: 0, at: 0 },
    };
    this.mL = 0; this.mR = 0; this.xruns = 0; this.padMask = 0; this.seqStep = -1;
    this.preview = { pos: 0, playing: 0, peak: 0, at: 0 };   // preascolto in cuffia (lettore P del motore)
    this.exclusive = true;
    this.masterDeviceId = '-';
    this.cueDeviceId = '-';
    this.boothDeviceId = '-';
    this.inputId = { mic: '-', aux: '-' };
    this.openId = '';             // scheda su cui suona davvero il master (con "predefinita" la dice il motore)
    this.lost = new Set();        // schede staccate da riaprire: master, cueout, boothout, micin, auxin
    this.deaths = 0;
    this.dead = false;            // motore chiuso: fino a restored() lo stato che arriva non vale
    this.hpEnabled = false;
    this.split = false;
    window.api.engine.onLine((line) => this.onLine(line));

    this.channels = { A: new ChannelStrip(this, 'A'), B: new ChannelStrip(this, 'B'), C: new ChannelStrip(this, 'C'), D: new ChannelStrip(this, 'D') };
    this.bfx = new BeatFx(this);
    this.colorType = COLOR_FILTER;
    this.xfader = 0.5;
    this.xfCurve = 'mix';
    this.xfGain = { A: 1, B: 1, C: 1, D: 1 };
    this.setCrossfader(0.5);
    this.setMasterVolume(0.85);
    this.setHpMix(0.25);
    this.setHpVolume(0.8);
    this.setColorFx(COLOR_FILTER);
    this.setColorParam(0.5);
    this.setBooth(0.5);
    this.setMic({ vol: 0, hi: 0, low: 0 });
    this.setAux(0);
  }

  // ---------- collegamento ----------
  send(line) {
    if (this.hold && !HOLD_PASS.test(line)) return;
    window.api.engine.send(line);
  }

  // finestra ricaricata: i deck sono ripresi, i parametri sono quelli che il motore sta già usando. Non si manda niente.
  release(params) {
    this.params = new Map(params);
    this.hold = false;
    this.adoptLines = [];
  }

  // la risposta di una scheda già aperta prima che la finestra si chiudesse (solo durante la ripresa, una volta)
  takeAdopt(prefix) {
    if (!this.hold) return null;
    const i = this.adoptLines.findIndex((l) => l.startsWith(prefix));
    return i < 0 ? null : this.adoptLines.splice(i, 1)[0];
  }

  param(name, v) {
    this.params.set(name, v);
    this.send(`set ${name} ${+v.toFixed(6)}`);
  }

  // attende il primo evento che inizia con prefix
  wait(prefix, ms = 8000) {
    return new Promise((resolve, reject) => {
      const w = { prefix, resolve, reject };
      this.waiters.push(w);
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); reject(new Error(i18n.t('motore audio: nessuna risposta a "{cmd}"', { cmd: prefix }))); } }, ms);
    });
  }

  onLine(line) {
    if (this.dead && line[0] === 'S') return;   // il motore appena ripartito è vuoto: valgono ancora le posizioni di prima
    if (line.startsWith('S ')) {
      // S t  A pos play scr lvl  B pos play scr lvl  M mL mR xruns  R ra rb  P pads  C under  I in mic  Q step
      const t = line.split(' ');
      const now = performance.now();
      for (const [id, k] of [['A', 2], ['B', 7]]) {
        const d = this.deck[id];
        d.pos = +t[k + 1]; d.playing = +t[k + 2]; d.scr = +t[k + 3]; d.at = now;
        this.channels[id].lvl = +t[k + 4];
      }
      this.mL = +t[13]; this.mR = +t[14]; this.xruns = +t[15];
      this.padMask = +t[20] || 0;
      this.cueUnder = +t[22] || 0;   // vuoti nella coda della cuffia su seconda scheda
      this.inState = +t[24] || 0;    // bit 0: dal microfono arrivano dati, bit 1: dall'AUX
      this.micPeak = +t[25] || 0;
      this.seqStep = t[27] != null ? +t[27] : -1;   // passo del sequencer in corso (-1 = fermo)
      if (t[28] === 'V') this.preview = { pos: +t[29], playing: +t[30], peak: +t[31], at: now };
      this.emit('status');
      return;
    }
    if (line.startsWith('S2 ')) {
      // S2 now  C pos play scr lvl  D pos play scr lvl   (deck C e D, nella stessa tick della S)
      const t = line.split(' ');
      const now = performance.now();
      for (const [id, k] of [['C', 2], ['D', 7]]) {
        const d = this.deck[id];
        d.pos = +t[k + 1]; d.playing = +t[k + 2]; d.scr = +t[k + 3]; d.at = now;
        this.channels[id].lvl = +t[k + 4];
      }
      this.emit('status');
      return;
    }
    const i = this.waiters.findIndex((w) => line.startsWith(w.prefix));
    if (i >= 0) { const w = this.waiters[i]; this.waiters.splice(i, 1); w.resolve(line); }
    if (line.startsWith('E ended ')) this.emit('ended', line.slice(8, 9));
    if (line.startsWith('E pended')) this.emit('preview-ended');
    // il motore ritarda il master perché arrivi insieme alla cuffia sull'altra scheda: la latenza delle casse cresce di tanto
    if (line.startsWith('E align ') && this.info.ok) {
      this.info.alignMs = +line.split(' ')[2];
      this.info.latencyMs = +(this.info.baseLatencyMs + this.info.alignMs).toFixed(2);
      this.emit('open', this.info);
    }
    if (line.startsWith('E master ')) this.openId = line.slice(9);
    if (line.startsWith('E lost ')) {
      const tag = line.slice(7);
      if (tag === 'master') { this.masterDown = true; this.wantId = this.openId; this.lostTries = 3; }
      this.emit('lost', tag);
      this.missing(tag);
    }
    if (line.startsWith('E recfull')) this.emit('recfull');
    if (line.startsWith('E exit') || line.startsWith('E fatal')) {
      this.info.ok = false;
      this.dead = true;
      this.deaths++;
      for (const w of this.waiters.splice(0)) w.reject(new Error(i18n.t('il motore audio si è chiuso')));
      this.emit('dead', line.startsWith('E fatal'));
    }
    // il processo principale lo ha riavviato: si riaprono le schede, poi chi ascolta rimanda brani, campioni e pattern
    if (line.startsWith('E hello') && this.dead) this.emit('restart');
  }

  // ---------- ripristino ----------
  // dopo un riavvio del motore: parametri e schede com'erano
  async reopenAll() {
    this.lost.clear();
    await this.open().catch(() => { this.masterDown = true; this.wantId = this.openId; this.lost.add('master'); });
    for (const tag of Object.keys(SIDE)) if (this.sideId(tag) !== '-') await this.openSide(tag).catch(() => this.lost.add(tag));
  }

  // il motore riavviato ha di nuovo tutto: il suo stato torna a valere
  restored() {
    this.dead = false;
    if (this.lost.size) this.watchLost();
  }

  // una scheda che non c'è: si aspetta che compaia
  missing(tag) { this.lost.add(tag); this.watchLost(); }

  // id della scheda di un'uscita o di un ingresso secondario, '-' = spento
  sideId(tag) {
    if (tag === 'cueout') return this.hpEnabled && !this.split ? this.cueDeviceId : '-';
    return tag === 'boothout' ? this.boothDeviceId : this.inputId[SIDE[tag]];
  }

  async openSide(tag, id = this.sideId(tag)) {
    let r = this.takeAdopt(`E ${tag} `);
    if (!r) {
      const p = this.wait(`E ${tag}`);
      this.send(`${tag} ${id}`);
      r = await p;
    }
    if (r.startsWith(`E ${tag} fail`)) throw new Error(r.slice(tag.length + 8).replace(/"/g, '') || i18n.t('dispositivo non disponibile'));
  }

  // Schede staccate: finché il master è muto si prova ogni mezzo secondo, prima la scheda di prima, poi la predefinita.
  // Quando la scheda staccata ricompare ci si torna da soli.
  watchLost() {
    if (this.lostTimer) return;
    const step = async () => {
      if (!this.dead) await this.reopenLost().catch(() => {});
      this.lostTimer = this.lost.size && !this.dead ? setTimeout(step, this.masterDown ? 500 : 2000) : null;
    };
    this.lostTimer = setTimeout(step, 0);
  }

  async reopenLost() {
    const outs = await this.listOutputs();
    const def = outs.find((o) => o.isDefault);
    if (this.lost.has('master')) {
      // con "predefinita di Windows" si torna quando Windows rimette quella di prima
      const back = this.masterDeviceId === '-' ? !!def && def.id === this.wantId : outs.some((o) => o.id === this.masterDeviceId);
      if (!back) this.lostTries = 3;
      if (back && this.lostTries > 0) {   // riprovare interrompe un attimo chi sta già suonando: al massimo tre volte
        this.lostTries--;
        const ok = await this.openOn(this.masterDeviceId).then(() => true, () => { this.masterDown = true; return false; });
        if (ok) { this.masterDown = false; this.lost.delete('master'); this.emit('back', 'master'); }
      }
      if (this.masterDown && def) {
        // la cuffia o il booth sono proprio su quella scheda: la lasciano al master
        for (const tag of ['cueout', 'boothout']) if (this.sideId(tag) === def.id) { this.lost.add(tag); await this.openSide(tag, '-'); }
        await this.openOn('-');
        this.masterDown = false;
        this.emit('fallback');
      }
    }
    const ins = this.lost.has('micin') || this.lost.has('auxin') ? await this.listInputs() : [];
    for (const tag of [...this.lost]) {
      if (tag === 'master') continue;
      const id = this.sideId(tag);
      if (id === '-') { this.lost.delete(tag); continue; }
      if (!(tag.endsWith('in') ? ins : outs).some((o) => o.id === id) || (this.lost.has('master') && id === this.openId)) continue;
      if (await this.openSide(tag).then(() => true, () => false)) { this.lost.delete(tag); this.emit('back', tag); }
    }
  }

  // ---------- uscite ----------
  async listOutputs() {
    const p = this.wait('E devices');
    this.send('devices');
    const list = JSON.parse((await p).slice(10));
    return list.map((d) => ({ id: d.id, groupId: d.id, label: d.name, isDefault: d.default }));
  }

  // apre (o riapre) la scheda del master; se l'esclusivo non è disponibile il motore ripiega sul condiviso
  // se la scheda scelta non c'è si usa la predefinita, e ci si torna quando compare
  async open() {
    this.lost.delete('master');
    this.masterDown = false;
    try { return await this.openOn(this.masterDeviceId); } catch (e) {
      if (this.masterDeviceId === '-') throw e;
      const info = await this.openOn('-');
      this.lostTries = 3;
      this.missing('master');
      this.emit('fallback');
      return info;
    }
  }

  async openOn(id) {
    let r = this.takeAdopt('E open ok');
    if (!r) {
      const p = this.wait('E open');
      this.send(`open ${this.exclusive ? 1 : 0} 3 ${id || '-'}`);
      r = await p;
    }
    if (!r.startsWith('E open ok')) { this.info.ok = false; throw new Error(r.replace(/^E open fail /, '')); }
    const [, , , mode, sr, frames, period, latency, ...note] = r.split(' ');
    this.info = { ok: true, mode, sr: +sr, frames: +frames, periodMs: +period, latencyMs: +latency, baseLatencyMs: +latency, alignMs: 0, note: note.join(' ').replace(/"/g, '') };
    for (const [name, v] of this.params) this.send(`set ${name} ${+v.toFixed(6)}`);
    this.emit('open', this.info);
    return this.info;
  }

  async setMasterDevice(id) { this.masterDeviceId = id && id !== 'default' ? id : '-'; return this.open(); }
  async setExclusive(on) { this.exclusive = on; if (this.info.ok) await this.open(); }

  async setCueDevice(id) {
    this.cueDeviceId = id && id !== 'default' ? id : '-';
    if (this.hpEnabled) await this.applyCueOut();
  }

  applyCueOut() { this.lost.delete('cueout'); return this.openSide('cueout'); }

  // la cuffia su un'altra scheda: accesa solo se diversa dal master (altrimenti si sentirebbe il brano doppio)
  setHpEnabled(on) {
    this.hpEnabled = on;
    this.applyCueOut().catch(() => this.missing('cueout'));
  }

  get cueAvailable() { return this.split || this.hpEnabled; }

  resume() { /* il motore nativo è sempre attivo */ }

  // ---------- mixer ----------
  setCrossfader(x, curve = this.xfCurve) {
    this.xfader = x = clamp(x, 0, 1);
    this.xfCurve = curve;
    let a, b;
    if (curve === 'thru') { a = 1; b = 1; }   // THRU: il crossfader non agisce
    else if (curve === 'power') { a = Math.cos((x * Math.PI) / 2); b = Math.sin((x * Math.PI) / 2); }
    else if (curve === 'cut') { a = x < 0.95 ? 1 : (1 - x) / 0.05; b = x > 0.05 ? 1 : x / 0.05; }
    else { a = Math.sin((clamp((1 - x) * 2, 0, 1) * Math.PI) / 2); b = Math.sin((clamp(x * 2, 0, 1) * Math.PI) / 2); }
    this.xfGain = { A: a, B: b, C: a, D: b };   // lato sinistro: A e C; lato destro: B e D
    this.param('A.xf', a);
    this.param('C.xf', a);
    this.param('B.xf', b);
    this.param('D.xf', b);
  }

  setMasterVolume(v) { this.param('master', v * v * 1.2); }
  setHpMix(v) { this.hpMixValue = v; this.param('hpcue', Math.cos((v * Math.PI) / 2)); this.param('hpmst', Math.sin((v * Math.PI) / 2)); }
  setHpVolume(v) { this.param('hpvol', v * v * 1.5); }
  setSamplerVolume(v) { this.param('sampler', v * v); }

  // COLOR FX: tipo comune ai due canali (null = nessuno), PARAMETER comune
  setColorFx(type) {
    this.colorType = type;
    for (const s of Object.values(this.channels)) { this.param(`${s.id}.ctype`, type == null ? 99 : type); s.setColor(s.colorValue); }
  }
  setColorParam(v) { this.colorParam = v; for (const id of ['A', 'B', 'C', 'D']) this.param(`${id}.cparam`, v); }

  setBooth(v) { this.boothValue = v; this.param('booth', v * v * 1.2); }
  setMasterCue(on) { this.masterCue = on; this.param('mcue', on ? 1 : 0); }

  // microfono: livello 0…1, EQ HI/LOW −1…+1 (±12 dB)
  setMic({ vol, hi, low }) {
    if (vol != null) this.param('mic.vol', vol * vol * 2);
    if (hi != null) this.param('mic.hi', hi * 12);
    if (low != null) this.param('mic.low', low * 12);
  }
  setTalkOver(on) { this.talkOver = on; this.param('mic.talk', on ? 1 : 0); }
  setAux(vol) { this.param('aux.vol', vol * vol * 2); }

  async listInputs() {
    const p = this.wait('E capdevices');
    this.send('capdevices');
    const list = JSON.parse((await p).slice(13));
    return list.map((d) => ({ id: d.id, label: d.name, isDefault: d.default }));
  }

  // ingressi MIC e AUX: id del dispositivo di cattura, vuoto = spento
  setInputDevice(which, id) {
    const tag = which === 'aux' ? 'auxin' : 'micin';
    this.inputId[which] = id || '-';
    this.lost.delete(tag);
    return this.openSide(tag);
  }

  setMicDevice(id) { return this.setInputDevice('mic', id); }

  setBoothDevice(id) {
    this.boothDeviceId = id || '-';
    this.lost.delete('boothout');
    return this.openSide('boothout');
  }

  setSplit(on) {
    this.split = on;
    this.param('split', on ? 1 : 0);
    if (this.hpEnabled) this.applyCueOut().catch(() => {});
  }

  masterLevels() { return [this.mL, this.mR]; }

  testTone(target) { this.send(`tone ${target === 'cue' ? 'cue' : 'master'}`); }

  // ---------- deck ----------
  async loadTrack(id, pcm, sr) {
    const p = this.wait(`E loaded ${id}`, 20000);
    this.loadedPcm[id] = pcm;
    this.loadedSr = sr;
    this.send(`load ${id} ${sr} ${pcm}`);
    const r = await p;
    return +r.split(' ')[4];   // durata in secondi
  }

  // ---------- preascolto: suona solo in cuffia, mai nel master ----------
  // ogni richiesta ha il suo numero: la risposta di un caricamento vecchio non scambia la sua con quella nuova
  async previewLoad(pcm, sr) {
    const id = `P${this.pvSeq = (this.pvSeq || 0) + 1}`;
    const ok = this.wait(`E loaded ${id} `, 20000), fail = this.wait(`E loadfail ${id}`, 20000);
    ok.catch(() => {}); fail.catch(() => {});
    this.send(`pload ${id} ${sr} ${pcm}`);
    const failed = fail.then(() => { throw new Error(i18n.t('file del brano non leggibile')); });
    failed.catch(() => {});
    const r = await Promise.race([ok, failed]);
    return +r.split(' ')[4];   // durata in secondi
  }
  previewPlay() { this.send('pplay'); }
  previewPause() { this.send('ppause'); }
  previewSeek(sec) { this.send(`pseek ${Math.max(0, +sec || 0).toFixed(3)}`); }
  previewStop() { this.send('punload'); this.preview = { ...this.preview, playing: 0 }; }

  // posizione stimata adesso: l'ultima del motore più il tempo trascorso, meno la latenza d'uscita
  // (così forme d'onda, video e sync seguono ciò che si sente)
  deckTime(id, rate) {
    const d = this.deck[id];
    let t = d.pos;
    // lo stato arriva ogni 10 ms: se smette (scheda staccata, motore chiuso) la posizione si ferma invece di correre da sola
    if (d.playing && !d.scr) t += Math.min(0.25, (performance.now() - d.at) / 1000) * rate;
    return Math.max(0, t - (d.playing && !d.scr ? (this.info.latencyMs / 1000) * rate : 0));
  }

  // ---------- registrazione ----------
  async startRec(path) {
    const p = this.wait('E rec');
    this.send(`rec_start ${path}`);
    const r = await p;
    if (!r.startsWith('E rec started')) throw new Error(i18n.t('registrazione non avviata'));
  }

  async stopRec() {
    const p = this.wait('E rec stopped', 15000);
    this.send('rec_stop');
    const r = await p;
    return { frames: +r.split(' ')[3], path: r.slice(r.indexOf('"') + 1, r.lastIndexOf('"')) };
  }
}
