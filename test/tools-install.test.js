// Test dell'installazione di ffmpeg senza rete (yt-dlp non si installa più): pacchetto buono, scaricato male, interrotto, annullato, versioni.
const assert = require('assert');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const X = require('../tools-install.js');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-inst-è ñ '));
  const put = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };
  const TAR = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  const pack = (name, files) => {
    const d = path.join(root, `zip-${name}`);
    for (const f of files) put(path.join(d, f));
    execFileSync(TAR, ['-a', '-cf', '../p.zip', '*'], { cwd: d, shell: false });
    return fs.readFileSync(path.join(root, 'p.zip'));
  };
  const web = (body, status = 200) => async (_url, { signal } = {}) => { signal?.throwIfAborted(); return new Response(body, { status }); };
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const dir = path.join(root, 'tools'), signal = new AbortController().signal, run = async () => '';
  const go = (name, zip, o = {}) => X.install({ dir, name, fetch: web(zip), say: () => {}, signal, run, release: { version: '2', url: 'x', sha256: sha(zip) }, ...o });
  const clean = () => assert.deepStrictEqual(fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('scarico')) : [], [], 'niente scaricamenti a metà');

  const ff = pack('ff', ['ffmpeg-2/bin/ffmpeg.exe', 'ffmpeg-2/bin/ffplay.exe', 'ffmpeg-2/bin/ffprobe.exe', 'ffmpeg-2/LICENSE', 'ffmpeg-2/doc/a.html']);
  assert.strictEqual(X.own(dir, 'ffmpeg'), null);
  const said = [];
  assert.strictEqual(await go('ffmpeg', ff, { say: (mb, t) => said.push(t) }), '2');
  assert.strictEqual(X.own(dir, 'ffmpeg'), path.join(dir, 'ffmpeg-2', 'bin/ffmpeg.exe'));
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'ffmpeg-2')).sort(), ['LICENSE', 'bin']);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'ffmpeg-2', 'bin')).sort(), ['ffmpeg.exe', 'ffprobe.exe']);
  assert.ok(said.includes('Scarico ffmpeg') && said.includes('Installo ffmpeg'));
  clean();
  console.log('ffmpeg installato, solo quello che serve: OK');

  // una versione più nuova di ffmpeg; il yt-dlp che Dawnset installava una volta resta: è dell'utente e Dawnset non lo tocca
  await go('ffmpeg', ff, { release: { version: '3', url: 'x', sha256: sha(ff) } });
  assert.ok(X.own(dir, 'ffmpeg').includes('ffmpeg-3'), 'si usa il più recente');
  put(path.join(dir, 'yt-dlp-2026.12.12', 'yt-dlp.exe'));
  put(path.join(dir, 'scarico-ffmpeg', 'a.zip'));
  await X.clean(dir);
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['ffmpeg-3', 'yt-dlp-2026.12.12'], 'all\'avvio via le versioni superate, il vecchio yt-dlp resta');
  console.log('aggiornamento e pulizia: OK');

  const bad = path.join(root, 'bad'), rel = { version: '4', url: 'x', sha256: sha(ff) }, no = (o, re) => assert.rejects(go('ffmpeg', ff, { dir: bad, release: rel, ...o }), re);
  await no({ release: { ...rel, sha256: '0'.repeat(64) } }, /scaricato male/);
  await no({ fetch: web('', 404) }, /404/);
  await no({ fetch: async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); } }, /connessione a Internet/);
  await no({ run: async () => { throw new Error('EPERM'); } }, /non parte su questo PC/);
  const ctl = new AbortController(); ctl.abort();
  await no({ signal: ctl.signal }, (e) => e.name === 'AbortError');
  assert.deepStrictEqual(fs.readdirSync(bad), [], 'dopo un errore non resta niente');
  console.log('errori e annullamento: OK');

  // yt-dlp non si scarica più: l'utente sceglie il suo nelle impostazioni
  assert.ok(!('yt-dlp' in X.TOOLS), 'yt-dlp non è tra i programmi che Dawnset installa');
  assert.strictEqual(X.latestYtdlp, undefined);
  console.log('yt-dlp non più installato da Dawnset: OK');
  fs.rmSync(root, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
