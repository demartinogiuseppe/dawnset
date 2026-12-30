// Dalla mossa alla scaletta per la console (Task 7): ogni evento della lettura del mix diventa una "mossa tipica" nel
// formato dell'automix ({ at, do, control, to?, overBeats?, deck?, arg?, say }, at in battiti dalla mossa), che la vista
// della console esegue muovendo solo i comandi a schermo. Funzioni pure, senza DOM.
import { timeAt } from './grid.js';
import { level } from './mix-detect.js';
import { BEAT_FX, COLOR_FILTER } from './fx.js';

const FX = (name) => BEAT_FX.indexOf(name);
const PREP = -8;                 // battiti prima della mossa in cui si prepara l'altro deck (come l'automix)
export const PITCH_RANGE_PCT = 10;   // corsa del pitch di un deck all'avvio: il tempo del comando è la frazione di questa
const FILTER_TO = 0.8;           // COLOR a fondo corsa nei movimenti di filtro
const DEFAULT_BAR_SEC = 2;       // una battuta senza griglia: 120 BPM

export const deckOf = (trackNo) => (trackNo % 2 === 1 ? 'A' : 'B');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fin = (v, d) => (Number.isFinite(v) ? v : d);

// comandi a schermo (set) e azioni che una scaletta può usare
const SET_KINDS = ['fader', 'hi', 'mid', 'low', 'color', 'tempo'];
export const VIEW_CONTROLS = new Set([
  'xf', ...['A', 'B'].flatMap((d) => SET_KINDS.map((k) => `${d}.${k}`)),
  'cue', 'play', 'pause', 'syncOn', 'syncOff', 'master', 'reset', 'colorFx',
  'echoOn', 'echoOff', 'fxOn', 'fxOff', 'loopIn', 'loopOut', 'loopExit', 'jog',
]);

const set = (at, control, to, overBeats, say) => ({ at, do: 'set', control, to, ...(overBeats ? { overBeats } : {}), say });
const act = (at, control, deck, say, arg) => ({ at, do: 'action', control, deck, say, ...(arg !== undefined ? { arg } : {}) });

// battiti fra due istanti del mix: sulla griglia del mix se entrambi i battiti ci sono, altrimenti col tempo del brano
function beatsBetween(a, b, lettura) {
  if (a.beat != null && b.beat != null) return b.beat - a.beat;
  const tr = (lettura.tracks || [])[(a.tracks[0] || 1) - 1];
  return ((b.t - a.t) * fin(tr && tr.bpm, 120)) / 60;
}

// lo scambio dei bassi dello stesso passaggio: stessa coppia di brani, dentro la sovrapposizione
function findSwap(ev, lettura, L) {
  const key = ev.tracks.join();
  return (lettura.events || []).find((e) => {
    if (e.kind !== 'bassSwap' || e.tracks.join() !== key) return false;
    const d = beatsBetween(ev, e, lettura);
    return d >= -1 && d <= L + 4;
  });
}

// gli scambi dei bassi che un passaggio suona da se (stessa regola di findSwap)
function absorbedSwaps(lettura) {
  const set = new Set();
  for (const e of lettura.events || []) {
    if (e.kind !== 'transition') continue;
    const sw = findSwap(e, lettura, Math.max(16, fin(e.params.bars, 0) * 4));
    if (sw) set.add(sw);
  }
  return set;
}

const swapSteps = (at, A, B) => [set(at, `${A}.low`, -1, 4, 'bassSwap'), set(at, `${B}.low`, 0, 4, 'bassSwap')];

function transitionSteps(ev, lettura, A, B) {
  const L = Math.max(16, fin(ev.params.bars, 0) * 4);
  const swap = findSwap(ev, lettura, L);
  const swapAt = swap ? clamp(beatsBetween(ev, swap, lettura), 0, L) : null;
  const ramp = clamp(L / 4, 4, 16);
  return [
    act(PREP, 'cue', B, 'prep'), set(PREP, `${B}.fader`, 0, 0, 'prep'),
    set(PREP, `${B}.tempo`, 0, 0, 'prep'),   // B al suo tempo, non col pitch rimasto dal brano prima
    ...(swap ? [set(PREP, `${B}.low`, -1, 0, 'prep')] : []),
    act(PREP, 'syncOn', B, 'sync'),
    act(0, 'play', B, 'play'),
    set(0, `${B}.fader`, 1, ramp, 'faderIn'),
    ...(swap ? swapSteps(swapAt, A, B) : []),
    set((3 * L) / 4, `${A}.fader`, 0, L / 4, 'faderOut'),
    act(L, 'pause', A, 'end'), act(L, 'master', B, 'end'), act(L, 'syncOff', B, 'end'), act(L, 'reset', A, 'end'),
  ];
}

function loopSteps(ev, D) {
  const P = fin(ev.params.period, 1), total = Math.max(P, fin(ev.params.beats, P));
  // un roll accorcia il periodo a ogni giro: lunghezze dimezzate una dopo l'altra
  const lens = ev.params.roll ? [P, P / 2, P / 4, P / 8].filter((l) => l >= 1 / 8) : [P];
  const slot = total / lens.length, out = [];
  lens.forEach((l, k) => {
    out.push(act(k * slot, 'loopIn', D, 'loop', l), act(k * slot + l, 'loopOut', D, 'loop', l));
  });
  out.push(act(total, 'loopExit', D, 'loop'));
  return out;
}

function stepsFor(ev, lettura, from, to) {
  const p = ev.params || {};
  switch (ev.kind) {
    case 'transition': return transitionSteps(ev, lettura, from, to);
    case 'cut': return [
      act(PREP, 'cue', to, 'prep'), set(PREP, `${to}.fader`, 0, 0, 'prep'),
      set(0, `${from}.fader`, 0, 0, 'cut'), act(0, 'play', to, 'cut'), set(0, `${to}.fader`, 1, 0, 'cut'),
      act(0, 'pause', from, 'end'), act(0, 'master', to, 'end'),
    ];
    case 'echo': {
      const off = Math.max(4, fin(p.decayBars, 1) * 4), eq = ['hi', 'mid', 'low'];
      // un eco che chiude il brano (poco prima di un taglio o di un passaggio) lascia il deck chiuso; a meta brano si riapre
      const ends = (lettura.events || []).some((e) => (e.kind === 'cut' || e.kind === 'transition') && e.tracks[0] === ev.tracks[0]
        && beatsBetween(ev, e, lettura) >= -4 && beatsBetween(ev, e, lettura) <= 32);
      return [
        act(-4, 'echoOn', from, 'echo', fin(p.period, 1)),
        ...eq.map((k) => set(0, `${from}.${k}`, -1, 1, 'cut')),
        act(off, 'echoOff', from, 'end'),
        ...(ends ? [] : eq.map((k) => set(off, `${from}.${k}`, 0, 0, 'end'))),
      ];
    }
    case 'reverb': return [act(0, 'fxOn', from, 'fx', FX('REVERB')), act(Math.max(4, fin(p.tailBars, 1) * 4), 'fxOff', from, 'end')];
    case 'flanger': return [act(0, 'fxOn', from, 'fx', FX('FLANGER')), act(8, 'fxOff', from, 'end')];
    case 'brake': return [act(0, 'fxOn', from, 'fx', FX('VINYL BRAKE')), act(Math.max(1, fin(p.beats, 2)), 'fxOff', from, 'end')];
    case 'filter': {
      // passa-alto = positivo; "up" = la frequenza di taglio sale (il filtro si chiude sul suono), "down" = si apre
      const sign = p.type === 'hp' ? 1 : -1, over = Math.max(1, fin(p.bars, 1) * 4);
      // chiude (da 0 al fondo) il passa-alto che sale e il passa-basso che scende; altrimenti si apre
      const closes = (p.type === 'hp') === (p.dir === 'up');
      return !closes
        ? [act(-1, 'colorFx', from, 'fx', COLOR_FILTER), set(-1, `${from}.color`, sign * FILTER_TO, 0, 'filter'), set(0, `${from}.color`, 0, over, 'filter')]
        : [act(-1, 'colorFx', from, 'fx', COLOR_FILTER), set(0, `${from}.color`, sign * FILTER_TO, over, 'filter')];
    }
    case 'loop': return loopSteps(ev, from);
    case 'tempo': {
      const f = fin(p.from, 0), t = fin(p.to, 0), frac = f > 0 && t > 0 ? ((t / f - 1) * 100) / PITCH_RANGE_PCT : 0;
      return [set(0, `${from}.tempo`, clamp(frac, -1, 1), Math.max(4, fin(p.bars, 1) * 4), 'tempo')];
    }
    case 'scratch': return [act(0, 'jog', from, 'scratch', Math.max(1, fin(p.beats, 1)))];
    case 'bassSwap': return swapSteps(0, from, to);
    default: return [];
  }
}

// La scaletta di una mossa. Brani dispari sul deck A, pari sul B; `from` è il deck del primo brano dell'evento.
export function eventScript(ev, lettura) {
  const two = ev.tracks.length > 1;
  const from = deckOf(ev.tracks[0]), to = two ? deckOf(ev.tracks[1]) : from;
  const steps = stepsFor(ev, lettura, from, to).filter((s) => Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
  return {
    version: 1, from, to, style: ev.kind, info: { ...ev.params, why: ev.why || null },
    start: { deck: from, beat: fin(ev.beat, fin(ev.t, 0) * 2) },   // senza griglia: 120 BPM
    steps,
  };
}

const RANK = { sure: 2, maybe: 1, hidden: 0 };

// Le soste della rilettura: per ogni mossa a livello minLevel o più, da dove far girare il loop d'attesa (4 battute
// prima), il punto della mossa e dove finisce (fine dell'ultima azione + 2 battute), in secondi del mix. Senza
// griglia in quel tratto una battuta dura 2 s.
export function replayStops(lettura, minLevel) {
  const g = lettura.grid, min = RANK[minLevel] ?? 2, out = [], absorbed = absorbedSwaps(lettura);
  (lettura.events || []).forEach((ev, i) => {
    if (RANK[level(ev.conf)] < min || absorbed.has(ev)) return;
    const sc = eventScript(ev, lettura);
    const last = sc.steps.reduce((m, s) => Math.max(m, s.at + (s.overBeats || 0)), 0);
    const onGrid = ev.beat != null && g && g.bpm && !(g.gaps || []).some((x) => ev.t >= x.from && ev.t < x.to);
    const wait = onGrid ? timeAt(g, ev.beat - 16) : NaN, until = onGrid ? timeAt(g, ev.beat + last + 8) : NaN;
    out.push({
      i,
      waitFrom: Number.isFinite(wait) && wait < ev.t ? Math.max(0, wait) : Math.max(0, ev.t - 4 * DEFAULT_BAR_SEC),
      at: ev.t,
      until: Number.isFinite(until) && until > ev.t ? until : ev.t + (last / 4 + 2) * DEFAULT_BAR_SEC,
    });
  });
  return out;
}
