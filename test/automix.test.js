// Test dell'automix (renderer/js/automix-core.js): struttura del brano (dove entrano ed escono i bassi, l'"uno"
// della battuta) su picchi sintetici, e piano del passaggio fra due brani.
const assert = require('assert');

const RATE = 150;   // picchi al secondo, come PEAKS_PER_SEC dell'app

// picchi dei bassi: un colpo su ogni battito, forte (1.0) nelle battute [from, to) e debole (0.1) altrove;
// la prima battuta vera inizia al battito `phase` della griglia (che ha il battito 0 a t = 0)
function synthLow({ bpm, bars, bassBars: [from, to], phase, rate = RATE }) {
  const beats = phase + bars * 4;
  const n = Math.ceil(((beats + 1) * 60 / bpm) * rate);
  const low = new Float32Array(n).fill(0.02);
  for (let k = 0; k < beats; k++) {
    const bar = k < phase ? -1 : Math.floor((k - phase) / 4);
    const amp = bar >= from && bar < to ? 1 : 0.1;
    const i0 = Math.round((k * 60 / bpm) * rate);
    for (let j = 0; j < 12 && i0 + j < n; j++) low[i0 + j] = Math.max(low[i0 + j], amp * Math.exp(-j / 4));
  }
  return low;
}

function noiseLow(n, seed = 7) {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; out[i] = s / 0x7fffffff; }
  return out;
}

const grid = (bpm) => ({ bpm, offset: 0, anchors: [] });

(async () => {
  const M = await import('../renderer/js/automix-core.js');

  // ---------- struttura del brano ----------
  // intro senza bassi 16 battute, corpo 64, outro 32; l'"uno" al battito 0
  let s = M.trackStructure(synthLow({ bpm: 128, bars: 112, bassBars: [16, 80], phase: 0 }), RATE, grid(128), 112 * 4 * 60 / 128);
  assert.strictEqual(s.downbeat, 0, 'uno della battuta al battito 0');
  assert.strictEqual(s.bassIn, 64, 'bassi da battuta 16');
  assert.strictEqual(s.bassOut, 320, 'bassi fino a battuta 80');
  assert.ok(s.confidence >= 0.6, `confidenza alta su struttura netta (${s.confidence})`);

  // stessa struttura con l'uno della battuta al battito 2 della griglia
  s = M.trackStructure(synthLow({ bpm: 128, bars: 112, bassBars: [16, 80], phase: 2 }), RATE, grid(128), 112 * 4 * 60 / 128 + 1);
  assert.strictEqual(s.downbeat, 2, 'uno della battuta al battito 2');
  assert.strictEqual(s.bassIn, 66);
  assert.strictEqual(s.bassOut, 322);

  // bassi dall'inizio alla fine: bassIn = downbeat, bassOut = fine dell'ultima battuta
  s = M.trackStructure(synthLow({ bpm: 124, bars: 64, bassBars: [0, 64], phase: 0 }), RATE, grid(124), 64 * 4 * 60 / 124);
  assert.strictEqual(s.bassIn, 0);
  assert.strictEqual(s.bassOut, 256);

  // senza BPM non c'è struttura
  assert.strictEqual(M.trackStructure(new Float32Array(1000), RATE, { bpm: null, offset: 0, anchors: [] }, 6), null);

  // rumore piatto: nessuna struttura riconoscibile
  s = M.trackStructure(noiseLow(60 * RATE), RATE, grid(120), 60);
  assert.ok(s.confidence < 0.4, `confidenza bassa senza struttura (${s.confidence})`);
  console.log('struttura del brano: OK');

  // ---------- piano del passaggio ----------
  const st = (o = {}) => ({ downbeat: 0, bassIn: 64, bassOut: 448, bars: 144, confidence: 0.9, ...o });
  const A = (o = {}) => ({ deck: 'A', bpm: 128, key: { tonic: 9, mode: 'minor' }, structure: st(), endBeat: 576, nowBeat: 100, fader: 0.9, ...o });
  const B = (o = {}) => ({ deck: 'B', bpm: 126, key: { tonic: 4, mode: 'minor' }, structure: st(), endBeat: 576, ...o });
  const finite = (p) => Number.isFinite(p.start.beat) && Number.isFinite(p.cue.beat) && p.steps.every((x) => Number.isFinite(x.at));

  let p = M.planTransition(A(), B(), { mode: 'mix' });
  assert.strictEqual(p.style, 'bassSwap');
  assert.strictEqual(p.info.bars, 16, 'Mix mode: al massimo 16 battute');
  assert.strictEqual(p.start.beat, 448 - 32, 'S = bassOut di A, sovrapposizione da S − L/2');
  assert.strictEqual(p.cue.beat, 64 - 32, 'B parte dal bassIn − L/2');
  const swap = p.steps.filter((x) => x.say === 'bassSwap');
  assert.ok(swap.length === 2 && swap.every((x) => x.at === 32), 'scambio dei bassi a metà');
  assert.strictEqual(p.steps.find((x) => x.do === 'action' && x.control === 'play' && x.deck === 'B').at, 0);
  assert.strictEqual(p.steps.find((x) => x.control === 'A.low' && x.to === -1).at, 32, 'bassi di A via quando entrano quelli di B');
  assert.ok(p.steps.find((x) => x.control === 'B.low' && x.to === -1).at < 0, 'bassi di B tolti prima che parta');
  assert.ok(p.steps.some((x) => x.control === 'master' && x.deck === 'B') && p.steps.some((x) => x.control === 'syncOff' && x.deck === 'B'), 'a fine passaggio B diventa master senza SYNC');
  assert.ok(finite(p));

  // Learning mode: 32 battute se l'intro di B lo permette
  p = M.planTransition(A(), B({ structure: st({ bassIn: 128 }) }), { mode: 'learn' });
  assert.strictEqual(p.info.bars, 32, 'Learning mode: fino a 32 battute');
  assert.strictEqual(p.start.beat, 448 - 64);

  // lunghezza imposta (per i passaggi brevi del self-test)
  p = M.planTransition(A(), B({ structure: st({ bassIn: 16 }) }), { mode: 'mix', bars: 4 });
  assert.strictEqual(p.info.bars, 4);
  assert.strictEqual(p.cue.beat, 8);
  assert.strictEqual(p.start.beat, 448 - 8);

  // intro di B troppo corto (meno di 4 battute prima dei bassi) → filtro
  p = M.planTransition(A(), B({ structure: st({ bassIn: 8 }) }), { mode: 'mix' });
  assert.strictEqual(p.style, 'filter');
  assert.ok(p.steps.some((x) => x.control === 'colorFx' && x.arg === 5), 'filtro: COLOR FX su FILTER');

  // tempi lontani → eco; ottava doppia → non lontani
  p = M.planTransition(A(), B({ bpm: 140 }), { mode: 'mix' });
  assert.strictEqual(p.style, 'echoOut');
  // il BEAT FX del canale sta prima del fader: A si chiude con l'EQ, così la coda dell'eco resta
  assert.ok(['A.hi', 'A.mid', 'A.low'].every((c) => p.steps.find((x) => x.control === c && x.to === -1 && x.at === 0)), 'eco: A chiuso con l\'EQ');
  const echoOff = p.steps.find((x) => x.control === 'echoOff').at;
  assert.ok(p.steps.find((x) => x.control === 'A.fader').at >= 8 && echoOff > p.steps.find((x) => x.control === 'A.fader').at, 'fader di A giù solo dopo la coda, eco spenta per ultima');
  assert.ok(M.octaveDiff(87, 174) < 1e-9, 'ottava doppia = 0%');
  assert.ok(Math.abs(M.octaveDiff(128, 126) - 2 / 128) < 1e-9);
  assert.strictEqual(M.planTransition(A({ bpm: 87 }), B({ bpm: 174 }), { mode: 'mix' }).style, 'bassSwap');

  // senza griglia o struttura → eco (Review Focus 1: niente battiti NaN); confidenza bassa → ricetta fissa
  p = M.planTransition(A(), B({ bpm: null, structure: null }), { mode: 'mix' });
  assert.strictEqual(p.style, 'echoOut');
  assert.ok(finite(p), 'nessun battito NaN');
  assert.strictEqual(M.planTransition(A(), B({ structure: st({ confidence: 0.2 }) }), { mode: 'mix' }).style, 'fixed');

  // A quasi alla fine (Review Focus 2): nessuna mossa nel passato
  p = M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix' });
  assert.ok(p.start.beat + Math.min(...p.steps.map((x) => x.at)) >= 560, 'niente mosse prima di adesso');
  assert.ok(finite(p));

  // tonalità e differenza di tempo nel riepilogo (per le spiegazioni)
  assert.strictEqual(typeof p.info.keyCompat, 'boolean');

  // revisione: nessuna mossa dopo la fine del brano che esce (altrimenti l'orologio, legato ad A, si ferma)
  const plans = {
    normal: M.planTransition(A(), B(), { mode: 'mix' }),
    learn: M.planTransition(A(), B({ structure: st({ bassIn: 128 }) }), { mode: 'learn' }),
    filter: M.planTransition(A(), B({ structure: st({ bassIn: 8 }) }), { mode: 'mix' }),
    tempo: M.planTransition(A({ structure: st({ bassOut: 576 }) }), B({ bpm: 140 }), { mode: 'mix' }),
    noGrid: M.planTransition(A(), B({ bpm: null, structure: null }), { mode: 'mix' }),
    noGridA: M.planTransition(A({ bpm: null, structure: null }), B(), { mode: 'mix' }),
    fixed: M.planTransition(A(), B({ structure: st({ confidence: 0.2 }) }), { mode: 'mix' }),
    late: M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix' }),
    stems: M.planTransition(A({ stems: true }), B({ stems: true }), { mode: 'mix', style: 'stems' }),
    stemsEarly: M.planTransition(A({ stems: true }), B({ stems: true, structure: st({ bassIn: 8 }) }), { mode: 'mix', style: 'stems' }),
    brake: M.planTransition(A(), B(), { mode: 'mix', style: 'brake' }),
    cut: M.planTransition(A(), B(), { mode: 'mix', style: 'cut' }),
    backspin: M.planTransition(A(), B(), { mode: 'mix', style: 'backspin' }),
    loopRoll: M.planTransition(A(), B(), { mode: 'mix', style: 'loopRoll' }),
    brakeLate: M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix', style: 'brake' }),
    rollLate: M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix', style: 'loopRoll' }),
    rollNoGrid: M.planTransition(A({ bpm: null, structure: null }), B({ bpm: null, structure: null }), { mode: 'mix', style: 'loopRoll' }),
    introLoop: M.planTransition(A(), B(), { mode: 'mix', style: 'introLoop' }),
    loopFilter: M.planTransition(A(), B(), { mode: 'mix', style: 'loopFilter' }),
    noiseRise: M.planTransition(A(), B(), { mode: 'mix', style: 'noiseRise' }),
    scratchIn: M.planTransition(A(), B(), { mode: 'mix', style: 'scratchIn' }),
    scratchOut: M.planTransition(A(), B(), { mode: 'mix', style: 'scratchOut' }),
    reverbOut: M.planTransition(A(), B(), { mode: 'mix', style: 'reverbOut' }),
    rollEcho: M.planTransition(A(), B(), { mode: 'mix', style: 'rollEcho' }),
    flanger: M.planTransition(A(), B(), { mode: 'mix', style: 'flanger' }),
    flangerFilter: M.planTransition(A(), B({ structure: st({ bassIn: 8 }) }), { mode: 'mix', style: 'flanger' }),
    noiseLate: M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix', style: 'noiseRise' }),
    introLate: M.planTransition(A({ nowBeat: 560 }), B(), { mode: 'mix', style: 'introLoop' }),
    reverbNoGrid: M.planTransition(A({ bpm: null, structure: null }), B({ bpm: null, structure: null }), { mode: 'mix', style: 'reverbOut' }),
  };
  for (const [k, q] of Object.entries(plans)) {
    // il loop che si stringe tiene A in loop: basta che il primo loop cominci prima della fine di A
    const lastAt = k === 'rollLate' ? Math.min(...q.steps.filter((x) => x.control === 'loop').map((x) => x.at)) + 4 : Math.max(...q.steps.map((x) => x.at));
    assert.ok(q.start.beat + lastAt <= 576, `${k}: ultima mossa entro la fine di A`);
    assert.ok(q.steps.some((x) => x.control === 'xf' && x.to === 0.5 && x.at < 0), `${k}: crossfader al centro nella preparazione`);
  }
  // eco: B parte al suo tempo, non con il pitch rimasto dal brano prima
  assert.ok(plans.tempo.steps.some((x) => x.control === 'B.tempo' && x.to === 0 && !x.overBeats && x.at < 0), 'eco: tempo di B a zero');
  // il motivo della scelta, per spiegazioni vere
  assert.strictEqual(plans.tempo.info.reason, 'tempo');
  assert.strictEqual(plans.noGrid.info.reason, 'noGrid');
  assert.strictEqual(plans.late.info.reason, 'late');
  assert.strictEqual(plans.fixed.info.reason, 'uncertain');
  const T = await import('../renderer/js/automix-text.js');
  assert.ok(/troppo diversi/.test(T.explain('echo', plans.tempo).body), 'eco per il tempo: lo dice');
  assert.ok(!/troppo diversi/.test(T.explain('echo', plans.late).body), 'eco per mancanza di tempo: non parla di tempi diversi');
  assert.ok(!/troppo diversi/.test(T.explain('prep', plans.noGrid).body + T.explain('echo', plans.noGrid).body), 'eco senza griglia: non parla di tempi diversi');
  assert.ok(/struttura/.test(T.explain('prep', plans.fixed).body), 'ricetta fissa: dice che la struttura è incerta');
  assert.ok(/fader al livello di prima/.test(T.explain('end', plans.normal).body), 'fine: il fader torna al livello di prima, non "al centro"');
  console.log('piano del passaggio: OK');

  // STEMS: con le parti pronte su tutti e due i deck lo scambio dei bassi si fa anche con le parti (arg = VOCAL, INST, BASS, DRUMS)
  const ps = plans.stems;
  assert.strictEqual(ps.style, 'stems');
  assert.deepStrictEqual([ps.start.beat, ps.cue.beat, ps.info.bars], [plans.normal.start.beat, plans.normal.cue.beat, plans.normal.info.bars], 'stessi tempi dello scambio dei bassi');
  const L4s = 4 * ps.info.bars;
  const stemSteps = (deck, say) => ps.steps.filter((x) => x.do === 'action' && x.control === 'stems' && x.deck === deck && x.say === say);
  const prepB = stemSteps('B', 'stemsPrep');
  assert.ok(prepB.length === 1 && prepB[0].at < 0 && prepB[0].arg.join() === '0,0,0,1', 'B entra con la sola batteria');
  const instB = stemSteps('B', 'stemsInst');
  assert.ok(instB.length === 1 && instB[0].at > 0 && instB[0].at < L4s / 2 && instB[0].arg.join() === '0,1,0,1', 'poi entrano gli strumenti di B');
  const swA = stemSteps('A', 'stemsSwap'), swB = stemSteps('B', 'stemsSwap');
  assert.ok(swA.length === 1 && swA[0].at === L4s / 2 && swA[0].arg.join() === '0,1,0,1', 'allo scambio A perde voce e basso');
  assert.ok(swB.length === 1 && swB[0].at === L4s / 2 && swB[0].arg.join() === '1,1,1,1', 'allo scambio B ha tutte le parti');
  assert.ok(ps.steps.some((x) => x.control === 'A.low' && x.to === -1 && x.at === L4s / 2), 'resta anche lo scambio dei bassi con l\'EQ');
  assert.ok(!ps.steps.some((x) => x.control === 'stems' && x.deck === 'A' && x.at > L4s), 'A torna intero con il reset di fine passaggio');
  // stile Classico (quello di sempre): le parti non si usano mai, anche se sono pronte
  assert.strictEqual(M.planTransition(A({ stems: true }), B({ stems: true }), { mode: 'mix' }).style, 'bassSwap', 'Classico: niente parti');
  assert.strictEqual(M.planTransition(A({ stems: true }), B({ stems: true }), { mode: 'mix', style: 'classic' }).style, 'bassSwap');
  // STEMS scelto, senza le parti di uno dei due deck: il Classico
  assert.strictEqual(M.planTransition(A({ stems: true }), B(), { mode: 'mix', style: 'stems' }).style, 'bassSwap');
  assert.strictEqual(M.planTransition(A(), B({ stems: true }), { mode: 'mix', style: 'stems' }).style, 'bassSwap');
  assert.strictEqual(M.planTransition(A(), B({ structure: st({ bassIn: 8 }) }), { mode: 'mix', style: 'stems' }).style, 'filter');
  // con le parti il basso di B si spegne comunque: niente filtro, B entra dal suo primo battito con la sola batteria
  const pe = plans.stemsEarly;
  assert.strictEqual(pe.style, 'stems', 'STEMS al posto del filtro');
  assert.strictEqual(pe.cue.beat, 0, 'B dal suo primo battito');
  assert.ok(pe.steps.some((x) => x.control === 'stems' && x.deck === 'B' && x.at < 0 && x.arg.join() === '0,0,0,1'));
  assert.ok(!pe.steps.some((x) => x.control === 'colorFx'), 'niente filtro');
  // tempi troppo diversi: le parti non aiutano, eco
  assert.strictEqual(M.planTransition(A({ stems: true }), B({ stems: true, bpm: 140 }), { mode: 'mix', style: 'stems' }).style, 'echoOut');
  // spiegazioni vere per le mosse con le parti
  assert.ok(/batteria/.test(T.explain('prep', ps).body), 'STEMS: la preparazione dice che B entra con la sola batteria');
  assert.ok(/strumenti/.test(T.explain('stemsInst', ps).body));
  assert.ok(/voce/.test(T.explain('stemsSwap', ps).body) && /basso/.test(T.explain('stemsSwap', ps).body));
  assert.ok(/parti/.test(T.explain('end', ps).body), 'STEMS: a fine passaggio A torna con tutte le parti');
  assert.strictEqual(M.stepHint({ do: 'action', control: 'stems', deck: 'B' }), 'B.stems', 'stepHint: le parti accendono il pulsante STEMS');
  console.log('piano del passaggio con gli STEMS: OK');

  // ---------- stili senza sovrapposizione: frenata e partenza, taglio secco, backspin, loop che si stringe ----------
  // B parte dal suo primo battito al suo tempo (niente SYNC), sull'"uno" di una battuta di A
  const act = (p, control, deck) => p.steps.filter((x) => x.do === 'action' && x.control === control && (!deck || x.deck === deck));
  const setOf = (p, control) => p.steps.filter((x) => x.do === 'set' && x.control === control);
  for (const k of ['brake', 'cut', 'backspin', 'loopRoll']) {
    const q = plans[k];
    assert.strictEqual(q.style, k, `${k}: stile scelto`);
    assert.ok(finite(q), `${k}: nessun battito NaN`);
    assert.strictEqual(q.cue.beat, 0, `${k}: B dal suo primo battito`);
    assert.strictEqual((q.start.beat - 0) % 4, 0, `${k}: sull'uno di una battuta di A`);
    assert.ok(q.start.beat <= 448, `${k}: non dopo la fine dei bassi di A`);
    assert.ok(act(q, 'syncOff', 'B').some((x) => x.at < 0) && !act(q, 'syncOn').length, `${k}: B senza SYNC`);
    assert.ok(setOf(q, 'B.tempo').some((x) => x.to === 0 && x.at < 0 && !x.overBeats), `${k}: B al suo tempo`);
    assert.ok(setOf(q, 'B.fader').some((x) => x.to === 0 && x.at < 0), `${k}: B preparato a volume zero`);
    assert.ok(setOf(q, 'B.fader').some((x) => x.to === 0.9 && x.at === 0 && !x.overBeats), `${k}: B a volume pieno all'uno, di colpo`);
    assert.ok(act(q, 'pause', 'A').length && act(q, 'master', 'B').length, `${k}: alla fine A fermo e B master`);
  }
  for (const late of [plans.brakeLate, plans.rollLate]) {
    assert.ok(late.start.beat + Math.min(...late.steps.map((x) => x.at)) >= 560, 'niente mosse prima di adesso');
  }
  // frenata e partenza: nello stesso istante A frena fino a fermarsi in 1 battuta e B parte da fermo in 1 battuta
  const pb = plans.brake;
  assert.ok(act(pb, 'brake', 'A').length === 1 && act(pb, 'brake', 'A')[0].at === 0 && act(pb, 'brake', 'A')[0].arg === 4, 'A frena in 4 battiti');
  assert.ok(act(pb, 'spinUp', 'B').length === 1 && act(pb, 'spinUp', 'B')[0].at === 0 && act(pb, 'spinUp', 'B')[0].arg === 4, 'B parte da fermo in 4 battiti');
  assert.ok(!act(pb, 'play', 'B').length, 'B parte con la sua rampa, non con PLAY');
  // taglio secco: all'uno A giù e B su nello stesso momento, senza rampe
  const pc = plans.cut;
  assert.ok(setOf(pc, 'A.fader').some((x) => x.to === 0 && x.at === 0 && !x.overBeats), 'taglio: A giù di colpo');
  assert.ok(act(pc, 'play', 'B').some((x) => x.at === 0));
  // backspin: A gira all'indietro negli ultimi 2 battiti, B parte all'uno
  const pk = plans.backspin;
  assert.ok(act(pk, 'backspin', 'A').length === 1 && act(pk, 'backspin', 'A')[0].at === -2 && act(pk, 'backspin', 'A')[0].arg === 2, 'backspin di 2 battiti prima dell\'uno');
  assert.ok(act(pk, 'play', 'B').some((x) => x.at === 0) && setOf(pk, 'A.fader').some((x) => x.to === 0 && x.at === 0));
  // loop che si stringe: 4 battiti, poi 2, 1, ½ (due giri ciascuno, ½ quattro giri), poi B all'uno
  const pr = plans.loopRoll;
  assert.deepStrictEqual(act(pr, 'loop', 'A').map((x) => [x.at, x.arg]), [[-16, 4], [-8, 2], [-4, 1], [-2, 0.5]], 'loop 4 → 2 → 1 → ½');
  assert.ok(act(pr, 'loopExit', 'A').some((x) => x.at === 0) && act(pr, 'play', 'B').some((x) => x.at === 0));
  assert.ok(setOf(pr, 'A.fader').some((x) => x.to === 0 && x.at === 0), 'A si spegne all\'uno');
  // senza griglia e con tempi lontani si fanno lo stesso: i brani non suonano insieme
  assert.strictEqual(plans.rollNoGrid.style, 'loopRoll');
  assert.ok(finite(plans.rollNoGrid));
  assert.strictEqual(M.planTransition(A(), B({ bpm: 140 }), { mode: 'mix', style: 'brake' }).style, 'brake');
  // spiegazioni
  assert.ok(/rallenta/.test(T.explain('brake', pb).body) && /da fermo/.test(T.explain('brake', pb).body), 'frenata: spiegata');
  assert.ok(!/con SYNC/.test(T.explain('prep', pb).body), 'senza sovrapposizione la preparazione non parla di SYNC');
  assert.ok(/di colpo/.test(T.explain('cutDrop', pc).body));
  assert.ok(/indietro/.test(T.explain('backspin', pk).body));
  const rollMoves = pr.steps.filter((x) => x.control === 'loop');
  assert.ok(/4 battiti/.test(T.explain(rollMoves[0].say, pr, [rollMoves[0]]).body), 'loop: dice quanto è lungo');
  assert.ok(/½ battito/.test(T.explain(rollMoves[3].say, pr, [rollMoves[3]]).body));
  assert.ok(/uno/.test(T.explain('drop', pr).body));
  assert.strictEqual(M.stepHint({ do: 'action', control: 'brake', deck: 'A' }), 'A.play', 'stepHint: la frenata è il PLAY di A');
  assert.strictEqual(M.stepHint({ do: 'action', control: 'spinUp', deck: 'B' }), 'B.play');
  console.log('piano del passaggio senza sovrapposizione: OK');

  // ---------- stili con loop, scratch ed effetti ----------
  // quelli senza sovrapposizione seguono le stesse regole dei precedenti (B dal primo battito, al suo tempo, su di colpo all'uno)
  for (const k of ['loopFilter', 'noiseRise', 'scratchIn', 'scratchOut', 'reverbOut', 'rollEcho']) {
    const q = plans[k];
    assert.strictEqual(q.style, k, `${k}: stile scelto`);
    assert.ok(finite(q), `${k}: nessun battito NaN`);
    assert.strictEqual(q.cue.beat, 0, `${k}: B dal suo primo battito`);
    assert.strictEqual(q.start.beat % 4, 0, `${k}: sull'uno di una battuta di A`);
    assert.ok(q.start.beat <= 448, `${k}: non dopo la fine dei bassi di A`);
    assert.ok(act(q, 'syncOff', 'B').some((x) => x.at < 0) && !act(q, 'syncOn').length, `${k}: B senza SYNC`);
    assert.ok(setOf(q, 'B.tempo').some((x) => x.to === 0 && x.at < 0 && !x.overBeats), `${k}: B al suo tempo`);
    assert.ok(setOf(q, 'B.fader').some((x) => x.to === 0 && x.at < 0), `${k}: B preparato a volume zero`);
    assert.ok(setOf(q, 'B.fader').some((x) => x.to === 0.9 && x.at === 0 && !x.overBeats), `${k}: B a volume pieno all'uno`);
    assert.ok(act(q, 'pause', 'A').length && act(q, 'master', 'B').length, `${k}: alla fine A fermo e B master`);
    assert.ok(/non suonano insieme/.test(T.explain('prep', q).body), `${k}: la preparazione dice che i brani non si sovrappongono`);
  }
  // loop e filtro: loop di 1 battuta su A e filtro (COLOR FX FILTER) che sale in 4 battute, poi B all'uno
  const pf = plans.loopFilter;
  assert.deepStrictEqual(act(pf, 'loop', 'A').map((x) => [x.at, x.arg]), [[-16, 4]], 'loop di 1 battuta 4 battute prima dell\'uno');
  assert.ok(act(pf, 'colorFx', 'A').some((x) => x.arg === 5 && x.at === -16), 'COLOR FX su FILTER');
  assert.ok(setOf(pf, 'A.color').some((x) => x.to === 0.8 && x.at === -16 && x.overBeats === 16), 'il filtro sale in 4 battute');
  assert.ok(act(pf, 'loopExit', 'A').some((x) => x.at === 0) && act(pf, 'play', 'B').some((x) => x.at === 0));
  // salita di rumore: NOISE del COLOR FX che sale su A in 4 battute; B con la manopola COLOR a zero
  const pn = plans.noiseRise;
  assert.ok(act(pn, 'colorFx', 'A').some((x) => x.arg === 4 && x.at === -16), 'COLOR FX su NOISE');
  assert.ok(setOf(pn, 'A.color').some((x) => x.to === 0.9 && x.at === -16 && x.overBeats === 16), 'il rumore sale in 4 battute');
  assert.ok(setOf(pn, 'B.color').some((x) => x.to === 0 && x.at < 0), 'B senza effetto');
  assert.ok(setOf(pn, 'A.fader').some((x) => x.to === 0 && x.at === 0 && !x.overBeats), 'all\'uno A si spegne di colpo');
  // troppo tardi per 4 battute di rumore: taglio secco
  assert.strictEqual(plans.noiseLate.style, 'cut', 'rumore senza tempo: taglio secco');
  // scratch d'entrata: B a volume nell'ultima battuta e scratchato per 4 battiti; all'uno si lascia il disco (niente PLAY)
  const psi = plans.scratchIn;
  assert.deepStrictEqual(act(psi, 'scratch').map((x) => [x.deck, x.at, x.arg]), [['B', -4, 4]], 'scratch su B nell\'ultima battuta');
  assert.ok(setOf(psi, 'B.fader').some((x) => x.to === 0.9 && x.at === -4), 'lo scratch si sente');
  assert.ok(act(psi, 'scratchEnd', 'B').some((x) => x.at === 0) && !act(psi, 'play', 'B').length, 'all\'uno B parte lasciando il disco');
  assert.ok(setOf(psi, 'A.fader').some((x) => x.to === 0 && x.at === 0));
  // scratch d'uscita: A scratchato nell'ultima battuta mentre il fader scende, all'uno si ferma e parte B
  const pso = plans.scratchOut;
  assert.deepStrictEqual(act(pso, 'scratch').map((x) => [x.deck, x.at, x.arg]), [['A', -4, 4]], 'scratch su A nell\'ultima battuta');
  assert.ok(setOf(pso, 'A.fader').some((x) => x.to === 0 && x.at === -4 && x.overBeats === 4), 'il fader di A scende durante lo scratch');
  assert.ok(act(pso, 'scratchEnd', 'A').some((x) => x.at === 0) && act(pso, 'play', 'B').some((x) => x.at === 0));
  // riverbero in uscita: come l'eco, con il REVERB; si spegne alla fine (niente ECHO)
  const pv = plans.reverbOut;
  assert.deepStrictEqual(act(pv, 'fxOn', 'A').map((x) => [x.at, ...x.arg]), [[-4, 4]], 'REVERB su A una battuta prima');
  assert.ok(act(pv, 'fxOff', 'A').some((x) => x.at === 12) && !act(pv, 'echoOn').length, 'REVERB spento alla fine');
  assert.ok(['A.hi', 'A.mid', 'A.low'].every((c) => setOf(pv, c).some((x) => x.to === -1 && x.at === 0)), 'A chiuso con l\'EQ: resta la coda');
  assert.strictEqual(plans.reverbNoGrid.style, 'reverbOut', 'riverbero anche senza griglia');
  assert.ok(finite(plans.reverbNoGrid));
  assert.ok(/riverbero/.test(T.explain('cut', pv).body) && !/l'eco/.test(T.explain('cut', pv).body), 'la coda è del riverbero');
  // roll ed eco: SLIP ROLL ½, ¼, ⅛ nell'ultima battuta, all'uno ECHO di ¾
  const pe2 = plans.rollEcho;
  assert.deepStrictEqual(act(pe2, 'fxOn', 'A').map((x) => [x.at, ...x.arg]), [[-4, 10, 0.5], [-2, 10, 0.25], [-1, 10, 0.125], [0, 1, 0.75]], 'roll che si stringe, poi eco');
  assert.ok(act(pe2, 'fxOff', 'A').some((x) => x.at === 12));
  const rollSteps = pe2.steps.filter((x) => x.control === 'fxOn');
  assert.ok(/½ di battito/.test(T.explain('slipRoll', pe2, [rollSteps[0]]).title) && /⅛/.test(T.explain('slipRoll', pe2, [rollSteps[2]]).title), 'roll: dice quanto è lungo');
  // loop dell'intro: B con SYNC in loop sulla sua prima battuta per tutto il passaggio, poi il loop si apre
  const pi = plans.introLoop;
  assert.strictEqual(pi.style, 'introLoop');
  assert.ok(finite(pi));
  assert.strictEqual(pi.info.bars, 8, '8 battute');
  assert.strictEqual(pi.cue.beat, 0, 'B dal suo primo battito');
  assert.strictEqual(pi.start.beat, 448 - 16, 'scambio dei bassi dove finiscono quelli di A');
  assert.ok(act(pi, 'syncOn', 'B').some((x) => x.at < 0), 'B con SYNC');
  assert.deepStrictEqual(act(pi, 'loop', 'B').map((x) => [x.at, x.arg]), [[0, 4]], 'B in loop di 1 battuta da quando parte');
  assert.ok(act(pi, 'loopExit', 'B').some((x) => x.at === 32), 'il loop si apre a fine passaggio');
  assert.ok(setOf(pi, 'A.low').some((x) => x.to === -1 && x.at === 16) && setOf(pi, 'B.low').some((x) => x.to === 0 && x.at === 16), 'scambio dei bassi a metà');
  assert.strictEqual(M.planTransition(A(), B({ bpm: null, structure: null }), { mode: 'mix', style: 'introLoop' }).style, 'echoOut', 'loop dell\'intro senza griglia: eco');
  assert.strictEqual(plans.introLate.style, 'echoOut');
  assert.strictEqual(plans.introLate.info.reason, 'late');
  assert.ok(/prima battuta/.test(T.explain('introLoop', pi).body) && /apro il loop/.test(T.explain('introOpen', pi).body));
  // passaggio con flanger: il Classico, con il FLANGER su A dallo scambio alla fine
  const pfl = plans.flanger;
  assert.strictEqual(pfl.style, 'flanger');
  assert.strictEqual(pfl.info.base, 'bassSwap');
  assert.deepStrictEqual([pfl.start.beat, pfl.cue.beat, pfl.info.bars], [plans.normal.start.beat, plans.normal.cue.beat, plans.normal.info.bars], 'stessi tempi del Classico');
  const Lf = 4 * pfl.info.bars;
  assert.deepStrictEqual(act(pfl, 'fxOn', 'A').map((x) => [x.at, ...x.arg]), [[Lf / 2, 7, 8]], 'FLANGER (giro di 8 battiti) dallo scambio dei bassi');
  assert.ok(act(pfl, 'fxOff', 'A').some((x) => x.at === Lf), 'FLANGER spento a fine passaggio');
  assert.strictEqual(plans.flangerFilter.info.base, 'filter');
  assert.ok(/filtro/.test(T.explain('prep', plans.flangerFilter).body), 'flanger sul filtro: la preparazione parla del filtro');
  assert.strictEqual(M.planTransition(A(), B({ bpm: 140 }), { mode: 'mix', style: 'flanger' }).style, 'echoOut', 'flanger con tempi lontani: eco');
  assert.strictEqual(M.stepHint({ do: 'action', control: 'fxOn', deck: 'A' }), 'bfx.on', 'stepHint: effetto acceso');
  // ogni mossa ha la sua spiegazione
  for (const k of ['introLoop', 'loopFilter', 'noiseRise', 'scratchIn', 'scratchOut', 'reverbOut', 'rollEcho', 'flanger']) {
    for (const s of plans[k].steps) assert.ok(T.explain(s.say, plans[k], [s]).title, `${k}: spiegazione per "${s.say}"`);
  }
  console.log('piano del passaggio con loop, scratch ed effetti: OK');

  // ---------- Mixa ora (soon): all'inizio della prima frase di 8 battute di A da cui c'è il tempo di prepararsi ----------
  const soon = (style, o = {}) => M.planTransition(A(o), B(), { mode: 'mix', style, soon: true });
  // A a 100: preparazione dello scambio dei bassi 8 battiti → prima frase da 108 in su = 128
  p = soon('classic');
  assert.strictEqual(p.style, 'bassSwap');
  assert.strictEqual(p.start.beat, 128, 'Mixa ora: all\'inizio della frase dopo la preparazione');
  assert.strictEqual(p.info.bars, 16, 'Mixa ora: stessa lunghezza del passaggio');
  assert.strictEqual(p.cue.beat, 32, 'Mixa ora: B parte dallo stesso punto');
  assert.strictEqual(p.info.soon, 'phrase');
  assert.ok(p.start.beat + Math.min(...p.steps.map((x) => x.at)) >= 100, 'Mixa ora: la preparazione non è già passata');
  // la frase si conta dall'"uno" di A
  assert.strictEqual(M.planTransition(A({ structure: st({ downbeat: 2 }) }), B(), { mode: 'mix', soon: true }).start.beat, 130);
  // ogni stile si sposta all'inizio di una frase, con la sua preparazione
  for (const k of ['cut', 'brake', 'backspin', 'loopRoll', 'loopFilter', 'noiseRise', 'scratchIn', 'scratchOut', 'reverbOut', 'rollEcho', 'introLoop', 'flanger', 'stems']) {
    const q = soon(k), prepAt = q.start.beat + Math.min(...q.steps.map((x) => x.at));
    assert.ok(q.start.beat % 32 === 0 && q.start.beat < 416, `Mixa ora ${k}: inizio di frase prima del punto di sempre (${q.start.beat})`);
    assert.ok(prepAt >= 100 && prepAt < 100 + 32 + 32, `Mixa ora ${k}: la preparazione parte presto ma non è passata (${prepAt})`);
    assert.ok(q.info.soon, `Mixa ora ${k}: segnato nel piano`);
    assert.ok(/MIXA ORA/.test(T.explain('prep', q).body), `Mixa ora ${k}: la preparazione lo spiega`);
  }
  // tempi lontani: eco subito, all'inizio della frase
  p = M.planTransition(A(), B({ bpm: 140 }), { mode: 'mix', soon: true });
  assert.ok(p.style === 'echoOut' && p.start.beat === 128);
  // struttura incerta: passaggio standard, ma dalla prossima frase
  p = M.planTransition(A({ structure: st({ confidence: 0.1 }) }), B(), { mode: 'mix', soon: true });
  assert.ok(p.style === 'fixed' && p.start.beat === 128);
  // verso la fine: la frase in cui il passaggio intero entra ancora prima della fine di A (576)
  p = soon('classic', { nowBeat: 500 });
  assert.ok(p.style === 'bassSwap' && p.start.beat === 512 && p.info.bars === 16, `16 battute da 512 (${p.start.beat}, ${p.info.bars})`);
  p = soon('classic', { nowBeat: 530 });
  assert.ok(p.start.beat === 544 && p.info.bars === 8, `poi 8 battute da 544 (${p.start.beat}, ${p.info.bars})`);
  // nessuna frase va bene: la prima battuta utile
  p = soon('cut', { nowBeat: 548 });
  assert.ok(p.start.beat === 552 && p.info.soon === 'bar', `taglio alla prima battuta (${p.start.beat}, ${p.info.soon})`);
  assert.ok(/battuta/.test(T.explain('prep', p).body));
  // niente più tempo: come oggi in ritardo, e senza dire MIXA ORA
  p = soon('classic', { nowBeat: 566 });
  assert.strictEqual(p.info.soon, undefined);
  assert.ok(p.start.beat + Math.max(...p.steps.map((x) => x.at)) <= 576 || p.style === 'echoOut');
  // senza soon niente cambia
  assert.strictEqual(M.planTransition(A(), B(), { mode: 'mix' }).info.soon, undefined);
  console.log('Mixa ora: OK');

  // ---------- Auto: per ogni passaggio lo stile più adatto ai due brani ----------
  const auto = (oa = {}, ob = {}) => M.planTransition(A(oa), B(ob), { mode: 'mix', style: 'auto' });
  p = auto();
  assert.ok(p.style === 'bassSwap' && p.info.auto === 'default', `Auto: tempi e tonalità d'accordo → scambio dei bassi (${p.style}, ${p.info.auto})`);
  p = auto({}, { bpm: 100 });
  assert.ok(p.style === 'brake' && p.info.auto === 'slower', `Auto: B molto più lento → frenata (${p.style})`);
  p = auto({}, { bpm: 150 });
  assert.ok(p.style === 'noiseRise' && p.info.auto === 'faster', `Auto: B molto più veloce → salita di rumore (${p.style})`);
  p = auto({}, { bpm: 252 });   // 126 all'ottava sopra: tempi vicini, non "più veloce"
  assert.strictEqual(p.info.auto, 'default', 'Auto: il doppio tempo conta come lo stesso');
  p = auto({ structure: st({ confidence: 0.1 }) });
  assert.ok(p.style === 'fixed' && p.info.auto === 'unsure', `Auto: struttura incerta → Classico, ricetta fissa (${p.style})`);
  p = auto({ structure: null });
  assert.ok(p.style === 'echoOut' && p.info.auto === 'unsure', `Auto: senza struttura → Classico, eco (${p.style})`);
  p = auto({ stems: true }, { stems: true });
  assert.ok(p.style === 'stems' && p.info.auto === 'stems', `Auto: parti pronte → STEMS (${p.style})`);
  p = auto({ stems: true }, { stems: false });
  assert.strictEqual(p.style, 'bassSwap', 'Auto: parti pronte su un deck solo → niente STEMS');
  p = auto({}, { key: { tonic: 6, mode: 'major' } });   // La minore e Fa# maggiore: non compatibili
  assert.ok(p.style === 'echoOut' && p.info.auto === 'key' && p.info.reason === 'key', `Auto: tonalità lontane → eco in uscita (${p.style})`);
  p = auto({}, { structure: st({ bassIn: 8 }) });
  assert.ok(p.style === 'introLoop' && p.info.auto === 'shortIntro', `Auto: intro di B corta → loop dell'intro (${p.style})`);
  for (const [oa, ob] of [[{}, {}], [{}, { bpm: 100 }], [{}, { bpm: 150 }], [{ structure: st({ confidence: 0.1 }) }, {}], [{ stems: true }, { stems: true }],
    [{}, { key: { tonic: 6, mode: 'major' } }], [{}, { structure: st({ bassIn: 8 }) }]]) {
    const q = auto(oa, ob), body = T.explain('prep', q).body;
    assert.ok(finite(q) && /^Stile scelto da Auto: /.test(body), `Auto ${q.info.auto}: la preparazione dice la scelta (${body.slice(0, 60)})`);
  }
  // con MIXA ORA: lo stile scelto, all'inizio della prossima frase
  p = M.planTransition(A(), B({ bpm: 100 }), { mode: 'mix', style: 'auto', soon: true });
  assert.ok(p.style === 'brake' && p.info.auto === 'slower' && p.info.soon === 'phrase' && p.start.beat % 32 === 0, `Auto + MIXA ORA (${p.style}, ${p.start.beat})`);
  console.log('Auto: OK');

  // ---------- il punto del passaggio: inizio della frase di 8 battute dove A esce (entro 2 battute) ----------
  const at = (style, oa = {}, ob = {}) => M.planTransition(A(oa), B(ob), { mode: 'mix', style });
  p = at('classic', { structure: st({ bassOut: 452 }) });   // i bassi finiscono 1 battuta dopo la frase di 448
  assert.ok(p.start.beat === 448 - 32 && p.info.point === 32, `scambio dei bassi all'inizio della frase (${p.start.beat}, ${p.info.point})`);
  p = at('classic', { structure: st({ bassOut: 464 }) });   // a metà fra due frasi: la battuta, come prima
  assert.strictEqual(p.start.beat, 464 - 32, 'lontano dalle frasi: la battuta');
  p = at('classic', { structure: st({ bassOut: 454, downbeat: 2 }) });   // la frase si conta dall'"uno"
  assert.strictEqual(p.start.beat, 450 - 32, 'frase contata dall\'uno di A');
  p = at('cut', { structure: st({ bassOut: 452 }) });
  assert.ok(p.start.beat === 448 && p.info.point === 0, `taglio all'inizio della frase (${p.start.beat})`);
  p = at('reverbOut', { structure: st({ bassOut: 444 }) });
  assert.strictEqual(p.start.beat, 448, 'riverbero: A si chiude all\'inizio della frase');
  p = at('classic', { structure: st({ bassOut: 452 }) }, { bpm: 150 });   // tempi lontani: eco
  assert.ok(p.style === 'echoOut' && p.start.beat === 448, `eco all'inizio della frase (${p.start.beat})`);
  p = at('classic', { structure: st({ confidence: 0.1 }), endBeat: 590 });   // ricetta fissa: ultima frase con 8 battute dopo
  assert.ok(p.style === 'fixed' && p.start.beat === 544 - 32 && p.info.point === 32, `ricetta fissa sulla frase (${p.start.beat})`);
  p = at('classic', { structure: st({ bassOut: 574 }) });   // la frase di 576 non c'entra: quella prima
  assert.ok(p.start.beat + Math.max(...p.steps.map((x) => x.at)) <= 576 && (p.start.beat + p.info.point) % 32 === 0, `frase prima della fine (${p.start.beat})`);
  // la frase c'è ma non c'è più il tempo di prepararla: la battuta di prima, non un passaggio in ritardo
  p = at('classic', { nowBeat: 412, structure: st({ bassOut: 452 }) });
  assert.ok(p.style === 'bassSwap' && p.info.bars === 16 && p.start.beat === 420, `frase già passata per la preparazione: la battuta (${p.style}, ${p.info.bars}, ${p.start.beat})`);
  p = at('cut', { nowBeat: 446, structure: st({ bassOut: 452 }) });   // preparazione del taglio: 4 battiti
  assert.ok(p.start.beat === 452 && p.info.reason !== 'late', `taglio: frase già passata, la battuta (${p.start.beat})`);
  p = at('reverbOut', { nowBeat: 445, structure: st({ bassOut: 452 }) });   // preparazione 4 battiti
  assert.strictEqual(p.start.beat, 452, 'riverbero: frase già passata, la battuta');
  console.log('Punto del passaggio: OK');

  // ---------- battute scelte dall'utente (barsPref): la lunghezza dei passaggi sovrapposti; se non c'entra, la più lunga che c'entra ----------
  const len = (style, pref, oa = {}, ob = {}, mode = 'mix') => M.planTransition(A(oa), B(ob), { mode, style, barsPref: pref });
  p = len('classic', 32);
  assert.ok(p.style === 'bassSwap' && p.info.bars === 32 && p.start.beat === 448 - 64 && p.cue.beat === 0, `32 battute anche in Mix (${p.info.bars}, ${p.start.beat})`);
  p = len('classic', 4);
  assert.ok(p.info.bars === 4 && p.start.beat === 448 - 8 && p.info.point === 8, `4 battute (${p.info.bars}, ${p.start.beat})`);
  p = len('classic', 64);   // B ha 64 battiti prima dei bassi, A 128 dopo lo scambio: 16 + 32 = 48 battute
  assert.ok(p.info.bars === 48 && p.info.barsWanted === 64, `64 non c'entra: 48 (${p.info.bars})`);
  assert.ok(/Volevi 64 battute/.test(T.explain('prep', p).body), 'Learning: dice che le battute scelte non c\'entrano');
  assert.ok(!/Volevi/.test(T.explain('prep', len('classic', 32)).body), 'Learning: niente avviso se c\'entrano');
  p = len('stems', 8, { stems: true }, { stems: true });
  assert.ok(p.style === 'stems' && p.info.bars === 8, `STEMS in 8 battute (${p.info.bars})`);
  p = len('introLoop', 16);
  assert.ok(p.style === 'introLoop' && p.info.bars === 16, `loop dell'intro in 16 battute (${p.info.bars})`);
  p = len('flanger', 8);
  assert.ok(p.style === 'flanger' && p.info.bars === 8, `flanger in 8 battute (${p.info.bars})`);
  p = len('classic', 8, { structure: st({ confidence: 0.1 }) });   // ricetta fissa: 8 battute, scambio sull'ultima frase con 4 battute dopo
  assert.ok(p.style === 'fixed' && p.info.bars === 8 && p.start.beat === 544 - 16, `ricetta fissa in 8 battute (${p.info.bars}, ${p.start.beat})`);
  p = len('classic', 16, {}, { structure: st({ bassIn: 0 }) });   // B ha i bassi subito: filtro
  assert.ok(p.style === 'filter' && p.info.bars === 16, `filtro in 16 battute (${p.style}, ${p.info.bars})`);
  p = len('cut', 32);
  assert.ok(p.style === 'cut' && p.info.bars === 1 && p.info.barsWanted === undefined, 'taglio: le battute scelte non contano');
  p = len('auto', 32);
  assert.ok(p.info.auto === 'default' && p.info.bars === 32, `Auto con 32 battute (${p.info.bars})`);
  p = M.planTransition(A(), B(), { mode: 'mix', style: 'classic', barsPref: 8, soon: true });
  assert.ok(p.info.bars === 8 && p.info.soon === 'phrase', `MIXA ORA con 8 battute (${p.info.bars})`);
  assert.strictEqual(M.planTransition(A(), B(), { mode: 'mix', bars: 4, barsPref: 32 }).info.bars, 4, 'bars (test) vince sulle battute scelte');
  console.log('Battute scelte: OK');

  // ---------- passaggio diviso secondo la musica: prima dello scambio (pre) l'intro di B, dopo (post) quello che resta di A ----------
  const stepAt = (q, say, control) => q.steps.find((x) => x.say === say && (!control || x.control === control));
  p = at('classic');
  assert.ok(p.info.split === undefined && p.info.point === 32, 'con spazio da tutte e due le parti: diviso a metà');
  p = at('classic', { endBeat: 464 });   // A finisce 16 battiti dopo lo scambio (448)
  assert.ok(p.style === 'bassSwap' && p.info.bars === 16 && p.start.beat === 448 - 48 && p.info.point === 48, `A finisce presto: lo scambio resta dove A perde i bassi (${p.start.beat}, ${p.info.point})`);
  assert.ok(p.info.split && p.info.split.pre === 48 && p.info.split.post === 16, 'pre 12 battute, post 4');
  assert.ok(stepAt(p, 'faderOut').at === 56 && stepAt(p, 'faderOut').overBeats === 8, `A sfuma in fretta: 2 battute (${stepAt(p, 'faderOut').at}, ${stepAt(p, 'faderOut').overBeats})`);
  assert.ok(stepAt(p, 'faderIn').overBeats === 24 && stepAt(p, 'bassSwap').at === 48 && stepAt(p, 'end').at === 64, 'B sale in metà di pre, scambio a pre, fine a T');
  assert.ok(/sfum/.test(T.explain('prep', p).body), 'Learning: dice che A sfuma in fretta');
  p = at('classic', {}, { structure: st({ bassIn: 16 }) });   // B ha 4 battute prima dei bassi
  assert.ok(p.style === 'bassSwap' && p.info.bars === 16 && p.cue.beat === 0 && p.info.split.pre === 16 && p.info.split.post === 48, `B ha poca intro: entra tardi (${p.info.bars}, ${JSON.stringify(p.info.split)})`);
  assert.ok(p.start.beat === 448 - 16 && stepAt(p, 'faderIn').overBeats === 8 && stepAt(p, 'faderOut').at === 16 + 24, `B sale in fretta, A esce lento (${p.start.beat})`);
  assert.ok(/intro/.test(T.explain('prep', p).body), 'Learning: dice che B ha poca intro');
  p = at('stems', { stems: true, endBeat: 464 }, { stems: true });
  assert.ok(p.style === 'stems' && p.steps.find((x) => x.say === 'stemsInst').at === 24 && p.steps.filter((x) => x.say === 'stemsSwap').every((x) => x.at === 48), 'STEMS: strumenti a metà di pre, voce e basso allo scambio');
  p = len('introLoop', 16, { endBeat: 464 });
  assert.ok(p.style === 'introLoop' && p.info.split && p.info.split.post === 16 && stepAt(p, 'introOpen').at === p.info.split.pre + 16, `loop dell'intro diviso secondo A (${JSON.stringify(p.info.split)})`);
  p = at('classic', { endBeat: 464 }, { structure: st({ bassIn: 0 }) });   // filtro: B dal suo primo battito
  assert.ok(p.style === 'filter' && p.info.split.post === 16 && stepAt(p, 'filterOut').at === 48, `filtro diviso secondo A (${p.style}, ${JSON.stringify(p.info.split)})`);
  p = at('flanger', { endBeat: 464 });
  assert.ok(p.style === 'flanger' && p.steps.find((x) => x.say === 'flanger').at === 48, 'flanger dallo scambio');
  p = at('classic', { endBeat: 464, structure: st({ confidence: 0.1 }) });   // ricetta fissa: a metà
  assert.ok(p.style === 'fixed' && p.info.split === undefined, 'ricetta fissa: divisa a metà');
  p = M.planTransition(A({ endBeat: 464 }), B(), { mode: 'mix', soon: true });   // MIXA ORA: a metà
  assert.ok(p.info.split === undefined, 'MIXA ORA: diviso a metà');
  assert.strictEqual(M.planTransition(A(), B(), { mode: 'mix', bars: 2 }).info.bars, 2, 'passaggi cortissimi (self-test) ancora possibili');
  console.log('Passaggio diviso secondo la musica: OK');

  // ---------- Battute anche per salite (rumore, loop che si stringe, loop e filtro) e code (eco, riverbero, roll ed eco) ----------
  // il punto non si sposta: si prende la durata più lunga che c'entra attorno al punto di sempre
  const rise = (q) => -Math.min(...q.steps.filter((x) => x.say !== 'prep' && x.control !== 'xf').map((x) => x.at));
  p = len('noiseRise', 8);
  assert.ok(rise(p) === 32 && p.start.beat === 448 && p.steps.find((x) => x.control === 'A.color').overBeats === 32, `salita di rumore in 8 battute (${rise(p)})`);
  assert.strictEqual(rise(at('noiseRise')), 16, 'Batt. auto: 4 battute come prima');
  p = len('loopRoll', 8);
  assert.deepStrictEqual(p.steps.filter((x) => x.control === 'loop').map((x) => [x.at, x.arg]), [[-32, 4], [-16, 2], [-8, 1], [-4, 0.5]], 'loop che si stringe in 8 battute');
  p = len('loopFilter', 16);
  assert.ok(rise(p) === 64 && p.steps.find((x) => x.control === 'A.color').overBeats === 64, `loop e filtro in 16 battute (${rise(p)})`);
  p = len('noiseRise', 64, { nowBeat: 330 });   // da 330 a 448 non c'entrano 64 battute né 32: 16
  assert.ok(rise(p) === 64 && p.start.beat === 448, `salita: la più lunga che c'entra (${rise(p)}, ${p.start.beat})`);
  p = len('reverbOut', 8);
  assert.ok(p.steps.find((x) => x.control === 'fxOff').at === 32 && stepAt(p, 'end', 'A.fader').at === 28 && p.start.beat === 448, `riverbero: coda di 8 battute (${p.steps.find((x) => x.control === 'fxOff').at})`);
  p = len('echoOut', 4);   // Auto, tonalità lontane: eco in uscita
  assert.strictEqual(p.steps.find((x) => x.control === 'echoOff').at, 16, 'eco: coda di 4 battute');
  p = at('reverbOut');
  assert.strictEqual(p.steps.find((x) => x.control === 'fxOff').at, 12, 'Batt. auto: coda di 3 battute come prima');
  p = len('rollEcho', 32, { endBeat: 470, structure: st({ bassOut: 448 }) });   // dopo 448 restano 22 battiti: coda di 16
  assert.ok(p.start.beat === 448 && p.steps.find((x) => x.control === 'fxOff').at === 16, `coda: la più lunga che c'entra (${p.start.beat}, ${p.steps.find((x) => x.control === 'fxOff').at})`);
  for (const k of ['cut', 'brake', 'backspin', 'scratchIn', 'scratchOut']) {
    const q = len(k, 32), r = at(k);
    assert.deepStrictEqual(q.steps.map((x) => x.at), r.steps.map((x) => x.at), `${k}: colpo secco, le battute non contano`);
  }
  console.log('Battute per tutti gli stili: OK');

  assert.strictEqual(M.stepHint({ do: 'action', control: 'echoOn', deck: 'A' }), 'bfx.on', 'stepHint: eco acceso');
  assert.strictEqual(M.stepHint({ do: 'set', control: 'B.low', to: -1 }), 'B.low');
  assert.strictEqual(M.stepHint({ do: 'action', control: 'play', deck: 'B' }), 'B.play');
  assert.strictEqual(M.stepHint({ do: 'action', control: 'reset', deck: 'A' }), null);

  console.log('automix: tutti i test OK');
})().catch((e) => { console.error(e); process.exit(1); });
