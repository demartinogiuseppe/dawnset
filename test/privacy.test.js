// Niente collegamenti che l'utente non ha chiesto: il correttore ortografico di Electron è spento (potrebbe scaricare
// i dizionari dai server di Google). Le finestre aperte dalla principale ne ereditano le impostazioni. Uso: node test/privacy.test.js
const fs = require('fs');
const path = require('path');

let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

const prefs = [...main.matchAll(/webPreferences:\s*\{([^}]*)\}/g)].map((m) => m[1]);
check('main.js ha le impostazioni della finestra principale', prefs.length >= 1, prefs.length);
check('correttore ortografico spento in ogni finestra', prefs.length && prefs.every((p) => /spellcheck:\s*false/.test(p)), prefs);

// l'informativa: c'è, è nell'app, si apre dalle impostazioni
const root = path.join(__dirname, '..');
const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
const privacy = read('PRIVACY.md'), pkg = JSON.parse(read('package.json')), settings = read('renderer/js/settings.js');
check('PRIVACY.md esiste', privacy.length > 500, privacy.length);
check('PRIVACY.md è tra i file dell\'app installata', pkg.build.files.includes('PRIVACY.md'));
check('main.js lascia leggere PRIVACY.md all\'interfaccia', /about:read[^\n]*PRIVACY\.md/.test(main));
check('Impostazioni → Informazioni e licenze: tasto Privacy che apre PRIVACY.md', /id="set-privacy"/.test(settings) && /#set-privacy[^\n]*showText\([^\n]*'PRIVACY\.md'/.test(settings));
check('README rimanda a PRIVACY.md', /PRIVACY\.md/.test(read('README.md')));

// ogni dominio raggiungibile nominato nel codice dell'app compare nell'informativa
const appFiles = ['main.js', 'preload.js', 'updater.js', 'stems-install.js', 'tools-install.js', 'streaming-main.js', 'ytdlp-choice.js', 'tools/stems.py', 'renderer/index.html']
  .concat(fs.readdirSync(path.join(root, 'renderer', 'js')).filter((f) => f.endsWith('.js') && f !== 'selftest.js').map((f) => `renderer/js/${f}`));
const domains = new Set();
for (const f of appFiles) for (const m of read(f).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
  const host = m[1].toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === 'www.w3.org') continue;
  domains.add(host.split('.').slice(-2).join('.'));
}
const missing = [...domains].filter((d) => !privacy.toLowerCase().includes(d));
check(`l'informativa nomina ogni dominio del codice (${[...domains].sort().join(', ')})`, domains.size > 3 && !missing.length, missing);

// versione inglese, mostrata in tutte le lingue diverse dall'italiano: stesse sezioni, stessa data, stessi domini
const en = read('PRIVACY.en.md');
const heads = (s) => (s.match(/^## \d\./gm) || []).join();
check('PRIVACY.en.md esiste, con le stesse sezioni numerate', en.length > 500 && heads(en) === heads(privacy), { it: heads(privacy), en: heads(en) });
check('PRIVACY.en.md ha la stessa data di aggiornamento', /28 dicembre 2026/.test(privacy) && /December 28, 2026/.test(en));
const missingEn = [...domains].filter((d) => !en.toLowerCase().includes(d));
check('anche l\'informativa inglese nomina ogni dominio', !missingEn.length, missingEn);
check('PRIVACY.en.md è tra i file dell\'app installata', pkg.build.files.includes('PRIVACY.en.md'));
check('main.js lascia leggere PRIVACY.en.md all\'interfaccia', /about:read[^\n]*PRIVACY\.en\.md/.test(main));
check('in italiano si apre PRIVACY.md, nelle altre lingue PRIVACY.en.md', /#set-privacy[^\n]*currentLang\(\) === 'it' \? 'PRIVACY\.md' : 'PRIVACY\.en\.md'/.test(settings));

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\nprivacy: tutto OK');
