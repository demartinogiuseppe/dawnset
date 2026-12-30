// Avvio dell'interfaccia: prima la lingua, poi il resto. I moduli scrivono i loro testi appena caricati, quindi il
// dizionario deve esserci prima di importare app.js. Ordine della scelta: Impostazioni, installazione, Windows, inglese.
import { pickLang, langFromWindowsId, setDictionary, translateDom } from './i18n.js';

let saved;
try { saved = (JSON.parse(localStorage.getItem('ds.settings')) || {}).lang; } catch { /* impostazioni predefinite */ }
const api = window.api || {};
const installer = saved || !api.installerLang ? '' : await api.installerLang().catch(() => '');
const lang = pickLang({ saved, installer, system: navigator.language });
// la lingua dell'installazione resta quella scelta: un aggiornamento silenzioso non riscrive il file (build/installer.nsh)
if (!saved && langFromWindowsId(installer)) {
  try { localStorage.setItem('ds.settings', JSON.stringify({ ...(JSON.parse(localStorage.getItem('ds.settings')) || {}), lang })); } catch { /* resta quella del file */ }
}
let dict = {};
if (lang !== 'it') {
  try { dict = await (await fetch(`i18n/${lang}.json`)).json(); } catch (e) { console.error(`lingua ${lang} non caricata: ${e.message}`); }
}
setDictionary(lang, dict);
document.documentElement.lang = lang;
translateDom(document);
if (api.setLang) api.setLang(lang);
await import('./app.js');
