// Automix, parte pura (senza DOM, testata in node): struttura del brano e piano del passaggio fra due brani.
// Unità: "battito" = beat della griglia del deck; "battuta" = 4 battiti.
import { beatAt, timeAt } from './grid.js';
import { keyCompat } from './analysis-core.js';
import { BEAT_FX, COLOR_FX } from './fx.js';

// effetti usati dagli stili (indici del motore)
const FX = { ECHO: BEAT_FX.indexOf('ECHO'), REVERB: BEAT_FX.indexOf('REVERB'), FLANGER: BEAT_FX.indexOf('FLANGER'), SLIPROLL: BEAT_FX.indexOf('SLIP ROLL') };
const CFX = { NOISE: COLOR_FX.indexOf('NOISE'), FILTER: COLOR_FX.indexOf('FILTER') };

const mean = (a, i0, i1) => {
  i0 = Math.max(0, i0); i1 = Math.min(a.length, i1);
  if (i1 <= i0) return 0;
  let s = 0;
  for (let i = i0; i < i1; i++) s += a[i];
  return s / (i1 - i0);
};
const median = (v) => { if (!v.length) return 0; const s = [...v].sort((x, y) => x - y); return s[s.length >> 1]; };
const percentile = (v, q) => { const s = [...v].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// Dove entrano ed escono i bassi e dove cade l'"uno" della battuta, dai picchi della banda bassa.
// Risultato in battiti della griglia: { downbeat (0..3), bassIn, bassOut (battito in cui i bassi finiscono),
// bars, confidence (0..1) }; null senza BPM.
export function trackStructure(lowPeaks, peaksRate, grid, duration) {
  if (!grid || !grid.bpm || !lowPeaks || !lowPeaks.length) return null;
  const nBeats = Math.floor(beatAt(grid, duration) + 1e-6);
  if (nBeats < 8) return null;
  // energia per battito; "sul battito" (primo ottavo) e "a metà battito" per misurare quanto c'è un colpo
  const beat = new Float64Array(nBeats);
  let on = 0, off = 0;
  for (let k = 0; k < nBeats; k++) {
    const t0 = timeAt(grid, k), t1 = timeAt(grid, k + 1), len = t1 - t0;
    beat[k] = mean(lowPeaks, Math.floor(t0 * peaksRate), Math.ceil(t1 * peaksRate));
    on += mean(lowPeaks, Math.floor(t0 * peaksRate), Math.ceil((t0 + len / 8) * peaksRate));
    off += mean(lowPeaks, Math.floor((t0 + (3 * len) / 8) * peaksRate), Math.ceil((t0 + (5 * len) / 8) * peaksRate));
  }
  const pulse = on > 0 ? clamp01((on - off) / on) : 0;

  const barsOf = (p) => {
    const E = [];
    for (let k = p; k + 4 <= nBeats; k += 4) E.push((beat[k] + beat[k + 1] + beat[k + 2] + beat[k + 3]) / 4);
    return E;
  };
  // l'uno della battuta: con la fase giusta i cambi di energia sono netti (una battuta vuota, la successiva piena)
  const score = [0, 1, 2, 3].map((p) => {
    const E = barsOf(p);
    let s = 0;
    for (let j = 1; j < E.length; j++) s += (E[j] - E[j - 1]) ** 2;
    return s;
  });
  const order = [0, 1, 2, 3].sort((a, b) => score[b] - score[a]);
  const downbeat = score[order[0]] > score[order[1]] * 1.2 ? order[0] : 0;

  const E = barsOf(downbeat);
  const thr = 0.5 * percentile(E, 0.75);
  const full = E.map((e) => e >= thr);
  const count = (a, b) => { let c = 0; for (let j = Math.max(0, a); j <= Math.min(E.length - 1, b); j++) c += full[j] ? 1 : 0; return c; };
  const enough = (a, b) => count(a, b) >= 0.75 * (Math.min(E.length - 1, b) - Math.max(0, a) + 1);
  let inBar = -1, outBar = -1;
  for (let j = 0; j < E.length && inBar < 0; j++) if (full[j] && enough(j, j + 7)) inBar = j;
  for (let j = E.length - 1; j >= 0 && outBar < 0; j--) if (full[j] && enough(j - 7, j)) outBar = j;
  if (inBar < 0) inBar = 0;
  if (outBar < 0) outBar = E.length - 1;

  const fullE = E.filter((_, j) => full[j]), emptyE = E.filter((_, j) => !full[j]);
  const mf = median(fullE);
  const contrast = emptyE.length && mf > 0 ? clamp01((mf - median(emptyE)) / mf) : 1;
  return {
    downbeat,
    bassIn: downbeat + 4 * inBar,
    bassOut: downbeat + 4 * (outBar + 1),
    bars: E.length,
    confidence: pulse * contrast,
  };
}

// ---------- piano del passaggio ----------

const TEMPO_LIMIT = 0.08;     // oltre l'8% (stessa ottava) non si sovrappongono i brani: eco in uscita
const MIN_CONFIDENCE = 0.4;   // sotto, la struttura è incerta: ricetta fissa
const PREP = -8;              // battiti prima dell'inizio della sovrapposizione in cui si prepara B
const MAX_BARS = { mix: 16, learn: 32 };
const OVERLAP = new Set(['bassSwap', 'fixed', 'stems', 'filter', 'introLoop']);   // stili in cui i brani suonano insieme
const BUILDS = new Set(['noiseRise', 'loopRoll', 'loopFilter']);   // stili con una salita prima dell'"uno" (lunga quanto le Battute)

// differenza di tempo dopo aver riportato i due BPM alla stessa ottava (87 e 174 = 0), come fa il sync
export function octaveDiff(bpmA, bpmB) {
  const l = Math.log2(bpmB / bpmA);
  return Math.abs(2 ** (l - Math.round(l)) - 1);
}

// Stile Auto: per ogni passaggio lo stile più adatto ai due brani, con regole fisse (la prima che vale).
// { style, why }: why = la regola, per le spiegazioni ('slower' | 'faster' | 'unsure' | 'stems' | 'key' | 'shortIntro' | 'default').
export function autoStyle(a, b, bars = 8) {
  const sa = a.structure, sb = b.structure;
  if (a.bpm && b.bpm && octaveDiff(a.bpm, b.bpm) > TEMPO_LIMIT) {
    const l = Math.log2(b.bpm / a.bpm);   // alla stessa ottava: B più lento o più veloce
    return l - Math.round(l) < 0 ? { style: 'brake', why: 'slower' } : { style: 'noiseRise', why: 'faster' };
  }
  if (!a.bpm || !b.bpm || !sa || !sb || Math.min(sa.confidence, sb.confidence) < MIN_CONFIDENCE) return { style: 'classic', why: 'unsure' };
  if (a.stems && b.stems) return { style: 'stems', why: 'stems' };
  if (a.key && b.key && !keyCompat(a.key, b.key)) return { style: 'echoOut', why: 'key' };
  // lo scambio dei bassi più corto fa partire B metà passaggio prima dei suoi bassi: non c'entra, il loop dell'intro
  if (sb.bassIn - 2 * bars < 0) return { style: 'introLoop', why: 'shortIntro' };
  return { style: 'classic', why: 'default' };
}

// Scaletta di mosse per passare dal brano del deck a a quello del deck b.
// a = { deck, bpm, key, structure, endBeat, nowBeat, fader, stems }, b = { deck, bpm, key, structure, endBeat, stems }
// (stems = le parti del brano sono pronte nel motore),
// opts = { mode: 'mix' | 'learn', bars (lunghezza imposta, per i test), style (lo stile scelto dall'utente, vedi STYLES),
// soon (MIXA ORA: il passaggio comincia appena possibile, vedi sotto) }.
// I battiti di `start` sono di a, quelli di `cue` di b; ogni mossa ha `at` in
// battiti dall'inizio della sovrapposizione (negativo = preparazione).
export function planTransition(a, b, opts = {}) {
  // barsPref: le battute scelte dall'utente per i passaggi sovrapposti (se non c'entrano, la lunghezza più lunga che
  // c'entra, e info.barsWanted lo dice); bars (forceBars, per i test) le impone senza alternative
  const { mode = 'mix', bars: forceBars, barsPref = null, style: pick = 'classic', soon = false } = opts;
  // lunghezze da provare, dalla preferita: quella scelta e poi le più corte di defaults
  const tryLens = (defaults) => (forceBars ? [forceBars] : barsPref ? [barsPref, ...defaults.filter((l) => l < barsPref)] : defaults);
  // MIXA ORA: il passaggio comincia all'inizio della prima frase di 8 battute di A (dall'"uno") da cui la preparazione
  // dello stile non è già passata e il passaggio finisce entro la fine di A; se nessuna frase va bene, alla prima
  // battuta; se neanche quella, come oggi quando è tardi. info.soon dice quale ('phrase' | 'bar'). Un passaggio vero
  // alla prima battuta vale più dell'eco "in ritardo" all'inizio della frase.
  if (soon === true) {
    const p = planTransition(a, b, { ...opts, soon: 'phrase' });
    if (p.info.soon && p.info.reason !== 'late') return p;
    const q = planTransition(a, b, { ...opts, soon: 'bar' });
    return q.info.soon && q.info.reason !== 'late' ? q : p.info.soon ? p : q;
  }
  if (pick === 'auto') {
    const ch = autoStyle(a, b, forceBars || Math.min(barsPref || 8, 8));
    const p = planTransition(a, b, { ...opts, style: ch.style });
    p.info.auto = ch.why;
    return p;
  }
  const fA = a.fader ?? 0.9;
  const sa = a.structure;
  // AUTO IN: l'ingresso scelto dall'utente vale al posto dell'inizio di B e del punto d'entrata del basso
  const sb = b.userIn != null && b.structure ? { ...b.structure, downbeat: b.userIn, bassIn: b.userIn } : b.structure;
  const dbA = sa ? sa.downbeat : 0, dbB = sb ? sb.downbeat : 0;
  const barDown = (x) => dbA + Math.floor((x - dbA) / 4) * 4;   // inizio battuta di A (≤ x)
  const barUp = (x) => dbA + Math.ceil((x - dbA) / 4) * 4;
  const phraseUp = (x) => dbA + Math.ceil((x - dbA) / 32) * 32;   // inizio frase di A (≥ x)
  const phraseDown = (x) => dbA + Math.floor((x - dbA) / 32) * 32;
  // punto del passaggio vicino a x (dove A esce), fra earliest (prima la preparazione sarebbe già passata) e latest
  // (dopo il passaggio non finirebbe prima della fine di A): l'inizio della frase di 8 battute più vicina, se è entro
  // 2 battute (se viene dopo latest, la frase prima); altrimenti, o se la frase non sta fra i due, la battuta
  const point = (x, latest, earliest = -Infinity) => {
    const near = dbA + Math.round((x - dbA) / 32) * 32;
    if (Math.abs(near - x) <= 8) {
      const p = near <= latest ? near : phraseDown(latest);
      if (p >= earliest) return p;
    }
    return barDown(Math.min(x, latest));
  };
  // inizio per MIXA ORA con la preparazione da prep battiti (negativi) e il passaggio lungo len: null se non c'entra
  let usedSoon;
  const soonAt = (prep, len) => {
    if (!soon) return null;
    const s = (soon === 'phrase' ? phraseUp : barUp)(a.nowBeat - prep);
    if (s + len > a.endBeat) return null;
    usedSoon = soon;
    return s;
  };
  const diff = a.bpm && b.bpm ? octaveDiff(a.bpm, b.bpm) : null;
  const info = {
    bpmA: a.bpm, bpmB: b.bpm, keyA: a.key || null, keyB: b.key || null,
    keyCompat: !!(a.key && b.key && keyCompat(a.key, b.key)), diff, bars: 0,
  };
  const ok = (start, steps) => start + Math.min(...steps.map((s) => s.at)) >= a.nowBeat;
  const set = (at, control, to, overBeats, say) => ({ at, do: 'set', control, to, ...(overBeats ? { overBeats } : {}), say });
  const act = (at, control, deck, say, arg) => ({ at, do: 'action', control, deck, say, ...(arg !== undefined ? { arg } : {}) });
  // reason: perché questo stile ('structure' | 'tempo' | 'noGrid' | 'late' | 'uncertain'), per le spiegazioni.
  // In ogni passaggio il crossfader va al centro nella preparazione (se era rimasto da un lato, B non si sentirebbe).
  // info.point: battiti dall'inizio al punto del passaggio (stili sovrapposti: lo scambio a metà; gli altri: l'inizio)
  const make = (style, bars, start, cue, steps, reason = 'structure') => ({
    version: 1, from: a.deck, to: b.deck, style,
    info: {
      ...info, bars, reason, point: OVERLAP.has(style) ? 2 * bars : 0, ...(usedSoon ? { soon: usedSoon } : {}),
      ...(barsPref && !forceBars && OVERLAP.has(style) && bars !== barsPref ? { barsWanted: barsPref } : {}),
    },
    start: { deck: a.deck, beat: start }, cue: { deck: b.deck, beat: cue },
    steps: [{ at: Math.min(...steps.map((x) => x.at)), do: 'set', control: 'xf', to: 0.5, say: 'prep' }, ...steps],
  });
  const A = a.deck, B = b.deck;

  // fine del passaggio, comune a tutti gli stili: A fermo, B guida il tempo, A torna a posto
  const end = (at) => [act(at, 'pause', A, 'end'), act(at, 'master', B, 'end'), act(at, 'syncOff', B, 'end'), act(at, 'reset', A, 'end')];
  const tempoBack = (at) => (diff != null && diff > 0.001 ? [set(at, `${B}.tempo`, 0, 128, 'tempoBack')] : []);

  // passaggio con flanger: il Classico, con il FLANGER (giro di 8 battiti) su A da metà passaggio, quando A comincia a
  // uscire. Se non si possono sovrapporre i brani resta l'eco del Classico. info.base = lo stile del Classico.
  if (pick === 'flanger') {
    const p = planTransition(a, b, { mode, bars: forceBars, barsPref, soon });
    if (p.style === 'echoOut') return p;
    const L4 = 4 * p.info.bars;
    p.info.base = p.style;
    p.style = 'flanger';
    p.steps.push(act(p.info.point, 'fxOn', A, 'flanger', [FX.FLANGER, 8]), act(L4, 'fxOff', A, 'end'));
    return p;
  }

  // Stili senza sovrapposizione (scelti dall'utente): A si chiude all'"uno" di una battuta e B parte da lì, dal suo
  // primo battito e al suo tempo, senza SYNC: si fanno anche con tempi lontani o senza griglia. B va su di colpo.
  // Le durate (brake, backspin) sono in battiti di A; il loop si stringe sul punto in cui è entrato.
  // Gli scratch (arg = battiti) muovono il disco avanti e indietro a ogni battito; il COLOR FX scelto qui torna
  // quello dell'utente a fine passaggio.
  // R = battiti della salita prima dell'"uno" (rumore, loop che si stringe, loop e filtro): 16 (4 battute) o le Battute scelte
  const drops = (R) => ({
    brake: [act(0, 'brake', A, 'brake', 4), act(0, 'spinUp', B, 'brake', 4), set(0, `${B}.fader`, fA, 0, 'brake')],
    cut: [set(0, `${A}.fader`, 0, 0, 'cutDrop'), set(0, `${B}.fader`, fA, 0, 'cutDrop'), act(0, 'play', B, 'cutDrop')],
    backspin: [act(-2, 'backspin', A, 'backspin', 2),
      set(0, `${A}.fader`, 0, 0, 'drop'), act(0, 'play', B, 'drop'), set(0, `${B}.fader`, fA, 0, 'drop')],
    // loop di 4, 2, 1, ½ battito: metà, un quarto, un ottavo e un ottavo della salita
    loopRoll: [act(-R, 'loop', A, 'rollStart', 4), act(-R / 2, 'loop', A, 'roll', 2), act(-R / 4, 'loop', A, 'roll', 1), act(-R / 8, 'loop', A, 'roll', 0.5),
      act(0, 'loopExit', A, 'drop'), set(0, `${A}.fader`, 0, 0, 'drop'), act(0, 'play', B, 'drop'), set(0, `${B}.fader`, fA, 0, 'drop')],
    // loop di 1 battuta su A e filtro che gli toglie i bassi nella salita
    loopFilter: [act(-R, 'colorFx', A, 'loopFilter', CFX.FILTER), set(-R, `${B}.color`, 0, 0, 'loopFilter'),
      act(-R, 'loop', A, 'loopFilter', 4), set(-R, `${A}.color`, 0.8, R, 'loopFilter'),
      act(0, 'loopExit', A, 'drop'), set(0, `${A}.fader`, 0, 0, 'drop'), act(0, 'play', B, 'drop'), set(0, `${B}.fader`, fA, 0, 'drop')],
    // NOISE del COLOR FX che sale su A nella salita (il rumore entra e A perde i bassi)
    noiseRise: [act(-R, 'colorFx', A, 'noiseRise', CFX.NOISE), set(-R, `${B}.color`, 0, 0, 'noiseRise'), set(-R, `${A}.color`, 0.9, R, 'noiseRise'),
      set(0, `${A}.fader`, 0, 0, 'drop'), act(0, 'play', B, 'drop'), set(0, `${B}.fader`, fA, 0, 'drop')],
    // nell'ultima battuta di A si scratcha il primo colpo di B; all'uno si lascia il disco e B parte da solo
    scratchIn: [set(-4, `${B}.fader`, fA, 0, 'scratchIn'), act(-4, 'scratch', B, 'scratchIn', 4),
      act(0, 'scratchEnd', B, 'release'), set(0, `${A}.fader`, 0, 0, 'release'), set(0, `${B}.fader`, fA, 0, 'release')],
    // nell'ultima battuta A si scratcha sul suo ultimo colpo mentre il fader scende; all'uno A si ferma e parte B
    scratchOut: [act(-4, 'scratch', A, 'scratchOut', 4), set(-4, `${A}.fader`, 0, 4, 'scratchOut'),
      act(0, 'scratchEnd', A, 'drop'), act(0, 'play', B, 'drop'), set(0, `${B}.fader`, fA, 0, 'drop')],
  });
  if (drops(16)[pick]) {
    // il punto è quello di sempre (salita di 4 battute); la salita scelta, se più lunga, solo se c'entra prima del punto
    let moves = drops(16)[pick];
    let prep = Math.min(0, ...moves.map((s) => s.at)) - 4;
    let start = soonAt(prep, 4) ?? (sa ? point(sa.bassOut, a.endBeat - 4, a.nowBeat - prep) : barDown(a.endBeat - 8));
    if (BUILDS.has(pick) && barsPref) {
      const R = [barsPref, 16, 8].map((l) => 4 * l).filter((r) => r > 16 && r <= 4 * barsPref).find((r) => start - r - 4 >= a.nowBeat);
      if (R) { moves = drops(R)[pick]; prep = -R - 4; }
    }
    if (!(start + prep >= a.nowBeat)) start = Math.min(barUp(a.nowBeat - prep), Math.max(a.nowBeat - prep, a.endBeat - 4));
    // troppo tardi perché A arrivi all'uno (e A non è in loop): taglio secco, che si prepara in una battuta
    if (start > a.endBeat - 4 && pick !== 'cut' && !moves.some((s) => s.control === 'loop')) return planTransition(a, b, { mode, style: 'cut', soon });
    return make(pick, 1, start, dbB, [
      act(prep, 'cue', B, 'prep'), set(prep, `${B}.fader`, 0, 0, 'prep'), act(prep, 'syncOff', B, 'prep'),
      set(prep, `${B}.tempo`, 0, 0, 'prep'),   // B al suo tempo, non con il pitch rimasto dal brano prima
      ...moves, ...end(4),
    ]);
  }
  const parts = pick === 'stems' && !!a.stems && !!b.stems;   // STEMS scelto e parti pronte su tutti e due i deck

  // eco in uscita: A si chiude a fine frase con l'eco, B parte pulito al suo tempo dal suo primo battito.
  // Il BEAT FX del canale sta prima del fader (motore): A si chiude con l'EQ, così la coda dell'eco continua;
  // il fader scende solo dopo la coda.
  // L'ultima mossa (12 battiti dopo l'inizio) deve stare entro la fine di A: l'orologio segue A.
  // Lo stesso schema serve al riverbero in uscita e a roll ed eco: cambiano lo stile, l'effetto (fx, mosse da -4 a 0)
  // e la mossa che lo spegne.
  const echoOut = (preferred, reason, style = 'echoOut', fx = [act(-4, 'echoOn', A, 'echo')], off = 'echoOff') => {
    let start = soonAt(-4, 12) ?? (sa && reason !== 'late' ? point(preferred, a.endBeat - 12, a.nowBeat + 4) :barDown(Math.min(preferred, a.endBeat - 12)));
    if (!(start - 4 >= a.nowBeat)) start = Math.min(barUp(a.nowBeat + 4), Math.max(a.nowBeat + 4, a.endBeat - 12));
    // coda: 12 battiti (3 battute), o le Battute scelte se c'entrano prima della fine di A (il punto non si sposta)
    const E = (barsPref ? [barsPref, 16, 8, 4].map((l) => 4 * l).filter((e) => e > 12 && e <= 4 * barsPref) : [])
      .find((e) => start + e <= a.endBeat) ?? 12;
    // la preparazione dell'eco è breve (4 battiti): B non deve agganciare niente
    return make(style, 2, start, dbB, [
      act(-4, 'cue', B, 'prep'), set(-4, `${B}.fader`, 0, 0, 'prep'), act(-4, 'syncOff', B, 'prep'),
      set(-4, `${B}.tempo`, 0, 0, 'prep'),   // B al suo tempo, non con il pitch rimasto dal brano prima
      ...fx,
      set(0, `${A}.hi`, -1, 1, 'cut'), set(0, `${A}.mid`, -1, 1, 'cut'), set(0, `${A}.low`, -1, 1, 'cut'),
      act(0, 'play', B, 'cut'), set(0, `${B}.fader`, fA, 0, 'cut'),
      set(E - 4, `${A}.fader`, 0, 4, 'end'), act(E, off, A, 'end'), ...end(E),
    ], reason);
  };
  // riverbero in uscita; roll ed eco (SLIP ROLL di ½, ¼, ⅛ di battito nell'ultima battuta, poi ECHO all'uno).
  // Come l'eco, si fanno anche con tempi lontani o senza griglia.
  const outAt = sa ? Math.min(sa.bassOut, a.endBeat - 8) : a.endBeat - 8;
  if (pick === 'echoOut') return echoOut(outAt, 'key');   // Auto, tonalità lontane: i due brani non suonano insieme
  if (pick === 'reverbOut') return echoOut(outAt, 'structure', 'reverbOut', [act(-4, 'fxOn', A, 'reverb', [FX.REVERB])], 'fxOff');
  if (pick === 'rollEcho') {
    return echoOut(outAt, 'structure', 'rollEcho', [
      act(-4, 'fxOn', A, 'slipRoll', [FX.SLIPROLL, 1 / 2]), act(-2, 'fxOn', A, 'slipRoll', [FX.SLIPROLL, 1 / 4]),
      act(-1, 'fxOn', A, 'slipRoll', [FX.SLIPROLL, 1 / 8]), act(0, 'fxOn', A, 'rollEcho', [FX.ECHO, 3 / 4]),
    ], 'fxOff');
  }
  if (!a.bpm || !b.bpm || !sa || !sb || diff > TEMPO_LIMIT) {
    return echoOut(sa ? Math.min(sa.bassOut, a.endBeat - 8) : a.endBeat - 8, diff != null && diff > TEMPO_LIMIT ? 'tempo' : 'noGrid');
  }

  // scambio dei bassi (anche la ricetta fissa): B entra a 0 con i bassi tolti, a metà i bassi passano da A a B.
  // Con lo stile STEMS e le parti pronte su tutti e due i deck (anche nella ricetta fissa): B entra con la sola batteria, a un quarto arrivano i suoi
  // strumenti, allo scambio A perde voce e basso e B ha tutte le parti (mai due voci né due linee di basso insieme).
  // Le parti si accendono e spengono a scatti: con il key lock ogni cambio riparte lo stretch, niente rampe.
  // sh = forma del passaggio (vedi shape): start, pre (battiti di B prima dello scambio), post (di A dopo).
  // B sale nella prima metà di pre, A scende nella seconda metà di post: una parte corta = una sfumata veloce.
  const shaped = (p, sh) => {
    p.info.point = sh.pre;
    if (sh.pre !== sh.post) p.info.split = { pre: sh.pre, post: sh.post };
    return p;
  };
  const bassSwap = (style, sh, cue, reason) => {
    const { start, pre, post } = sh, L = pre + post;
    return shaped(make(parts ? 'stems' : style, L / 4, start, cue, [
      ...(parts ? [
        act(PREP, 'stems', B, 'stemsPrep', [0, 0, 0, 1]), act(pre / 2, 'stems', B, 'stemsInst', [0, 1, 0, 1]),
        act(pre, 'stems', A, 'stemsSwap', [0, 1, 0, 1]), act(pre, 'stems', B, 'stemsSwap', [1, 1, 1, 1]),
      ] : []),
      act(PREP, 'cue', B, 'prep'), set(PREP, `${B}.fader`, 0, 0, 'prep'), set(PREP, `${B}.low`, -1, 0, 'prep'),
      act(PREP, 'syncOn', B, 'sync'),
      act(0, 'play', B, 'play'),
      set(0, `${B}.fader`, fA, pre / 2, 'faderIn'),
      set(pre, `${A}.low`, -1, 4, 'bassSwap'), set(pre, `${B}.low`, 0, 4, 'bassSwap'),
      set(pre + post / 2, `${A}.fader`, 0, post / 2, 'faderOut'),
      ...end(L), ...tempoBack(L),
    ], reason), sh);
  };

  // Forma di un passaggio sovrapposto di `bars` battute: lo scambio S dove A perde i bassi (sulla frase). Dopo lo
  // scambio (post) metà passaggio, ma non oltre la fine di A; prima (pre) il resto, ma non oltre l'intro di B (introB:
  // battiti prima dei suoi bassi) né il tempo per prepararsi; se pre è stato tagliato, post si riallunga se A ha
  // musica. Almeno 2 battute per parte (o metà passaggio, se è più corto); null se non c'entra.
  // MIXA ORA: diviso a metà, dall'inizio della prossima frase.
  const bar4 = (x) => Math.floor(x / 4) * 4;
  const lens = barsPref && !forceBars ? tryLens([32, 16, 8]) : tryLens([32, 16, 8].filter((l) => l <= MAX_BARS[mode]));
  const shape = (bars, introB = Infinity) => {
    const T = 4 * bars, half = T / 2;
    if (soon) {
      const start = soonAt(PREP, T);
      return start == null || half > introB ? null : { start, pre: half, post: half };
    }
    // A almeno 2 battute dopo lo scambio; B almeno 4 prima dei suoi bassi (con meno intro entra con il filtro)
    const side = Math.min(8, half), minPre = introB < Infinity ? Math.min(16, half) : side;
    const S = point(sa.bassOut, a.endBeat - side, a.nowBeat - PREP + minPre);
    const left = bar4(a.endBeat - S);
    let post = Math.min(half, left);
    const pre = Math.min(T - post, bar4(introB), bar4(S + PREP - a.nowBeat), bar4(S));
    post = Math.min(T - pre, left);
    return pre >= minPre && post >= side ? { start: S - pre, pre, post } : null;
  };

  // loop dell'intro (8 battute): B parte con SYNC in loop sulla sua prima battuta e la ripete sotto ad A, con lo
  // scambio dei bassi a metà; quando A è uscito il loop si apre e B va avanti dal suo inizio. Serve quando l'intro
  // di B è corto: non conta dove entrano i suoi bassi (né quanto è sicura la struttura), solo la griglia.
  if (pick === 'introLoop') {
    // 8 battute, o quelle scelte (se non c'entrano, le più corte)
    const sh = (barsPref || forceBars ? tryLens([16, 8]) : [8]).map((l) => shape(l)).find(Boolean);
    if (!sh) return echoOut(a.nowBeat + 8, 'late');
    const { start, pre, post } = sh, L = pre + post;
    return shaped(make('introLoop', L / 4, start, dbB, [
      act(PREP, 'cue', B, 'prep'), set(PREP, `${B}.fader`, 0, 0, 'prep'), set(PREP, `${B}.low`, -1, 0, 'prep'),
      act(PREP, 'syncOn', B, 'sync'),
      act(0, 'play', B, 'play'), act(0, 'loop', B, 'introLoop', 4), set(0, `${B}.fader`, fA, pre / 2, 'faderIn'),
      set(pre, `${A}.low`, -1, 4, 'bassSwap'), set(pre, `${B}.low`, 0, 4, 'bassSwap'),
      set(pre + post / 2, `${A}.fader`, 0, post / 2, 'faderOut'),
      act(L, 'loopExit', B, 'introOpen'), ...end(L), ...tempoBack(L),
    ]), sh);
  }

  if (Math.min(sa.confidence, sb.confidence) < MIN_CONFIDENCE) {
    // 16 battute (o quelle scelte): scambio all'inizio dell'ultima frase che lascia metà passaggio dopo
    for (const bars of barsPref || forceBars ? tryLens([16, 8]) : [16]) {
      const half = 2 * bars, start = soonAt(PREP, 4 * bars) ?? phraseDown(a.endBeat - half) - half;
      const p = bassSwap('fixed', { start, pre: half, post: half }, dbB, 'uncertain');
      if (ok(start, p.steps)) return p;
    }
    return echoOut(a.endBeat - 8, 'late');
  }

  // B parte dal punto in cui mancano `pre` battiti ai suoi bassi
  for (const bars of lens) {
    const sh = shape(bars, sb.bassIn);
    if (sh) return bassSwap('bassSwap', sh, sb.bassIn - sh.pre);
  }
  // B ha i bassi quasi subito: entra filtrato dal suo primo battito (con le parti il suo basso si spegne comunque:
  // entra dal primo battito con la sola batteria)
  for (const bars of lens) {
    const sh = shape(bars);
    if (!sh) continue;
    if (parts) return bassSwap('bassSwap', sh, dbB);
    const { start, pre, post } = sh, L = pre + post;
    return shaped(make('filter', L / 4, start, dbB, [
      act(PREP, 'cue', B, 'prep'), set(PREP, `${B}.fader`, 0, 0, 'prep'), act(PREP, 'colorFx', B, 'prep', 5),
      set(PREP, `${B}.color`, 0.8, 0, 'prep'), act(PREP, 'syncOn', B, 'sync'),
      act(0, 'play', B, 'play'),
      set(0, `${B}.fader`, fA, pre / 2, 'faderIn'), set(0, `${B}.color`, 0, pre, 'filterIn'),
      set(pre, `${A}.color`, -0.8, post, 'filterOut'), set(pre, `${A}.low`, -1, 4, 'filterOut'),
      set(pre + post / 2, `${A}.fader`, 0, post / 2, 'faderOut'),
      ...end(L), ...tempoBack(L),
    ]), sh);
  }
  // non c'è più tempo per una sovrapposizione: eco subito
  return echoOut(a.nowBeat + 8, 'late');
}

// comando da evidenziare per un passo della scaletta: "B.low", "B.play", "bfx.on"… (null se il passo non ha un comando a schermo)
export function stepHint(s) {
  if (!s) return null;
  if (s.do === 'set') return s.control;
  const map = { play: 'play', pause: 'play', brake: 'play', spinUp: 'play', syncOn: 'sync', syncOff: 'sync', master: 'master', cue: 'cue', echoOn: 'bfx', echoOff: 'bfx', fxOn: 'bfx', fxOff: 'bfx', stems: 'stems' };
  const k = map[s.control];
  return k === 'bfx' ? 'bfx.on' : k ? `${s.deck}.${k}` : null;
}
