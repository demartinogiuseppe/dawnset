// Interfaccia di un deck con i comandi di un XDJ-RX3: loop e memory cue in alto, SLIP / QUANTIZE / REV /
// TRACK SEARCH / SEARCH / SHIFT accanto al disco, JOG ADJUST / VINYL SPEED ADJ / tempo a destra,
// CUE e PLAY in basso con gli 8 pad (HOT CUE, BEAT LOOP, SLIP LOOP, BEAT JUMP; con SHIFT GATE CUE e RELEASE FX).
import { $, $$, fmtTime, setClass, setText, toast } from './util.js';
import { knob, fader } from './controls.js';
import { Platter } from './platter.js';
import { Overview } from './waveform.js';
import { HOTCUE_COLORS, cueColor, cueLabel } from './hotcues.js';
import { openHotcue } from './hotcue-ui.js';
import { HEADPHONE_ICON } from './mixer-ui.js';
import { camelot, keyName, keyCompat } from './analysis-core.js';
import { fmtRange, BEAT_LOOP_PADS, SLIP_LOOP_PADS, BEAT_JUMP_PADS, RELEASE_FX, STEM_NAMES } from './deck.js';
import { fmtBeats, STEM_FX, stemFxBeats } from './fx.js';
import * as i18n from './i18n.js';   // «t» qui è spesso il brano o il tempo: le frasi passano per i18n.t

const STEM_COLORS = ['#facc15', '#a78bfa', '#3d8bff', '#f87171'];   // VOCAL, INST, BASS, DRUMS

const SCR_GATE = {
  both: { text: 'SCR ⇄', title: i18n.t('Scratch: si sente in entrambi i versi (click per cambiare)') },
  rev: { text: 'SCR ◀', title: i18n.t('Scratch: si sente solo all\'indietro, in avanti è muto (click per cambiare)') },
  fwd: { text: 'SCR ▶', title: i18n.t('Scratch: si sente solo in avanti, all\'indietro è muto (click per cambiare)') },
};
// modalità dei pad: [id, etichetta, seconda modalità: un altro click sullo stesso tasto, o SHIFT]
const PAD_MODES = [['hotcue', 'HOT CUE', 'gate'], ['beatloop', 'BEAT LOOP', null], ['sliploop', 'SLIP LOOP', 'release'], ['beatjump', 'BEAT JUMP', 'stemfx']];
const MODE_NAMES = { hotcue: 'HOT CUE', gate: 'GATE CUE', beatloop: 'BEAT LOOP', sliploop: 'SLIP LOOP', release: 'RELEASE FX', beatjump: 'BEAT JUMP', stemfx: 'STEMS FX' };
const RFX_NAMES = { echo: 'ECHO', brake: 'BRAKE', backspin: 'BSPIN' };
const HOLD_4BEAT_MS = 700;

function padLabel(mode, i) {
  switch (mode) {
    case 'beatloop': return fmtBeats(BEAT_LOOP_PADS[i]);
    case 'sliploop': return fmtBeats(SLIP_LOOP_PADS[i]);
    case 'beatjump': { const n = BEAT_JUMP_PADS[i]; return n < 0 ? `◀ ${-n}` : `${n} ▶`; }
    case 'release': { const [k, b] = RELEASE_FX[i]; return `${RFX_NAMES[k]} ${fmtBeats(b)}`; }
    default: return '';
  }
}

export function buildDeckUI(deck, root, app) {
  const color = getComputedStyle(document.documentElement).getPropertyValue(`--deck-${deck.id.toLowerCase()}`).trim();
  const hpKey = { A: 'G', B: 'H' }[deck.id];   // solo A e B hanno il tasto da tastiera
  const hpTitle = hpKey ? i18n.t('Cuffie: ascolta questo deck in preascolto (tasto {k})', { k: hpKey }) : i18n.t('Cuffie: ascolta questo deck in preascolto');
  root.innerHTML = `
    <div class="deck-head">
      <div class="deck-letter">${deck.id}</div>
      <div class="deck-title"><div class="t-title">${i18n.t('Nessun brano')}</div><div class="t-artist">${i18n.t('Trascina qui un brano o usa la libreria')}</div></div>
      <div class="deck-times"><div class="t-elapsed">0:00.0</div><div class="t-remain">-0:00.0</div></div>
      <div class="deck-bpm">
        <div class="bpm-val">---.--</div>
        <div class="bpm-sub"><span class="key-val" title="${i18n.t('Tonalità (ruota Camelot). Verde: compatibile con l\'altro deck, rosso: stona')}"></span><span class="pitch-val">+0.00%</span><span class="bpm-orig"></span></div>
      </div>
    </div>
    <div class="bpm-tools">
      <span class="beat-dots" title="${i18n.t('Beat della battuta')}"><i></i><i></i><i></i><i></i></span>
      <span class="beat-pos" title="${i18n.t('Posizione: battuta.beat')}"></span>
      <span class="beat-cd" title="${i18n.t('BEAT COUNTDOWN: battute.beat al prossimo memory cue (senza memory cue più avanti: alla fine del brano)')}"></span>
      <span class="mode-tag"></span><span class="spacer"></span>
      <button data-a="half" title="${i18n.t('Dimezza BPM')}">÷2</button><button data-a="double" title="${i18n.t('Raddoppia BPM')}">×2</button>
      <button data-a="tap" title="${i18n.t('Batti il tempo (almeno 4 colpi)')}">TAP</button>
      <button data-a="pin" class="pin" title="${i18n.t('PIN (griglia flessibile): il beat della griglia più vicino va dove si trova ora il brano — mettiti sul colpo e premi. SHIFT: UNPIN, toglie il punto più vicino')}">PIN</button>
      <button data-a="flex" class="flex" title="${i18n.t('FLEX: griglia flessibile trovata dall\'analisi (per i brani con il tempo che cambia) ⇄ griglia fissa')}">FLEX</button>
      <button data-a="grid-" title="${i18n.t('Sposta griglia indietro (10 ms)')}">GRID ◂</button><button data-a="grid+" title="${i18n.t('Sposta griglia avanti (10 ms)')}">▸</button>
      <button data-a="auto-in" class="auto-in" title="${i18n.t('AUTO IN: il punto dove questo brano entra nel passaggio dell\'automix — premi sul punto giusto. SHIFT: lo toglie (torna quello scelto dall\'automix)')}">AUTO IN</button>
      <button data-a="eject" title="${i18n.t('Espelli brano')}">⏏</button>
    </div>
    <canvas class="overview"></canvas>
    <div class="deck-row stems-row">
      <button class="btn mini stems-go" data-a="stems" title="${i18n.t('STEMS: separa il brano in voce, strumenti, basso e batteria (Demucs, sulla scheda video)')}">STEMS</button>
      ${STEM_NAMES.map((n, i) => `<button class="btn mini stem" data-stem="${i}" style="--dc:${STEM_COLORS[i]}" title="${i18n.t('{n}: accesa / spenta · SHIFT o click destro: solo {n} (di nuovo: tutte)', { n })}">${n}</button>`).join('')}
    </div>
    <div class="deck-row stems-row">
      <span class="stemfx-lbl">${i18n.t('EFFETTI')}</span>
      ${STEM_NAMES.map((n, i) => `<div class="stemfx" style="--dc:${STEM_COLORS[i]}"><div class="k-sfx"></div><select data-sfx-type="${i}" title="${i18n.t('Effetto della sola parte {n}', { n })}">${STEM_FX.map((x, k) => `${x === 'DELAY' ? '<hr>' : ''}<option value="${k}">${x}</option>`).join('')}</select><button class="btn mini" data-sfx-on="${i}" title="${i18n.t('Accende / spegne l\'effetto sulla sola parte {n}', { n })}">OFF</button></div>`).join('')}
    </div>
    <div class="deck-row loopbar">
      <button class="btn small lp-in" data-hold="loop-in" title="${i18n.t('LOOP IN (tieni premuto: loop di 4 beat) · SHIFT: IN ADJUST')}">IN<small>4BEAT</small></button>
      <button class="btn small lp-out" data-a="loop-out" title="LOOP OUT · SHIFT: OUT ADJUST">OUT</button>
      <button class="btn small reloop" data-a="reloop" title="RELOOP / EXIT">RELOOP<small>EXIT</small></button>
      <button class="btn small" data-a="loop-half" title="${i18n.t('Dimezza loop')}">½X</button>
      <button class="btn small loop-auto" data-a="autoloop" title="Auto loop"><span class="loop-size">4</span></button>
      <button class="btn small" data-a="loop-double" title="${i18n.t('Raddoppia loop')}">2X</button>
      <span class="spacer"></span>
      <button class="btn small" data-a="call-" title="${i18n.t('CUE/LOOP CALL: memory cue precedente (durante un loop: ½X)')}">◀ CALL</button>
      <button class="btn small" data-a="call+" title="${i18n.t('CUE/LOOP CALL: memory cue successivo (durante un loop: 2X)')}">CALL ▶</button>
      <button class="btn small" data-a="mem-del" title="${i18n.t('DELETE: cancella il memory cue richiamato')}">DELETE</button>
      <button class="btn small mem" data-a="memory" title="${i18n.t('MEMORY: salva il cue point (o il loop attivo) come memory cue')}">MEMORY</button>
    </div>
    <div class="deck-main">
      <div class="side-col">
        <div class="mini-knobs"><div class="k-jog"></div><div class="k-vinyl"></div></div>
        <button class="btn mini slip" data-a="slip" title="${i18n.t('SLIP: scratch, loop, reverse e pad non fanno perdere il punto del brano')}">SLIP</button>
        <button class="btn mini quant" data-a="quantize" title="${i18n.t('QUANTIZE: cue, loop e hot cue si agganciano alla griglia')}">QUANTIZE</button>
        <button class="btn mini rev" data-a="rev" title="${i18n.t('DIRECTION REV: riproduzione al contrario')}">REV</button>
        <div class="pair"><button class="btn mini" data-a="track-" title="${i18n.t('TRACK SEARCH: brano precedente della libreria')}">|◀◀</button><button class="btn mini" data-a="track+" title="${i18n.t('TRACK SEARCH: brano successivo della libreria')}">▶▶|</button></div>
        <div class="pair"><button class="btn mini" data-search="-1" title="${i18n.t('SEARCH: indietro veloce (tieni premuto)')}">◀◀</button><button class="btn mini" data-search="1" title="${i18n.t('SEARCH: avanti veloce (tieni premuto)')}">▶▶</button></div>
        <div class="pair"><button class="btn mini" data-scr="-1 fast" title="${i18n.t('SCRATCH veloce indietro (tieni premuto: il disco va indietro e il crossfader si sposta su questo deck)')}">◀◀ SCR</button><button class="btn mini" data-scr="1 fast" title="${i18n.t('SCRATCH veloce avanti (tieni premuto: il disco va avanti e il crossfader si sposta su questo deck)')}">SCR ▶▶</button></div>
        <div class="pair"><button class="btn mini" data-scr="-1 slow" title="${i18n.t('SCRATCH lento indietro (tieni premuto)')}">◀ scr</button><button class="btn mini" data-scr="1 slow" title="${i18n.t('SCRATCH lento avanti (tieni premuto)')}">scr ▶</button></div>
        <button class="btn mini scr-gate" data-a="scrgate">SCR ⇄</button>
        <button class="btn mini shift" data-a="shift" title="${i18n.t('SHIFT: seconda funzione del prossimo tasto (anche tenendo premuto Maiusc)')}">SHIFT</button>
      </div>
      <div class="platter-wrap"><canvas class="platter"></canvas></div>
      <div class="pitch-col">
        <button class="btn mini vinyl" data-a="vinyl" title="${i18n.t('JOG MODE VINYL: tocca il centro del disco per fare scratch, il bordo per il nudge')}">VINYL</button>
        <button class="btn mini" data-a="range" title="${i18n.t('TEMPO: range del pitch (±6 / ±10 / ±16 / WIDE)')}">±10%</button>
        <button class="btn mini keylock" data-a="keylock" title="${i18n.t('KEY LOCK: il tono non cambia con il tempo')}">KEY LOCK</button>
        <div class="pitch-slot"></div>
        <div class="bend-row"><button class="btn mini" data-a="bend-" title="${i18n.t('Rallenta (tieni premuto)')}">−</button><button class="btn mini" data-a="bend+" title="${i18n.t('Accelera (tieni premuto)')}">+</button></div>
      </div>
    </div>
    <div class="deck-bottom">
      <div class="cue-play">
        <button class="btn cue" data-a="cue" title="CUE">CUE</button>
        <button class="btn play" data-a="play" title="PLAY/PAUSE"><span class="ico-play"></span></button>
      </div>
      <div class="pad-area">
        <div class="deck-row transport">
          <button class="btn sync" data-a="sync" title="${i18n.t('BEAT SYNC · SHIFT: INSTANT DOUBLES (copia l\'altro deck)')}">SYNC</button>
          <button class="btn master" data-a="master">MASTER</button>
          <button class="btn hp" data-a="hp" title="${hpTitle}">${HEADPHONE_ICON}CUE</button>
        </div>
        <div class="pad-modes">${PAD_MODES.map(([id, label, sh]) => `<button class="btn pm" data-mode="${id}" title="${sh ? i18n.t('{a} ⇄ {b}: premi di nuovo per cambiare', { a: label, b: MODE_NAMES[sh] }) : label}"><span>${label}</span>${sh ? `<small>${MODE_NAMES[sh]}</small>` : ''}</button>`).join('')}</div>
        <div class="dpads">${Array.from({ length: 8 }, (_, i) => `<button class="dpad" data-pad="${i}"></button>`).join('')}</div>
      </div>
    </div>`;

  const q = (s) => $(s, root);
  const el = {
    title: q('.t-title'), artist: q('.t-artist'), elapsed: q('.t-elapsed'), remain: q('.t-remain'),
    bpm: q('.bpm-val'), key: q('.key-val'), pitch: q('.pitch-val'), bpmOrig: q('.bpm-orig'), range: q('[data-a="range"]'),
    play: q('[data-a="play"]'), cue: q('[data-a="cue"]'), sync: q('[data-a="sync"]'), master: q('[data-a="master"]'),
    keylock: q('[data-a="keylock"]'), hp: q('[data-a="hp"]'), vinyl: q('[data-a="vinyl"]'), scrGate: q('[data-a="scrgate"]'),
    autoloop: q('.loop-auto'), loopSize: q('.loop-size'), reloop: q('[data-a="reloop"]'), lpIn: q('.lp-in'), lpOut: q('.lp-out'),
    slip: q('.slip'), quant: q('.quant'), rev: q('.rev'), shift: q('.shift'), mem: q('.mem'), modeTag: q('.mode-tag'),
    modes: $$('.pm', root), pads: $$('.dpad', root), beatCd: q('.beat-cd'), beatPos: q('.beat-pos'), beatDots: $$('.beat-dots i', root),
    stemsGo: q('.stems-go'), stems: $$('.stem', root), stemFx: $$('.stemfx', root), stemFxOn: $$('[data-sfx-on]', root), flex: q('.flex'), autoIn: q('.auto-in'),
  };

  // effetto di ogni parte STEMS: manopola e menu (ON/OFF è fra i click qui sotto)
  // SHIFT + manopola: durata in beat, mostrata per un momento al posto della scritta EFFETTI
  const fxLbl = $('.stemfx-lbl', root);
  let fxLblTimer = 0;
  const fxBeats = (i) => { const f = deck.stemFx[i], b = f.beats[f.type]; return b == null ? i18n.t('non a tempo') : `${fmtBeats(b)} beat`; };
  const showBeats = (i) => {
    fxLbl.textContent = `${STEM_NAMES[i]}\n${fxBeats(i)}`;
    fxLbl.classList.add('val');
    clearTimeout(fxLblTimer);
    fxLblTimer = setTimeout(() => { fxLbl.textContent = i18n.t('EFFETTI'); fxLbl.classList.remove('val'); }, 1800);
  };
  const fxKnobs = [];
  $$('.stemfx', root).forEach((cell, i) => {
    const k = knob($('.k-sfx', cell), {
      value: deck.stemFx[i].amt, size: 20, color: STEM_COLORS[i], onChange: (v) => deck.setStemFx(i, { amt: v }),
      format: (v) => i18n.t('{fx} su {part} {pct}% · durata: {beats} (SHIFT + manopola la cambia)', { fx: STEM_FX[deck.stemFx[i].type], part: STEM_NAMES[i], pct: Math.round(v * 100), beats: fxBeats(i) }),
      shift: { on: (e) => takeShift(e), step: (n) => deck.stepStemFxBeats(i, n) },
    });
    // dal controller: manopola con SHIFT tenuto premuto = durata (frac 0…1 lungo le durate possibili)
    k.setShifted = (frac) => { const list = stemFxBeats(deck.stemFx[i].type); deck.setStemFxBeats(i, list[Math.round(frac * (list.length - 1))]); };
    fxKnobs.push(k);
    const sel = $('select', cell);
    sel.value = deck.stemFx[i].type;
    // blur: dopo la scelta i tasti tornano ai comandi del deck
    sel.addEventListener('change', () => { deck.setStemFx(i, { type: +sel.value }); sel.blur(); });
  });
  // effetto o durata cambiati (qui, dalla tastiera o da un controller)
  deck.on('stemfx', (i) => {
    $('select', el.stemFx[i]).value = deck.stemFx[i].type;
    fxKnobs[i].set(fxKnobs[i].value, false);   // riscrive il suggerimento
    showBeats(i);
  });

  const platter = new Platter(q('.platter'), deck, color, { xfOn: (id) => app.scratchXfOn(id), xfOff: () => app.scratchXfOff() });
  const overview = new Overview(q('.overview'), deck);

  // il fader lavora in frazione del range (-1..+1): in alto = più lento, come sui CDJ
  const pitch = fader(q('.pitch-slot'), {
    orient: 'v', min: -1, max: 1, value: 0, def: 0, invert: true, cls: 'pitch',
    onChange: (v) => { if (deck.sync && app.sync.master !== deck) app.sync.disengage(deck); deck.setPitch(v * deck.pitchRange); },
  });
  // CENTER: sullo zero del fader, riporta il tempo a 0 % gradualmente
  const centerBtn = document.createElement('button');
  centerBtn.className = 'btn mini pitch-center';
  centerBtn.textContent = '0';
  centerBtn.title = i18n.t('CENTER: riporta il TEMPO al centro (0 %) gradualmente');
  q('.pitch-slot').appendChild(centerBtn);
  centerBtn.addEventListener('click', () => {
    if (deck.sync && app.sync.master !== deck) app.sync.disengage(deck);
    deck.centerPitch();
  });
  deck.on('pitch', () => { pitch.set(deck.pitch / deck.pitchRange, false); setText(el.range, fmtRange(deck.pitchRange)); });

  const C = (app.controls = app.controls || {});   // per il controller MIDI
  C[`${deck.id}.tempo`] = pitch;
  fxKnobs.forEach((k, i) => { C[`${deck.id}.stem${i + 1}fxAmt`] = k; });
  C[`${deck.id}.jogAdjust`] = knob(q('.k-jog'), { label: 'JOG', min: 0, max: 1, value: 0.5, def: 0.5, size: 22, color, onChange: (v) => { deck.jogAdjust = v; }, format: (v) => (v < 0.4 ? i18n.t('JOG ADJUST: leggero') : v > 0.6 ? i18n.t('JOG ADJUST: pesante') : i18n.t('JOG ADJUST: medio')) });
  C[`${deck.id}.vinylSpeed`] = knob(q('.k-vinyl'), { label: 'SPEED', min: 0, max: 1, value: 0, def: 0, size: 22, color, onChange: (v) => { deck.vinylSpeed = v; }, format: (v) => (v < 0.01 ? i18n.t('VINYL SPEED ADJ: off (istantaneo)') : i18n.t('VINYL SPEED ADJ: brake e avvio in {s} s', { s: (v * 3).toFixed(1) })) });

  // ---- SHIFT: un click lo arma per il prossimo comando; vale anche Maiusc tenuto premuto ----
  let shiftLatch = false;
  const takeShift = (e) => { const s = shiftLatch || !!(e && e.shiftKey); shiftLatch = false; return s; };

  let padMode = 'hotcue';

  const actions = {
    play: () => deck.togglePlay(),
    // BEAT SYNC su tutti e quattro i deck; con SHIFT INSTANT DOUBLES
    sync: (s) => { if (s) app.instantDouble(deck.id); else app.sync.toggleSync(deck); },
    master: () => { if (deck.track) app.sync.setMaster(deck.id); },
    keylock: () => deck.setKeylock(!deck.keylock),
    hp: () => app.toggleCue(deck.id),
    vinyl: () => { deck.vinyl = !deck.vinyl; },
    scrgate: () => deck.cycleScratchGate(),
    range: () => deck.cyclePitchRange(),
    half: () => deck.bpm && deck.setBpm(deck.bpm / 2),
    double: () => deck.bpm && deck.setBpm(deck.bpm * 2),
    tap: () => deck.tap(),
    'grid-': () => deck.shiftGrid(-0.01),
    'grid+': () => deck.shiftGrid(0.01),
    pin: (s) => (s ? deck.unpinGrid() : deck.pinGrid()),
    'auto-in': (s) => deck.setMixIn(!!s),
    flex: () => { if (!deck.setFlex(!deck.flex) && deck.track) toast(i18n.t('Nessuna griglia flessibile: l\'analisi ha trovato il tempo costante (usa PIN per fissare i beat a mano)')); },
    stems: () => {
      if (deck.stems.state === 'ready') { deck.toggleAllStems(); return; }   // separato: VOCAL, INST, BASS e DRUMS insieme
      if (deck.stems.state === 'error') deck.stems.state = 'none';
      if (!app.stemsAvailable) { app.stemsSetup.open(); return; }
      deck.separateStems();
    },
    autoloop: () => deck.autoLoop(),
    'loop-half': () => deck.resizeLoop(0.5),
    'loop-double': () => deck.resizeLoop(2),
    'loop-out': (s) => (s ? deck.setAdjust('out') : deck.loopOut()),
    reloop: () => (deck.adjust ? deck.setAdjust(null) : deck.reloop()),
    'call-': () => deck.memoryCall(-1),
    'call+': () => deck.memoryCall(1),
    'mem-del': () => deck.memoryDelete(),
    memory: () => { if (deck.track && !deck.memoryAdd()) toast(i18n.t('Memory cue già salvato in questo punto')); },
    slip: () => deck.setSlip(!deck.slip),
    quantize: () => { deck.quantize = !deck.quantize; },
    rev: () => deck.setReverse(!deck.reverse),
    'track-': () => app.trackSearch(deck.id, -1),
    'track+': () => app.trackSearch(deck.id, 1),
    shift: () => { shiftLatch = !shiftLatch; },
    eject: () => { if (deck.playing) { toast(i18n.t('Ferma il deck prima di espellere il brano'), 'error'); return; } deck.eject(); },
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (b && actions[b.dataset.a]) {
      const s = b.dataset.a === 'shift' ? false : takeShift(e);
      actions[b.dataset.a](s);
    }
    const m = e.target.closest('[data-mode]');
    if (m) pressMode(m.dataset.mode, takeShift(e));
    const st = e.target.closest('[data-stem]');
    if (st) { if (takeShift(e)) deck.soloStem(+st.dataset.stem); else deck.toggleStem(+st.dataset.stem); }
    const fx = e.target.closest('[data-sfx-on]');
    if (fx) { const i = +fx.dataset.sfxOn; deck.setStemFx(i, { on: !deck.stemFx[i].on }); }
  });
  root.addEventListener('contextmenu', (e) => {
    const st = e.target.closest('[data-stem]');
    if (st) { e.preventDefault(); deck.soloStem(+st.dataset.stem); return; }
    const p = e.target.closest('[data-pad]');
    if (p && (padMode === 'hotcue' || padMode === 'gate')) { e.preventDefault(); openHotcue(deck, +p.dataset.pad); }
  });

  // ---- pad: agiscono alla pressione, alcuni anche al rilascio ----
  // il tasto PLAY prende il colore dell'hot cue tenuto premuto (si ripristina al rilascio)
  const tintPlay = (i) => {
    if (i == null) { el.play.classList.remove('hc'); el.play.style.removeProperty('--hc'); return; }
    el.play.style.setProperty('--hc', HOTCUE_COLORS[cueColor(deck.hotcueTags[i], i)]);
    el.play.classList.add('hc');
  };
  const padDown = (i, e) => {
    switch (padMode) {
      case 'hotcue':
        if (takeShift(e)) { deck.clearHotcue(i); return null; }
        deck.hotcueDown(i);
        tintPlay(i);
        return () => { deck.hotcueUp(); tintPlay(null); };
      case 'gate': deck.gateDown(i); return () => deck.gateUp(i);
      case 'beatloop': deck.autoLoop(BEAT_LOOP_PADS[i]); return null;
      case 'sliploop': deck.slipLoopDown(SLIP_LOOP_PADS[i]); return () => deck.slipLoopUp();
      case 'beatjump': deck.jumpBeats(BEAT_JUMP_PADS[i]); return null;
      // STEMS FX: pad 1–4 = ON/OFF della parte (SHIFT: durata successiva), pad 5–8 = effetto successivo (SHIFT: precedente)
      case 'stemfx': {
        const s = takeShift(e), p = i % 4;
        if (i >= 4) deck.stepStemFxType(p, s ? -1 : 1);
        else if (!s) deck.setStemFx(p, { on: !deck.stemFx[p].on });
        else { const f = deck.stemFx[p], l = stemFxBeats(f.type); deck.setStemFxBeats(p, l[(l.indexOf(f.beats[f.type]) + 1) % l.length]); }
        return null;
      }
      case 'release': { const [kind, beats] = RELEASE_FX[i]; deck.releaseFxDown(kind, beats); return () => deck.releaseFxUp(); }
      default: return null;
    }
  };
  for (const p of el.pads) {
    let up = null;
    p.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      p.setPointerCapture(e.pointerId);
      p.classList.add('down');
      up = padDown(+p.dataset.pad, e);
    });
    const release = () => { p.classList.remove('down'); if (up) { const f = up; up = null; f(); } };
    p.addEventListener('pointerup', release);
    p.addEventListener('pointercancel', release);
  }

  // ---- tasti tenuti premuti ----
  el.cue.addEventListener('pointerdown', (e) => { el.cue.setPointerCapture(e.pointerId); deck.cueDown(); });
  el.cue.addEventListener('pointerup', () => deck.cueUp());
  el.cue.addEventListener('pointercancel', () => deck.cueUp());
  for (const [sel, amt] of [['[data-a="bend-"]', -0.04], ['[data-a="bend+"]', 0.04]]) {
    const b = q(sel);
    b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); deck.setBend(amt); });
    b.addEventListener('pointerup', () => deck.setBend(0));
    b.addEventListener('pointercancel', () => deck.setBend(0));
  }
  for (const b of $$('[data-scr]', root)) {
    const [dir, mode] = b.dataset.scr.split(' ');
    b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); app.scratchHold(deck.id, +dir, mode); });
    b.addEventListener('pointerup', () => app.scratchRelease(deck.id));
    b.addEventListener('pointercancel', () => app.scratchRelease(deck.id));
  }
  for (const b of $$('[data-search]', root)) {
    b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); deck.searchStart(+b.dataset.search); });
    b.addEventListener('pointerup', () => deck.searchStop());
    b.addEventListener('pointercancel', () => deck.searchStop());
  }
  // IN: alla pressione fissa il punto; tenuto premuto crea un loop di 4 beat. Con SHIFT: IN ADJUST
  let inTimer = null;
  el.lpIn.addEventListener('pointerdown', (e) => {
    el.lpIn.setPointerCapture(e.pointerId);
    if (takeShift(e)) { deck.setAdjust('in'); return; }
    deck.loopIn();
    inTimer = setTimeout(() => { inTimer = null; deck.loop4Beat(); }, HOLD_4BEAT_MS);
  });
  const inUp = () => { clearTimeout(inTimer); inTimer = null; };
  el.lpIn.addEventListener('pointerup', inUp);
  el.lpIn.addEventListener('pointercancel', inUp);

  // trascinamento di brani (dalla libreria o da Esplora risorse)
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.classList.add('drop'); });
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('drop'); });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    root.classList.remove('drop');
    const id = e.dataTransfer.getData('application/x-track-id');
    if (id) { app.loadToDeck(app.library.get(id), deck.id); return; }
    const files = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean);
    if (files.length) {
      const tracks = app.library.addPaths(files);
      if (tracks[0]) app.loadToDeck(tracks[0], deck.id);
    }
  });

  deck.on('flash', () => { root.classList.add('flash'); setTimeout(() => root.classList.remove('flash'), 400); });
  function showTitle() {
    const t = deck.track;
    setText(el.title, t ? t.title : i18n.t('Nessun brano'));
    setText(el.artist, t ? (t.artist || ({ youtube: 'YouTube', audius: 'Audius', jamendo: 'Jamendo' }[t.source] || '')) : i18n.t('Trascina qui un brano o usa la libreria'));
    el.title.title = t ? t.title : '';
  }
  deck.on('load', () => {
    showTitle();
    viewSig = '';   // con la vista attiva la testata si riscrive al prossimo disegno
    const t = deck.track;
    platter.setImage(t && t.thumb ? t.thumb : null);
    // copertina scritta nel file
    if (t && !t.thumb && !t.mix && !deck.loading) window.api.cover(t.path).then((url) => { if (deck.track === t) platter.setImage(url); }).catch(() => {});
  });
  app.library.on('tags', () => { if (!viewSig) showTitle(); });   // titolo e artista letti dal file dopo il caricamento

  // rilettura di un mix (app.deckView): la testata mostra il brano dedotto, "Brano n · titolo sconosciuto · BPM ·
  // tonalità · dedotto"; il BPM segue il fader del tempo a schermo
  let viewSig = '';
  function viewBpm(v) { return v.bpm ? v.bpm * (1 + (pitch.value * deck.pitchRange) / 100) : null; }
  function renderView(v) {
    if (!v) { if (viewSig) { viewSig = ''; showTitle(); } return; }
    const bpm = viewBpm(v), key = v.key && v.key.mode ? `${camelot(v.key)} ${keyName(v.key)}` : '';
    const sig = `${v.no}|${bpm ? bpm.toFixed(1) : ''}|${key}`;
    if (sig === viewSig) return;
    viewSig = sig;
    setText(el.title, v.no ? i18n.t('Brano {n}', { n: v.no }) : '—');
    el.title.title = '';
    el.artist.innerHTML = `${i18n.t('titolo sconosciuto')} · ${bpm ? `${bpm.toFixed(1)} BPM` : 'BPM ?'} · ${key || i18n.t('tonalità ?')} · <span class="mx-dedotto">${i18n.t('dedotto')}</span>`;
  }

  let padSig = '';
  function renderPads() {
    // etichette e colori cambiano solo con la modalità o con lo stato dei punti: si ridisegnano solo allora
    const sig = `${padMode}|${deck.hotcues.map((h, i) => (h == null ? 0 : `${cueColor(deck.hotcueTags[i], i)}${cueLabel(deck.hotcueTags[i], i)}`)).join()}|${deck.loop.on ? deck.loop.beats : ''}|${padMode === 'stemfx' ? deck.stemFx.map((f) => `${f.type}${f.on}`) : ''}`;
    if (sig === padSig) return;
    padSig = sig;
    const hc = padMode === 'hotcue' || padMode === 'gate';
    el.pads.forEach((p, i) => {
      p.textContent = padMode === 'stemfx' ? (i < 4 ? STEM_NAMES[i] : STEM_FX[deck.stemFx[i - 4].type]) : hc ? cueLabel(deck.hotcueTags[i], i) : padLabel(padMode, i);
      p.title = (hc && deck.hotcueTags[i]?.name) || '';
      p.className = `dpad m-${padMode}${hc && deck.hotcues[i] != null ? ' set' : ''}${hc && deck.hotcueTags[i]?.name ? ' named' : ''}${padMode === 'beatloop' && deck.loop.on && deck.loop.beats === BEAT_LOOP_PADS[i] ? ' on' : ''}${padMode === 'stemfx' && i < 4 && deck.stemFx[i].on ? ' on' : ''}`;
      p.style.setProperty('--hc', padMode === 'stemfx' ? STEM_COLORS[i % 4] : HOTCUE_COLORS[cueColor(deck.hotcueTags[i], i)]);
    });
    el.modes.forEach((m) => {
      const def = PAD_MODES.find(([id]) => id === m.dataset.mode);
      setClass(m, 'on', padMode === def[0]);
      setClass(m, 'alt', padMode === def[2]);
    });
  }

  function render() {
    const t = deck.time, dur = deck.duration, loaded = !!deck.track;
    const v = app.deckView ? app.deckView[deck.id] : null;
    renderView(v);
    setText(el.elapsed, fmtTime(t));
    setText(el.remain, `-${fmtTime(Math.max(0, dur - t))}`);
    setClass(el.remain, 'warn', loaded && dur - t < 30);
    const vb = v && viewBpm(v);
    setText(el.bpm, v ? (vb ? vb.toFixed(2) : '---.--') : deck.effBpm ? deck.effBpm.toFixed(2) : deck.analyzing ? i18n.t('ANALISI') : '---.--');
    setText(el.pitch, `${deck.pitch >= 0 ? '+' : ''}${deck.pitch.toFixed(2)}%`);
    setText(el.bpmOrig, deck.bpm ? `${deck.flex ? 'FLEX ' : 'orig '}${deck.localBpm(t).toFixed(2)}` : '');
    setClass(el.bpmOrig, 'flex', deck.flex);
    setClass(el.flex, 'on', deck.flex);
    setClass(el.autoIn, 'on', deck.mixIn != null);
    setClass(el.flex, 'avail', !deck.flex && !!deck.detectedAnchors);   // l'analisi ha trovato il tempo variabile
    // STEMS: stato della separazione e parti accese
    const sm = deck.stems, ready = sm.state === 'ready';
    setText(el.stemsGo, sm.state === 'busy' ? `STEMS ${sm.pct}%` : sm.state === 'error' ? 'STEMS ✕' : 'STEMS');
    setClass(el.stemsGo, 'on', ready);
    setClass(el.stemsGo, 'blink', sm.state === 'busy');
    const tip = sm.state === 'error' ? i18n.t('STEMS non riusciti: {err} (click per riprovare)', { err: sm.error }) : ready ? i18n.t('STEMS pronti: accendi e spegni le parti') : sm.state === 'busy' ? i18n.t('Separazione in corso…') : i18n.t('STEMS: separa il brano in voce, strumenti, basso e batteria (Demucs, sulla scheda video)');
    if (el.stemsGo.title !== tip) el.stemsGo.title = tip;
    el.stems.forEach((b, i) => { setClass(b, 'on', ready && sm.on[i]); setClass(b, 'dis', !ready); });
    const hm = app.hidMk1, picked = hm && hm.layer[deck.id] === 'fx' ? hm.part[deck.id] : -1;   // parte scelta dai tasti della Hercules Mk1
    el.stemFx.forEach((c, i) => { setClass(c, 'dis', !ready); setClass(c, 'picked', i === picked); });
    el.stemFxOn.forEach((b, i) => { setClass(b, 'on', deck.stemFx[i].on); setText(b, deck.stemFx[i].on ? 'ON' : 'OFF'); });
    const k = v ? v.key : deck.effKey, other = app.decks[app.partner[deck.id]];
    setText(el.key, k && k.mode ? `${camelot(k)} ${keyName(k)}` : '');
    const ok = !v && k && other.track && other.effKey ? keyCompat(k, other.effKey) : null;
    setClass(el.key, 'compat', ok === true);
    setClass(el.key, 'clash', ok === false);
    const atCue = Math.abs(t - deck.cuePoint) < 0.05;
    const playing = v ? !!v.playing : deck.playing && !deck.cuePreview;
    setClass(el.play, 'on', playing);
    setClass(el.play, 'blink', !playing && (v ? !!v.no : loaded));
    setClass(el.cue, 'on', loaded && (deck.cuePreview || (!deck.playing && atCue)));
    setClass(el.cue, 'blink', loaded && !deck.playing && !atCue);
    setClass(el.sync, 'on', v ? !!v.sync : deck.sync);
    setClass(el.master, 'on', v ? !!v.master : loaded && app.sync.masterId === deck.id);
    setClass(el.keylock, 'on', deck.keylock);
    setClass(el.hp, 'on', app.engine.channels[deck.id].cueOn);
    setClass(el.vinyl, 'on', deck.vinyl);
    const gate = SCR_GATE[deck.scratchGate];
    setText(el.scrGate, gate.text);
    if (el.scrGate.title !== gate.title) el.scrGate.title = gate.title;
    setClass(el.scrGate, 'on', deck.scratchGate !== 'both');
    setText(el.loopSize, fmtBeats(deck.loop.beats));
    setClass(el.autoloop, 'on', v ? v.loop === 'on' : deck.loop.on);
    setClass(el.reloop, 'on', v ? v.loop === 'on' : deck.loop.on);
    setClass(el.lpIn, 'on', v ? v.loop === 'in' : deck.adjust === 'in' || (deck.loop.in != null && !deck.loop.on && deck.loop.out == null));
    setClass(root, 'mx-jog', !!(v && v.jogUntil != null));
    setClass(el.lpOut, 'on', deck.adjust === 'out');
    setClass(el.lpIn, 'blink', deck.adjust === 'in');
    setClass(el.lpOut, 'blink', deck.adjust === 'out');
    setClass(el.slip, 'on', deck.slip || !!deck.shadow);
    setClass(el.slip, 'blink', !!deck.shadow);
    setClass(el.quant, 'on', deck.quantize);
    setClass(el.rev, 'on', deck.reverse);
    setClass(el.shift, 'on', shiftLatch);
    setClass(el.mem, 'on', deck.memory.length > 0);
    const bc = deck.beatCount(t);
    const bars = (n) => `${String(Math.floor(n / 4)).padStart(2, '0')}.${n % 4}`;
    setText(el.beatPos, bc ? `BAR ${bc.bar}.${bc.beat}` : '');
    setText(el.beatCd, !bc ? '' : bc.left != null ? `${bars(bc.left)} ▸ MEM` : `${bars(bc.toEnd)} ▸ END`);
    const cdLeft = bc ? (bc.left != null ? bc.left : bc.toEnd) : null;
    setClass(el.beatCd, 'mem', !!bc && bc.left != null);
    setClass(el.beatCd, 'near', cdLeft != null && cdLeft <= 16);
    el.beatDots.forEach((d, i) => setClass(d, 'on', !!bc && bc.beat === i + 1));
    setText(el.modeTag, `${MODE_NAMES[padMode]}${deck.adjust ? ` · ${i18n.t('{x} ADJUST: gira il disco', { x: deck.adjust.toUpperCase() })}` : ''}${deck.memory.length ? ` · ${deck.memory.length} MEMORY` : ''}`);
    renderPads();
    setClass(root, 'loaded', loaded);
    setClass(root, 'playing', deck.playing);
    platter.render();
    overview.render();
  }

  // per la tastiera e i controller: pad nella modalità attuale (restituisce cosa fare al rilascio) e scelta della modalità
  const setMode = (id, shift) => {
    const def = PAD_MODES.find(([m]) => m === id);
    padMode = shift && def[2] ? def[2] : def[0];
  };
  // tasto PAD MODE, a schermo o da tastiera: premuto di nuovo passa alla seconda modalità, e ancora torna alla prima
  const pressMode = (id, shift) => setMode(id, shift || padMode === id);
  return { render, padDown, setMode, pressMode, get mode() { return padMode; } };
}
