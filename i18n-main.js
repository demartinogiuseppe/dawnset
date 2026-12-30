// Lingue per main.js: stesso dizionario dell'interfaccia (renderer/i18n/<lingua>.json, chiave = frase italiana).
// tm('Resta aperto') dà la traduzione, o la frase italiana se manca. Vedi renderer/js/i18n.js.
const fs = require('fs');
const path = require('path');

// numero di lingua di Windows (LANGID) scritto dall'installatore: la lingua principale sono i 10 bit bassi
const WIN = { 0x10: 'it', 0x09: 'en', 0x0a: 'es', 0x0c: 'fr', 0x07: 'de' };
function langFromWindowsId(id) {
  const n = /^\d+$/.test(String(id ?? '').trim()) ? parseInt(id, 10) : 0;
  return n > 0 ? WIN[n & 0x3ff] || '' : '';
}
// la lingua scelta nell'installazione (build/installer.nsh la scrive accanto all'app), o '' se non c'è
function installerLang(resourcesPath) {
  try { return langFromWindowsId(fs.readFileSync(path.join(resourcesPath, 'lingua-installazione.txt'), 'utf8')); } catch { return ''; }
}

let lang = 'it', dict = {};
function setMainLang(code, dir) {
  lang = code;
  dict = {};
  if (code && code !== 'it') try { dict = JSON.parse(fs.readFileSync(path.join(dir, `${code}.json`), 'utf8')); } catch { /* senza file: italiano */ }
}
const mainLang = () => lang;
function tm(it, vars) {
  const s = Object.prototype.hasOwnProperty.call(dict, it) ? dict[it] : it;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

module.exports = { langFromWindowsId, installerLang, setMainLang, mainLang, tm };
