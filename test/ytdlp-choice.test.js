'use strict';
// Test della scelta di yt-dlp fatta dall'utente: salvataggio, controllo della versione, proposta del file già sul PC.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadChoice, saveChoice, isYtdlpVersion, suggest, missingText, createOffers, runTimed, version } = require('../ytdlp-choice.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdlp-choice-è '));
const put = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); };

const f = path.join(root, 'yt-dlp.json');
assert.strictEqual(loadChoice(f), null, 'file assente: spento');
fs.writeFileSync(f, '{rovinato');
assert.strictEqual(loadChoice(f), null, 'file rovinato: spento');
saveChoice(f, 'C:\\x\\yt-dlp.exe');
assert.strictEqual(loadChoice(f), 'C:\\x\\yt-dlp.exe');
saveChoice(f, null);
assert.strictEqual(loadChoice(f), null);
console.log('scelta salvata e letta: OK');

assert.strictEqual(isYtdlpVersion('2026.12.12\n'), true);
assert.strictEqual(isYtdlpVersion('2026.12.12.232614\r\n'), true);
assert.strictEqual(isYtdlpVersion('v24.3.0'), false);
assert.strictEqual(isYtdlpVersion(''), false);
assert.strictEqual(isYtdlpVersion('39.2.7'), false, 'Dawnset stesso (Electron) non vale');
console.log('versione di yt-dlp riconosciuta: OK');

const tools = path.join(root, 'tools'), bin = path.join(root, 'bin'), none = path.join(root, 'niente');
assert.strictEqual(suggest({ toolsDir: none, pathDirs: [none] }), null);
put(path.join(bin, 'yt-dlp.exe'));
assert.strictEqual(suggest({ toolsDir: none, pathDirs: ['', none, bin] }), path.join(bin, 'yt-dlp.exe'), 'quello nel PATH');
put(path.join(tools, 'yt-dlp-2026.08.19', 'yt-dlp.exe'));
put(path.join(tools, 'yt-dlp-2026.12.12', 'yt-dlp.exe'));
fs.mkdirSync(path.join(tools, 'yt-dlp-2027.01.01'));   // cartella senza programma: non vale
assert.strictEqual(suggest({ toolsDir: tools, pathDirs: [bin] }), path.join(tools, 'yt-dlp-2026.12.12', 'yt-dlp.exe'), 'il più recente installato da Dawnset');
console.log('proposta del yt-dlp già sul PC: OK');

// cartella dei dati non scrivibile: un errore che si capisce, non uno muto
assert.throws(() => saveChoice(path.join(root, 'manca', 'yt-dlp.json'), 'C:\\x\\yt-dlp.exe'), /non riesco a salvare la scelta di yt-dlp/);
console.log('scelta non salvabile: errore chiaro: OK');

// yt-dlp sparito: se l'ha indicato la variabile, le impostazioni (bloccate) non servono
assert.match(missingText(true), /DAWNSET_YTDLP/);
assert.doesNotMatch(missingText(true), /impostazioni/);
assert.match(missingText(false), /impostazioni/);
console.log('yt-dlp sparito: messaggio giusto: OK');

// si salva solo un file che Dawnset stesso ha proposto (scelto nella finestra o trovato sul PC)
const offers = createOffers();
offers.add('C:\\X\\yt-dlp.exe');
offers.add(null);
assert.strictEqual(offers.has('c:\\x\\YT-DLP.exe'), true, 'maiuscole diverse');
assert.strictEqual(offers.has('C:\\x\\..\\x\\yt-dlp.exe'), true, 'stesso file');
assert.strictEqual(offers.has('C:\\y\\yt-dlp.exe'), false);
assert.strictEqual(offers.has(''), false);
assert.strictEqual(offers.has(null), false);
console.log('solo file proposti da Dawnset: OK');

(async () => {
  // un file che non è un programma, o che non c'è: nessuna versione, nessun errore
  const txt = path.join(root, 'brano.txt');
  fs.writeFileSync(txt, 'non sono un programma');
  assert.strictEqual(await version(txt), null);
  assert.strictEqual(await version(path.join(root, 'niente.exe')), null);
  console.log('versione di un file che non è yt-dlp: OK');

  // tempo scaduto: muore tutto l'albero, anche il processo figlio (yt-dlp.exe ne lancia uno)
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});console.log(c.pid);setInterval(()=>{},1000)";
  const t0 = Date.now();
  const r = await runTimed(process.execPath, ['-e', script], 1500);
  assert.ok(r.err, 'tempo scaduto: errore');
  assert.ok(Date.now() - t0 < 10000, 'non resta appeso');
  const kid = Number(String(r.out).trim());
  assert.ok(kid > 0, `pid del figlio letto: ${r.out}`);
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) { try { process.kill(kid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; } }
  assert.strictEqual(alive, false, 'il processo figlio è morto');
  const ok = await runTimed(process.execPath, ['-e', 'console.log("ciao")'], 15000);
  assert.strictEqual(ok.err, null);
  assert.strictEqual(String(ok.out).trim(), 'ciao');
  console.log('tempo scaduto: albero dei processi fermato: OK');
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
