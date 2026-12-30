// Marchi di altri: niente nomi di funzioni inventati da Pioneer come nomi di Dawnset, niente "ufficiale"
// sulla mappa dell'XDJ-RX3, avviso sui marchi nelle impostazioni. Uso: node test/marchi.test.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

const files = fs.readdirSync(path.join(root, 'renderer/js')).filter((f) => f.endsWith('.js') && f !== 'selftest.js')
  .map((f) => `renderer/js/${f}`).concat(['renderer/index.html', 'README.md']);
// righe che parlano del tasto fisico dell'RX3 possono nominarlo
const hits = (re, skip) => files.flatMap((f) => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l })))
  .filter(({ l }) => re.test(l) && !(skip && skip.test(l))).map(({ f, i }) => `${f}:${i}`);
const rx3Key = /tasto MASTER TEMPO dell'RX3|MASTER TEMPO button of the RX3/;   // il README è in inglese

check('nessun M.TEMPO o MASTER TEMPO come nome di Dawnset', hits(/M\.TEMPO|MASTER TEMPO/i, rx3Key).length === 0, hits(/M\.TEMPO|MASTER TEMPO/i, rx3Key));
check('nessun SOUND COLOR FX', hits(/SOUND COLOR FX/i).length === 0, hits(/SOUND COLOR FX/i));
check('nessuna mappa "ufficiale" (official nel README)', hits(/ufficiale|official/i).length === 0, hits(/ufficiale|official/i));
check('il pulsante del deck si chiama KEY LOCK', />KEY LOCK<\/button>/.test(read('renderer/js/deck-ui.js')));
check('la mappa dell\'RX3 si chiama «Pioneer XDJ-RX3 (mappa integrata)»', /name: 'Pioneer XDJ-RX3 \(mappa integrata\)'/.test(read('renderer/js/midi.js')));
const set = read('renderer/js/settings.js');
check('avviso sui marchi nelle impostazioni', /rispettivi proprietari/.test(set) && /non è affiliato/.test(set));
check('il README dice che il tasto MASTER TEMPO dell\'RX3 comanda il KEY LOCK', /MASTER TEMPO button of the RX3[^\n]*KEY LOCK/.test(read('README.md')));

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\nmarchi: tutto OK');
