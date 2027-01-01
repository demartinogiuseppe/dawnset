// Scelte per la pubblicazione su GitHub: autore e descrizione nel pacchetto, aggiornamenti accesi, appunti di lavoro
// (docs/) fuori dallo zip del sorgente e dal repository pubblico. Uso: node test/pubblicazione.test.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

const pkg = JSON.parse(read('package.json'));
check('package.json: autore «G. De Martino»', pkg.author === 'G. De Martino', pkg.author);
check('package.json: descrizione con i quattro deck', /software DJ a quattro deck/.test(pkg.description) && !/due deck/.test(pkg.description), pkg.description);
check('versione 1.0.0, niente beta', pkg.version === '1.0.0', pkg.version);
check('aggiornamenti accesi (RELEASES_PUBLIC = true)', /^const RELEASES_PUBLIC = true;$/m.test(read('updater.js')));
check('.gitattributes: docs/ export-ignore', /^docs\/ export-ignore$/m.test(read('.gitattributes')));

// git archive (zip del sorgente e repository pubblico) con gli attributi della copia di lavoro: niente docs/
const list = execFileSync('git', ['archive', '--worktree-attributes', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
const names = [];
for (let off = 0; off + 512 <= list.length;) {
  const name = list.toString('utf8', off, off + 100).replace(/\0.*$/s, '');
  if (!name) break;
  const size = parseInt(list.toString('ascii', off + 124, off + 136).replace(/\0.*$/s, '').trim() || '0', 8);
  names.push(name);
  off += 512 + Math.ceil(size / 512) * 512;
}
check('git archive non contiene docs/', names.length > 50 && !names.some((n) => n.startsWith('docs/')), names.filter((n) => n.startsWith('docs/')).slice(0, 3));
check('git archive contiene README, LICENSE e il motore', ['README.md', 'LICENSE', 'native/engine/engine.cpp'].every((f) => names.includes(f)));

// file che non servono a compilare né a usare Dawnset: fuori dallo zip del sorgente (media/ va solo nel repository)
const attrs = read('.gitattributes').split(/\r?\n/);
for (const p of ['native/spike/', 'grafica/icone/', 'grafica/tavola-icone.png', 'media/']) {
  check(`.gitattributes esclude ${p}`, attrs.includes(`${p} export-ignore`));
  check(`git archive non contiene ${p}`, !names.some((n) => n.startsWith(p)));
}
check('git archive contiene grafica/genera.py (il sorgente dell\'icona)', names.includes('grafica/genera.py'));

// video nel README: file in media/, sotto i 10 MB per l'allegato di GitHub
const mp4 = path.join(root, 'media/dawnset-promo.mp4');
check('media/dawnset-promo.mp4 c\'è ed è sotto i 10 MB', fs.existsSync(mp4) && fs.statSync(mp4).size < 10000000, fs.existsSync(mp4) ? fs.statSync(mp4).size : 0);
check('media/CREDITS.md c\'è', fs.existsSync(path.join(root, 'media/CREDITS.md')));
const credits = fs.existsSync(path.join(root, 'media/CREDITS.md')) ? read('media/CREDITS.md') : '';
check('CREDITS: musica di Lily J (Mixkit), video fuori dalla GPL', /House Vibez/.test(credits) && /Lily J/.test(credits) && credits.includes('**not** covered by the GNU GPL'));
const head = read('README.md').split('## Getting started')[0];
// GitHub mostra il lettore solo per un allegato (user-attachments) scritto da solo su una riga
check('README: video con il lettore di GitHub, prima di «Getting started»', /^https:\/\/github\.com\/user-attachments\/assets\/0511fd63-c43c-494b-86bc-6cb3767d4ac3$/m.test(head));
check('README: crediti della musica accanto al video', /House Vibez/.test(head) && head.includes('media/CREDITS.md'));
check('README: link al canale YouTube prima di «Getting started»', head.includes('(https://www.youtube.com/@DawnsetDJ)'));

if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
console.log('\npubblicazione: tutto OK');
