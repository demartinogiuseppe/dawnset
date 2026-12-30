// Cueline si chiama Dawnset: nome nel pacchetto, nell'interfaccia, nel README e nei file dell'app. "Cueline" resta solo
// dove serve a leggere dati e file del nome vecchio. Uso: node test/dawnset.test.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

const pkg = JSON.parse(read('package.json'));
check('package.json: name, productName, appId, installer', pkg.name === 'dawnset' && pkg.productName === 'Dawnset' && pkg.build.appId === 'app.dawnset'
  && pkg.build.nsis.artifactName === 'Dawnset-Setup-${version}.${ext}' && !/cueline/i.test(pkg.description), { name: pkg.name, productName: pkg.productName, appId: pkg.build.appId });
check('il motore si chiama dawnset-audio.exe', pkg.build.files.includes('native/build/dawnset-audio.exe') && fs.existsSync(path.join(root, 'native/build/dawnset-audio.exe'))
  && !fs.existsSync(path.join(root, 'native/build/cueline-audio.exe')) && /dawnset-audio\.exe/.test(read('native/build.bat')));
check('lo spostamento dei dati è tra i file dell\'app', pkg.build.files.includes('data-move.js'));
const html = read('renderer/index.html');
check('titolo e scritta in alto', /<title>Dawnset<\/title>/.test(html) && /DAWN<b>SET<\/b>/.test(html));

// righe che possono ancora nominare Cueline: compatibilità con i nomi vecchi
const compat = /CUELINE_|DECKSTATION|deckstation|cueline-midi|cueline-rec|'Cueline'\]|nome vecchio|nomi vecchi|si chiamava (Cueline|DeckStation)|used to be called Cueline/;
const appFiles = pkg.build.files.filter((f) => /\.(js|mjs|py|html|md)$/.test(f) && !f.includes('*') && f !== 'data-move.js')
  .concat(fs.readdirSync(path.join(root, 'renderer/js')).filter((f) => f.endsWith('.js')).map((f) => `renderer/js/${f}`))
  .concat(['native/build.bat', 'native/engine/engine.cpp', 'scripts/source-zip.js', 'Dawnset.bat', '.gitignore']);
const left = appFiles.flatMap((f) => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l })))
  .filter(({ l }) => /cueline/i.test(l) && !compat.test(l)).map(({ f, i }) => `${f}:${i}`);
check('nessun "Cueline" nei file dell\'app, nel README e nelle note', left.length === 0, left.slice(0, 40));

// in italiano Dawnset è maschile
const fem = appFiles.flatMap((f) => read(f).split('\n').map((l, i) => ({ f, i: i + 1, l })))
  .filter(({ l }) => /Dawnset[^.<:;]{0,30}\b(chiusa|pronta|aperta|installata|stessa|distribuita)\b|una sola Dawnset|Dawnset è stata/.test(l)).map(({ f, i }) => `${f}:${i}`);
check('Dawnset al maschile', fem.length === 0, fem);

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\nDawnset: tutto OK');
