// Test degli script dei controller di Mixxx eseguiti in Dawnset (renderer/js/mixxx-script.js): uno script di prova
// che usa le funzioni principali (connessioni, timer, soft takeover, scratch, impostazioni, luci) e, se Mixxx è
// installato, tutte le sue mappe MIDI con script: si caricano, partono (init) e si preme ogni controllo; si conta
// quante comandano PLAY su entrambi i deck rispetto a prima (solo i nomi indovinati).
// Uso: node test/mixxx-scripts.test.js [cartella controllers di Mixxx]
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
const check = (ok, msg, extra) => { console.log(`${ok ? 'OK ' : 'ERR'} ${msg}${!ok && extra !== undefined ? ' ' + JSON.stringify(extra) : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evaluate = (code, globals) => vm.runInContext(code, vm.createContext({ ...globals }), { timeout: 5000 });

const XML = `<?xml version="1.0"?>
<MixxxControllerPreset mixxxVersion="2.4" schemaVersion="1">
  <info><name>Prova Script</name></info>
  <settings>
    <option variable="soft" type="boolean" default="true" label="x"/>
    <option variable="ritardo" type="integer" default="100" label="y"><description>z</description></option>
    <option variable="pad" type="enum" label="w"><value label="a">uno</value><value label="b" default="true">due</value></option>
  </settings>
  <controller id="Prova Script">
    <scriptfiles>
      <file filename="prova-base.js"/>
      <file functionprefix="Prova" filename="prova-script.js"/>
    </scriptfiles>
    <controls>
      <control><group>[Channel1]</group><key>Prova.play</key><status>0x90</status><midino>0x01</midino><options><script-binding/></options></control>
      <control><group>[Channel2]</group><key>Prova.play</key><status>0x91</status><midino>0x01</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>Prova.rotto</key><status>0x90</status><midino>0x02</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>Prova.pitch</key><status>0xB0</status><midino>0x03</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>Prova.manca</key><status>0x90</status><midino>0x04</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>volume</key><status>0xB0</status><midino>0x05</midino><options><normal/></options></control>
    </controls>
  </controller>
</MixxxControllerPreset>`;
const BASE = `const LUCE_ON = 0x7F;   // costante vista anche dall'altro file`;
const SCRIPT = `
var Prova = {};
Prova.init = function (id) {
  Prova.id = id;
  midi.sendShortMsg(0x90, 0x10, LUCE_ON);
  engine.makeConnection('[Channel1]', 'play', function (v) { midi.sendShortMsg(0x90, 0x01, v ? LUCE_ON : 0); });
  engine.softTakeover('[Channel1]', 'rate', true);
  engine.beginTimer(20, function () { engine.setValue('[Channel1]', 'beatloop_size', 8); }, true);
  engine.scratchEnable(1, 128, 33 + 1 / 3);
  engine.scratchTick(1, 10);
  if (engine.getSetting('pad') !== 'due' || engine.getSetting('ritardo') !== 100 || engine.getSetting('soft') !== true) throw new Error('impostazioni sbagliate');
};
Prova.play = function (ch, ctl, value, status, group) {
  if (value) engine.setValue(group, 'play', !engine.getValue(group, 'play'));
};
Prova.rotto = function () { null.x(); };
Prova.pitch = function (ch, ctl, value, status, group) { engine.setValue(group, 'rate', value / 64 - 1); };
Prova.shutdown = function () { midi.sendShortMsg(0x90, 0x10, 0); };
`;

(async () => {
  const S = await import('../renderer/js/mixxx-script.js');
  const M = await import('../renderer/js/mixxx-map.js');

  // ---- mappa e script di prova ----
  const t = M.importMixxx(XML);
  check(t.scripts && t.scripts.files.map((f) => f.file).join() === 'prova-base.js,prova-script.js' && t.scripts.files[1].prefix === 'Prova', 'la mappa dice quali script caricare e con quale prefisso', t.scripts && t.scripts.files);
  check(JSON.stringify(t.scripts.settings) === JSON.stringify({ soft: true, ritardo: 100, pad: 'due' }), 'impostazioni della mappa con il loro valore di partenza', t.scripts.settings);
  check(t.scripts.binds.length === 5 && t.scripts.sigs.includes('n1.1') && !t.scripts.sigs.includes('c1.5'), 'controlli affidati allo script separati da quelli normali', t.scripts.sigs);
  check(t.map['c1.5'] === 'A.fader', 'i controlli normali si traducono come prima');

  const out = [];
  const rt = S.createRuntime({ evaluate, post: (m) => out.push(m) });
  const r = rt.load({ files: [{ name: 'prova-base.js', text: BASE }, { name: 'prova-script.js', text: SCRIPT, prefix: 'Prova' }], binds: t.scripts.binds, settings: t.scripts.settings, id: 'Prova Script' });
  check(r.ok && r.missing.join() === 'Prova.manca', 'lo script si carica, init parte; segnalata la funzione che manca', r);
  check(out.some((m) => m.type === 'midi' && m.data.join() === '144,16,127'), 'init accende una luce (midi.sendShortMsg) usando una costante dell\'altro file');
  const tick = out.find((m) => m.type === 'scratchTick');
  check(out.some((m) => m.type === 'scratch' && m.on && m.deck === 1) && tick && Math.abs(tick.sec - 10 * 1.8 / 128) < 1e-6, 'scratch: 10 tacche su 128 al giro a 33⅓ giri = 0,14 s di brano', tick);

  out.length = 0;
  rt.input([0x90, 0x01, 0x7f]);
  check(out.some((m) => m.type === 'set' && m.group === '[Channel1]' && m.key === 'play' && m.value === 1), 'tasto dello script → [Channel1] play = 1');
  check(out.some((m) => m.type === 'midi' && m.data.join() === '144,1,127'), 'la connessione su play riaccende la luce');
  check(rt.get('[Channel1]', 'play') === 1 && rt.handles(0x91, 1) && !rt.handles(0x90, 0x05), 'valore letto subito dallo script; solo i controlli dello script vanno a lui');

  // Dawnset dice che il deck è fermo (es. senza brano): subito dopo il cambio vale lo script, poi Dawnset
  out.length = 0;
  rt.state([['[Channel1]', 'play', 0]]);
  check(rt.get('[Channel1]', 'play') === 1, 'subito dopo il cambio dello script il valore vecchio di Dawnset non lo annulla');
  await sleep(170);
  rt.state([['[Channel1]', 'play', 0]]);
  check(rt.get('[Channel1]', 'play') === 0 && out.some((m) => m.type === 'midi' && m.data.join() === '144,1,0'), 'poi vale Dawnset e la luce segue');

  // soft takeover sul pitch: Dawnset ha il pitch a +0,5; il fader fisico in fondo non lo fa saltare
  rt.state([['[Channel1]', 'rate', 0.5]]);
  out.length = 0;
  rt.input([0xb0, 0x03, 0]);
  check(!out.some((m) => m.type === 'set' && m.key === 'rate') && rt.get('[Channel1]', 'rate') === 0.5, 'soft takeover: il fader fisico lontano dal pitch a schermo non lo fa saltare');
  rt.input([0xb0, 0x03, 97]);
  check(out.some((m) => m.type === 'set' && m.key === 'rate' && Math.abs(m.value - 0.515625) < 1e-6), 'soft takeover: aggancia quando il fader raggiunge la posizione a schermo');
  rt.input([0xb0, 0x03, 120]);
  check(Math.abs(rt.get('[Channel1]', 'rate') - (120 / 64 - 1)) < 1e-9, 'agganciato, il fader conta anche con salti grandi');

  out.length = 0;
  rt.input([0x90, 0x02, 0x7f]);
  check(out.some((m) => m.type === 'error' && /Prova.rotto/.test(m.text)) && !rt.stopped, 'un errore nello script si segnala e lo script continua');
  await sleep(60);
  check(rt.get('[Channel1]', 'beatloop_size') === 8, 'timer di una volta (beginTimer)');
  out.length = 0;
  rt.stop([{ prefix: 'Prova' }]);
  check(out.some((m) => m.type === 'midi' && m.data.join() === '144,16,0') && rt.stopped, 'all\'uscita shutdown spegne le luci');

  // ---- tutte le mappe di Mixxx installato ----
  const dir = process.argv[2] || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mixxx', 'controllers');
  if (!fs.existsSync(dir)) {
    console.log(`--  Mixxx non installato (${dir}): saltate le mappe vere`);
  } else {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.midi.xml'));
    const common = fs.readFileSync(path.join(dir, 'common-controller-scripts.js'), 'utf8');
    let withScripts = 0, loaded = 0, playBefore = 0, playAfter = 0, full = 0;
    const loadErrors = [], runErrors = {}, noPlay = [];
    const hasPlay = (s) => s.has('A.play') && s.has('B.play');
    for (const f of files) {
      const tr = M.importMixxx(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (hasPlay(new Set(Object.values(tr.map)))) playBefore++;
      if (!tr.scripts) { if (hasPlay(new Set(Object.values(tr.map)))) playAfter++; continue; }
      withScripts++;
      const sigs = new Set(tr.scripts.sigs);
      const after = new Set(Object.entries(tr.map).filter(([s]) => !sigs.has(s)).map(([, id]) => id));   // controlli normali
      const sc = [{ name: 'common-controller-scripts.js', text: common }];
      try {
        for (const x of tr.scripts.files) if (x.file !== 'common-controller-scripts.js') sc.push({ name: x.file, text: fs.readFileSync(path.join(dir, x.file), 'utf8'), prefix: x.prefix });
      } catch (e) { loadErrors.push(`${f}: ${e.message}`); continue; }
      const msgs = [];
      const rt2 = S.createRuntime({ evaluate, post: (m) => msgs.push(m) });
      const res = rt2.load({ files: sc, binds: tr.scripts.binds, settings: tr.scripts.settings, id: tr.controllerId });
      if (!res.ok) { loadErrors.push(`${f}: ${res.error}`); rt2.stop(); continue; }
      // due brani caricati e fermi, come durante una serata
      rt2.state([1, 2].flatMap((n) => [[`[Channel${n}]`, 'track_loaded', 1], [`[Channel${n}]`, 'duration', 240], [`[Channel${n}]`, 'bpm', 124], [`[Channel${n}]`, 'track_samples', 240 * 88200]]));
      loaded++;
      for (const b of tr.scripts.binds) {
        const type = b.status & 0xf0;
        const seq = type === 0x90 ? [0x7f, 0] : type === 0x80 ? [0] : type === 0xb0 ? [0x41, 0x7f, 0x3f, 0] : [0x7f, 0];
        for (const v of seq) rt2.input([b.status, b.midino, v]);
      }
      await sleep(0);
      rt2.stop(sc);
      for (const m of msgs) {
        if (m.type === 'set') { const x = M.mixxxTarget(m.group, m.key); if (x) after.add(x.id); }
        if (m.type === 'scratchTick') after.add(`${m.deck % 2 ? 'A' : 'B'}.jog`);
      }
      const errs = msgs.filter((m) => m.type === 'error' || m.type === 'fatal');
      if (errs.length) runErrors[f] = `${errs.length}: ${errs[0].text.slice(0, 90)}`;
      if (hasPlay(after)) playAfter++; else noPlay.push(f);
      if (['A.play', 'B.play', 'A.cue', 'B.cue', 'A.fader', 'B.fader'].every((x) => after.has(x)) && (after.has('A.jog') || after.has('A.tempo'))) full++;
    }
    console.log(`    mappe con script: ${withScripts}; partono senza errori: ${loaded}`);
    console.log(`    mappe con PLAY su entrambi i deck: prima ${playBefore} su ${files.length}, ora ${playAfter}`);
    console.log(`    mappe con script che danno PLAY, CUE, fader e rotella o pitch su entrambi i deck: ${full}`);
    if (loadErrors.length) console.log('    non partono:\n      ' + loadErrors.join('\n      '));
    if (Object.keys(runErrors).length) console.log('    errori durante la prova (ogni tasto premuto una volta):\n      ' + Object.entries(runErrors).map(([f, e]) => `${f} — ${e}`).join('\n      '));
    if (noPlay.length) console.log('    senza PLAY su entrambi i deck:', noPlay.join(', '));
    check(loaded >= withScripts - 3, `quasi tutte le mappe con script partono (${loaded} su ${withScripts})`);
    check(playAfter > playBefore, `più mappe comandano PLAY su entrambi i deck (${playBefore} → ${playAfter})`);
  }

  if (failed) { console.error(`${failed} verifiche fallite`); process.exit(1); }
  console.log('Tutti i test degli script Mixxx superati');
})();
