'use strict';
// Ogni file .js della cartella principale richiesto da un altro (require('./x')) deve finire nell'installazione:
// se manca da "files" in package.json, Dawnset installato non parte.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const files = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
const packed = new Set(['main.js']);
const todo = ['main.js'];
while (todo.length) {
  const src = fs.readFileSync(path.join(root, todo.pop()), 'utf8');
  for (const m of src.matchAll(/require\('\.\/([^'/]+?)(?:\.js)?'\)/g)) {
    const f = m[1] + '.js';
    if (!packed.has(f)) { packed.add(f); todo.push(f); }
  }
}
for (const f of packed) assert.ok(files.includes(f), `${f} manca da "files" in package.json: l'installazione non partirebbe`);
console.log('ok');

// key lock con Signalsmith Stretch (MIT): nel motore non c'è più Rubber Band (GPL) e le note citano chi c'è
const exe = fs.readFileSync(path.join(root, 'native', 'build', 'dawnset-audio.exe')).toString('latin1');
assert.ok(!/RubberBand/.test(exe), 'il motore contiene ancora Rubber Band');
const notices = fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
assert.ok(/Signalsmith Stretch/.test(notices) && !/Rubber Band/.test(notices), 'THIRD_PARTY_NOTICES.md: Signalsmith sì, Rubber Band no');
assert.ok(!fs.existsSync(path.join(root, 'native', 'third_party', 'rubberband-4.0.0')), 'sorgente di Rubber Band ancora nel progetto');
console.log('motore senza Rubber Band: ok');
