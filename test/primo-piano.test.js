// Primo piano: rilascio dei comandi tenuti quando Dawnset lo perde, e «Non lasciare il primo piano agli altri
// programmi» (Dawnset se lo riprende se a toglierlo non è stato l'utente). Uso: node test/primo-piano.test.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

(async () => {
  // chi ha tolto il primo piano: '' = un altro programma (Dawnset se lo riprende)
  let guard = {};
  try { guard = require('../focus-guard.js'); } catch { /* manca ancora */ }
  const who = guard.whoMovedAway || (() => 'manca');
  const now = 100000;
  const calm = { now, externalUntil: 0, nativeBusy: 0, cursorMoved: now - 60000 };
  check('mouse fermo sopra Dawnset, nessun tasto: un altro programma', who({ alt: false, meta: false, inside: true }, calm) === '');
  check('mouse fermo da tempo fuori da Dawnset: un altro programma', who({ alt: false, meta: false, inside: false }, calm) === '');
  check('Alt premuto (Alt+Tab): l\'utente', who({ alt: true, meta: false, inside: true }, calm) !== '');
  check('tasto Windows premuto: l\'utente', who({ alt: false, meta: true, inside: true }, calm) !== '');
  check('finestra di dialogo di Dawnset aperta: non è un furto', who({ inside: true }, { ...calm, nativeBusy: 1 }) !== '');
  check('Dawnset ha appena aperto un sito o una cartella: non è un furto', who({ inside: true }, { ...calm, externalUntil: now + 5000 }) !== '');
  check('mouse appena spostato fuori da Dawnset (clic altrove, barra delle applicazioni): l\'utente', who({ inside: false }, { ...calm, cursorMoved: now - 500 }) !== '');
  check('mouse appena spostato ma ancora sopra Dawnset: un altro programma', who({ inside: true }, { ...calm, cursorMoved: now - 500 }) === '');

  // ripresa del primo piano: la fa il motore (comando front, funzioni di Windows) senza ridurre a icona. Contro il
  // ping-pong con un altro programma che vuole a sua volta stare davanti: dopo 5 riprese in 2 s si lascia perdere 10 s.
  // Niente blocco fisso dopo una ripresa: un programma che si riprende il primo piano 250 ms dopo (provato con la
  // finestra ladra) deve essere battuto di nuovo
  {
    let t = 0;
    const g = guard.createPingPongGuard ? guard.createPingPongGuard(() => t) : { allow: () => 'manca' };
    const r1 = g.allow(); t += 250; const r2 = g.allow();
    check('ripresa: due furti a 250 ms l\'uno dall\'altro si riprendono tutti e due', r1 === true && r2 === true, [r1, r2]);
    t += 250; g.allow(); t += 250; g.allow(); t += 250; const r5 = g.allow(); t += 250; const r6 = g.allow();
    check('ripresa: il quinto in 2 s sì, il sesto no (ping-pong)', r5 === true && r6 === false, [r5, r6]);
    t += 5000; const r7 = g.allow();
    check('ripresa: 5 s dopo ancora ferma', r7 === false);
    t += 5100; const r8 = g.allow();
    check('ripresa: dopo 10 s riparte', r8 === true);
    let v = 0; const k = guard.createPingPongGuard ? guard.createPingPongGuard(() => v) : { allow: () => false };
    for (let i = 0; i < 5; i++) { k.allow(); v += 100; }
    k.allow(); const first = k.startedPause; v += 100; k.allow(); const again = k.startedPause;
    check('registro: la pausa del ping-pong si segna solo quando comincia', first === true && again === false, [first, again]);
    let u = 0; const h = guard.createPingPongGuard ? guard.createPingPongGuard(() => u) : { allow: () => false };
    let all = true; for (let i = 0; i < 20; i++) { all = h.allow() && all; u += 1500; }
    check('ripresa: un furto ogni 1,5 s non si ferma mai', all);
  }

  // registro: perché, all'ultimo momento, Dawnset lascia stare
  {
    const late = guard.whyLeaveNow || (() => 'manca');
    const ok = { minimized: false, visible: true, otherDawnset: false, nativeBusy: 0 };
    check('all\'ultimo momento: niente da dire se Dawnset è lì e nessuno lo usa', late(ok) === '', late(ok));
    check('all\'ultimo momento: ridotto a icona', /icona/.test(late({ ...ok, minimized: true })));
    check('all\'ultimo momento: nascosto', /nascost/.test(late({ ...ok, visible: false })));
    check('all\'ultimo momento: un\'altra finestra di Dawnset', /altra finestra di Dawnset/.test(late({ ...ok, otherDawnset: true })));
    check('all\'ultimo momento: finestra di dialogo', /dialogo/.test(late({ ...ok, nativeBusy: 1 })));
  }

  // il motore: comando front con una finestra che non c'è (0) risponde «E front 0» e resta acceso
  {
    const { spawn } = require('child_process');
    const p = spawn(path.join(root, 'native', 'build', 'dawnset-audio.exe'), [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const lines = []; let buf = '';
    p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l && !l.startsWith('S')) lines.push(l); } });
    const wait = async (pre, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const l = lines.find((x) => x.startsWith(pre)); if (l) return l; await new Promise((r) => setTimeout(r, 20)); } return null; };
    await wait('E hello');
    p.stdin.write('front 0\n');
    const fr = await wait('E front');
    p.stdin.write('devices\n');
    const alive = await wait('E devices');
    check('motore: «front 0» risponde E front 0 e il motore resta acceso', fr === 'E front 0' && !!alive, { fr, alive: !!alive });
    p.stdin.write('quit\n');
    await new Promise((r) => { p.on('exit', r); setTimeout(() => { p.kill(); r(); }, 3000); });
  }

  // tastiera: rilascio al blur e segnale a main.js
  const { bindKeyboard } = await import('../renderer/js/keyboard.js');
  const calls = [];
  const fake = (name) => new Proxy(function () {}, {
    get: (t, p) => (typeof p === 'symbol' ? undefined : fake(`${name}.${p}`)),
    apply: (t, _, args) => { calls.push([name, ...args]); },
  });
  const store = {};
  global.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  const on = (bag) => (t, f) => { (bag[t] = bag[t] || []).push(f); };
  const fire = (bag, t, e) => (bag[t] || []).forEach((f) => f(e));
  const W = {}, D = {};
  const sent = [];
  global.window = { addEventListener: on(W), api: { lostFocus: (why) => sent.push(why) } };
  global.document = { addEventListener: on(D) };
  const km = bindKeyboard(fake('app'), fake('mixer'));
  const ev = (code, o = {}) => ({ code, key: o.key || code, repeat: false, target: {}, preventDefault() {}, ...o });

  calls.length = 0;
  fire(W, 'keydown', ev('KeyX', { altKey: true }));   // scratch del deck A tenuto
  fire(W, 'blur', { target: window });
  check('perso il primo piano: lo scratch tenuto si ferma', calls.some((c) => c[0] === 'app.scratchRelease' && c[1] === 'A'), calls);
  calls.length = 0;
  fire(W, 'keyup', ev('KeyX'));
  check('il rilascio arrivato dopo non lo ferma due volte', !calls.some((c) => c[0] === 'app.scratchRelease'), calls);

  km.releaseOnBlur = false;
  calls.length = 0;
  fire(W, 'keydown', ev('KeyX', { altKey: true }));
  fire(W, 'blur', { target: window });
  check('con la casella spenta il comando resta tenuto', !calls.some((c) => c[0] === 'app.scratchRelease'), calls);
  fire(W, 'keyup', ev('KeyX'));
  km.releaseOnBlur = true;

  // segnale a main.js: Alt tenuto, mouse dentro o fuori
  fire(W, 'focus', { target: window });
  sent.length = 0;
  fire(W, 'blur', { target: window });
  check('blur senza tasti con il mouse sopra Dawnset', sent.length === 1 && sent[0].alt === false && sent[0].meta === false && sent[0].inside === true, sent);
  fire(W, 'focus', { target: window });
  fire(W, 'keydown', ev('AltLeft', { key: 'Alt', altKey: true }));
  sent.length = 0;
  fire(W, 'blur', { target: window });
  check('blur con Alt tenuto (Alt+Tab)', sent.length === 1 && sent[0].alt === true, sent);
  fire(W, 'focus', { target: window });   // il rilascio di Alt è andato all'altro programma: al ritorno Alt non è più tenuto
  fire(D, 'mouseout', { relatedTarget: null });
  sent.length = 0;
  fire(W, 'blur', { target: window });
  check('al ritorno Alt non risulta più tenuto; mouse uscito dalla finestra', sent.length === 1 && sent[0].alt === false && sent[0].inside === false, sent);
  fire(D, 'mouseover', {});
  sent.length = 0;
  fire(W, 'blur', { target: {} });   // blur di un elemento, non della finestra
  check('il blur di un campo non conta', sent.length === 0, sent);

  // collegamenti: impostazioni, preload, main.js
  const settings = read('renderer/js/settings.js');
  check('due caselle nelle Impostazioni', /id="set-release-blur"/.test(settings) && /id="set-hold-focus"/.test(settings));
  check('rilascio acceso e primo piano spento di partenza', /releaseOnBlur: true/.test(settings) && /holdFocus: false/.test(settings));
  check('le Impostazioni le passano a tastiera e main.js', /keymap\.releaseOnBlur\s*=/.test(settings) && /api\.holdFocus\(/.test(settings));
  const preload = read('preload.js');
  check('preload: holdFocus e lostFocus', /holdFocus:.*'ui:holdFocus'/.test(preload) && /lostFocus:.*'ui:lostFocus'/.test(preload));
  const main = read('main.js');
  check('main.js usa focus-guard e fa riprendere il primo piano al motore', /require\('\.\/focus-guard(\.js)?'\)/.test(main) && /'ui:lostFocus'/.test(main) && /createPingPongGuard\(\)/.test(main) && /pingPong\.allow\(\)/.test(main) && /engine\.stdin\.write\(`front \$\{/.test(main) && /getNativeWindowHandle\(\)/.test(main));
  check('main.js non riduce più a icona per riprendersi il primo piano', !/win\.minimize\(\)/.test(main) && !/setOpacity\(0\)/.test(main));
  check('main.js scrive nel registro quando lascia stare, e perché', /log\('primo piano', `lasciato: \$\{reason\}`\)/.test(main) && /whyLeaveNow\(/.test(main) && /pingPong\.startedPause/.test(main));
  check('main.js scrive nel registro se Windows rifiuta (E front 0)', /'E front 0'[\s\S]{0,120}log\('primo piano'/.test(main));
  const cpp = read('native/engine/engine.cpp');
  check('motore: comando front con le funzioni di Windows', /cmd == "front"/.test(cpp) && /AttachThreadInput/.test(cpp) && /SetForegroundWindow/.test(cpp) && /user32\.lib/.test(cpp));
  check('main.js conta le finestre di dialogo e le aperture esterne', /nativeBusy/.test(main) && /externalUntil/.test(main));
  const pkg = JSON.parse(read('package.json'));
  check('focus-guard.js va nel pacchetto', pkg.build.files.includes('focus-guard.js'), pkg.build.files);

  console.log(fails ? `${fails} prove non riuscite` : 'tutto OK');
  process.exit(fails ? 1 : 0);
})();
