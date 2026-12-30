// Scorciatoie da tastiera personalizzabili (Impostazioni → Scorciatoie). Salvate in localStorage.
import { BEAT_FX, COLOR_FX } from './fx.js';
import { t } from './i18n.js';
const STORE = 'ds.keys';
// 16 pad del sampler (come in sampler.js). Dal 9 in poi i tasti sono occupati dai comandi dei deck: i pad 9–16
// senza tasto (stringa vuota) si assegnano da Impostazioni → Scorciatoie.
const PAD_KEYS = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Pause', '', '', '', '', '', '', ''];

// Tasti predefiniti dei comandi dell'XDJ-RX3: deck A a sinistra e sui tasti F, deck B a destra e sul tastierino
// numerico. Maiusc fa da SHIFT, come sull'RX3: SYNC → INSTANT DOUBLES, IN → IN ADJUST, OUT → OUT ADJUST,
// MEMORY → DELETE, bend − + → SEARCH ◀◀ ▶▶, pad in HOT CUE → cancella, PAD MODE → GATE CUE / RELEASE FX.
const DECK_KEYS = {
  A: {
    play: 'KeyF', cue: 'KeyD', sync: 'KeyS', loopIn: 'KeyR', hp: 'KeyG', bendDown: 'KeyQ', bendUp: 'KeyW', slip: 'KeyE',
    pads: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'F1', 'F2', 'F3', 'F4'], modes: ['F5', 'F6', 'F7', 'F8'],
    loopOut: 'KeyA', reloop: 'Digit5', loopHalf: 'Backquote', loopDouble: 'Tab',
    quantize: 'F9', rev: 'F10', keylock: 'F12', range: 'IntlBackslash',
    memory: 'Digit6', callPrev: 'Insert', callNext: 'Home', trackPrev: 'End', trackNext: 'PageDown',
  },
  B: {
    play: 'KeyJ', cue: 'KeyK', sync: 'KeyL', loopIn: 'KeyU', hp: 'KeyH', bendDown: 'KeyO', bendUp: 'KeyP', slip: 'KeyI',
    pads: ['Digit7', 'Digit8', 'Digit9', 'Digit0', 'Numpad4', 'Numpad5', 'Numpad6', 'NumpadAdd'], modes: ['Numpad7', 'Numpad8', 'Numpad9', 'NumpadSubtract'],
    loopOut: 'Semicolon', reloop: 'Quote', loopHalf: 'BracketLeft', loopDouble: 'BracketRight',
    quantize: 'Numpad1', rev: 'Numpad2', keylock: 'Numpad3', range: 'NumpadEnter',
    memory: 'Backslash', callPrev: 'Numpad0', callNext: 'NumpadDecimal', trackPrev: 'NumpadDivide', trackNext: 'NumpadMultiply',
  },
};
// deck C e D: la tastiera è piena, Alt fa da secondo strato. Alt + tasto del deck A = stesso comando sul deck C,
// Alt + tasto del deck B = deck D. Restano i tasti semplici di play, cue e hp (F11, Esc, ↑ / Canc, Backspace, Invio)
// e il sync del deck D (Scroll Lock). Alcune combinazioni non arrivano a Dawnset: Alt+Tab e Alt+F4 sono di Windows,
// Alt+R, Alt+Z, Alt+F1 F2 F3, Alt+F9 e Alt+F10 degli overlay delle schede video (NVIDIA; Alt+R anche AMD). Per il
// deck C: LOOP IN Alt+D, loop 2X Alt+Invio, pad 5–8 Alt+F G H J, QUANTIZE Alt+F11, DIRECTION REV Alt+K.
const alt = (k) => (k ? `Alt+${k}` : '');
const altLayer = (keys) => Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, Array.isArray(v) ? v.map(alt) : alt(v)]));
DECK_KEYS.C = {
  ...altLayer(DECK_KEYS.A), play: 'F11', cue: 'Escape', hp: 'ArrowUp',
  loopIn: 'Alt+KeyD', loopDouble: 'Alt+Enter', quantize: 'Alt+F11', rev: 'Alt+KeyK',
};
DECK_KEYS.C.pads = [...DECK_KEYS.C.pads.slice(0, 4), 'Alt+KeyF', 'Alt+KeyG', 'Alt+KeyH', 'Alt+KeyJ'];
DECK_KEYS.D = { ...altLayer(DECK_KEYS.B), play: 'Delete', cue: 'Backspace', sync: 'ScrollLock', hp: 'Enter' };
// scratch tenuto (veloce ◀ ▶, lento ◀ ▶): Alt + tasti del sampler per A e B, Alt + tasti degli effetti per C,
// Alt + tasti in alto a destra per D
const SCRATCH_KEYS = {
  A: ['KeyX', 'KeyC', 'KeyV', 'KeyB'], B: ['KeyN', 'KeyM', 'Comma', 'Period'],
  C: ['KeyT', 'KeyY', 'Minus', 'Equal'], D: ['Slash', 'PageUp', 'Pause', 'ScrollLock'],
};

// [id, etichetta, tasto predefinito, tipo] — 'hold' = agisce finché il tasto resta premuto
function actionList() {
  const list = [];
  for (const d of ['A', 'B', 'C', 'D']) {
    const k = DECK_KEYS[d];
    list.push(
      [`${d}.play`, `PLAY/PAUSE deck ${d}`, k.play],
      [`${d}.cue`, t('CUE deck {d} (tieni premuto)', { d }), k.cue, 'hold'],
      [`${d}.sync`, t('BEAT SYNC deck {d} (Maiusc = INSTANT DOUBLES)', { d }), k.sync],
      [`${d}.hp`, t('CUE cuffie on/off deck {d}', { d }), k.hp],
      [`${d}.bendDown`, t('Rallenta deck {d} (tieni premuto; Maiusc = SEARCH ◀◀)', { d }), k.bendDown, 'hold'],
      [`${d}.bendUp`, t('Accelera deck {d} (tieni premuto; Maiusc = SEARCH ▶▶)', { d }), k.bendUp, 'hold'],
      [`${d}.slip`, `SLIP deck ${d}`, k.slip],
      [`${d}.quantize`, `QUANTIZE deck ${d}`, k.quantize],
      [`${d}.rev`, `DIRECTION REV deck ${d}`, k.rev],
      [`${d}.keylock`, `KEY LOCK deck ${d}`, k.keylock],
      [`${d}.range`, `TEMPO range deck ${d}`, k.range],
      [`${d}.loopIn`, t('LOOP IN deck {d} (tieni premuto = 4BEAT; Maiusc = IN ADJUST)', { d }), k.loopIn, 'hold'],
      [`${d}.loopOut`, t('LOOP OUT deck {d} (Maiusc = OUT ADJUST)', { d }), k.loopOut],
      [`${d}.reloop`, `RELOOP/EXIT deck ${d}`, k.reloop],
      [`${d}.loopHalf`, `Loop ½X deck ${d}`, k.loopHalf],
      [`${d}.loopDouble`, `Loop 2X deck ${d}`, k.loopDouble],
      [`${d}.memory`, t('MEMORY deck {d} (Maiusc = DELETE)', { d }), k.memory],
      [`${d}.callPrev`, `CUE/LOOP CALL ◀ deck ${d}`, k.callPrev],
      [`${d}.callNext`, `CUE/LOOP CALL ▶ deck ${d}`, k.callNext],
      [`${d}.trackPrev`, `TRACK SEARCH ◀ deck ${d}`, k.trackPrev],
      [`${d}.trackNext`, `TRACK SEARCH ▶ deck ${d}`, k.trackNext],
      [`${d}.modeHotcue`, t('PAD MODE HOT CUE deck {d} (ripremi o Maiusc = GATE CUE)', { d }), k.modes[0]],
      [`${d}.modeBeatloop`, `PAD MODE BEAT LOOP deck ${d}`, k.modes[1]],
      [`${d}.modeSliploop`, t('PAD MODE SLIP LOOP deck {d} (ripremi o Maiusc = RELEASE FX)', { d }), k.modes[2]],
      [`${d}.modeBeatjump`, t('PAD MODE BEAT JUMP deck {d} (ripremi o Maiusc = STEMS FX)', { d }), k.modes[3]],
      ...k.pads.map((key, i) => [`${d}.pad${i + 1}`, t('Pad {n} deck {d} (in HOT CUE: hot cue {h}, Maiusc = cancella)', { n: i + 1, d, h: 'ABCDEFGH'[i] }), key, 'hold']),
      // comandi in più di Dawnset, senza tasto predefinito
      [`${d}.loop`, `Auto loop deck ${d}`, ''],
      [`${d}.scrGate`, t('Verso udibile dello scratch deck {d} (⇄ ◀ ▶)', { d }), ''],
      [`${d}.stems`, t('STEMS: separa le parti del brano deck {d}', { d }), ''],
      ...['VOCAL', 'INST', 'BASS', 'DRUMS'].map((n, i) => [`${d}.stem${i + 1}`, t('STEMS {n} on/off deck {d} (Maiusc = solo)', { n, d }), '']),
      ...['VOCAL', 'INST', 'BASS', 'DRUMS'].flatMap((n, i) => [
        [`${d}.stem${i + 1}fx`, t('Effetto {n} on/off deck {d}', { n, d }), ''],
        [`${d}.stem${i + 1}fxNext`, t('Effetto {n}: successivo deck {d} (Maiusc = precedente)', { n, d }), ''],
        [`${d}.stem${i + 1}fxBeat`, t('Effetto {n}: durata più lunga deck {d} (Maiusc = più corta)', { n, d }), '']]),
      [`${d}.pin`, t('Griglia: PIN, il beat più vicino va qui deck {d} (Maiusc = UNPIN)', { d }), ''],
      [`${d}.flex`, t('Griglia flessibile on/off deck {d}', { d }), ''],
      [`${d}.scrFastBack`, t('SCRATCH veloce indietro deck {d} (tieni premuto)', { d }), alt(SCRATCH_KEYS[d][0]), 'hold'],
      [`${d}.scrFastFwd`, t('SCRATCH veloce avanti deck {d} (tieni premuto)', { d }), alt(SCRATCH_KEYS[d][1]), 'hold'],
      [`${d}.scrSlowBack`, t('SCRATCH lento indietro deck {d} (tieni premuto)', { d }), alt(SCRATCH_KEYS[d][2]), 'hold'],
      [`${d}.scrSlowFwd`, t('SCRATCH lento avanti deck {d} (tieni premuto)', { d }), alt(SCRATCH_KEYS[d][3]), 'hold'],
    );
  }
  list.push(['xf.left', t('Crossfader verso A'), 'ArrowLeft'], ['xf.right', t('Crossfader verso B'), 'ArrowRight'],
    ['bfx.on', 'BEAT FX ON/OFF', 'KeyT'], ['bfx.beatDown', 'BEAT FX: BEAT ◀', 'Minus'], ['bfx.beatUp', 'BEAT FX: BEAT ▶', 'Equal'],
    ['bfx.tap', 'BEAT FX: TAP', 'Period'], ['bfx.ch', 'BEAT FX: deck (1 → 2 → 3 → 4 → MASTER)', 'Slash'], ['bfx.next', t('BEAT FX: effetto successivo'), 'PageUp'],
    ['cfx.next', t('COLOR FX successivo'), 'KeyY'], ['mic.talk', 'TALK OVER', 'Space'], ['master.cue', 'MASTER CUE', 'ArrowDown'],
    ['xf.autoBA', t('Crossfader automatico B → A'), ''], ['xf.autoAB', t('Crossfader automatico A → B'), ''],
    ['seq.play', 'SEQUENCER play/stop', ''], ['seq.cue', t('SEQUENCER in cuffia on/off'), ''],
    ['seq.next', t('SEQUENCER: pattern successivo'), ''], ['seq.prev', t('SEQUENCER: pattern precedente'), '']);
  PAD_KEYS.forEach((k, i) => list.push([`pad${i + 1}`, t('Pad {n} del sampler', { n: i + 1 }), k]));
  return list.map(([id, label, key, type]) => ({ id, label, key, hold: type === 'hold' }));
}

export const ACTIONS = actionList();

const NAMES = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: t('Spazio'), Comma: ',', Period: '.', Slash: '-', Semicolon: 'ò', Quote: 'à', Backslash: 'ù', BracketLeft: 'è', BracketRight: '+', Minus: "'", Equal: 'ì', Backquote: '\\', IntlBackslash: '<', Enter: t('Invio'), Tab: 'Tab',
  Insert: 'Ins', Home: 'Home', End: t('Fine'), PageUp: t('Pag ↑'), PageDown: t('Pag ↓'),
  NumpadAdd: 'Num +', NumpadSubtract: 'Num −', NumpadMultiply: 'Num ×', NumpadDivide: 'Num ÷', NumpadDecimal: 'Num ,', NumpadEnter: t('Num Invio') };

// tasto premuto come lo salva la mappa: 'KeyR' oppure, con Alt tenuto, 'Alt+KeyR'
export const keyCombo = (e) => (e.altKey ? 'Alt+' : '') + e.code;

export function keyLabel(code) {
  if (!code) return '—';
  if (code.startsWith('Alt+')) return `Alt+${keyLabel(code.slice(4))}`;
  if (NAMES[code]) return NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

export function bindKeyboard(app, mixer) {
  const { decks, sync, sampler } = app;
  const handlers = {};
  for (const id of ['A', 'B', 'C', 'D']) {
    const d = decks[id];
    Object.assign(handlers, {
      [`${id}.play`]: () => d.togglePlay(),
      [`${id}.cue`]: [() => d.cueDown(), () => d.cueUp()],
      [`${id}.sync`]: (e) => (e.shiftKey ? app.instantDouble(id) : sync.toggleSync(d)),
      [`${id}.loop`]: () => d.autoLoop(),
      [`${id}.hp`]: () => app.toggleCue(id),
      // pitch bend; con Maiusc SEARCH (scorrimento veloce)
      [`${id}.bendDown`]: [(e) => (e.shiftKey ? d.searchStart(-1) : d.setBend(-0.04)), () => { d.searchStop(); d.setBend(0); }],
      [`${id}.bendUp`]: [(e) => (e.shiftKey ? d.searchStart(1) : d.setBend(0.04)), () => { d.searchStop(); d.setBend(0); }],
      [`${id}.scrGate`]: () => d.cycleScratchGate(),
    });
    const ui = app.deckUIs[id];
    let inTimer = null;
    Object.assign(handlers, {
      [`${id}.slip`]: () => d.setSlip(!d.slip),
      [`${id}.quantize`]: () => { d.quantize = !d.quantize; },
      [`${id}.rev`]: () => d.setReverse(!d.reverse),
      [`${id}.keylock`]: () => d.setKeylock(!d.keylock),
      [`${id}.range`]: () => d.cyclePitchRange(),
      // IN: fissa il punto; tenuto premuto 0,7 s crea un loop di 4 beat (4BEAT); Maiusc = IN ADJUST
      [`${id}.loopIn`]: [(e) => {
        if (e.shiftKey) { d.setAdjust('in'); return; }
        d.loopIn();
        inTimer = setTimeout(() => d.loop4Beat(), 700);
      }, () => clearTimeout(inTimer)],
      [`${id}.loopOut`]: (e) => (e.shiftKey ? d.setAdjust('out') : d.loopOut()),
      [`${id}.reloop`]: () => (d.adjust ? d.setAdjust(null) : d.reloop()),
      [`${id}.loopHalf`]: () => d.resizeLoop(0.5),
      [`${id}.loopDouble`]: () => d.resizeLoop(2),
      [`${id}.memory`]: (e) => (e.shiftKey ? d.memoryDelete() : d.memoryAdd()),
      [`${id}.callPrev`]: () => d.memoryCall(-1),
      [`${id}.callNext`]: () => d.memoryCall(1),
      [`${id}.trackPrev`]: () => app.trackSearch(id, -1),
      [`${id}.trackNext`]: () => app.trackSearch(id, 1),
      [`${id}.modeHotcue`]: (e) => ui.pressMode('hotcue', e.shiftKey),
      [`${id}.modeBeatloop`]: (e) => ui.pressMode('beatloop', e.shiftKey),
      [`${id}.modeSliploop`]: (e) => ui.pressMode('sliploop', e.shiftKey),
      [`${id}.modeBeatjump`]: (e) => ui.pressMode('beatjump', e.shiftKey),
      [`${id}.stems`]: () => (app.stemsAvailable ? d.separateStems() : app.stemsSetup.open()),
      [`${id}.stem1`]: (e) => (e.shiftKey ? d.soloStem(0) : d.toggleStem(0)),
      [`${id}.stem2`]: (e) => (e.shiftKey ? d.soloStem(1) : d.toggleStem(1)),
      [`${id}.stem3`]: (e) => (e.shiftKey ? d.soloStem(2) : d.toggleStem(2)),
      [`${id}.stem4`]: (e) => (e.shiftKey ? d.soloStem(3) : d.toggleStem(3)),
      [`${id}.pin`]: (e) => (e.shiftKey ? d.unpinGrid() : d.pinGrid()),
      [`${id}.flex`]: () => d.setFlex(!d.flex),
      // scratch tenuto: finché il tasto è premuto il disco gira e il crossfader va su questo deck
      [`${id}.scrFastBack`]: [() => app.scratchHold(id, -1, 'fast'), () => app.scratchRelease(id)],
      [`${id}.scrFastFwd`]: [() => app.scratchHold(id, 1, 'fast'), () => app.scratchRelease(id)],
      [`${id}.scrSlowBack`]: [() => app.scratchHold(id, -1, 'slow'), () => app.scratchRelease(id)],
      [`${id}.scrSlowFwd`]: [() => app.scratchHold(id, 1, 'slow'), () => app.scratchRelease(id)],
    });
    for (let i = 0; i < 4; i++) {
      handlers[`${id}.stem${i + 1}fx`] = () => d.setStemFx(i, { on: !d.stemFx[i].on });
      handlers[`${id}.stem${i + 1}fxNext`] = (e) => d.stepStemFxType(i, e.shiftKey ? -1 : 1);
      handlers[`${id}.stem${i + 1}fxBeat`] = (e) => d.stepStemFxBeats(i, e.shiftKey ? -1 : 1);
    }
    // pad: agiscono alla pressione e, dove serve (SLIP LOOP, GATE CUE, RELEASE FX…), al rilascio
    for (let i = 0; i < 8; i++) {
      let up = null;
      handlers[`${id}.pad${i + 1}`] = [(e) => { up = ui.padDown(i, e); }, () => { if (up) { const f = up; up = null; f(); } }];
    }
  }
  const { engine } = app;
  const bfx = engine.bfx;
  Object.assign(handlers, {
    'bfx.on': () => bfx.set({ on: !bfx.on }),
    'bfx.beatDown': () => bfx.beat(-1),
    'bfx.beatUp': () => bfx.beat(1),
    'bfx.tap': () => bfx.tap(),
    'bfx.ch': () => { bfx.set({ ch: (bfx.ch + 1) % 5 }); bfx.autoTempo(); },
    'bfx.next': () => bfx.set({ type: (bfx.type + 1) % BEAT_FX.length }),
    'cfx.next': () => engine.setColorFx(engine.colorType == null ? 0 : engine.colorType + 1 < COLOR_FX.length ? engine.colorType + 1 : null),
    'mic.talk': () => engine.setTalkOver(!engine.talkOver),
    'master.cue': () => engine.setMasterCue(!engine.masterCue),
  });
  handlers['xf.left'] = () => { mixer.stopAuto(); mixer.xf.set(mixer.xf.value - 0.05); };
  handlers['xf.right'] = () => { mixer.stopAuto(); mixer.xf.set(mixer.xf.value + 0.05); };
  handlers['xf.autoBA'] = () => mixer.autoFade('BA');
  handlers['xf.autoAB'] = () => mixer.autoFade('AB');
  // sampler: pressione = colpo (a piena forza); rilascio = ferma i pad in HOLD
  for (let i = 0; i < PAD_KEYS.length; i++) handlers[`pad${i + 1}`] = [(e) => sampler.trigger(i, e && e.velocity != null ? e.velocity : 1), () => sampler.release(i)];
  const seq = app.sequencer;
  Object.assign(handlers, {
    'seq.play': () => seq.setPlaying(!seq.playing),
    'seq.cue': () => seq.setCue(!seq.cue),
    'seq.next': () => seq.stepPattern(1),
    'seq.prev': () => seq.stepPattern(-1),
  });

  const keymap = {
    map: {},
    byCode: new Map(),
    load() {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* predefiniti */ }
      // elenco delle versioni di prima (senza _v): conteneva tutti i comandi, anche quelli lasciati come erano.
      // Allora Alt non si poteva registrare: un vuoto dove ora c'è un tasto con Alt era solo un comando senza tasto,
      // e Pausa al SYNC del deck C era il predefinito di allora (il tasto lo usava anche il pad 9)
      const old = !saved._v;
      const keep = (a) => a.id in saved && !(old && ((saved[a.id] === '' && a.key.startsWith('Alt+')) || (a.id === 'C.sync' && saved[a.id] === 'Pause')));
      for (const a of ACTIONS) this.map[a.id] = keep(a) ? saved[a.id] : a.key;
      this.index();
      if (old && localStorage.getItem(STORE) != null) this.save();
    },
    index() {
      this.byCode = new Map();
      for (const a of ACTIONS) if (this.map[a.id]) this.byCode.set(this.map[a.id], a.id);
    },
    // si salvano solo i tasti cambiati dall'utente: i predefiniti nuovi delle versioni future arrivano da soli
    save() {
      const changed = { _v: 2 };
      for (const a of ACTIONS) if (this.map[a.id] !== a.key) changed[a.id] = this.map[a.id];
      localStorage.setItem(STORE, JSON.stringify(changed));
    },
    // assegna un tasto; se era usato da un altro comando lo libera e restituisce quel comando
    set(id, code) {
      let freed = null;
      if (code) for (const a of ACTIONS) if (a.id !== id && this.map[a.id] === code) { this.map[a.id] = ''; freed = a; }
      this.map[id] = code;
      this.index();
      this.save();
      return freed;
    },
    reset() { for (const a of ACTIONS) this.map[a.id] = a.key; this.index(); this.save(); },
  };
  keymap.load();
  keymap.handlers = handlers;   // usati anche dal controller MIDI

  const typing = (e) => e.target.closest && e.target.closest('input, select, textarea, dialog');

  // comandi tenuti premuti, per tasto fisico: il rilascio ferma quello partito anche se Alt si è già lasciato
  const held = new Map();
  // ogni finestra ha i suoi eventi: quelle dei pannelli staccati si aggiungono (panels.js)
  keymap.listen = (w) => {
    w.addEventListener('keydown', (e) => {
      if (typing(e) || e.ctrlKey || e.metaKey) return;   // Ctrl e AltGr (Ctrl+Alt) restano a Windows e ai campi di testo
      const id = keymap.byCode.get(keyCombo(e));
      if (!id) return;
      e.preventDefault();
      if (app.takeover) app.takeover.userInput(id);   // un tasto di un comando dell'automix (o della rilettura) gli toglie i comandi
      const h = handlers[id];
      if (Array.isArray(h)) { if (!e.repeat) { held.set(e.code, id); h[0](e); } return; }
      if (e.repeat && !id.startsWith('xf.')) return;
      h(e);
    });
    w.addEventListener('keyup', (e) => {
      const id = held.get(e.code);
      if (!id) return;
      held.delete(e.code);
      handlers[id][1]();
    });
    // un'altra finestra prende il primo piano: il rilascio dei tasti andrebbe a lei (Impostazioni, acceso di partenza)
    w.addEventListener('blur', (e) => { if (e.target === w && keymap.releaseOnBlur) keymap.releaseAll(); });
  };
  keymap.releaseOnBlur = true;
  keymap.releaseAll = () => {
    for (const [code, id] of [...held]) { held.delete(code); handlers[id][1](); }
  };
  keymap.listen(window);

  // primo piano perso: main.js decide se a toglierlo è stato l'utente (Alt+Tab, tasto Windows, mouse su un'altra
  // finestra) o un altro programma, e in quel caso se lo riprende (Impostazioni → «Non lasciare il primo piano…»)
  const mods = { alt: false, meta: false };
  let inside = true;
  window.addEventListener('keydown', (e) => { if (e.key === 'Alt') mods.alt = true; if (e.key === 'Meta') mods.meta = true; }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Alt') mods.alt = false; if (e.key === 'Meta') mods.meta = false; }, true);
  window.addEventListener('focus', (e) => { if (e.target === window) mods.alt = mods.meta = false; });   // il rilascio era andato altrove
  window.addEventListener('blur', (e) => {
    if (e.target === window && window.api && window.api.lostFocus) window.api.lostFocus({ alt: mods.alt, meta: mods.meta, inside });
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) inside = false; });   // il mouse è uscito dalla finestra
    document.addEventListener('mouseover', () => { inside = true; });
  }

  return keymap;
}
