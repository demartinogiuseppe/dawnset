// Lingue di Dawnset. La chiave è la frase italiana: t('Audio e impostazioni') dà la traduzione dal file della lingua
// (renderer/i18n/<lingua>.json, { "frase italiana": "traduzione" }), o la frase italiana se manca. Segnaposto con nome:
// t('Il deck {d} suona', { d: 'A' }). L'italiano non ha file. Lo stesso dizionario lo usa main.js (i18n-main.js).

export const LANGS = [['it', 'Italiano'], ['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch']];
const CODES = LANGS.map((l) => l[0]);
// lingua scelta nell'installazione: numero di lingua di Windows (LANGID); la lingua principale sono i 10 bit bassi
const WIN = { 0x10: 'it', 0x09: 'en', 0x0a: 'es', 0x0c: 'fr', 0x07: 'de' };
export function langFromWindowsId(id) {
  const n = /^\d+$/.test(String(id ?? '').trim()) ? parseInt(id, 10) : 0;
  return n > 0 ? WIN[n & 0x3ff] || '' : '';
}

// impostazioni, poi installazione, poi Windows (navigator.language), poi inglese
export function pickLang({ saved, installer, system } = {}) {
  if (CODES.includes(saved)) return saved;
  const fromInstaller = langFromWindowsId(installer);
  if (fromInstaller) return fromInstaller;
  const s = String(system || '').slice(0, 2).toLowerCase();
  return CODES.includes(s) ? s : 'en';
}

let lang = 'it', dict = {};
export function setDictionary(code, d) { lang = code; dict = d || {}; }
export const currentLang = () => lang;

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
export function t(it, vars) { return fill(Object.prototype.hasOwnProperty.call(dict, it) ? dict[it] : it, vars); }

// testi fissi della pagina (index.html): nodi di testo e attributi uguali a una chiave
const ATTRS = ['title', 'placeholder', 'aria-label'];
const has = (k) => Object.prototype.hasOwnProperty.call(dict, k);
export function translateDom(node) {
  if (node.nodeType === 3) {
    const key = node.nodeValue.trim();
    if (key && has(key)) node.nodeValue = node.nodeValue.replace(key, dict[key]);
    return;
  }
  if (node.nodeType !== 1 && node.nodeType !== 9) return;
  if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') return;
  if (node.nodeType === 1) for (const a of ATTRS) { const v = node.getAttribute(a); if (v && has(v)) node.setAttribute(a, dict[v]); }
  for (const c of [...(node.childNodes || [])]) translateDom(c);
}
