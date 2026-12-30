'use strict';
// Zip del sorgente accanto all'installer (GPL): stessa versione dell'installer, mai con modifiche non salvate.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sourceZip } = require('../scripts/source-zip.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dawnset-zip-'));
const calls = [];
const out = sourceZip({ git: (args) => { calls.push(args); return ''; }, root, version: '1.2.3' });
assert.strictEqual(out, path.join(root, 'dist', 'Dawnset-1.2.3-sorgente.zip'));
assert.deepStrictEqual(calls[0].slice(0, 2), ['status', '--porcelain'], 'prima si controlla che non ci siano modifiche');
assert.deepStrictEqual(calls[1], ['archive', '--format=zip', '--prefix=dawnset-1.2.3/', '-o', out, 'HEAD']);
assert.ok(fs.existsSync(path.join(root, 'dist')), 'la cartella dist esiste prima di git archive');
console.log('zip del sorgente: nome e comando giusti: OK');

const dirty = [];
assert.throws(() => sourceZip({ git: (args) => { dirty.push(args); return args[0] === 'status' ? ' M main.js\n' : ''; }, root, version: '1' }),
  /modifiche non salvate: lo zip del sorgente non corrisponderebbe all'installer/);
assert.strictEqual(dirty.length, 1, 'con modifiche non salvate niente git archive');
console.log('zip del sorgente: si ferma con modifiche non salvate: OK');

const dist = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).scripts.dist;
assert.ok(/^node scripts\/source-zip\.js && electron-builder/.test(dist), `npm run dist deve creare lo zip prima dell'installer: ${dist}`);
console.log('npm run dist crea lo zip prima dell\'installer: OK');
fs.rmSync(root, { recursive: true, force: true });
