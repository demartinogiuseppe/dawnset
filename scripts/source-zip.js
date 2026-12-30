'use strict';
// Zip del sorgente accanto all'installer (GPL v2, sez. 3a: chi riceve Dawnset riceve anche il sorgente della
// stessa versione). Lo lancia `npm run dist` prima di electron-builder: con modifiche non salvate si ferma, perché
// lo zip (fatto da HEAD) non corrisponderebbe all'installer (fatto dai file così come sono).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// git(args) → testo d'uscita; nelle prove è finto
function sourceZip({ git, root, version }) {
  if (git(['status', '--porcelain', '--untracked-files=no']).trim())
    throw new Error("ci sono modifiche non salvate: lo zip del sorgente non corrisponderebbe all'installer. Salvale con un commit e rilancia");
  const out = path.join(root, 'dist', `Dawnset-${version}-sorgente.zip`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  git(['archive', '--format=zip', `--prefix=dawnset-${version}/`, '-o', out, 'HEAD']);
  return out;
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  try {
    const out = sourceZip({ git: (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }), root, version });
    console.log(`sorgente: ${path.relative(root, out)}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

module.exports = { sourceZip };
