// Banco di prova della lettura dei mix (non è un test di npm): legge i mix fatti da test/mix-make.js e confronta le
// mosse trovate con le risposte.
//   node test/mix-bench.js <cartella dei mix> [--verbose] [--fresh]
// Una mossa trovata è giusta se il tipo coincide e |Δt| ≤ 2 battute (passaggio e taglio valgono l'uno per l'altro);
// ogni risposta si accoppia al più con una mossa. Per tipo: trovate su totali, `sicuro` sbagliate (%), inventate ogni
// 10 minuti (mosse mostrate, sicure o probabili, senza risposta). Obiettivi dello spec: passaggi trovati ≥ 90 %,
// `sicuro` sbagliate ≤ 5 %, inventate ≤ 1 ogni 10 minuti; esce con codice 1 se uno non è raggiunto. I tipi con il
// tetto a probabile mostrano solo i numeri, più la riga "pronto per sicuro" (con la sicurezza che avrebbero senza tetto).
// Le caratteristiche del suono di ogni mix si tengono in mix-<n>.feat (si rifanno con --fresh o se il .wav è più nuovo).
const fs = require('fs');
const path = require('path');

const TOL_BARS = 2;
const ROWS = ['passaggio', 'bassSwap', 'loop', 'loop lungo', 'echo', 'reverb', 'filter', 'flanger', 'brake', 'tempo', 'scratch'];
const rowOf = (e) => (e.kind === 'transition' || e.kind === 'cut' ? 'passaggio' : e.kind === 'loop' ? (e.params.long ? 'loop lungo' : 'loop') : e.kind);
const group = (k) => (k === 'cut' ? 'transition' : k);

// ---- caratteristiche su disco: intestazione JSON + array tipizzati uno dopo l'altro ----
function saveFeatures(file, F) {
  const bufs = [];
  let off = 0;
  const walk = (v) => {
    if (ArrayBuffer.isView(v)) {
      const b = Buffer.from(v.buffer, v.byteOffset, v.byteLength), d = { $t: v.constructor.name, off, len: v.length };
      bufs.push(b); off += b.length;
      const pad = (8 - (off % 8)) % 8; if (pad) { bufs.push(Buffer.alloc(pad)); off += pad; }
      return d;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const head = Buffer.from(JSON.stringify(walk(F)));
  const h = Buffer.alloc(8); h.writeUInt32LE(head.length, 0);
  fs.writeFileSync(file, Buffer.concat([h, head, Buffer.alloc((8 - (head.length % 8)) % 8), ...bufs]));
}
function loadFeatures(file) {
  const b = fs.readFileSync(file), hl = b.readUInt32LE(0), base = 8 + hl + ((8 - (hl % 8)) % 8);
  const T = { Float32Array, Float64Array, Int32Array, Uint8Array, Uint32Array, Int16Array };
  const walk = (v) => {
    if (v && v.$t) { const C = T[v.$t], a = new C(v.len); new Uint8Array(a.buffer).set(b.subarray(base + v.off, base + v.off + v.len * C.BYTES_PER_ELEMENT)); return a; }
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(JSON.parse(b.subarray(8, 8 + hl).toString()));
}

// accoppia risposte e mosse (stesso gruppo, |Δt| ≤ 2 battute), i più vicini per primi → mappa mossa → risposta
function match(truths, dets) {
  const pairs = [];
  truths.forEach((a, i) => dets.forEach((d, j) => {
    const dt = Math.abs(d.t - a.t);
    if (group(d.kind) === group(a.kind) && dt <= TOL_BARS * 240 / a.params.bpm) pairs.push([dt, i, j]);
  }));
  pairs.sort((x, y) => x[0] - y[0]);
  const ti = new Map(), dj = new Map();
  for (const [, i, j] of pairs) if (!ti.has(i) && !dj.has(j)) { ti.set(i, j); dj.set(j, i); }
  return { byTruth: ti, byDet: dj };
}

const cosDist = (x, y) => { let xy = 0, xx = 0, yy = 0; for (let k = 0; k < x.length; k++) { xy += x[k] * y[k]; xx += x[k] * x[k]; yy += y[k] * y[k]; } return xx > 0 && yy > 0 ? 1 - xy / Math.sqrt(xx * yy) : 0; };
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + ' %' : '—');
const q = (v, p) => { if (!v.length) return NaN; const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

async function main() {
  const args = process.argv.slice(2), verbose = args.includes('--verbose'), fresh = args.includes('--fresh');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) { console.error('uso: node test/mix-bench.js <cartella dei mix> [--verbose] [--fresh]'); process.exit(2); }
  const { analyzeMixFile } = await import('../tools/mix-analyze.mjs');
  const D = await import('../renderer/js/mix-detect.js');
  const M = await import('../renderer/js/mix-segments.js');
  const { DETECTORS } = D;   // gli stessi rilevatori di readMix
  // un tipo ha il tetto se capConf (senza STEMS, come qui) abbassa una mossa sicura
  const probe = { passaggio: { kind: 'transition', params: {} }, 'loop lungo': { kind: 'loop', params: { long: true } }, loop: { kind: 'loop', params: { long: false } } };
  const capped = (row) => D.capConf({ conf: 1, ...(probe[row] || { kind: row, params: {} }) }, { stems: false }) < 1;
  const S = Object.fromEntries(ROWS.map((r) => [r, { truths: 0, found: 0, rawFound: 0, preFound: 0, shown: 0, sure: 0, sureWrong: 0, invented: 0, preSure: 0, preSureWrong: 0 }]));
  const diag = { filtered: [], plain: [], cutAsTrans: 0, transAsCut: 0, inventedJoins: [], repeat: { total: 0, rawFound: 0, found: 0 },
    songFx: { total: 0, raw: 0, shown: 0 }, breaks: [], neighbour: [], neighbourS: [], within: [], withinS: [], tracks: [] };
  let minutes = 0;
  const mixes = fs.readdirSync(dir).filter((f) => /^mix-\d+\.wav$/.test(f)).sort((a, b) => parseInt(a.slice(4)) - parseInt(b.slice(4)));
  for (const wf of mixes) {
    const base = path.join(dir, wf.replace(/\.wav$/, '')), wav = base + '.wav', ff = base + '.feat';
    const truths = JSON.parse(fs.readFileSync(base + '.answers.json', 'utf8')), info = JSON.parse(fs.readFileSync(base + '.info.json', 'utf8'));
    let F;
    if (!fresh && fs.existsSync(ff) && fs.statSync(ff).mtimeMs >= fs.statSync(wav).mtimeMs) F = loadFeatures(ff);
    else { F = (await analyzeMixFile(wav, { ffmpeg: process.env.DAWNSET_FFMPEG || 'ffmpeg' })).features; saveFeatures(ff, F); }
    minutes += F.duration / 60;
    // come readMix (mix-detect.js), tenendo anche i passi di mezzo: rilevatori, poi via gli effetti del brano, poi il tetto
    const t0 = Date.now(), seg = M.segmentMix(F), ctx = { ...seg, grid: M.mixGrid(seg.tracks) };
    const raw = DETECTORS.flatMap((d) => d(F, ctx)), pre = D.songEffects(raw, seg.tracks, seg.joins);
    const fin = pre.map((e) => ({ ...e, conf: D.capConf(e, { stems: false }) }));
    const secs = (Date.now() - t0) / 1000;
    const shown = fin.filter((e) => e.conf >= D.MAYBE), rawShown = raw.filter((e) => e.conf >= D.MAYBE);
    const m = match(truths, shown), mr = match(truths, rawShown), mp = match(truths, pre.filter((e) => e.conf >= D.MAYBE));
    truths.forEach((a, i) => {
      const r = S[rowOf(a)];
      r.truths++;
      if (m.byTruth.has(i)) r.found++;
      if (mr.byTruth.has(i)) r.rawFound++;
      if (mp.byTruth.has(i)) r.preFound++;
      if (a.params.repeat) { diag.repeat.total++; if (mr.byTruth.has(i)) diag.repeat.rawFound++; if (m.byTruth.has(i)) diag.repeat.found++; }
      if (a.kind === 'transition') {
        const d = m.byTruth.has(i) ? shown[m.byTruth.get(i)] : null;
        (a.params.filtered ? diag.filtered : diag.plain).push({ bars: a.params.bars, found: d ? d.kind : null, measured: d ? d.params.bars : null });
        if (d && d.kind === 'cut') diag.transAsCut++;
      }
      if (a.kind === 'cut' && m.byTruth.has(i) && shown[m.byTruth.get(i)].kind === 'transition') diag.cutAsTrans++;
    });
    shown.forEach((d, j) => {
      const r = S[rowOf(d)], ok = m.byDet.has(j), p = pre[fin.indexOf(d)];
      r.shown++;
      if (d.conf >= D.SURE) { r.sure++; if (!ok) r.sureWrong++; }
      if (p.conf >= D.SURE) { r.preSure++; if (!ok) r.preSureWrong++; }
      if (!ok) {
        r.invented++;
        if (rowOf(d) === 'passaggio') diag.inventedJoins.push(`${wf} ${d.kind}@${d.t.toFixed(1)} conf ${d.conf}`);
      }
    });
    // effetti del brano (non sono mosse): quanti ne trovano i rilevatori, quanti ne restano mostrati
    for (const s of info.songEffects) {
      const bar = 240 / info.tracks.find((t) => s.t >= t.from && s.t < t.to).played;
      diag.songFx.total++;
      if (rawShown.some((d) => d.kind === s.kind && Math.abs(d.t - s.t) <= 2 * bar)) diag.songFx.raw++;
      if (shown.some((d) => d.kind === s.kind && Math.abs(d.t - s.t) <= 2 * bar)) diag.songFx.shown++;
    }
    // break di 16 battute messi apposta: che cosa si mostra lì
    for (const b of info.negatives) {
      const bar = 240 / info.tracks.find((t) => b.t >= t.from && b.t < t.to).played;
      const near = shown.filter((d) => d.t >= b.t - 2 * bar && d.t <= b.t + 18 * bar && !m.byDet.has(shown.indexOf(d)));
      diag.breaks.push(`${wf} break@${b.t.toFixed(1)}: ${near.map((d) => `${d.kind}@${d.t.toFixed(1)} ${d.conf}`).join(', ') || 'niente'}`);
    }
    // distanze di suono (la misura di SAME_LOOK / SAME_TIMBRE) fra brani vicini veri, e dentro uno stesso brano
    const solo = info.tracks.map((t, i) => [i > 0 ? info.tracks[i - 1].to : t.from, i + 1 < info.tracks.length ? info.tracks[i + 1].from : t.to]);
    const look = (a, b) => M.portrait(F, a, b);
    solo.forEach(([a, b], i) => {
      const L = b - a, core = look(a + L / 3, b - L / 3);
      if (i > 0) {
        const [a0, b0] = solo[i - 1], L0 = b0 - a0, c0 = look(a0 + L0 / 3, b0 - L0 / 3);
        diag.neighbour.push(M.distance(c0, core)); diag.neighbourS.push(cosDist(c0.s, core.s));
      }
      const f = look(a, a + L / 3), l = look(b - L / 3, b);
      diag.within.push(M.distance(f, l)); diag.withinS.push(cosDist(f.s, l.s));
    });
    diag.tracks.push(`${wf}: brani veri ${info.tracks.length}, trovati ${seg.tracks.length}`);
    if (verbose) {
      console.log(`\n== ${wf} (${(F.duration / 60).toFixed(1)} min, lettura ${secs.toFixed(1)} s): brani veri ${info.tracks.length}, trovati ${seg.tracks.length}`);
      truths.forEach((a, i) => { if (!m.byTruth.has(i)) console.log(`  mancata  ${a.kind}@${a.t.toFixed(1)} ${JSON.stringify(a.params)}${mp.byTruth.has(i) ? ' (nascosta dal tetto)' : mr.byTruth.has(i) ? ' (tolta da songEffects)' : ''}`); });
      shown.forEach((d, j) => { if (!m.byDet.has(j)) console.log(`  inventata ${d.kind}@${d.t.toFixed(1)} conf ${d.conf} ${JSON.stringify(d.params)}`); });
      shown.forEach((d, j) => { if (m.byDet.has(j)) console.log(`  giusta    ${d.kind}@${d.t.toFixed(1)} conf ${d.conf} (vera ${truths[m.byDet.get(j)].kind}@${truths[m.byDet.get(j)].t.toFixed(1)})`); });
    }
  }

  const per10 = (n) => (10 * n / minutes).toFixed(2);
  console.log(`\nBanco di prova: ${mixes.length} mix, ${minutes.toFixed(1)} minuti (tolleranza ${TOL_BARS} battute)\n`);
  console.log('tipo          trovate        sicuro sbagliate     inventate/10 min   tetto');
  for (const r of ROWS) {
    const s = S[r], cap = capped(r);
    console.log(`${r.padEnd(13)} ${(s.found + '/' + s.truths).padEnd(7)} ${pct(s.found, s.truths).padEnd(7)} ${(s.sureWrong + '/' + s.sure).padEnd(7)} ${pct(s.sureWrong, s.sure).padEnd(10)} ${per10(s.invented).padEnd(6)} (${s.invented})      ${cap ? 'sì' : 'no'}`);
  }
  const unc = ROWS.filter((r) => !capped(r)), sum = (rows, k) => rows.reduce((t, r) => t + S[r][k], 0);
  const allSure = sum(unc, 'sure'), allSW = sum(unc, 'sureWrong'), invU = sum(unc, 'invented'), invAll = sum(ROWS, 'invented');
  console.log(`\nsenza tetto: sicuro sbagliate ${allSW}/${allSure} (${pct(allSW, allSure)}), inventate ${per10(invU)} ogni 10 min (${invU})`);
  console.log(`tutti i tipi, anche con il tetto: inventate ${per10(invAll)} ogni 10 min (${invAll})`);
  console.log('\ntipi con il tetto, senza il tetto sarebbero sicure:');
  for (const r of ROWS.filter(capped)) {
    const s = S[r], ready = r !== 'bassSwap' && s.preSure >= 5 && s.preSureWrong / s.preSure <= 0.05 && 10 * s.invented / minutes <= 1;
    console.log(`  ${r.padEnd(11)} ${s.preSureWrong}/${s.preSure} sbagliate (${pct(s.preSureWrong, s.preSure)}) — pronto per sicuro: ${r === 'bassSwap' ? 'no (senza STEMS resta probabile)' : ready ? 'sì' : 'no'}`);
  }
  console.log('\ndettagli:');
  console.log('  ' + diag.tracks.join('\n  '));
  const fl = diag.filtered, pl = diag.plain, foundOf = (v) => v.filter((x) => x.found).length;
  console.log(`  passaggi con un brano filtrato: trovati ${foundOf(fl)}/${fl.length}, come taglio ${fl.filter((x) => x.found === 'cut').length}, battute (vere → misurate) ${fl.filter((x) => x.found).map((x) => x.bars + '→' + x.measured).join(' ')}`);
  console.log(`  passaggi senza filtro: trovati ${foundOf(pl)}/${pl.length}, come taglio ${pl.filter((x) => x.found === 'cut').length}, battute ${pl.filter((x) => x.found).map((x) => x.bars + '→' + x.measured).join(' ')}`);
  console.log(`  tagli letti come passaggi: ${diag.cutAsTrans}; passaggi letti come tagli: ${diag.transAsCut}`);
  console.log(`  passaggi/tagli inventati: ${diag.inventedJoins.join('; ') || 'nessuno'}`);
  console.log(`  mosse vere ripetute 2 volte nello stesso brano: ${diag.repeat.total}, trovate dai rilevatori ${diag.repeat.rawFound}, rimaste dopo songEffects ${diag.repeat.found}`);
  console.log(`  effetti del brano (eco su 3 ritornelli): ${diag.songFx.total}, trovati dai rilevatori ${diag.songFx.raw}, ancora mostrati ${diag.songFx.shown}`);
  console.log('  break di 16 battute:\n    ' + (diag.breaks.join('\n    ') || 'nessuno'));
  const st = (v) => `min ${q(v, 0).toFixed(4)}, 10° ${q(v, 0.1).toFixed(4)}, mediana ${q(v, 0.5).toFixed(4)}, max ${q(v, 1).toFixed(4)}`;
  console.log(`  distanza (croma + forma) fra brani vicini: ${st(diag.neighbour)} (SAME_LOOK ${M.SAME_LOOK})`);
  console.log(`  forma dello spettro fra brani vicini: ${st(diag.neighbourS)} (SAME_TIMBRE ${M.SAME_TIMBRE})`);
  console.log(`  distanza fra primo e ultimo terzo di uno stesso brano: ${st(diag.within)}; forma: ${st(diag.withinS)}`);
  for (const r of ROWS) {
    if (S[r].rawFound > S[r].preFound) console.log(`  ${r}: ${S[r].rawFound - S[r].preFound} mosse vere trovate dai rilevatori ma tolte da songEffects`);
    if (S[r].preFound > S[r].found) console.log(`  ${r}: ${S[r].preFound - S[r].found} mosse vere nascoste dal tetto`);
  }

  const pass = S.passaggio.truths ? S.passaggio.found / S.passaggio.truths : 1;
  const fails = [];
  if (pass < 0.9) fails.push(`passaggi trovati ${pct(S.passaggio.found, S.passaggio.truths)} < 90 %`);
  if (allSure && allSW / allSure > 0.05) fails.push(`sicuro sbagliate ${pct(allSW, allSure)} > 5 %`);
  for (const r of unc) if (S[r].sure && S[r].sureWrong / S[r].sure > 0.05) fails.push(`${r}: sicuro sbagliate ${pct(S[r].sureWrong, S[r].sure)} > 5 %`);
  if (10 * invU / minutes > 1) fails.push(`inventate ${per10(invU)} ogni 10 min > 1`);
  console.log(fails.length ? '\nOBIETTIVI NON RAGGIUNTI: ' + fails.join('; ') : '\nobiettivi raggiunti');
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
