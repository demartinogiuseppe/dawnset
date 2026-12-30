// Da dove viene il codice: il README dice che Dawnset è scritto con l'aiuto di un assistente di intelligenza artificiale
// e cosa ha fatto l'autore; quello che viene da altri progetti è nei Componenti di terze parti. Uso: node test/origine.test.js
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };
const root = path.join(__dirname, '..');
const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
const readme = read('README.md'), notices = read('THIRD_PARTY_NOTICES.md');

// la sezione del README (in inglese), prima della licenza
const sec = (readme.split(/^## How Dawnset was made\s*$/m)[1] || '').split(/^## /m)[0];
check('README: sezione «How Dawnset was made»', sec.length > 200, sec.length);
check('README: la sezione viene prima della Licenza', readme.indexOf('## How Dawnset was made') > 0 && readme.indexOf('## How Dawnset was made') < readme.indexOf('## License'));
check('README: nomina Claude di Anthropic e l\'intelligenza artificiale', /Claude/.test(sec) && /Anthropic/.test(sec) && /artificial intelligence/i.test(sec));
check('README: dice cosa ha fatto l\'autore (scelte e prove sulle console)', /choice|chose/i.test(sec) && /console/i.test(sec));

// il riverbero del motore usa i ritardi di Freeverb: va riconosciuto
check('motore: il riverbero è quello «stile Freeverb»', /Freeverb/.test(read('native/engine/engine.cpp')));
check('Componenti di terze parti: Freeverb nominato con la sua licenza', /Freeverb/.test(notices) && /pubblico dominio/i.test(notices));

// nessuna intestazione di copyright o licenza di altri nei file nostri (finirebbe senza riconoscimento)
const own = execSync('git ls-files', { cwd: root, encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(js|cpp|h|py|html|css)$/.test(f) && !f.startsWith('native/third_party/') && !f.startsWith('test/'));
const foreign = own.filter((f) => /Copyright\s*\(c\)|SPDX-License-Identifier|All rights reserved\.\s*$/im.test(read(f)));
check(`nessuna intestazione di licenza di altri nei ${own.length} file nostri`, own.length > 50 && !foreign.length, foreign);

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\norigine: tutto OK');
