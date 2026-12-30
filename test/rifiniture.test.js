// Rifiniture prima della pubblicazione: plurale di «battuta» dopo un numero variabile, README con i quattro deck,
// testi Markdown (componenti di terze parti, privacy) mostrati senza i segni del Markdown. Uso: node test/rifiniture.test.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ' ' + JSON.stringify(info)}`); if (!ok) fails++; };

(async () => {
  // «${n} battute» scritto fisso dà «1 battute» quando n vale 1
  const files = fs.readdirSync(path.join(root, 'renderer/js')).filter((f) => f.endsWith('.js') && f !== 'selftest.js');
  const fixed = files.flatMap((f) => read(`renderer/js/${f}`).split('\n').map((l, i) => ({ f, i: i + 1, l })))
    .filter(({ l }) => /\$\{[^}]+\} battute/.test(l)).map(({ f, i }) => `${f}:${i}`);
  check('nessun «${n} battute» senza accordo col numero', fixed.length === 0, fixed);

  const readme = read('README.md');
  check('il README non dice più «two-deck»', !/two-deck/i.test(readme));
  check('il README dice che i deck sono quattro', /four-deck/i.test(readme.split('\n')[2] || ''));

  const { mdToHtml } = await import('../renderer/js/md-text.js');
  const h = mdToHtml('# Titolo\n\nTesto con **grassetto** e `codice`.\n\n## Sezione\n\n- uno;\n- due <b>.\n\n```\nMIT  testo\n  rientrato\n```\n\nUltima riga\nsubito sotto');
  check('titoli # e ## diventano titoli', /<h3>Titolo<\/h3>/.test(h) && /<h4>Sezione<\/h4>/.test(h), h);
  check('**grassetto** e `codice` senza segni', /<strong>grassetto<\/strong>/.test(h) && /<code>codice<\/code>/.test(h) && !/\*\*|`/.test(h), h);
  check('elenco con - diventa elenco', /<ul><li>uno;<\/li><li>due &lt;b&gt;\.<\/li><\/ul>/.test(h), h);
  check('blocco ``` resta testo preformattato, con gli spazi', /<pre>MIT  testo\n  rientrato<\/pre>/.test(h), h);
  check('righe di un paragrafo vanno a capo', /<p>Ultima riga<br>subito sotto<\/p>/.test(h), h);
  check('niente HTML vero dal testo', !/<b>/.test(h), h);
  const h2 = mdToHtml('La versione *essentials* e 2 * 3.\n\n1. Disinstalla.\n2. Cancella.');
  check('*corsivo* senza asterischi, un * da solo resta', /<em>essentials<\/em>/.test(h2) && /2 \* 3/.test(h2), h2);
  check('elenco numerato diventa elenco numerato', /<ol><li>Disinstalla\.<\/li><li>Cancella\.<\/li><\/ol>/.test(h2), h2);
  for (const f of ['THIRD_PARTY_NOTICES.md', 'PRIVACY.md']) {
    const out = mdToHtml(read(f)).replace(/<pre>[\s\S]*?<\/pre>/g, '');
    check(`${f}: nessun segno del Markdown fuori dai blocchi di testo`, !/(^|>)\s*#|\*\*|`/m.test(out), out.match(/.{0,40}(\*\*|`|>\s*#).{0,40}/)?.[0]);
  }

  const set = read('renderer/js/settings.js');
  check('la finestra Informazioni usa mdToHtml per i file .md', /mdToHtml\(/.test(set) && /\.md/.test(set));
  // titolo doppio: la finestra mostra già il titolo, la prima riga del file non lo ripete
  const mt = await import('../renderer/js/md-text.js');
  const wt = mt.withoutTitle || ((t) => t);
  check('il titolo del file uguale a quello della finestra si toglie', wt('# Componenti di terze parti\n\nTesto', 'Componenti di terze parti') === 'Testo', wt('# Componenti di terze parti\n\nTesto', 'Componenti di terze parti'));
  check('un titolo diverso resta', wt('# Informativa sulla privacy di Dawnset\n\nTesto', 'Privacy').startsWith('# Informativa'));
  check('Componenti di terze parti: il file vero perde il titolo doppio', !/^#\s/.test(wt(read('THIRD_PARTY_NOTICES.md'), 'Componenti di terze parti').trimStart()));
  check('la finestra Informazioni toglie il titolo doppio', /withoutTitle\(text, title\)/.test(set));

  // finestra stretta: se la pagina non è larga quanto la finestra diviso lo zoom (pulsanti in alto tagliati), si rimette
  // lo zoom e si scrive nel registro
  const mainSrc = read('main.js');
  check('dopo il ridimensionamento si controlla la larghezza della pagina', /function checkZoom\(\)[\s\S]{0,600}executeJavaScript\('\[innerWidth, devicePixelRatio\]'/.test(mainSrc) && /setTimeout\(checkZoom/.test(mainSrc));
  check('se la pagina non torna: zoom rimesso e riga nel registro', /function checkZoom\(\)[\s\S]{0,1200}log\('finestra'[\s\S]{0,300}setZoomFactor/.test(mainSrc));
  check('finestra ridotta a icona o larga 0: nessun controllo (visto nel registro: «invece di 0»)', /function checkZoom\(\)[\s\S]{0,300}if \(!w \|\| win\.isMinimized\(\)\) return;/.test(mainSrc));
  const css = read('renderer/styles.css');
  check('barra in alto: lo stato cede spazio ai pulsanti', /\.top-status \{[^}]*min-width: 0/.test(css) && /\.top-actions \{[^}]*flex-shrink: 0/.test(css));

  if (fails) { console.log(`\n${fails} prove fallite`); process.exit(1); }
  console.log('\nrifiniture: tutto OK');
})();
