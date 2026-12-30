// Testi delle mosse lette da un mix (Task 8), nello stile di automix-text.js: frasi corte, per un DJ.
// `describe` serve all'elenco della lettura, `stepText` al pannello della console. Funzioni pure, senza DOM.
// Regola: una mossa "probabile" lo dice, con il perché; non si presenta mai un'ipotesi come certezza.
import { keyName, camelot } from './analysis-core.js';
import { octaveDiff } from './automix-core.js';
import { level } from './mix-detect.js';
import * as i18n from './i18n.js';   // t è già un nome locale qui (stepText)

// nomi per la legenda
export const KIND_NAMES = {
  transition: i18n.t('Passaggio'), cut: i18n.t('Taglio'), bassSwap: i18n.t('Scambio dei bassi'), loop: i18n.t('Loop'),
  echo: i18n.t('Eco'), reverb: i18n.t('Riverbero'), filter: i18n.t('Filtro'), flanger: i18n.t('Flanger'), brake: i18n.t('Frenata'),
  tempo: i18n.t('Cambio di tempo'), scratch: i18n.t('Scratch'),
};

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v, d = 1) => (fin(v) ? String(Number(v.toFixed(d))).replace('.', ',') : '?');
const bpm = (v) => (fin(v) && v > 0 ? num(v, 0) : '?');
const key = (k) => (k && k.mode ? `${keyName(k)} (${camelot(k)})` : i18n.t('sconosciuta'));
const bars = (n) => (n === 1 ? i18n.t('{n} battuta', { n: num(n) }) : i18n.t('{n} battute', { n: num(n) }));
const pctDiff = (a, b) => (fin(a) && fin(b) && a > 0 && b > 0 ? num(octaveDiff(a, b) * 100) : null);
// il periodo di un loop o di un'eco è in BATTITI: 1/4 → "un quarto di battito", 2 → "2 battiti"
const period = (p) => {
  const w = { 0.125: i18n.t('un ottavo di battito'), 0.25: i18n.t('un quarto di battito'), 0.5: i18n.t('mezzo battito'), 1: i18n.t('un battito') }[p];
  return w || (fin(p) ? i18n.t('{n} battiti', { n: num(p, 2) }) : i18n.t('qualche battito'));
};

// "ogni" + periodo: frasi intere, perché in altre lingue cambia la forma (every quarter beat, tous les quarts de temps)
const every = (p) => {
  const w = { 0.125: i18n.t('ogni un ottavo di battito'), 0.25: i18n.t('ogni un quarto di battito'), 0.5: i18n.t('ogni mezzo battito'), 1: i18n.t('ogni un battito') }[p];
  return w || (fin(p) ? i18n.t('ogni {n} battiti', { n: num(p, 2) }) : i18n.t('ogni qualche battito'));
};

const trackOf = (ev, lettura, i = 0) => (lettura.tracks || [])[((ev.tracks || [])[i] || 1) - 1] || {};
// BPM e tonalità di un brano della mossa: per i passaggi dai parametri, per le altre mosse dalla lettura
function infoOf(ev, lettura) {
  const p = ev.params || {};
  if (ev.tracks && ev.tracks.length > 1) {
    const a = trackOf(ev, lettura, 0), b = trackOf(ev, lettura, 1);
    return { a: p.fromBpm ?? a.bpm, b: p.toBpm ?? b.bpm, ka: p.fromKey ?? a.key, kb: p.toKey ?? b.key };
  }
  const a = trackOf(ev, lettura);
  return { a: a.bpm, b: null, ka: a.key, kb: null };
}

const keysLine = (i) => (i.ka && i.kb ? ` · ${camelot(i.ka)} → ${camelot(i.kb)}` : '');
const bpmLine = (i) => (i.a && i.b ? ` · ${bpm(i.a)} → ${bpm(i.b)} BPM` : '');

// perché la mossa non è "sicura", per tipo
function capNote(ev, lettura) {
  const p = ev.params || {};
  if (ev.kind === 'bassSwap' && !lettura.stems) return i18n.t('Senza STEMS non separo bene i bassi dal resto: non lo do mai per sicuro.');
  // con STEMS lo scambio non è mai più sicuro del passaggio in cui cade (mix-detect.js, readMix), e i passaggi non sono
  // mai sicuri
  if (ev.kind === 'bassSwap') return i18n.t('Lo scambio sta dentro un passaggio, e i passaggi li do al massimo per probabili: non lo do per più sicuro del passaggio.');
  if (ev.kind === 'reverb' || ev.kind === 'flanger' || ev.kind === 'scratch' || (ev.kind === 'loop' && p.long === true)) {
    return i18n.t('Questo tipo di mossa è difficile da riconoscere dal solo suono: non lo do mai per sicuro.');
  }
  if (['transition', 'cut', 'echo', 'filter', 'brake'].includes(ev.kind)) {
    return i18n.t('Nelle prove su mix veri questo tipo di mossa ha sbagliato troppo spesso per darlo per sicuro.');
  }
  return '';
}

// la frase sulla sicurezza, in testa al paragrafo
function levelLine(ev, lettura) {
  if (ev.marked) return i18n.t('Il cambio di brano l\'hai segnato tu. Quanto dura il passaggio e com\'è fatto (sovrapposto o taglio) lo stimo io dal suono: può essere sbagliato.');
  const lv = level(ev.conf), note = capNote(ev, lettura);
  if (lv === 'sure') return i18n.t('È una mossa sicura.');
  if (lv === 'maybe') return `${i18n.t('È una mossa probabile, non certa.')}${note ? ' ' + note : ''}`;
  return `${i18n.t('Poco sicura: la mostro solo se lo chiedi, potrebbe essere un errore.')}${note ? ' ' + note : ''}`;
}

// il perché del passaggio, quando la lettura lo sa
function whyLine(ev, i) {
  if (ev.why === 'tempo') {
    const d = pctDiff(i.a, i.b);
    return d
      ? i18n.t('I tempi sono lontani ({a} e {b} BPM, {d} %): può essere il motivo di questa scelta.', { a: bpm(i.a), b: bpm(i.b), d })
      : i18n.t('I tempi sono lontani ({a} e {b} BPM): può essere il motivo di questa scelta.', { a: bpm(i.a), b: bpm(i.b) });
  }
  if (ev.why === 'key') return i18n.t('Le tonalità non sono compatibili ({a} e {b}): può essere il motivo di questa scelta.', { a: key(i.ka), b: key(i.kb) });
  return '';
}

// chiude = (passa-alto) === (taglio che sale), come la scaletta della console: chiudere toglie bassi (hp) o alti (lp),
// aprire li riporta. cap: "Toglie i bassi"; does: "il filtro toglie i bassi" (frasi intere per le traduzioni)
function filterWords(p) {
  const hp = p.type === 'hp', closes = hp === (p.dir === 'up');
  const cap = closes ? (hp ? i18n.t('Toglie i bassi') : i18n.t('Toglie gli alti')) : (hp ? i18n.t('Riporta i bassi') : i18n.t('Riporta gli alti'));
  const does = closes
    ? (hp ? i18n.t('il filtro toglie i bassi') : i18n.t('il filtro toglie gli alti'))
    : (hp ? i18n.t('il filtro riporta i bassi') : i18n.t('il filtro riporta gli alti'));
  return { closes, cap, does };
}
const upFirst = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

const join = (...parts) => parts.filter(Boolean).join(' ');

// titolo per l'elenco, riga di dettagli, paragrafo per il dettaglio
export function describe(ev, lettura) {
  const p = ev.params || {}, i = infoOf(ev, lettura), n = (ev.tracks || [])[0] || '?', m = (ev.tracks || [])[1] || '?';
  const lines = levelLine(ev, lettura), why = whyLine(ev, i);
  let title, detail, text;
  // senza griglia in quel punto (beat null) non ci sono battute né frasi misurate: la sovrapposizione in secondi
  const noGrid = ev.beat == null;
  const tail = `${bpmLine(i)}${keysLine(i)}`;
  switch (ev.kind) {
    case 'transition': {
      const nb = Math.round(p.bars || 0);
      title = i18n.t('Passaggio {n} → {m}', { n, m });
      if (noGrid) {
        detail = `${i18n.t('Circa {s} secondi insieme', { s: num(p.overlapSec) })}${tail}`;
        text = i18n.t('I brani {n} e {m} suonano insieme per circa {s} secondi. Qui non trovo un ritmo regolare: la durata è in secondi.', { n, m, s: num(p.overlapSec) });
        break;
      }
      detail = `${p.onPhrase ? i18n.t('{bars} sovrapposte, entra a inizio frase', { bars: bars(nb) }) : i18n.t('{bars} sovrapposte, entra a metà frase', { bars: bars(nb) })}${tail}`;
      text = `${i18n.t('I brani {n} e {m} suonano insieme per {bars}.', { n, m, bars: bars(nb) })} ${p.onPhrase ? i18n.t('Entra proprio a inizio frase.') : i18n.t('Non entra a inizio frase.')}`;
      break;
    }
    case 'cut':
      title = i18n.t('Taglio {n} → {m}', { n, m });
      detail = `${noGrid ? i18n.t('Senza sovrapposizione') : p.onPhrase ? i18n.t('Senza sovrapposizione, a inizio frase') : i18n.t('Senza sovrapposizione, a metà frase')}${tail}`;
      text = i18n.t('Il brano {n} si ferma di colpo e parte il {m}, senza suonare insieme.', { n, m });
      break;
    case 'bassSwap':
      title = i18n.t('Scambio dei bassi {n} → {m}', { n, m });
      detail = p.dipBeats === 1 ? i18n.t('I bassi cambiano in {n} battito', { n: num(p.dipBeats) }) : i18n.t('I bassi cambiano in {n} battiti', { n: num(p.dipBeats) });
      text = i18n.t('Nel passaggio i bassi del {n} si tolgono e subito dopo entrano quelli del {m}, così le due linee non si impastano.', { n, m });
      break;
    case 'loop':
      title = i18n.t('Loop nel brano {n}', { n });
      detail = `${i18n.t('{p}, ripetuta per {n} battiti', { p: period(p.period), n: num(p.beats, 0) })}${p.roll ? ` · ${i18n.t('a rullo')}` : ''}`;
      text = `${i18n.t('Una parte di {p} si ripete per {n} battiti.', { p: period(p.period), n: num(p.beats, 0) })}${p.roll ? ` ${i18n.t('Il giro si accorcia a ogni ripetizione, come in un rullo.')}` : ''}`;
      break;
    case 'echo':
      title = i18n.t('Eco nel brano {n}', { n });
      detail = i18n.t('Ripetizioni {every}, coda di circa {bars}', { every: every(p.period), bars: bars(p.decayBars) });
      text = i18n.t('Il suono si ripete {every} e si spegne in circa {bars}.', { every: every(p.period), bars: bars(p.decayBars) });
      break;
    case 'reverb':
      title = i18n.t('Riverbero nel brano {n}', { n });
      detail = i18n.t('Coda di circa {bars}', { bars: bars(p.tailBars) });
      text = i18n.t('Il suono si allunga in una coda di circa {bars}.', { bars: bars(p.tailBars) });
      break;
    case 'filter': {
      const hp = p.type === 'hp', up = p.dir === 'up', f = filterWords(p), b = bars(p.bars);
      title = hp ? i18n.t('Filtro passa-alto nel brano {n}', { n }) : i18n.t('Filtro passa-basso nel brano {n}', { n });
      detail = up ? i18n.t('{f}, il taglio sale, in {bars}', { f: f.cap, bars: b }) : i18n.t('{f}, il taglio scende, in {bars}', { f: f.cap, bars: b });
      text = up ? i18n.t('{f}: il taglio sale in {bars}.', { f: upFirst(f.does), bars: b }) : i18n.t('{f}: il taglio scende in {bars}.', { f: upFirst(f.does), bars: b });
      break;
    }
    case 'flanger':
      title = i18n.t('Flanger nel brano {n}', { n });
      detail = i18n.t('Oscilla circa {n} volte al secondo', { n: num(p.rateHz, 2) });
      text = i18n.t('Un effetto che fa "frusciare" il suono, {n} volte al secondo.', { n: num(p.rateHz, 2) });
      break;
    case 'brake':
      title = i18n.t('Frenata nel brano {n}', { n });
      detail = i18n.t('Il disco rallenta fino a fermarsi in {n} battiti', { n: num(p.beats) });
      text = i18n.t('Il brano rallenta come un disco che si ferma, in {n} battiti.', { n: num(p.beats) });
      break;
    case 'tempo':
      title = i18n.t('Cambio di tempo nel brano {n}', { n });
      detail = i18n.t('{from} → {to} BPM in {bars}', { from: bpm(p.from), to: bpm(p.to), bars: bars(p.bars) });
      text = i18n.t('Il tempo del brano passa da {from} a {to} BPM in {bars}.', { from: bpm(p.from), to: bpm(p.to), bars: bars(p.bars) });
      break;
    case 'scratch':
      title = i18n.t('Scratch nel brano {n}', { n });
      detail = p.beats === 1 ? i18n.t('Circa {n} battito', { n: num(p.beats) }) : i18n.t('Circa {n} battiti', { n: num(p.beats) });
      text = i18n.t('Il suono va avanti e indietro come sotto le mani del DJ, per circa {n} battiti.', { n: num(p.beats) });
      break;
    default:
      title = KIND_NAMES[ev.kind] || i18n.t('Mossa');
      detail = '';
      text = i18n.t('Una mossa del DJ.');
  }
  return { title, detail, body: join(text, why, lines) };
}

// ---------- il pannello della console ----------

// battute di una rampa dai passi (come automix-text); senza griglia (noGrid) le battute non sono misurate: niente numero
const rampBars = (say, steps, noGrid = false) => {
  if (noGrid) return i18n.t('qualche secondo');
  const r = (steps || []).find((s) => s.say === say && s.overBeats);
  return r ? bars(Math.max(1, Math.round(r.overBeats / 4))) : i18n.t('qualche battuta');
};

// Un testo per ogni "say" della scaletta (mix-console.js). Il corpo dice sempre che cosa il DJ fa "di solito" in quel
// punto, perché la console mostra una mossa tipica, non il gesto esatto. La prima mossa dice anche la sicurezza.
export function stepText(say, ev, lettura, steps = []) {
  if (!ev || !lettura) return { title: '', body: '' };
  const p = ev.params || {}, i = infoOf(ev, lettura), kind = ev.kind, noGrid = ev.beat == null;
  const A = (ev.tracks || [])[0] || '?', B = (ev.tracks || [])[1] || '?';
  let t = null;
  switch (say) {
    case 'prep':
      t = kind === 'cut'
        ? { title: i18n.t('Prepariamo il taglio'), body: i18n.t('Il brano {b} è pronto al suo primo battito, con il volume a zero. Il DJ di solito lo prepara in cuffia prima del taglio.', { b: B }) }
        : { title: i18n.t('Prepariamo il passaggio'), body: i18n.t('Il brano {b} è pronto al suo primo battito, con il volume a zero. Il DJ di solito lo prepara in cuffia, con il suo tempo ({bpm} BPM) e i bassi tolti se deve scambiarli.', { b: B, bpm: bpm(i.b) }) };
      break;
    case 'sync':
      t = { title: 'SYNC', body: i18n.t('Il DJ di solito porta il tempo del {b} ({bb} BPM) a quello del {a} ({ba} BPM), così le casse cadono insieme.', { a: A, b: B, ba: bpm(i.a), bb: bpm(i.b) }) };
      break;
    case 'play':
      t = { title: i18n.t('Parte il brano {b}', { b: B }), body: p.onPhrase
        ? i18n.t('Il DJ di solito lo fa partire all\'inizio di una frase del {a}, come qui. In sala non si sente ancora: il suo fader è giù.', { a: A })
        : i18n.t('Il DJ di solito lo fa partire all\'inizio di una frase del {a}. In sala non si sente ancora: il suo fader è giù.', { a: A }) };
      break;
    case 'faderIn':
      t = { title: i18n.t('Entra il brano {b}', { b: B }), body: i18n.t('Il DJ di solito alza il fader del {b} in modo graduale, qui in {r}: il {b} si aggiunge al {a}.', { a: A, b: B, r: rampBars('faderIn', steps, noGrid) }) };
      break;
    case 'bassSwap':
      t = { title: i18n.t('Scambio dei bassi'), body: kind === 'bassSwap'
        ? i18n.t('Il DJ di solito toglie i bassi di un brano e mette quelli dell\'altro nella stessa battuta, in {r}, così non si impastano.', { r: rampBars('bassSwap', steps, noGrid) })
        : i18n.t('Qui il DJ di solito scambia i bassi: toglie quelli del {a} e mette quelli del {b} nella stessa battuta, in {r}.', { a: A, b: B, r: rampBars('bassSwap', steps, noGrid) }) };
      break;
    case 'faderOut':
      t = { title: i18n.t('Esce il brano {a}', { a: A }), body: i18n.t('Il DJ di solito abbassa il fader del brano che finisce, qui in {r}.', { r: rampBars('faderOut', steps, noGrid) }) };
      break;
    case 'cut':
      t = kind === 'echo'
        ? { title: i18n.t('Si chiude l\'EQ'), body: i18n.t('Il DJ di solito chiude bassi, medi e alti mentre l\'eco ripete: resta solo la coda.') }
        : { title: i18n.t('Taglio'), body: p.onPhrase
          ? i18n.t('Il DJ di solito chiude il fader del {a} e fa partire il {b} nello stesso istante, a inizio frase.', { a: A, b: B })
          : i18n.t('Il DJ di solito chiude il fader del {a} e fa partire il {b} nello stesso istante.', { a: A, b: B }) };
      break;
    case 'echo':
      t = { title: i18n.t('Parte l\'eco'), body: i18n.t('Il DJ di solito accende l\'eco poco prima, {every}: ciò che suona si ripete e si spegne in circa {bars}.', { every: every(p.period), bars: bars(p.decayBars) }) };
      break;
    case 'fx': {
      const body = {
        reverb: i18n.t('Il DJ di solito accende il riverbero su un colpo o una pausa: il suono si allunga in una coda di circa {bars}.', { bars: bars(p.tailBars) }),
        flanger: i18n.t('Il DJ di solito accende il flanger per un attimo: il suono "frusciando" cambia colore.'),
        brake: i18n.t('Il DJ di solito frena il disco: il brano rallenta fino a fermarsi in {n} battiti.', { n: num(p.beats) }),
        filter: i18n.t('Il DJ di solito attiva il filtro COLOR e gira la manopola: {f}.', { f: filterWords(p).does }),
      }[kind] || i18n.t('Il DJ di solito accende un effetto per un attimo.');
      t = { title: { reverb: i18n.t('Riverbero'), flanger: i18n.t('Flanger'), brake: i18n.t('Frenata'), filter: i18n.t('Filtro') }[kind] || i18n.t('Effetto'), body };
      break;
    }
    case 'filter': {
      const f = filterWords(p), r = rampBars('filter', steps, noGrid);
      t = { title: i18n.t('Gira il filtro'), body: p.dir === 'up'
        ? i18n.t('Il DJ di solito gira la manopola COLOR in {r}: il taglio sale e {f}.', { r, f: f.does })
        : i18n.t('Il DJ di solito gira la manopola COLOR in {r}: il taglio scende e {f}.', { r, f: f.does }) };
      break;
    }
    case 'loop':
      t = { title: i18n.t('Loop'), body: p.roll
        ? i18n.t('Il DJ di solito chiude un loop di {p} e lo accorcia a ogni giro, come un rullo, lo tiene per {n} battiti e poi lo lascia andare.', { p: period(p.period), n: num(p.beats, 0) })
        : i18n.t('Il DJ di solito chiude un loop di {p}, lo tiene per {n} battiti e poi lo lascia andare.', { p: period(p.period), n: num(p.beats, 0) }) };
      break;
    case 'tempo':
      t = { title: i18n.t('Cambia il tempo'), body: i18n.t('Il DJ di solito muove il pitch da {from} a {to} BPM in {r}.', { from: bpm(p.from), to: bpm(p.to), r: rampBars('tempo', steps, noGrid) }) };
      break;
    case 'scratch':
      t = { title: i18n.t('Scratch'), body: i18n.t('Il DJ di solito muove il piatto avanti e indietro per circa {n} battiti.', { n: num(p.beats) }) };
      break;
    case 'end':
      t = { title: i18n.t('Fatto'), body: kind === 'echo'
        ? i18n.t('Il DJ di solito spegne l\'eco quando la coda è finita e rimette a posto l\'EQ.')
        : kind === 'reverb' || kind === 'flanger' || kind === 'brake'
          ? i18n.t('Il DJ di solito spegne l\'effetto subito dopo e il suono torna normale.')
          : kind === 'cut'
            ? i18n.t('Il brano {a} si ferma e il {b} guida il tempo: il DJ di solito chiude così il taglio.', { a: A, b: B })
            : i18n.t('Il DJ di solito lascia il brano {b} a guidare il tempo e rimette EQ e fader del {a} a posto.', { a: A, b: B }) };
      break;
    default:
      return { title: '', body: '' };
  }
  const first = steps && steps[0] && steps[0].say === say;
  if (first && level(ev.conf) !== 'sure') t.body += ` ${i18n.t('Questa mossa è probabile, non certa: è come la leggo dal suono.')}`;
  return t;
}
