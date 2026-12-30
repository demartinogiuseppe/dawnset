// Test dell'import delle mappe di Mixxx (renderer/js/mixxx-map.js): un file sintetico con i casi principali e,
// se Mixxx è installato, tutte le sue mappe MIDI vere (quanti controlli si traducono, i tasti chiave di alcuni
// controller noti, la scelta della mappa giusta dal nome del controller).
// Uso: node test/mixxx-map.test.js [cartella controllers di Mixxx]
const fs = require('fs');
const path = require('path');

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<MixxxMIDIPreset mixxxVersion="2.4" schemaVersion="1">
  <info><name>Prova &amp; Test 200</name><author>io</author></info>
  <controller id="Prova Test 200">
    <controls>
      <control><group>[Channel1]</group><key>play</key><status>0x91</status><midino>0x07</midino><options><normal/></options></control>
      <control><group>[Channel1]</group><key>play</key><status>0x81</status><midino>0x07</midino><options><normal/></options></control>
      <control><group>[Channel2]</group><key>cue_default</key><status>0x92</status><midino>6</midino><options><normal/></options></control>
      <control><group>[Channel1]</group><key>rate</key><status>0xB1</status><midino>0x08</midino><options><invert/></options></control>
      <control><group>[Channel2]</group><key>jog</key><status>0xB2</status><midino>0x0A</midino><options><selectknob/></options></control>
      <control><group>[Channel1]</group><key>hotcue_3_activate</key><status>0x96</status><midino>0x02</midino><options><normal/></options></control>
      <control><group>[Channel2]</group><key>beatloop_4_toggle</key><status>0x97</status><midino>0x13</midino><options><normal/></options></control>
      <control><group>[Channel1]</group><key>beatjump_8_backward</key><status>0x96</status><midino>0x20</midino><options><normal/></options></control>
      <control><group>[EqualizerRack1_[Channel2]_Effect1]</group><key>parameter3</key><status>0xB2</status><midino>0x02</midino><options><normal/></options></control>
      <control><group>[QuickEffectRack1_[Channel1]]</group><key>super1</key><status>0xB1</status><midino>0x01</midino><options><normal/></options></control>
      <control><group>[Master]</group><key>crossfader</key><status>0xB0</status><midino>0x00</midino><options><normal/></options></control>
      <control><group>[Library]</group><key>MoveVertical</key><status>0xB0</status><midino>0x01</midino><options><normal/></options></control>
      <control><group>[Sampler3]</group><key>cue_gotoandplay</key><status>0x96</status><midino>0x32</midino><options><normal/></options></control>
      <control><group>[Channel2]</group><key>Prova.wheelTurn</key><status>0xB2</status><midino>0x09</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>Prova.deck[0].shiftButton.input</key><status>0x91</status><midino>0x04</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>Prova.misteryThing</key><status>0x91</status><midino>0x30</midino><options><script-binding/></options></control>
      <control><group>[Channel1]</group><key>pitch_adjust</key><status>0x91</status><midino>0x31</midino><options><normal/></options></control>
      <!-- <control><group>[Channel1]</group><key>play</key><status>0x91</status><midino>0x50</midino></control> -->
    </controls>
    <outputs>
      <output><group>[Channel1]</group><key>play_indicator</key><status>0x91</status><midino>0x07</midino><on>0x7F</on><minimum>0.5</minimum></output>
      <output><group>[Channel2]</group><key>hotcue_2_enabled</key><status>0x97</status><midino>0x01</midino><on>0x7F</on><minimum>0.5</minimum></output>
    </outputs>
  </controller>
</MixxxMIDIPreset>`;

(async () => {
  const M = await import('../renderer/js/mixxx-map.js');
  let failed = 0;
  const check = (ok, msg, info) => { console.log(`${ok ? 'OK ' : 'ERR'} ${msg}${info !== undefined ? ' ' + JSON.stringify(info) : ''}`); if (!ok) failed++; };

  const r = M.importMixxx(SAMPLE);
  check(r.name === 'Prova & Test 200', 'nome della mappa (con entità XML)', r.name);
  check(r.map['n2.7'] === 'A.play' && r.map['n3.6'] === 'B.cue', 'tasti: Play deck 1 (nota 7 canale 2), Cue deck 2', r.map);
  check(r.map['c2.8'] === 'A.tempo' && r.opts['c2.8'] && r.opts['c2.8'].invert, 'fader TEMPO con <invert/>');
  check(r.map['c3.10'] === 'B.jog' && r.opts['c3.10'].enc === 'twos', 'jog con selectknob = encoder in complemento a due');
  check(r.map['n7.2'] === 'A.hotcue.3' && r.map['n8.19'] === 'B.beatloop.4' && r.map['n7.32'] === 'A.jump.-8', 'hot cue 3, beatloop 4, beatjump −8');
  check(r.map['c3.2'] === 'B.hi' && r.map['c2.1'] === 'A.color' && r.map['c1.0'] === 'xf', 'EQ HI, filtro (QuickEffect), crossfader');
  check(r.map['c1.1'] === 'lib.scroll' && r.map['n7.50'] === 'pad3', 'browser e sampler 3');
  check(r.map['c3.9'] === 'B.jog' && r.opts['c3.9'].enc === 'auto' && r.map['n2.4'] === 'A.shift', 'script con nome chiaro: wheelTurn → jog, deck[0].shiftButton → SHIFT deck A');
  check(!r.map['n2.48'] && !r.map['n2.80'] && r.stats.script === 1 && r.stats.skipped === 1, 'script sconosciuti e commenti ignorati, contati', r.stats);
  check(r.leds.length === 2 && r.leds[0].state === 'A.play' && r.leds[1].state === 'B.hotcue.2', 'luci: play e hot cue', r.leds);
  let bad = null;
  try { M.importMixxx('<html></html>'); } catch (e) { bad = e.message; }
  check(!!bad, 'un file che non è una mappa Mixxx viene rifiutato', bad);

  // nomi: controller → mappa
  const entries = [
    { name: 'Hercules DJControl Inpulse 300', controllerId: 'DJControl Inpulse 300', file: 'Hercules_DJControl_Inpulse_300.midi.xml' },
    { name: 'Hercules DJControl Inpulse 500', controllerId: 'DJControl Inpulse 500', file: 'Hercules_DJControl_Inpulse_500.midi.xml' },
    { name: 'Pioneer DDJ-400', controllerId: 'DDJ-400', file: 'Pioneer-DDJ-400.midi.xml' },
    { name: 'Hercules DJControl Starlight', controllerId: 'DJControl Starlight', file: 'Hercules DJControl Starlight.midi.xml' },
  ];
  const pick = (n) => (M.bestMatch(n, entries) || {}).name || null;
  check(pick('DJControl Inpulse 300') === 'Hercules DJControl Inpulse 300', 'ingresso "DJControl Inpulse 300" → mappa Inpulse 300');
  check(pick('2- DJControl Inpulse 500 MIDI') === 'Hercules DJControl Inpulse 500', 'ingresso "2- DJControl Inpulse 500 MIDI" → Inpulse 500');
  check(pick('DDJ-400') === 'Pioneer DDJ-400', 'ingresso "DDJ-400" → Pioneer DDJ-400');
  check(pick('XDJ-RX3') === null && pick('Hercules DJ Console Mk1') === null && pick('DJControl Inpulse 200') === null, 'nessuna mappa per controller diversi (XDJ-RX3, Mk1, Inpulse 200)');

  // tutte le mappe di Mixxx installato
  const dir = process.argv[2] || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mixxx', 'controllers');
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.midi.xml'));
    let ok = 0, tot = 0, mapped = 0, withPlay = 0;
    const errors = [], byName = {};
    for (const f of files) {
      try {
        const t = M.importMixxx(fs.readFileSync(path.join(dir, f), 'utf8'));
        ok++; tot += t.stats.total; mapped += t.stats.mapped;
        if (Object.values(t.map).includes('A.play') && Object.values(t.map).includes('B.play')) withPlay++;
        byName[f] = t;
      } catch (e) { errors.push(`${f}: ${e.message}`); }
    }
    check(errors.length === 0, `tutte le ${files.length} mappe MIDI di Mixxx si leggono`, errors.slice(0, 5));
    console.log(`    controlli tradotti: ${mapped} su ${tot} (${Math.round((100 * mapped) / tot)} %); mappe con PLAY su entrambi i deck: ${withPlay} su ${ok}`);
    const ip = byName['Hercules_DJControl_Inpulse_300.midi.xml'];
    if (ip) {
      const ids = new Set(Object.values(ip.map));
      const need = ['A.play', 'B.play', 'A.cue', 'B.cue', 'A.sync', 'A.hp', 'A.jog', 'B.jog', 'A.fader', 'xf', 'A.tempo', 'A.hotcue.1', 'B.sliploop.4'];
      check(need.every((x) => ids.has(x)), 'Hercules Inpulse 300: play, cue, sync, cuffia, jog (script), fader, crossfader, tempo, hot cue, slip loop', { mancano: need.filter((x) => !ids.has(x)), tradotti: `${ip.stats.mapped}/${ip.stats.total}`, luci: ip.leds.length });
      check(ip.map['n2.7'] === 'A.play', 'Inpulse 300: PLAY del deck A è la nota 7 sul canale 2 (come nella mappa Mixxx)');
    }
    const pio = Object.keys(byName).find((f) => /DDJ-400/i.test(f));
    if (pio) {
      const ids = new Set(Object.values(byName[pio].map));
      check(['A.play', 'B.play', 'A.cue', 'A.jog'].every((x) => ids.has(x)), `${pio}: play, cue e jog`, { tradotti: `${byName[pio].stats.mapped}/${byName[pio].stats.total}` });
    }
  } else console.log(`--  Mixxx non installato (${dir}): saltate le mappe vere`);

  if (failed) { console.error(`${failed} verifiche fallite`); process.exit(1); }
  console.log('Tutti i test delle mappe Mixxx superati');
})();
