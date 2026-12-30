// SYNC: il deck "slave" prende il tempo del MASTER (anche a metà/doppio) e resta agganciato in fase
// con piccole correzioni di velocità; se lo scarto è grande salta direttamente al punto giusto.
import { Emitter, clamp } from './util.js';
import { PITCH_RANGES } from './deck.js';

export class SyncManager extends Emitter {
  constructor(decks) {
    super();
    this.decks = decks;
    this.masterId = null;
    this.partner = { A: 'B', B: 'A', C: 'D', D: 'C' };   // con 3 deck C si confronta con A (app.setDeckCount)
    this.err = { A: 0, B: 0 };
    // un seek del <video> non è istantaneo: misuriamo il residuo dopo ogni salto e anticipiamo il successivo
    this.lead = { A: 0.03, B: 0.03 };
    this.lastSeek = { A: 0, B: 0 };
    this.measureLead = { A: false, B: false };
    for (const d of Object.values(decks)) {
      d.on('beforeplay', () => this.onBeforePlay(d));
      d.on('load', () => { if (this.masterId === d.id && !d.track) this.masterId = null; this.emit('change'); });
    }
  }

  get master() { return this.masterId ? this.decks[this.masterId] : null; }
  // il deck di riferimento quando non c'è un master: il compagno della coppia (A–B, C–D)
  other(d) { return this.decks[this.partner[d.id]]; }

  setMaster(id) {
    this.masterId = id;
    const m = this.decks[id];
    if (m && m.sync) this.disengage(m);
    this.emit('change');
  }

  toggleSync(d) { if (d.sync) this.disengage(d); else this.engage(d); }

  engage(d) {
    if (!d.track || !d.bpm) { d.emit('flash', 'sync'); return false; }
    let m = this.master;
    if (!m || m === d || !m.bpm) {
      const o = this.other(d);
      if (!o.track || !o.bpm) { d.emit('flash', 'sync'); return false; }
      this.masterId = o.id;
      m = o;
    }
    d.sync = true;
    if (!this.matchTempo(d, m)) return false;
    if (d.playing && m.playing) this.alignPhase(d, m);
    d.emit('sync');
    this.emit('change');
    return true;
  }

  disengage(d) {
    d.sync = false;
    d.setSyncCorr(0);
    d.emit('sync');
    this.emit('change');
  }

  // con la griglia flessibile il tempo di entrambi cambia lungo il brano: si usa quello del punto attuale
  targetPitch(d, m) {
    const t = m.effBpm, own = d.localBpm();
    let best = t;
    for (const c of [t / 2, t * 2]) if (Math.abs(Math.log(c / own)) < Math.abs(Math.log(best / own))) best = c;
    return (best / own - 1) * 100;
  }

  matchTempo(d, m) {
    const p = this.targetPitch(d, m);
    if (Math.abs(p) > d.pitchRange) {
      const r = PITCH_RANGES.find((x) => x >= Math.abs(p));
      if (!r) { this.disengage(d); d.emit('flash', 'sync'); return false; }
      d.setPitchRange(r);
    }
    d.setPitch(p);
    return true;
  }

  // scarto di fase in secondi del brano: positivo = lo slave è indietro
  phaseError(d, m) {
    const pm = m.beatPhase(), pd = d.beatPhase();
    if (pm == null || pd == null) return 0;
    const mult = Math.round(Math.log2(d.effBpm / m.effBpm)); // -1, 0, +1 per metà/uguale/doppio
    const target = mult > 0 ? (pm * 2) % 1 : pm;
    let diff = target - pd;
    diff -= Math.round(diff);
    return diff * d.beatLen;
  }

  alignPhase(d, m) {
    const playing = d.playing && m.playing;
    d.seek(d.time + this.phaseError(d, m) + (playing ? this.lead[d.id] : 0));
    this.lastSeek[d.id] = performance.now();
    this.measureLead[d.id] = playing;
    this.err[d.id] = 0;
  }

  onBeforePlay(d) {
    const m = this.master;
    if (!m || (!m.playing && m !== d)) {
      if (d.bpm) { this.masterId = d.id; this.emit('change'); }
      return;
    }
    if (d.sync && m !== d && m.playing && d.bpm && m.bpm) {
      this.matchTempo(d, m);
      this.alignPhase(d, m);
    }
  }

  update() {
    const m = this.master;
    for (const d of Object.values(this.decks)) {
      if (!d.sync || !m || d === m || !m.bpm || !d.bpm) { d.setSyncCorr(0); continue; }
      if (Math.abs(this.targetPitch(d, m) - d.pitch) > 0.0005) this.matchTempo(d, m);
      if (!d.playing || !m.playing || d.cuePreview) { d.setSyncCorr(0); continue; }
      if (d.video.seeking || m.video.seeking) continue;
      const e = this.phaseError(d, m);
      const sinceSeek = performance.now() - this.lastSeek[d.id];
      if (this.measureLead[d.id] && sinceSeek > 250) {
        this.measureLead[d.id] = false;
        this.lead[d.id] = clamp(this.lead[d.id] + e * 0.8, 0, 0.4);
      }
      this.err[d.id] = this.err[d.id] * 0.7 + e * 0.3;     // media mobile: currentTime ha un po' di jitter
      const fe = this.err[d.id];
      if (Math.abs(e) > 0.08 && sinceSeek > 400) { d.setSyncCorr(0); this.alignPhase(d, m); }
      else if (Math.abs(fe) > 0.004) d.setSyncCorr(clamp(fe * 2, -0.05, 0.05));
      else d.setSyncCorr(0);
    }
  }
}
