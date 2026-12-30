// Test dell'installazione degli STEMS senza rete: scelta di PyTorch, ripresa, ripiego sul processore, errori.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const X = require('../stems-install.js');

(async () => {
  const pick = (s) => X.pickTorch(s).build;
  assert.strictEqual(pick('NVIDIA GeForce RTX 2070 SUPER, 7.5, 595.97\r\n'), 'cu126');
  assert.strictEqual(pick('NVIDIA GeForce GTX 1060, 6.1, 560.10'), 'cu126');
  assert.strictEqual(pick('NVIDIA GeForce RTX 5070, 12.0, 595.97'), 'cu128');
  assert.strictEqual(pick('NVIDIA GeForce GT 710, 3.5, 475.14'), 'cpu');
  assert.strictEqual(pick(''), 'cpu');
  assert.deepStrictEqual(X.pickTorch('NVIDIA GeForce GTX 1060, 6.1, 472.12'), { build: 'cpu', gpu: 'NVIDIA GeForce GTX 1060', oldDriver: true });
  assert.strictEqual(X.pickTorch('NVIDIA GeForce GT 710, 3.5, 560.1\nNVIDIA GeForce RTX 3060, 8.6, 560.1').gpu, 'NVIDIA GeForce RTX 3060');
  console.log('scelta della versione per la scheda video: OK');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stems-inst-'));
  const signal = new AbortController().signal;
  // un'installazione interrotta con Python già pronto: pip e la separazione di prova sono finti
  const make = (name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, 'python'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'python', 'python.exe'), '');
    fs.writeFileSync(path.join(dir, 'installazione-in-corso'), '');
    return dir;
  };
  const fake = (o = {}) => {
    const calls = [];
    const run = async (_cmd, args, onLine) => {
      if (args[1] !== 'pip') {   // stems.py <ingresso> <uscita>
        const dev = o.devices ? o.devices.shift() : 'cuda';
        if (dev instanceof Error) throw dev;
        fs.writeFileSync(args[2], Buffer.alloc((fs.statSync(args[1]).size / 8) * 12));
        return `P 1.000\nOK 1.0 ${dev}\n`;
      }
      calls.push(args[args.length - 1]);
      for (const l of o.lines || []) onLine(l);
      if (o.fail) throw new Error('ERROR: No matching distribution found');
      onLine('Progress 50000000 of 100000000');
      onLine('Installing collected packages: x');
      return '';
    };
    return { calls, run };
  };
  const go = (dir, f, build = 'cu126', says = []) => X.install({ dir, build, signal, script: 'stems.py', fetch: async () => { throw new Error('niente rete'); }, run: f.run, say: (p, t) => says.push([p, t]) });

  let dir = make('a'), f = fake(), says = [];
  assert.ok(X.partial(dir) && !X.ready(dir), 'interrotta: non è pronta');
  assert.deepStrictEqual(await go(dir, f, 'cu126', says), { device: 'cuda' });
  assert.ok(X.ready(dir) && !fs.existsSync(path.join(dir, 'temp')), 'finita: pronta, senza file temporanei');
  assert.strictEqual(f.calls[0], 'torch==2.11.0+cu126');
  assert.ok(says.some(([, t]) => t.endsWith('50 di 100 MB')) && says.every(([p], i) => !i || p >= says[i - 1][0]), 'avanzamento che non torna indietro: ' + JSON.stringify(says));

  dir = make('b'); f = fake({ devices: [new Error('CUDA error: no kernel image'), 'cpu'] });
  assert.deepStrictEqual(await go(dir, f), { device: 'cpu' });
  assert.ok(f.calls.includes('torch==2.11.0+cpu'), 'scheda video non adatta: passa al processore');

  dir = make('c'); f = fake({ fail: true, lines: ['WARNING: Retrying after connection broken by NewConnectionError'] });
  await assert.rejects(go(dir, f), /connessione a Internet/);
  assert.ok(X.partial(dir) && !X.ready(dir), 'dopo un errore si può riprendere');
  await assert.rejects(go(make('d'), fake({ fail: true, lines: ['ERROR: [Errno 28] No space left on device'] })), /disco è pieno/);
  await assert.rejects(go(make('e'), fake({ fail: true })), /No matching distribution/);

  dir = path.join(root, 'f'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'tesi.doc'), 'x');
  await assert.rejects(go(dir, fake()), /contiene già altro/);
  assert.ok(!X.partial(dir) && fs.existsSync(path.join(dir, 'tesi.doc')), 'una cartella di altri non si tocca');
  await assert.rejects(go(path.join(root, 'g'), fake(), 'cpu'), /connessione a Internet/, 'Python non scaricabile');
  fs.rmSync(root, { recursive: true, force: true });
  console.log('installazione, ripresa, ripiego ed errori: OK');
})().catch((e) => { console.error(e); process.exit(1); });
