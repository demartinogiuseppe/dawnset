// Spiegazioni della Learning mode: un testo per ogni tipo di mossa ("say" della scaletta), con i valori veri
// del passaggio (brani, BPM, tonalità, battute).
import { keyName, camelot } from './analysis-core.js';
import * as i18n from './i18n.js';   // «t» qui è il testo della mossa: le frasi passano per i18n.t

const bpm = (v) => (v ? v.toFixed(1) : '?');
const key = (k) => (k ? `${keyName(k)} (${camelot(k)})` : i18n.t('sconosciuta'));
const pct = (d) => (d == null ? '?' : (d * 100).toFixed(1));
const barsText = (n) => (n === 1 ? i18n.t('{n} battuta', { n }) : i18n.t('{n} battute', { n }));
// stili in cui i brani non suonano insieme (B parte al suo tempo, senza SYNC)
const DROP_STYLES = {
  brake: i18n.t('frenata e partenza'), cut: i18n.t('taglio secco'), backspin: 'backspin', loopRoll: i18n.t('loop che si stringe'),
  loopFilter: i18n.t('loop e filtro'), scratchIn: i18n.t('scratch d\'entrata'), scratchOut: i18n.t('scratch d\'uscita'), noiseRise: i18n.t('salita di rumore'),
  reverbOut: i18n.t('riverbero in uscita'), rollEcho: i18n.t('roll ed eco'),
};
const FRAC = { 0.5: '½', 0.25: '¼', 0.125: '⅛' };
// nomi degli stili sovrapposti e dell'eco, per la scelta di Auto
const AUTO_NAMES = { bassSwap: i18n.t('scambio dei bassi'), filter: i18n.t('filtro'), fixed: i18n.t('ricetta fissa'), stems: 'STEMS', echoOut: i18n.t('eco in uscita'), introLoop: i18n.t('loop dell\'intro') };

// nome breve dello stile di un passaggio, per la scritta sulla forma d'onda ("Auto → eco in uscita")
const STYLE_SHORT = { ...DROP_STYLES, ...AUTO_NAMES, flanger: i18n.t('passaggio con flanger') };
export function styleLabel(script) {
  return `${script.info.auto ? 'Auto → ' : ''}${STYLE_SHORT[script.style] || script.style}`;
}

// say: chiave della mossa; script: la scaletta; steps: le mosse di quel momento (per le battute delle rampe).
// Con MIXA ORA (info.soon) la preparazione dice perché il passaggio comincia prima.
export function explain(say, script, steps = []) {
  let t = explainMove(say, script, steps);
  const soon = script.info.soon, why = script.info.auto;
  if (say !== 'prep') return t;
  // stile Auto: quale stile ha scelto e perché (info.auto = la regola, vedi autoStyle)
  if (why) {
    const i = script.info, from = script.from, to = script.to;
    const name = AUTO_NAMES[script.style] || DROP_STYLES[script.style] || script.style;
    const v = { name, from, to, diff: pct(i.diff) };
    const because = {
      slower: i18n.t('Stile scelto da Auto: {name}, perché {to} va molto più piano di {from} ({diff}%): {from} frena fino a fermarsi e {to} riparte al suo tempo, così il cambio di velocità si sente voluto.', v),
      faster: i18n.t('Stile scelto da Auto: {name}, perché {to} va molto più veloce di {from} ({diff}%): il rumore che sale fa crescere la tensione e prepara il cambio di tempo.', v),
      unsure: i18n.t('Stile scelto da Auto: {name}, perché la struttura dei brani non è chiara, quindi uso il passaggio classico, il più sicuro.', v),
      stems: i18n.t('Stile scelto da Auto: {name}, perché le parti STEMS sono pronte su tutti e due i brani: è il passaggio più pulito, mai due voci o due bassi insieme.', v),
      key: i18n.t('Stile scelto da Auto: {name}, perché le tonalità di {from} e {to} non vanno d\'accordo: chiudo {from} con l\'eco, così i due brani non suonano insieme e non stonano.', v),
      shortIntro: i18n.t('Stile scelto da Auto: {name}, perché l\'intro di {to} è troppo corta per sovrapporlo ad {from}: la ripeto in loop finché serve.', v),
      default: i18n.t('Stile scelto da Auto: {name}, perché tempi e tonalità vanno d\'accordo: faccio il passaggio lungo, con lo scambio dei bassi.', v),
    }[why] || `${i18n.t('Stile scelto da Auto: {name}, perché', v)} `;
    t = { ...t, body: `${because} ${t.body}` };
  }
  // passaggio non diviso a metà (info.split): perché una parte è più corta
  const sp = script.info.split;
  if (sp) {
    const len = (n) => (n % 4 ? i18n.t('{n} battiti', { n }) : barsText(n / 4));
    const from = script.from, to = script.to;
    const why = sp.post < sp.pre
      ? i18n.t('{from} finisce poco dopo lo scambio dei bassi: dopo restano {left}, quindi lo sfumo in fretta, in {fade}.', { from, left: len(sp.post), fade: len(sp.post / 2) })
      : i18n.t('{to} ha poca intro prima dei suoi bassi: entra {early} prima dello scambio e sale in fretta, in {rise}.', { to, early: len(sp.pre), rise: len(sp.pre / 2) });
    t = { ...t, body: `${t.body} ${why}` };
  }
  // battute scelte nel menu Battute che non c'entrano (info.barsWanted): si usa la lunghezza più lunga che c'entra
  const w = script.info.barsWanted;
  if (w) {
    t = { ...t, body: `${t.body} ${i18n.t('Volevi {wanted}: non c\'entrano ({from} finisce prima, o {to} non ha abbastanza intro prima dei bassi), quindi il passaggio dura {bars}.', { wanted: barsText(w), from: script.from, to: script.to, bars: barsText(script.info.bars) })}` };
  }
  if (!soon) return t;
  const now = soon === 'phrase'
    ? i18n.t('Hai premuto MIXA ORA: il passaggio comincia all\'inizio della prossima frase di {from} (ogni 8 battute la musica cambia: si entra lì), senza aspettare la fine del brano.', { from: script.from })
    : i18n.t('Hai premuto MIXA ORA: il passaggio comincia alla prima battuta utile di {from} (prima della fine del brano non c\'è una frase intera), senza aspettare la fine del brano.', { from: script.from });
  return { ...t, body: `${now} ${t.body}` };
}

function explainMove(say, script, steps) {
  const i = script.info, from = script.from, to = script.to;
  const ramp = steps.find((s) => s.say === say && s.overBeats);
  const n = ramp ? Math.max(1, Math.round(ramp.overBeats / 4)) : 0;
  const v = { from, to, n };
  const keys = i.keyCompat
    ? i18n.t('Tonalità: {a} e {b}, compatibili.', { a: key(i.keyA), b: key(i.keyB) })
    : i18n.t('Tonalità: {a} e {b}, non compatibili: si sentirà un po\' di stonatura.', { a: key(i.keyA), b: key(i.keyB) });
  switch (say) {
    case 'prep': {
      const load = i18n.t('Carico «{title}» sul deck {to} e lo metto al suo primo battito, con il volume a zero.', { title: i.titleB, to });
      if (DROP_STYLES[script.style]) {
        return { title: i18n.t('Prepariamo il passaggio: {style}', { style: DROP_STYLES[script.style] }), body: `${load} ${i18n.t('In questo passaggio i due brani non suonano insieme: {to} parte al suo tempo ({bpm} BPM) e non serve allinearlo a {from}.', { to, from, bpm: bpm(i.bpmB) })}` };
      }
      if (script.style === 'echoOut') {
        const why = { tempo: i18n.t('{to} va a {bpmB} BPM, {from} a {bpmA}: una differenza del {diff}%, troppo per sovrapporli.', { to, from, bpmA: bpm(i.bpmA), bpmB: bpm(i.bpmB), diff: pct(i.diff) }),
          noGrid: i18n.t('Di uno dei due brani non si conosce il tempo: non si possono sovrapporre a tempo.'),
          late: i18n.t('{from} sta per finire: non c\'è più tempo per sovrapporli.', { from }),
          key: i18n.t('Le tonalità ({a} e {b}) non vanno d\'accordo: sovrapposti stonerebbero.', { a: key(i.keyA), b: key(i.keyB) }) }[i.reason] || '';
        return { title: i18n.t('Prepariamo il passaggio'), body: `${load} ${why}${i.reason === 'key' ? '' : ` ${keys}`}` };
      }
      const base = i.base || script.style;   // il passaggio con flanger parte da uno stile del Classico
      const start = base === 'filter'
        ? i18n.t('Carico «{title}» sul deck {to} e lo metto al punto di partenza, con il volume a zero e il filtro che taglia i bassi.', { title: i.titleB, to })
        : base === 'stems'
          ? i18n.t('Carico «{title}» sul deck {to} e lo metto al punto di partenza, con il volume a zero e la sola batteria, senza bassi.', { title: i.titleB, to })
          : i18n.t('Carico «{title}» sul deck {to} e lo metto al punto di partenza, con il volume a zero e i bassi tolti.', { title: i.titleB, to });
      const sync = i18n.t('{to} va a {bpmB} BPM, {from} a {bpmA}: con SYNC {to} si adegua ad {from} ({diff}%).', { to, from, bpmA: bpm(i.bpmA), bpmB: bpm(i.bpmB), diff: pct(i.diff) });
      const unsure = i.reason === 'uncertain' ? ` ${i18n.t('La struttura dei brani non è chiara (non si capisce bene dove entrano i bassi): uso un passaggio standard sulle ultime battute di {from}.', { from })}` : '';
      return { title: i18n.t('Prepariamo il passaggio'), body: `${start} ${sync} ${keys}${unsure}` };
    }
    case 'sync': return { title: 'SYNC', body: i18n.t('SYNC porta il tempo di {to} uguale a quello di {from}, così i colpi della cassa cadono insieme.', v) };
    case 'play': return { title: i18n.t('Parte {to}', v), body: i18n.t('{to} parte esattamente all\'inizio di una frase di {from} (ogni 8 battute la musica cambia: si entra lì). In sala non si sente ancora: il fader di {to} è giù.', v) };
    case 'faderIn': return { title: i18n.t('Entra {to}', v), body: n === 1 ? i18n.t('Alzo piano il fader di {to} in {n} battuta: {to} si aggiunge sotto ad {from} senza farsi notare.', v) : i18n.t('Alzo piano il fader di {to} in {n} battute: {to} si aggiunge sotto ad {from} senza farsi notare.', v) };
    case 'bassSwap': return { title: i18n.t('Scambio dei bassi'), body: i18n.t('Due linee di basso insieme si impastano: tolgo i bassi di {from} e metto quelli di {to} nella stessa battuta.', v) };
    case 'stemsPrep': return { title: 'STEMS', body: i18n.t('Le parti di tutti e due i brani sono pronte: di {to} lascio accesa solo la batteria. Strumenti, basso e voce arriveranno dopo, uno alla volta.', v) };
    case 'stemsInst': return { title: i18n.t('{to}: entrano gli strumenti', v), body: i18n.t('Accendo gli strumenti di {to}: sotto ad {from} si sente la sua melodia, ma ancora senza basso e senza voce.', v) };
    case 'stemsSwap': return { title: i18n.t('Scambio di voce e basso'), body: i18n.t('Nella stessa battuta spengo la voce e il basso di {from} e accendo quelli di {to}: due voci o due linee di basso insieme si pestano i piedi.', v) };
    case 'faderOut': return { title: i18n.t('Esce {from}', v), body: n === 1 ? i18n.t('Ora la musica è di {to}: abbasso il fader di {from} in {n} battuta.', v) : i18n.t('Ora la musica è di {to}: abbasso il fader di {from} in {n} battute.', v) };
    case 'filterIn': return { title: i18n.t('{to} entra filtrato', v), body: i18n.t('I bassi di {to} ci sono già dall\'inizio: lo faccio entrare con il filtro che taglia i bassi e lo apro piano.', v) };
    case 'filterOut': return { title: i18n.t('{from} esce filtrato', v), body: i18n.t('Chiudo il filtro su {from} e tolgo i suoi bassi: perde prima gli alti, poi se ne va.', v) };
    case 'echo': {
      const body = { tempo: i18n.t('I tempi sono troppo diversi ({diff}%) per sovrapporli: chiudo {from} con un\'eco a tempo e faccio partire {to} pulito.', { ...v, diff: pct(i.diff) }),
        noGrid: i18n.t('Senza il tempo di uno dei due brani non si possono sovrapporre: chiudo {from} con un\'eco a tempo e faccio partire {to} pulito.', v),
        late: i18n.t('{from} sta finendo e non c\'è tempo per sovrapporli: chiudo {from} con un\'eco a tempo e faccio partire {to} pulito.', v),
        key: i18n.t('Le tonalità non vanno d\'accordo: chiudo {from} con un\'eco a tempo e faccio partire {to} pulito.', v) }[i.reason]
        || i18n.t('Non si possono sovrapporre: chiudo {from} con un\'eco a tempo e faccio partire {to} pulito.', v);
      return { title: i18n.t('Eco in uscita'), body };
    }
    case 'brake': return { title: i18n.t('Frenata e partenza'), body: i18n.t('{from} rallenta fino a fermarsi in una battuta, come un giradischi spento: il tono scende insieme alla velocità. Nello stesso istante {to} parte da fermo e in una battuta arriva alla sua velocità.', v) };
    case 'cutDrop': return { title: i18n.t('Taglio secco'), body: i18n.t('Sull\'"uno" della frase abbasso di colpo {from} e alzo {to}: nessuna sovrapposizione, il cambio si sente netto.', v) };
    case 'backspin': return { title: 'Backspin', body: i18n.t('Negli ultimi 2 battiti della frase {from} gira all\'indietro rallentando fino a fermarsi, come quando il DJ tira indietro il disco con la mano.', v) };
    case 'rollStart':
    case 'roll': {
      const l = (steps.find((s) => s.control === 'loop') || {}).arg;
      const len = l === 0.5 ? i18n.t('½ battito') : l === 1 ? i18n.t('{n} battito', { n: l }) : i18n.t('{n} battiti', { n: l });
      return say === 'rollStart'
        ? { title: i18n.t('Loop che si stringe'), body: i18n.t('Metto {from} in loop di {len}: la stessa battuta si ripete. Poi lo stringo, sempre più corto.', { from, len }) }
        : { title: i18n.t('Loop di {len}', { len }), body: i18n.t('Stringo il loop di {from} a {len}: la ripetizione accelera e la tensione sale.', { from, len }) };
    }
    case 'drop': return { title: i18n.t('Entra {to}', v), body: i18n.t('{to} parte sull\'"uno" della frase, a volume pieno, e {from} si spegne nello stesso istante.', v) };
    case 'cut': return { title: i18n.t('Taglio'), body: script.style === 'reverbOut' ? i18n.t('{from} si chiude alla fine della frase e parte {to}; il riverbero porta la coda di {from}.', v) : i18n.t('{from} si chiude alla fine della frase e parte {to}; l\'eco porta la coda di {from}.', v) };
    case 'introLoop': return { title: i18n.t('Loop dell\'intro'), body: i18n.t('Metto {to} in loop sulla sua prima battuta: la ripete sotto ad {from} finché serve, così anche un intro corto basta per tutto il passaggio.', v) };
    case 'introOpen': return { title: i18n.t('{to} esce dal loop', v), body: i18n.t('{from} se n\'è andato: apro il loop e {to} va avanti con il suo brano, dal suo inizio.', v) };
    case 'loopFilter': return { title: i18n.t('Loop e filtro'), body: n === 1 ? i18n.t('Metto {from} in loop di 1 battuta e in {n} battuta apro il filtro che gli toglie i bassi: resta solo la parte alta, ripetuta, e la tensione sale fino all\'"uno".', v) : i18n.t('Metto {from} in loop di 1 battuta e in {n} battute apro il filtro che gli toglie i bassi: resta solo la parte alta, ripetuta, e la tensione sale fino all\'"uno".', v) };
    case 'noiseRise': return { title: i18n.t('Salita di rumore'), body: n === 1 ? i18n.t('Scelgo NOISE nel COLOR FX e giro piano la manopola COLOR di {from} in {n} battuta: sale un fruscio e {from} perde i bassi, come i "riser" della musica elettronica. Sull\'"uno" sparisce tutto ed entra {to}.', v) : i18n.t('Scelgo NOISE nel COLOR FX e giro piano la manopola COLOR di {from} in {n} battute: sale un fruscio e {from} perde i bassi, come i "riser" della musica elettronica. Sull\'"uno" sparisce tutto ed entra {to}.', v) };
    case 'scratchIn': return { title: i18n.t('Scratch d\'entrata'), body: i18n.t('Nell\'ultima battuta di {from} muovo il disco di {to} sul suo primo colpo: avanti e indietro a ogni battito, a tempo con {from}.', v) };
    case 'release': return { title: i18n.t('Lascio il disco di {to}', v), body: i18n.t('Sull\'"uno" lascio andare il disco: {to} parte da solo e {from} si spegne nello stesso istante.', v) };
    case 'scratchOut': return { title: i18n.t('Scratch d\'uscita'), body: i18n.t('Nell\'ultima battuta fermo {from} con la mano e lo muovo avanti e indietro sul suo ultimo colpo, a ogni battito, mentre abbasso il fader.', v) };
    case 'reverb': return { title: i18n.t('Riverbero in uscita'), body: i18n.t('Accendo il REVERB del BEAT FX su {from}: alla fine della frase chiudo {from} e resta la coda del riverbero, che svanisce mentre parte {to}.', v) };
    case 'slipRoll': {
      const b = ((steps.find((s) => s.control === 'fxOn') || {}).arg || [])[1];
      const frac = FRAC[b] || '?';
      return { title: i18n.t('SLIP ROLL di {frac} di battito', { frac }), body: i18n.t('{from} ripete l\'ultimo {frac} di battito, sempre più corto: la ripetizione accelera fino all\'"uno". Sotto, il brano va avanti.', { from, frac }) };
    }
    case 'rollEcho': return { title: i18n.t('Dal roll all\'eco'), body: i18n.t('Sull\'"uno" passo dallo SLIP ROLL all\'ECHO: chiudo {from}, la sua coda si ripete a tempo e parte {to}.', v) };
    case 'flanger': return { title: 'Flanger', body: i18n.t('Mentre {from} esce gli metto sopra il FLANGER del BEAT FX: quel suono "a jet" fa sentire che se ne sta andando.', v) };
    case 'end': return { title: i18n.t('Fatto'), body: script.style === 'stems' ? i18n.t('{from} è fermo e torna a posto: EQ al centro, tutte le parti accese e fader al livello di prima. {to} ora guida il tempo.', v) : i18n.t('{from} è fermo e torna a posto: EQ al centro e fader al livello di prima. {to} ora guida il tempo.', v) };
    case 'tempoBack': return { title: i18n.t('{to} torna al suo tempo', v), body: i18n.t('Riporto piano {to} al suo tempo originale ({bpm} BPM) in 32 battute: nessuno se ne accorge.', { to, bpm: bpm(i.bpmB) }) };
    default: return { title: '', body: '' };
  }
}

export const WAIT_TEXT = i18n.t('Intanto la musica ripete queste 4 battute, così hai tempo. Premi Avanti quando hai capito.');
