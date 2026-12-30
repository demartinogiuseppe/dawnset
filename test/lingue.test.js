// Prova delle lingue: scelta della lingua, traduzione (renderer/js/i18n.js e i18n-main.js), file di lingua completi.
// La chiave è la frase italiana: ogni t('…') e tm('…') con testo fisso deve avere la traduzione in tutti i file.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };
const LANG_FILES = ['en', 'es', 'fr', 'de'];

(async () => {
  let i18n = {};
  try { i18n = await import('../renderer/js/i18n.js'); } catch (e) { check('renderer/js/i18n.js si carica', false, e.message); }
  const { pickLang = () => 'manca', langFromWindowsId = () => 'manca', t = () => 'manca', setDictionary = () => {}, translateDom = () => {}, LANGS = [] } = i18n;

  // scelta della lingua: impostazioni, poi installazione (numero di Windows), poi Windows, poi inglese
  check('cinque lingue: italiano, inglese, spagnolo, francese, tedesco', LANGS.map((l) => l[0]).join() === 'it,en,es,fr,de', LANGS);
  check('vince la lingua delle impostazioni', pickLang({ saved: 'fr', installer: '1031', system: 'es-ES' }) === 'fr');
  check('senza impostazioni: quella dell\'installazione', pickLang({ saved: undefined, installer: '1031', system: 'es-ES' }) === 'de');
  check('impostazione strana: si passa oltre', pickLang({ saved: 'xx', installer: '', system: 'es-ES' }) === 'es');
  check('senza installazione: quella di Windows', pickLang({ system: 'it-IT' }) === 'it');
  check('lingua di Windows che non c\'è: inglese', pickLang({ system: 'pt-BR' }) === 'en');
  check('niente di niente: inglese', pickLang({}) === 'en');
  const ids = { 1040: 'it', 2064: 'it', 1033: 'en', 2057: 'en', 3082: 'es', 1034: 'es', 1036: 'fr', 3084: 'fr', 1031: 'de', 3079: 'de', 1046: '', abc: '', 0: '' };
  check('numeri di lingua di Windows (anche le varianti: inglese UK, tedesco austriaco…)', Object.entries(ids).every(([id, c]) => langFromWindowsId(id) === c), Object.keys(ids).map((id) => [id, langFromWindowsId(id)]));
  let main = {};
  try { main = require('../i18n-main.js'); } catch (e) { check('i18n-main.js si carica', false, e.message); }
  check('main legge i numeri di Windows allo stesso modo', !!main.langFromWindowsId && Object.keys(ids).every((id) => main.langFromWindowsId(id) === langFromWindowsId(id)));

  // traduzione
  setDictionary('it', {});
  check('italiano: la frase resta com\'è, con i segnaposto riempiti', t('Il deck {d} suona', { d: 'A' }) === 'Il deck A suona');
  setDictionary('en', { 'Il deck {d} suona': 'Deck {d} is playing', Lingua: 'Language' });
  check('inglese: tradotta, con i segnaposto', t('Il deck {d} suona', { d: 'B' }) === 'Deck B is playing');
  check('frase senza traduzione: resta in italiano', t('Mai vista') === 'Mai vista');
  check('segnaposto senza valore: resta scritto', t('Il deck {d} suona') === 'Deck {d} is playing');
  // testi fissi della pagina: nodi di testo e attributi title / placeholder / aria-label
  const text = (v) => ({ nodeType: 3, nodeValue: v });
  const el = (tag, attrs, kids = []) => ({ nodeType: 1, tagName: tag, attrs: { ...attrs }, childNodes: kids, getAttribute(n) { return this.attrs[n] ?? null; }, setAttribute(n, v) { this.attrs[n] = v; } });
  const label = text('  Lingua  '), other = text('Altro'), btn = el('BUTTON', { title: 'Lingua' }, [label]), script = el('SCRIPT', {}, [text('Lingua')]);
  const page = el('BODY', {}, [btn, other, script]);
  translateDom(page);
  check('pagina: testo tradotto tenendo gli spazi intorno', label.nodeValue === '  Language  ', label.nodeValue);
  check('pagina: attributo title tradotto', btn.attrs.title === 'Language');
  check('pagina: testo senza traduzione e script non toccati', other.nodeValue === 'Altro' && script.childNodes[0].nodeValue === 'Lingua');
  main.setMainLang && main.setMainLang('en', path.join(root, 'renderer', 'i18n'));
  check('main: tm traduce con il file inglese', !!main.tm && main.tm('Resta aperto') !== 'Resta aperto', main.tm && main.tm('Resta aperto'));
  main.setMainLang && main.setMainLang('it', path.join(root, 'renderer', 'i18n'));
  check('main: in italiano tm lascia la frase', !!main.tm && main.tm('Resta aperto') === 'Resta aperto');

  // file di lingua: JSON validi, stesse frasi, stessi segnaposto, niente vuoti
  const dicts = {};
  for (const l of LANG_FILES) {
    try { dicts[l] = JSON.parse(read(`renderer/i18n/${l}.json`)); } catch (e) { dicts[l] = {}; check(`renderer/i18n/${l}.json è JSON valido`, false, e.message); }
  }
  const keys = Object.keys(dicts.en);
  check('ci sono frasi tradotte', keys.length > 50, keys.length);
  for (const l of LANG_FILES.slice(1)) {
    const k = Object.keys(dicts[l]);
    check(`${l}: stesse frasi dell'inglese`, k.length === keys.length && keys.every((x) => x in dicts[l]), { mancano: keys.filter((x) => !(x in dicts[l])).slice(0, 5), inPiu: k.filter((x) => !(x in dicts.en)).slice(0, 5) });
  }
  const ph = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const l of LANG_FILES) {
    const bad = Object.entries(dicts[l]).filter(([k, v]) => typeof v !== 'string' || !v.trim() || ph(k) !== ph(v)).map(([k]) => k);
    check(`${l}: ogni traduzione c'è e ha gli stessi segnaposto`, bad.length === 0, bad.slice(0, 5));
  }

  // ogni t('…') / tm('…') con testo fisso ha la traduzione (nei file già passati alle lingue)
  const used = new Set();
  const scan = (file, fn) => {
    const src = read(file);
    const re = new RegExp(`\\b${fn}\\(\\s*(['"\`])((?:\\\\.|(?!\\1).)*)\\1`, 'g');
    for (const m of src.matchAll(re)) if (!m[2].includes('${')) used.add(m[2].replace(/\\(['"`\\])/g, '$1'));
  };
  for (const f of fs.readdirSync(path.join(root, 'renderer', 'js'))) if (f.endsWith('.js') && f !== 'i18n.js') scan(`renderer/js/${f}`, 't');
  scan('main.js', 'tm');
  const missing = [...used].filter((k) => !LANG_FILES.every((l) => k in dicts[l]));
  check('ogni frase usata con t( o tm( è in tutti i file di lingua', missing.length === 0, missing.slice(0, 10));
  // testi fissi di index.html nella barra in alto: tutti tradotti
  const html = read('renderer/index.html');
  const top = html.slice(html.indexOf('<header id="topbar">'), html.indexOf('</header>'));
  const topTexts = [...top.matchAll(/title="([^"]+)"/g)].map((m) => m[1]).concat([...top.matchAll(/>([^<>]*[a-zà-ù][^<>]*)</gi)].map((m) => m[1].trim()).filter((s) => s && !/^(DAWN|SET|DECK|REC|[0-9]+)$/.test(s)));
  const topMissing = topTexts.filter((s) => !LANG_FILES.every((l) => s.replace(/&#39;/g, "'") in dicts[l]));
  check('barra in alto: ogni testo e ogni suggerimento ha la traduzione', topMissing.length === 0, topMissing.slice(0, 6));
  // parte 2: tutta la pagina (maniglie, schede); sigle e nomi uguali in ogni lingua restano fuori
  const body = html.slice(html.indexOf('<body'));
  const SAME = /^(DAWN|SET|DECK|REC|[A-D]|YouTube|Audius|Jamendo|Sampler|Sequencer|SAMPLER|VIDEO|[0-9]+)$/;
  const pageTexts = [...body.matchAll(/(?:title|placeholder|aria-label)="([^"]+)"/g)].map((m) => m[1])
    .concat([...body.matchAll(/>([^<>]*[a-zà-ù][^<>]*)</gi)].map((m) => m[1].trim()).filter((s) => s && !SAME.test(s)));
  const pageMissing = [...new Set(pageTexts)].filter((s) => !LANG_FILES.every((l) => s.replace(/&#39;/g, "'") in dicts[l]));
  check('index.html: ogni testo e ogni suggerimento ha la traduzione', pageMissing.length === 0, pageMissing.slice(0, 6));

  // avvio, installatore, impostazioni
  check('index.html parte da boot.js', /<script type="module" src="js\/boot\.js"><\/script>/.test(html));
  const pkg = JSON.parse(read('package.json'));
  check('installatore: chiede la lingua fra le cinque', pkg.build.nsis.displayLanguageSelector === true && JSON.stringify(pkg.build.nsis.installerLanguages) === JSON.stringify(['it_IT', 'en_US', 'es_ES', 'fr_FR', 'de_DE']) && pkg.build.nsis.include === 'build/installer.nsh');
  check('installatore: scrive la lingua scelta in resources/lingua-installazione.txt', /customInstall[\s\S]*lingua-installazione\.txt[\s\S]*\$LANGUAGE/.test(fs.existsSync(path.join(root, 'build/installer.nsh')) ? read('build/installer.nsh') : ''));
  // in silenzio (/S, aggiornamenti) nessuna finestra sceglie la lingua e $LANGUAGE vale la prima della lista (italiano): niente file, decide Windows
  check('installatore: in silenzio non scrive la lingua', /customInstall\s*\n\s*IfSilent (\w+)\s*\n\s*FileOpen[^\n]*\n\s*FileWrite[^\n]*\n\s*FileClose[^\n]*\n\s*\1:/.test(read('build/installer.nsh')));
  check('i file delle lingue e i18n-main.js vanno nel pacchetto', pkg.build.files.includes('i18n-main.js'));
  const set = read('renderer/js/settings.js');
  check('Impostazioni: casella Lingua con le cinque lingue', /id="set-lang"/.test(set) && /LANGS/.test(set));
  check('Impostazioni: al cambio si avvisa main e si ricarica', /api\.setLang\([^)]*true\)/.test(set));
  const pre = read('preload.js');
  check('preload: installerLang e setLang', /installerLang:.*'i18n:installer'/.test(pre) && /setLang:.*'ui:lang'/.test(pre));
  const mainJs = read('main.js');
  check('main: ricarica nel modo «ui» (la musica continua)', /'ui:lang'[\s\S]{0,400}uiReload = !!engine[\s\S]{0,200}reload\(\)/.test(mainJs));

  console.log(fails ? `${fails} prove non riuscite` : 'tutto OK');
  process.exit(fails ? 1 : 0);
})();
