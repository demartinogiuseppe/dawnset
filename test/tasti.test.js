// Tasti predefiniti: Alt fa da secondo strato (Alt + tasto del deck A = deck C, Alt + tasto del deck B = deck D,
// scratch su Alt + tasti del sampler e degli effetti). I tasti di prima restano. Uso: node test/tasti.test.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

// tasti predefiniti prima di questa modifica (commit 2f34739)
const OLD = {"A.play":"KeyF","A.cue":"KeyD","A.sync":"KeyS","A.hp":"KeyG","A.bendDown":"KeyQ","A.bendUp":"KeyW","A.slip":"KeyE","A.quantize":"F9","A.rev":"F10","A.keylock":"F12","A.range":"IntlBackslash","A.loopIn":"KeyR","A.loopOut":"KeyA","A.reloop":"Digit5","A.loopHalf":"Backquote","A.loopDouble":"Tab","A.memory":"Digit6","A.callPrev":"Insert","A.callNext":"Home","A.trackPrev":"End","A.trackNext":"PageDown","A.modeHotcue":"F5","A.modeBeatloop":"F6","A.modeSliploop":"F7","A.modeBeatjump":"F8","A.pad1":"Digit1","A.pad2":"Digit2","A.pad3":"Digit3","A.pad4":"Digit4","A.pad5":"F1","A.pad6":"F2","A.pad7":"F3","A.pad8":"F4","B.play":"KeyJ","B.cue":"KeyK","B.sync":"KeyL","B.hp":"KeyH","B.bendDown":"KeyO","B.bendUp":"KeyP","B.slip":"KeyI","B.quantize":"Numpad1","B.rev":"Numpad2","B.keylock":"Numpad3","B.range":"NumpadEnter","B.loopIn":"KeyU","B.loopOut":"Semicolon","B.reloop":"Quote","B.loopHalf":"BracketLeft","B.loopDouble":"BracketRight","B.memory":"Backslash","B.callPrev":"Numpad0","B.callNext":"NumpadDecimal","B.trackPrev":"NumpadDivide","B.trackNext":"NumpadMultiply","B.modeHotcue":"Numpad7","B.modeBeatloop":"Numpad8","B.modeSliploop":"Numpad9","B.modeBeatjump":"NumpadSubtract","B.pad1":"Digit7","B.pad2":"Digit8","B.pad3":"Digit9","B.pad4":"Digit0","B.pad5":"Numpad4","B.pad6":"Numpad5","B.pad7":"Numpad6","B.pad8":"NumpadAdd","C.play":"F11","C.cue":"Escape","C.sync":"Pause","C.hp":"ArrowUp","D.play":"Delete","D.cue":"Backspace","D.sync":"ScrollLock","D.hp":"Enter","xf.left":"ArrowLeft","xf.right":"ArrowRight","bfx.on":"KeyT","bfx.beatDown":"Minus","bfx.beatUp":"Equal","bfx.tap":"Period","bfx.ch":"Slash","bfx.next":"PageUp","cfx.next":"KeyY","mic.talk":"Space","master.cue":"ArrowDown","pad1":"KeyZ","pad2":"KeyX","pad3":"KeyC","pad4":"KeyV","pad5":"KeyB","pad6":"KeyN","pad7":"KeyM","pad8":"Comma","pad9":"Pause"};

(async () => {
  const { ACTIONS, keyLabel, keyCombo, bindKeyboard } = await import('../renderer/js/keyboard.js');
  const key = Object.fromEntries(ACTIONS.map((a) => [a.id, a.key]));

  // come nell'autotest dell'app: comandi in più di Dawnset esclusi
  const rx3 = ACTIONS.filter((a) => !/\.(loop|scrGate|stems|stem\d(fx\w*)?|pin|flex)$|^xf\.auto|^pad\d|^seq\./.test(a.id));
  const keys = ACTIONS.map((a) => a.key).filter(Boolean);
  check('ogni comando XDJ-RX3 ha un tasto predefinito', rx3.every((a) => a.key), rx3.filter((a) => !a.key).map((a) => a.id));
  check('nessun tasto predefinito è usato due volte', new Set(keys).size === keys.length,
    keys.filter((k, i) => keys.indexOf(k) !== i));

  // Pausa era sia del pad 9 del sampler sia del SYNC del deck C: vinceva il pad 9, che lo tiene
  const changed = Object.entries(OLD).filter(([id, k]) => key[id] !== k).map(([id]) => id);
  check('i tasti già impostati restano (solo C.sync lascia Pausa al pad 9)', changed.length === 1 && changed[0] === 'C.sync' && key.pad9 === 'Pause', changed);
  check('C.sync passa ad Alt+S', key['C.sync'] === 'Alt+KeyS', key['C.sync']);

  check('solo tasti semplici o Alt+tasto', keys.every((k) => /^(Alt\+)?[A-Z]\w*$/.test(k)), keys.filter((k) => !/^(Alt\+)?[A-Z]\w*$/.test(k)));
  const reserved = ['Alt+Tab', 'Alt+F4', 'Alt+Escape', 'Alt+Space'];
  check('niente combinazioni che Windows tiene per sé', !keys.some((k) => reserved.includes(k)), keys.filter((k) => reserved.includes(k)));
  // combinazioni prese per tutto Windows dagli overlay delle schede video (NVIDIA: statistiche, overlay, screenshot,
  // registrazione; AMD: Alt+R): con l'overlay acceso il tasto non arriverebbe a Dawnset
  const overlay = ['Alt+KeyR', 'Alt+KeyZ', 'Alt+F1', 'Alt+F2', 'Alt+F3', 'Alt+F9', 'Alt+F10'];
  check('niente combinazioni degli overlay NVIDIA e AMD', !keys.some((k) => overlay.includes(k)), keys.filter((k) => overlay.includes(k)));

  // strato Alt: stesso tasto, deck sotto (C sotto A, D sotto B)
  const layer = (from, to) => ACTIONS.filter((a) => a.id.startsWith(`${to}.`) && /^Alt\+/.test(a.key)).filter((a) => {
    const src = key[`${from}.${a.id.slice(2)}`];
    return src && !/^Alt\+/.test(src) && ![...reserved, ...overlay].includes(`Alt+${src}`) && a.key !== `Alt+${src}`;
  }).map((a) => a.id);
  check('Alt + tasto del deck A comanda il deck C', layer('A', 'C').length === 0 && key['C.loopOut'] === 'Alt+KeyA' && key['C.pad1'] === 'Alt+Digit1', layer('A', 'C'));
  check('deck C al posto delle combinazioni occupate: LOOP IN Alt+D, pad 5–8 Alt+F G H J, QUANTIZE Alt+F11, REV Alt+K',
    key['C.loopIn'] === 'Alt+KeyD' && ['pad5', 'pad6', 'pad7', 'pad8'].map((p) => key[`C.${p}`]).join() === 'Alt+KeyF,Alt+KeyG,Alt+KeyH,Alt+KeyJ'
    && key['C.quantize'] === 'Alt+F11' && key['C.rev'] === 'Alt+KeyK' && key['C.loopDouble'] === 'Alt+Enter');
  check('Alt + tasto del deck B comanda il deck D', layer('B', 'D').length === 0 && key['D.loopIn'] === 'Alt+KeyU' && key['D.trackPrev'] === 'Alt+NumpadDivide', layer('B', 'D'));
  check('scratch del deck A su Alt+X C V B', ['Alt+KeyX', 'Alt+KeyC', 'Alt+KeyV', 'Alt+KeyB'].join() === ['scrFastBack', 'scrFastFwd', 'scrSlowBack', 'scrSlowFwd'].map((s) => key[`A.${s}`]).join());
  check('scratch del deck B su Alt+N M , .', ['Alt+KeyN', 'Alt+KeyM', 'Alt+Comma', 'Alt+Period'].join() === ['scrFastBack', 'scrFastFwd', 'scrSlowBack', 'scrSlowFwd'].map((s) => key[`B.${s}`]).join());

  check('scratch del deck D su Alt+- Pag↑ Pausa Bloc Scorr', ['Alt+Slash', 'Alt+PageUp', 'Alt+Pause', 'Alt+ScrollLock'].join() === ['scrFastBack', 'scrFastFwd', 'scrSlowBack', 'scrSlowFwd'].map((s) => key[`D.${s}`]).join());
  check('etichette con Alt', keyLabel('Alt+KeyR') === 'Alt+R' && keyLabel('Alt+Slash') === 'Alt+-' && keyLabel('KeyR') === 'R', [keyLabel('Alt+KeyR'), keyLabel('Alt+Slash')]);
  check('keyCombo legge Alt dal tasto premuto', typeof keyCombo === 'function' && keyCombo({ code: 'KeyR', altKey: true }) === 'Alt+KeyR' && keyCombo({ code: 'KeyR' }) === 'KeyR');

  // tastiera vera: app finta che registra le chiamate, finestra finta che tiene gli ascoltatori
  const calls = [];
  const fake = (name) => new Proxy(function () {}, {
    get: (t, p) => (typeof p === 'symbol' ? undefined : fake(`${name}.${p}`)),
    apply: (t, _, args) => { calls.push([name, ...args]); },
  });
  const store = {};
  global.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const listeners = {};
  // come la finestra vera: più ascoltatori per lo stesso evento, chiamati tutti
  const add = (t, f) => { (listeners[`_${t}`] = listeners[`_${t}`] || []).push(f); listeners[t] = (e) => listeners[`_${t}`].forEach((g) => g(e)); };
  global.window = { addEventListener: add };
  bindKeyboard(fake('app'), fake('mixer'));
  const ev = (code, o = {}) => ({ code, repeat: false, target: {}, preventDefault() {}, ...o });
  const did = (name) => calls.some((c) => c[0] === name);

  calls.length = 0;
  listeners.keydown(ev('KeyX', { altKey: true }));
  listeners.keyup(ev('KeyX'));   // Alt lasciato prima della X
  check('Alt+X tiene lo scratch del deck A e lo lascia anche se Alt si rilascia prima', calls.some((c) => c[0] === 'app.scratchHold' && c[1] === 'A') && did('app.scratchRelease'), calls);

  calls.length = 0;
  listeners.keydown(ev('KeyD', { altKey: true }));
  listeners.keyup(ev('KeyD', { altKey: true }));
  check('Alt+D fa LOOP IN sul deck C', did('app.decks.C.loopIn') && !did('app.decks.A.loopIn'), calls);

  calls.length = 0;
  listeners.keydown(ev('KeyR'));
  listeners.keyup(ev('KeyR'));
  check('R da solo resta LOOP IN del deck A', did('app.decks.A.loopIn') && !did('app.decks.C.loopIn'), calls);

  calls.length = 0;
  listeners.keydown(ev('KeyR', { ctrlKey: true }));
  listeners.keydown(ev('KeyR', { ctrlKey: true, altKey: true }));   // AltGr
  check('Ctrl e AltGr non comandano i deck', !calls.some((c) => /^app\.decks/.test(c[0])), calls);

  // elenco salvato dalla versione di prima: tutti i comandi, con i vuoti di allora e una scelta dell'utente
  const oldMap = Object.fromEntries(ACTIONS.map((a) => [a.id, OLD[a.id] ?? '']));
  oldMap['A.play'] = 'F2'; oldMap['A.pad6'] = '';   // F2 a PLAY: il pad 6 l'aveva perso
  store['ds.keys'] = JSON.stringify(oldMap);
  let km = bindKeyboard(fake('app'), fake('mixer'));
  check('elenco vecchio: i vuoti di allora prendono i tasti nuovi con Alt', km.map['C.loopIn'] === 'Alt+KeyD' && km.map['D.pad1'] === 'Alt+Digit7' && km.map['A.scrFastBack'] === 'Alt+KeyX',
    [km.map['C.loopIn'], km.map['D.pad1'], km.map['A.scrFastBack']]);
  check('elenco vecchio: Pausa resta al pad 9, SYNC del deck C su Alt+S', km.map.pad9 === 'Pause' && km.map['C.sync'] === 'Alt+KeyS', [km.map.pad9, km.map['C.sync']]);
  check('elenco vecchio: le scelte dell\'utente restano', km.map['A.play'] === 'F2' && km.map['A.pad6'] === '' && km.map['B.play'] === 'KeyJ');
  const saved = JSON.parse(store['ds.keys']);
  check('si salvano solo i tasti cambiati dall\'utente', saved['A.play'] === 'F2' && saved['A.pad6'] === '' && !('C.loopIn' in saved) && !('B.play' in saved), Object.keys(saved));

  // un tasto con Alt tolto dall'utente resta tolto anche alla prossima apertura
  km.set('C.loopIn', '');
  km = bindKeyboard(fake('app'), fake('mixer'));
  check('un tasto tolto resta tolto', km.map['C.loopIn'] === '' && km.map['D.loopIn'] === 'Alt+KeyU', km.map['C.loopIn']);
  km.reset();
  check('ripristino: torna tutto ai predefiniti', km.map['C.loopIn'] === 'Alt+KeyD' && km.map['A.play'] === 'KeyF' && !('A.play' in JSON.parse(store['ds.keys'])));

  // senza menu: Alt non apre la barra dei menu e Ctrl+R / Ctrl+W non ricaricano né chiudono
  check('finestra principale senza menu', /win\.removeMenu\(\)/.test(read('main.js')));
  check('le Impostazioni registrano anche Alt+tasto', /keyCombo\(e\)/.test(read('renderer/js/settings.js')));

  console.log(fails ? `${fails} prove non riuscite` : 'tutto OK');
  process.exit(fails ? 1 : 0);
})();
