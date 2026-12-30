// Prova del motore audio nativo senza l'interfaccia: lo avvia, carica un brano e verifica riproduzione,
// velocità, key lock, loop, scratch, effetti, registrazione e latenza dichiarata.
// Uso: node test/engine.test.js <brano.f32 (stereo float32 48 kHz)> [--exclusive]
// Senza --exclusive usa l'uscita condivisa a volume zero: non si sente nulla e le altre app continuano a suonare.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const exe = path.join(__dirname, '..', 'native', 'build', 'dawnset-audio.exe');
const pcm = process.argv[2];
const exclusive = process.argv.includes('--exclusive');
const p = spawn(exe, [], { stdio: ['pipe', 'pipe', 'inherit'] });
let status = null;
const events = [];
let buf = '';
p.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (line.startsWith('S ')) {
      const t = line.split(' ');
      status = { t: +t[1], A: { pos: +t[3], play: +t[4], scr: +t[5], lvl: +t[6] }, B: { pos: +t[8], play: +t[9], scr: +t[10], lvl: +t[11] }, mL: +t[13], mR: +t[14], xruns: +t[15], inState: +t[24] || 0, micPeak: +t[25] || 0, seqStep: t[27] != null ? +t[27] : null, restB: +t[18], pv: t[28] === 'V' ? { pos: +t[29], play: +t[30], peak: +t[31] } : null };
    } else events.push(line);
  }
});
const send = (s) => p.stdin.write(s + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitEv = async (prefix, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = events.find((x) => x.startsWith(prefix)); if (e) { events.splice(events.indexOf(e), 1); return e; } await sleep(10); } return null; };
let ok = true;
const check = (name, pass, info) => { if (!pass) ok = false; console.log(`${pass ? 'OK ' : 'ERR'} ${name} ${info !== undefined ? JSON.stringify(info) : ''}`); };
const peakA = async (ms) => { let m = 0; const t0 = Date.now(); while (Date.now() - t0 < ms) { await sleep(10); m = Math.max(m, status ? status.A.lvl : 0); } return m; };

(async () => {
  check('motore avviato', !!(await waitEv('E hello')));
  send('devices');
  const dev = await waitEv('E devices');
  const list = dev ? JSON.parse(dev.slice(10)) : [];
  check('schede audio elencate', list.length > 0, list.map((d) => d.name));
  send(`open ${exclusive ? 1 : 0} 3 -`);
  const op = await waitEv('E open');
  check('uscita aperta', op && op.startsWith('E open ok'), op);
  const [, , , mode, sr, frames, period, latency] = op ? op.split(' ') : [];
  if (exclusive) check('latenza d\'uscita tra 5 e 10 ms', mode === 'exclusive' && +latency <= 10, { mode, sr, frames, periodMs: +period, latencyMs: +latency });
  send('set master 0');            // in silenzio: si misurano i livelli prima del master
  send(`load A 48000 ${pcm}`);
  const ld = await waitEv('E loaded A');
  check('brano caricato', !!ld, ld);
  send('keylock A 0'); send('rate A 1'); send('play A');
  await sleep(1000);
  const p1 = status.A.pos;
  await sleep(1000);
  const p2 = status.A.pos;
  check('riproduzione a velocità normale', status.A.play === 1 && Math.abs(p2 - p1 - 1) < 0.03, { d: +(p2 - p1).toFixed(4) });
  check('segnale sul canale A', (await peakA(200)) > 0.05);
  send('rate A 1.08');
  await sleep(300);
  let a = status.A.pos; await sleep(1000); let b = status.A.pos;
  check('pitch +8 % senza key lock', Math.abs(b - a - 1.08) < 0.03, { d: +(b - a).toFixed(4) });
  send('keylock A 1');
  await sleep(500);
  a = status.A.pos; await sleep(1000); b = status.A.pos;
  check('key lock (Signalsmith Stretch): tempo +8 %', Math.abs(b - a - 1.08) < 0.04, { d: +(b - a).toFixed(4) });
  check('key lock: c\'è segnale', (await peakA(300)) > 0.05);
  send('rate A 1');
  send('loop A 10 11.875');        // 4 beat a 128 BPM
  send('seek A 10');
  let maxPos = 0, minPos = 99;
  for (let i = 0; i < 300; i++) { await sleep(10); maxPos = Math.max(maxPos, status.A.pos); if (i > 50) minPos = Math.min(minPos, status.A.pos); }
  check('loop rispettato nel motore', maxPos < 11.9 && minPos >= 9.99, { maxPos, minPos });
  send('loop A off'); send('keylock A 0');
  send('scr_start A');
  await sleep(50);
  const s0 = status.A.pos;
  for (let i = 0; i < 20; i++) { send('scr_move A 0.03'); await sleep(15); }
  await sleep(150);
  const s1 = status.A.pos;
  check('scratch avanti', status.A.scr === 1 && s1 - s0 > 0.4, { moved: +(s1 - s0).toFixed(3) });
  for (let i = 0; i < 20; i++) { send('scr_move A -0.03'); await sleep(15); }
  await sleep(150);
  check('scratch indietro', s1 - status.A.pos > 0.4, { moved: +(status.A.pos - s1).toFixed(3) });
  send('scr_end A 1');
  await sleep(500);
  check('rilascio: il motore riporta il disco a velocità e riparte', status.A.scr === 0 && status.A.play === 1, status.A);
  // BEAT FX ECHO assegnato al canale 1: la coda continua dopo la pausa
  send('set bfx.ch 0'); send('set bfx.type 1'); send('set bfx.time 0.3'); send('set bfx.depth 0.8'); send('set bfx.on 1');
  await sleep(300);
  send('set bfx.on 0');
  send('pause A');
  await sleep(200);
  const tail = await peakA(200);
  check('BEAT FX: coda dell\'eco dopo la pausa', tail > 0.001, { tail });
  send('set bfx.ch 4');
  // DIRECTION REV
  send('seek A 30'); send('play A'); send('rev A 1');
  await sleep(300);
  a = status.A.pos; await sleep(1000); b = status.A.pos;
  check('REV: il brano va all\'indietro a velocità normale', Math.abs(a - b - 1) < 0.05, { d: +(b - a).toFixed(4) });
  check('REV: c\'è segnale', (await peakA(200)) > 0.05);
  send('rev A 0');
  // VINYL SPEED ADJ: brake in 1 s, poi il deck si ferma da solo; avvio con rampa
  send('ramp A 1 0 1');
  await sleep(400);
  const midBrake = status.A.play;
  await sleep(900);
  check('brake: rallenta e si ferma', midBrake === 1 && status.A.play === 0, { midBrake, play: status.A.play });
  send('ramp A 0 1 0.5');
  await sleep(800);
  a = status.A.pos; await sleep(500); b = status.A.pos;
  check('avvio vinile: torna a velocità normale', status.A.play === 1 && Math.abs(b - a - 0.5) < 0.04, { d: +(b - a).toFixed(4) });
  // RELEASE FX ECHO: il brano si toglie e restano le ripetizioni
  send('set A.eotime 0.25'); send('set A.eo 1');
  send('pause A');
  await sleep(150);
  const eoTail = await peakA(200);
  check('ECHO di uscita: restano le ripetizioni', eoTail > 0.001, { eoTail });
  send('set A.eo 0');
  // SOUND COLOR FX: CRUSH al massimo lascia passare il segnale (sporcato)
  send('set A.ctype 2'); send('set A.color 1'); send('play A');
  await sleep(200);
  check('COLOR FX CRUSH: c\'è segnale', (await peakA(200)) > 0.02);
  send('set A.color 0'); send('set A.ctype 5');

  // ---- il suono degli effetti, misurato: si registra il master (scheda muta) con e senza effetto,
  // si allineano le due registrazioni e si misura quanto differiscono (0 = identiche, 1 = del tutto diverse)
  send('pause A'); send('set outmute 1'); send('set master 0.8');
  const readLeft = (f) => { const b = fs.readFileSync(f); const o = b.indexOf('data') + 8; const n = Math.floor((b.length - o) / 8); const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = b.readFloatLE(o + i * 8); return x; };
  const take = async (onStart) => {
    const f = path.join(os.tmpdir(), `ds-fx-${process.pid}.wav`);
    send(`rec_start ${f}`); await waitEv('E rec started');
    send('seek A 20'); send('play A');
    await sleep(100);
    if (onStart) onStart();
    await sleep(700);
    send('rec_stop'); await waitEv('E rec stopped', 5000);
    send('pause A');
    await sleep(150);
    const x = readLeft(f); fs.unlinkSync(f); return x;
  };
  const diff = (dry, wet) => {   // differenza relativa dopo il miglior allineamento entro ±30 ms
    const s0 = 9600, N = 24000, L = 1500;
    let e = 0; for (let i = 0; i < N; i++) e += dry[s0 + i] ** 2;
    let best = Infinity;
    for (let lag = -L; lag <= L; lag++) {
      let d = 0;
      for (let i = 0; i < N && d < best; i++) { const w = wet[s0 + i + lag] || 0; d += (w - dry[s0 + i]) ** 2; }
      if (d < best) best = d;
    }
    return Math.sqrt(best / Math.max(e, 1e-9));
  };
  const dry = await take();
  const base = diff(dry, await take());
  check('registrazioni ripetibili (senza effetto contro senza effetto)', base < 0.05 && Math.max(...dry.slice(9600, 33600).map(Math.abs)) > 0.05, { base: +base.toFixed(4) });
  const limit = Math.max(0.08, base * 4);
  const BFX = ['DELAY', 'ECHO', 'PING PONG', 'SPIRAL', 'REVERB', 'TRANS', 'FILTER', 'FLANGER', 'PHASER', 'PITCH', 'SLIP ROLL', 'ROLL', 'VINYL BRAKE', 'HELIX'];
  const bfxRes = {};
  for (let t = 0; t < BFX.length; t++) {
    send('set bfx.ch 0'); send(`set bfx.type ${t}`); send('set bfx.time 0.25'); send('set bfx.depth 0.8');
    const w = await take(() => send('set bfx.on 1'));
    send('set bfx.on 0');
    await sleep(100);
    bfxRes[BFX[t]] = +diff(dry, w).toFixed(3);
  }
  send('set bfx.ch 4');
  check('BEAT FX: ognuno dei 14 effetti cambia davvero il suono', Object.values(bfxRes).every((v) => Number.isFinite(v) && v > limit), bfxRes);
  // [nome, tipo, comando]: con FILTER la manopola comanda i filtri del canale
  const CFX = [['SPACE', 0, 'A.color 0.8'], ['DUB ECHO', 1, 'A.color 0.8'], ['CRUSH', 2, 'A.color 0.8'], ['SWEEP ◀', 3, 'A.color -0.8'],
    ['SWEEP ▶', 3, 'A.color 0.8'], ['NOISE', 4, 'A.color 0.8'], ['FILTER', 5, 'A.lpf 600']];
  const cfxRes = {};
  for (const [name, type, cmd] of CFX) {
    send(`set A.ctype ${type}`);
    const w = await take(() => send(`set ${cmd}`));
    send('set A.color 0'); send('set A.lpf 20000');
    await sleep(100);
    cfxRes[name] = +diff(dry, w).toFixed(3);
  }
  send('set A.ctype 5');
  check('SOUND COLOR FX: ogni effetto cambia davvero il suono', Object.values(cfxRes).every((v) => Number.isFinite(v) && v > limit), cfxRes);
  const eo = await take(() => { send('set A.eotime 0.2'); send('set A.eo 1'); });
  send('set A.eo 0');
  check('RELEASE FX ECHO: il suono cambia', diff(dry, eo) > limit, { d: +diff(dry, eo).toFixed(3) });

  // ---- il carattere degli effetti, su segnali di prova (deck B): sinusoide a 440 Hz e un impulso a 1 s ----
  const SR = 48000;
  const mkF32 = (name, secs, fill) => {
    const n = SR * secs, buf = Buffer.alloc(n * 8);
    for (let i = 0; i < n; i++) { const v = fill(i); buf.writeFloatLE(v, i * 8); buf.writeFloatLE(v, i * 8 + 4); }
    const f = path.join(os.tmpdir(), `ds-${name}-${process.pid}.f32`); fs.writeFileSync(f, buf); return f;
  };
  const sineF = mkF32('sine', 6, (i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR));
  const clickF = mkF32('click', 6, (i) => [0.8, -0.6, 0.4][i - SR] || 0);
  const loadB = async (f) => { send(`load B 48000 ${f}`); await waitEv('E loaded B'); send('keylock B 0'); send('rate B 1'); };
  const takeB = async (onStart, ms = 1600) => {   // l'audio del deck B parte da 0,5 s del segnale
    const f = path.join(os.tmpdir(), `ds-fxb-${process.pid}.wav`);
    send(`rec_start ${f}`); await waitEv('E rec started');
    send('seek B 0.5'); send('play B');
    if (onStart) onStart();
    await sleep(ms);
    send('rec_stop'); await waitEv('E rec stopped', 5000);
    send('pause B');
    await sleep(150);
    const x = readLeft(f); fs.unlinkSync(f); return x;
  };
  const freqZC = (x, a, b) => { let z = 0; for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) z++; return (z * SR) / (b - a); };
  const rmsW = (x, a, b) => { let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i]; return Math.sqrt(e / Math.max(1, b - a)); };
  // contenuto in alta frequenza: differenza seconda rispetto al livello (per una sinusoide pura a 440 Hz vale ~0,003)
  const hf = (x, a, b) => { let d = 0; for (let i = a + 2; i < b; i++) d += (x[i] - 2 * x[i - 1] + x[i - 2]) ** 2; return Math.sqrt(d / (b - a)) / Math.max(1e-9, rmsW(x, a, b)); };
  const onsets = (x) => {   // inizi dei colpi: sopra l'8 % del massimo, distanti almeno 50 ms
    let mx = 0; for (const v of x) mx = Math.max(mx, Math.abs(v));
    const out = []; let last = -1e9;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > mx * 0.08 && i - last > SR * 0.05) { out.push(i); last = i; }
    return out;
  };
  const sinceOn = (x) => { let i = 0; while (i < x.length && Math.abs(x[i]) < 0.01) i++; return i; };   // primo campione udibile
  send('set bfx.ch 1');
  // impulso: ripetizioni dell'eco
  await loadB(clickF);
  send('set bfx.type 1'); send('set bfx.time 0.25'); send('set bfx.depth 0.8');
  let x = await takeB(() => send('set bfx.on 1'));
  send('set bfx.on 0');
  let on = onsets(x);
  const echoGap = on.length > 1 ? (on[1] - on[0]) / SR : null;
  check('BEAT FX ECHO: le ripetizioni arrivano dopo il tempo scelto (250 ms)', echoGap != null && Math.abs(echoGap - 0.25) < 0.004, { echoGapMs: echoGap && +(echoGap * 1000).toFixed(1) });
  send('set bfx.type 4'); send('set bfx.depth 0.8');
  x = await takeB(() => send('set bfx.on 1'));
  send('set bfx.on 0');
  on = onsets(x);
  const t0r = on[0] || 0, tailEarly = rmsW(x, t0r + 0.05 * SR, t0r + 0.2 * SR), tailLate = rmsW(x, t0r + 0.45 * SR, t0r + 0.6 * SR);
  check('BEAT FX REVERB: dopo il colpo resta una coda che si spegne', tailEarly > 0.0005 && tailLate < tailEarly * 0.7, { tailEarly: +tailEarly.toFixed(5), tailLate: +tailLate.toFixed(5) });
  send('set B.ctype 1'); send('set B.ctime 0.4');
  x = await takeB(() => send('set B.color -0.8'));
  send('set B.color 0'); send('set B.ctype 5');
  on = onsets(x);
  const dubGap = on.length > 1 ? (on[1] - on[0]) / SR : null;
  check('COLOR FX DUB ECHO: ripetizioni a 3/4 di beat (300 ms con un beat di 400 ms)', dubGap != null && Math.abs(dubGap - 0.3) < 0.004, { dubGapMs: dubGap && +(dubGap * 1000).toFixed(1) });
  // sinusoide: intonazione, tagli, rallentamento, filtri
  await loadB(sineF);
  const drySine = await takeB();
  const sOn = sinceOn(drySine), win = [sOn + 0.3 * SR, sOn + 1.2 * SR];
  const dryF = freqZC(drySine, ...win), dryRms = rmsW(drySine, ...win), dryHf = hf(drySine, ...win);
  check('segnale di prova: 440 Hz', Math.abs(dryF - 440) < 3, { Hz: +dryF.toFixed(1) });
  // key lock misurato: cambiando il tempo la nota resta a 440 Hz, con livello e pulizia vicini al segnale diretto
  const klNote = async (rate, sr = 48000, f = sineF) => {
    send(`load B ${sr} ${f}`); await waitEv('E loaded B'); send('keylock B 1'); send(`rate B ${rate}`);
    const y = await takeB();
    send('keylock B 0'); send('rate B 1');
    const o = sinceOn(y), w = [o + 0.3 * SR, o + 1.2 * SR];
    return { Hz: +freqZC(y, ...w).toFixed(1), livello: +(rmsW(y, ...w) / dryRms).toFixed(3), sporco: +(hf(y, ...w) / dryHf).toFixed(2) };
  };
  const noteOk = (m) => Math.abs(m.Hz / 440 - 1) < 0.01 && Math.abs(m.livello - 1) < 0.2 && m.sporco < 5;
  for (const r of [1.08, 0.92]) { const m = await klNote(r); check(`key lock a ${r > 1 ? '+' : '−'}8 %: la nota resta a 440 Hz, pulita`, noteOk(m), m); }
  const sine44F = mkF32('sine44', 6, (i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 44100));
  const m44 = await klNote(1.04, 44100, sine44F);
  check('key lock con un brano a 44,1 kHz (uscita a 48 kHz): la nota resta a 440 Hz', noteOk(m44), m44);
  fs.unlinkSync(sine44F);
  // colpi ogni 100 ms: gli intervalli restano regolari anche nel passaggio all'audio stirato (posizione giusta)
  const clicksF = mkF32('clicks', 6, (i) => [0.8, -0.6][i % 4800] || 0);
  for (const r of [1, 1.08]) {
    await loadB(clicksF); send('keylock B 1'); send(`rate B ${r}`);
    const y = await takeB();
    send('keylock B 0'); send('rate B 1');
    const on = onsets(y), want = 0.1 / r, gaps = on.slice(1).map((v, i) => (v - on[i]) / SR);
    const worst = gaps.reduce((m, g) => Math.max(m, Math.abs(g - want)), 0);
    check(`key lock a ${r === 1 ? 'velocità normale' : '+8 %'}: colpi regolari, l'audio stirato è al punto giusto`, gaps.length >= 10 && worst < 0.002, { colpi: on.length, scartoMaxMs: +(worst * 1000).toFixed(2), intervalliMs: gaps.map((g) => +(g * 1000).toFixed(1)) });
  }
  fs.unlinkSync(clicksF);
  await loadB(sineF);   // le prove che seguono usano la nota a 440 Hz
  send('set bfx.type 9'); send('set bfx.depth 0.8');
  x = await takeB(() => send('set bfx.on 1'));
  send('set bfx.on 0');
  const pitchF = freqZC(x, ...win), wantF = 440 * 2 ** 0.6;
  check('BEAT FX PITCH: LEVEL/DEPTH 80 % alza di 0,6 ottave (440 → 667 Hz)', Math.abs(pitchF / wantF - 1) < 0.03, { Hz: +pitchF.toFixed(1), atteso: +wantF.toFixed(1) });
  send('set bfx.type 5'); send('set bfx.time 0.25'); send('set bfx.depth 0.8');
  x = await takeB(() => send('set bfx.on 1'));
  send('set bfx.on 0');
  const rmsFrames = [];
  for (let a = win[0]; a + 240 <= win[1]; a += 240) rmsFrames.push(rmsW(x, a, a + 240));
  const fMax = Math.max(...rmsFrames), fMin = Math.min(...rmsFrames), mid = (fMax + fMin) / 2;
  let rises = 0; for (let i = 1; i < rmsFrames.length; i++) if (rmsFrames[i - 1] < mid && rmsFrames[i] >= mid) rises++;
  const perSec = rises / ((win[1] - win[0]) / SR);
  check('BEAT FX TRANS: taglia il suono 4 volte al secondo (periodo 250 ms)', fMin / fMax < 0.35 && Math.abs(perSec - 4) <= 1.2, { minMax: +(fMin / fMax).toFixed(2), tagliAlSecondo: +perSec.toFixed(2) });
  send('set bfx.type 12'); send('set bfx.time 1'); send('set bfx.depth 0.8');
  x = await takeB(() => send('set bfx.on 1'), 1800);
  send('set bfx.on 0');
  const bStart = freqZC(x, sOn + 0.02 * SR, sOn + 0.12 * SR), bMid = freqZC(x, sOn + 0.45 * SR, sOn + 0.55 * SR), bEnd = rmsW(x, sOn + 1.3 * SR, sOn + 1.5 * SR);
  check('BEAT FX VINYL BRAKE: l\'intonazione scende fino al silenzio in 1 s', bStart > 380 && bMid > 120 && bMid < 300 && bEnd < dryRms * 0.02, { inizioHz: +bStart.toFixed(0), metaHz: +bMid.toFixed(0), fineRms: +bEnd.toFixed(5) });
  send('set B.lpf 200');
  x = await takeB();
  send('set B.lpf 20000');
  const lpRatio = rmsW(x, ...win) / dryRms;
  check('COLOR FX FILTER (passa-basso a 200 Hz): 440 Hz attenuati', lpRatio < 0.4, { livello: +lpRatio.toFixed(3) });
  send('set B.ctype 2');
  x = await takeB(() => send('set B.color 0.6'));
  const crushHf = hf(x, ...win);
  send('set B.ctype 4');
  x = await takeB(() => send('set B.color 0.8'));
  const noiseHf = hf(x, ...win);
  send('set B.color 0'); send('set B.ctype 5');
  check('COLOR FX CRUSH e NOISE: aggiungono alte frequenze', crushHf > dryHf * 5 && noiseHf > dryHf * 5, { dry: +dryHf.toFixed(4), crush: +crushHf.toFixed(4), noise: +noiseHf.toFixed(4) });
  send('unload B'); send('set bfx.ch 4');
  fs.unlinkSync(sineF); fs.unlinkSync(clickF);

  // ---- STEMS: brano di prova fatto di 4 toni, uno per parte: voce 440 Hz, basso 110 Hz, batteria 3 kHz;
  // gli strumenti (1 kHz) non sono nel file delle parti: sono il resto del brano, come nell'app
  const PARTS = { voce: [440, 0.2], strumenti: [1000, 0.1], basso: [110, 0.2], batteria: [3000, 0.15] };
  const sinOf = (name) => (i) => PARTS[name][1] * Math.sin((2 * Math.PI * PARTS[name][0] * i) / SR);
  const stemMixF = mkF32('stmix', 6, (i) => Object.keys(PARTS).reduce((s, k) => s + sinOf(k)(i), 0));
  const stemFile = path.join(os.tmpdir(), `ds-stems-${process.pid}.stm`);
  {
    const n = SR * 6, b6 = Buffer.alloc(n * 12);
    const q = (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    for (let i = 0; i < n; i++) {
      const v = q(sinOf('voce')(i)), bs = q(sinOf('basso')(i)), d = q(sinOf('batteria')(i));
      [v, v, bs, bs, d, d].forEach((s, c) => b6.writeInt16LE(s, i * 12 + c * 2));
    }
    fs.writeFileSync(stemFile, b6);
  }
  // ampiezza di un tono nella registrazione (DFT a una frequenza)
  const toneAmp = (xs, a, b, f) => { let re = 0, im = 0; for (let i = a; i < b; i++) { const w = (2 * Math.PI * f * i) / SR; re += xs[i] * Math.cos(w); im += xs[i] * Math.sin(w); } return (2 * Math.hypot(re, im)) / (b - a); };
  const partLevels = (xs) => { const s0 = sinceOn(xs), a = s0 + 0.3 * SR, b = s0 + 1.2 * SR; return Object.fromEntries(Object.entries(PARTS).map(([k, [f]]) => [k, +(toneAmp(xs, a, b, f) / 0.8).toFixed(4)])); };
  const partsOk = (lv, on) => Object.keys(PARTS).every((k) => (on.includes(k) ? Math.abs(lv[k] / PARTS[k][1] - 1) < 0.1 : lv[k] < PARTS[k][1] * 0.03));
  send('set master 0.8');
  await loadB(stemMixF);
  send(`stems B ${stemFile}`);
  const stEv = await waitEv('E stems B');
  check('STEMS: parti caricate nel deck B', stEv === 'E stems B ok', stEv);
  const setParts = (on) => Object.keys(PARTS).forEach((k, i) => send(`set B.stem${i} ${on.includes(k) ? 1 : 0}`));
  const stemCases = [
    ['tutte le parti: il brano intero', ['voce', 'strumenti', 'basso', 'batteria']],
    ['senza voce', ['strumenti', 'basso', 'batteria']],
    ['senza strumenti', ['voce', 'basso', 'batteria']],
    ['solo batteria', ['batteria']],
    ['voce + basso', ['voce', 'basso']],
  ];
  for (const [name, on] of stemCases) {
    setParts(on);
    const lv = partLevels(await takeB());
    check(`STEMS ${name}`, partsOk(lv, on), lv);
  }
  // con il key lock l'audio passa da Signalsmith Stretch: le parti si spengono anche lì
  send('keylock B 1'); setParts(['voce']);
  let lvK = partLevels(await takeB());
  check('STEMS con key lock: solo voce', lvK.voce > 0.15 && ['strumenti', 'basso', 'batteria'].every((k) => lvK[k] < PARTS[k][1] * 0.05), lvK);
  send('keylock B 0');
  // ---- effetto di una sola parte (sfx0 voce, sfx1 strumenti, sfx2 basso, sfx3 batteria): le altre restano uguali
  setParts(Object.keys(PARTS));
  const names = Object.keys(PARTS);
  const FX = { ECHO: 0, REVERB: 1, LOWPASS: 2, HIGHPASS: 3, FLANGER: 4, CRUSH: 5, GATE: 6, PITCHUP: 7, PITCHDOWN: 8 };
  const DEF_BEATS = [0.75, 1, 1, 1, 1, 1, 0.25, 1, 1, 0.5, 0.75, 0.75, 0.5, 4, 4, 0.5, 0.5, 2, 0.25, 1, 0.75, 0.75, 2];   // come STEM_FX_BEATS
  const sfx = (i, type, amt, on, beats = DEF_BEATS[type]) => { send(`set B.sfx${i}.beats ${beats}`); send(`set B.sfx${i}.type ${type}`); send(`set B.sfx${i}.amt ${amt}`); send(`set B.sfx${i}.on ${on}`); };
  const others = (lv, i, tol) => names.every((k, j) => j === i || Math.abs(lv[k] / PARTS[k][1] - 1) < tol);
  send('set B.ctime 0.5');
  for (const kl of [0, 1]) {
    send(`keylock B ${kl}`);
    const tag = kl ? 'key lock' : 'diretto', tol = kl ? 0.15 : 0.1;
    for (const [i, type, name] of [[2, FX.HIGHPASS, 'HIGH PASS sul basso'], [3, FX.LOWPASS, 'LOW PASS sulla batteria'], [1, FX.LOWPASS, 'LOW PASS sugli strumenti']]) {
      sfx(i, type, 1, 1);
      const lv = partLevels(await takeB());
      sfx(i, type, 1, 0);
      check(`STEMS FX (${tag}): ${name}, le altre parti intatte`, lv[names[i]] < PARTS[names[i]][1] * 0.15 && others(lv, i, tol), lv);
    }
    sfx(0, FX.PITCHUP, 1, 1);
    let y = await takeB(); let s0 = sinceOn(y);
    // le due teste incrociate allargano il tono: si misura l'energia attorno agli 880 Hz contro quella rimasta a 440
    const band = (xs, f0, w) => { let e = 0; for (let f = f0 - w; f <= f0 + w; f += 10) e += toneAmp(xs, s0 + 0.3 * SR, s0 + 1.2 * SR, f) ** 2; return Math.sqrt(e); };
    let lv = partLevels(y);
    check(`STEMS FX (${tag}): PITCH su di un'ottava solo sulla voce`, band(y, 880, 60) > band(y, 440, 60) * 3 && others(lv, 0, tol), { a880: +band(y, 880, 60).toFixed(3), a440: +band(y, 440, 60).toFixed(3), ...lv });
    sfx(0, FX.PITCHUP, 1, 0);
    // ogni effetto a manopola aperta: si sente, non satura, non lascia valori sballati
    const bad = [];
    for (const [n, type] of Object.entries(FX)) {
      sfx(0, type, 1, 1); await sleep(200);   // la coda dell'effetto di prima sfuma
      const z = await takeB(); const m = z.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
      if (!Number.isFinite(m) || m < 0.2 || m > 1) bad.push([n, m]);
    }
    sfx(0, FX.ECHO, 0.5, 0);
    check(`STEMS FX (${tag}): tutti gli effetti suonano senza saturare`, bad.length === 0, bad);
    await sleep(6500);   // la coda dell'eco finisce e la parte torna sul canale comune
    lv = partLevels(await takeB());
    check(`STEMS FX (${tag}): spenti, il brano torna intero`, others(lv, -1, tol), lv);
  }
  // effetti del BEAT FX sulla voce: la cambiano (ampiezza a 440 Hz o suono che resta tolti i 4 toni), le altre parti no
  send('keylock B 0'); send('set B.ctime 0.47');
  const residual = (xs) => {
    const a = sinceOn(xs) + 0.6 * SR | 0, n = 0.8 * SR, y = Float64Array.from(xs.slice(a, a + n));
    for (const [f] of Object.values(PARTS)) {
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) { const w = (2 * Math.PI * f * i) / SR; re += y[i] * Math.cos(w); im += y[i] * Math.sin(w); }
      re *= 2 / n; im *= 2 / n;
      for (let i = 0; i < n; i++) { const w = (2 * Math.PI * f * i) / SR; y[i] -= re * Math.cos(w) + im * Math.sin(w); }
    }
    return Math.sqrt(y.reduce((s, v) => s + v * v, 0) / n) / 0.8;
  };
  const BEAT = ['DELAY', 'PING PONG', 'SPIRAL', 'TRANS', 'FILTER', 'PHASER', 'SLIP ROLL', 'ROLL', 'BRAKE', 'HELIX', 'RING MOD', 'DOWN ECHO', 'UP ECHO', 'BACKSPIN'];
  const beatRes = {}, beatBad = [], dryRes = residual(await takeB());
  for (let k = 0; k < BEAT.length; k++) {
    sfx(0, 9 + k, 0.9, 1);
    const z = await takeB(), lv = partLevels(z), res = residual(z), m = z.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    sfx(0, 9 + k, 0.9, 0);
    beatRes[BEAT[k]] = [lv.voce, +res.toFixed(3)];
    if (!(Math.abs(lv.voce / 0.2 - 1) > 0.1 || res > dryRes + 0.02) || !others(lv, 0, 0.15) || !(m < 1)) beatBad.push([BEAT[k], lv, +res.toFixed(3), +m.toFixed(2)]);
  }
  check('STEMS FX: i 14 effetti del BEAT FX cambiano la voce e lasciano intatte le altre parti', beatBad.length === 0, beatBad.length ? beatBad : beatRes);
  // durata scelta: TRANS taglia la voce una volta per durata; cambiata a effetto acceso, BRAKE riparte
  send('set B.ctime 0.5'); setParts(['voce']);
  const env = (xs, from, to) => { const o = [], w = SR / 100, s0 = sinceOn(xs); for (let i = s0 + from * SR | 0; i + w < s0 + to * SR; i += w) o.push(rmsW(xs, i, i + w)); return o; };
  const cuts = {};
  for (const beats of [0.25, 0.5, 1]) {
    sfx(0, 12, 1, 1, beats);
    const e = env(await takeB(), 0.2, 1.2), half = Math.max(...e) / 2;
    cuts[beats] = e.filter((v, i) => i && v < half && e[i - 1] >= half).length;
  }
  check('STEMS FX durata: TRANS a 120 BPM taglia 8, 4 e 2 volte al secondo con ¼, ½ e 1 beat', Math.abs(cuts[0.25] - 8) <= 1 && Math.abs(cuts[0.5] - 4) <= 1 && Math.abs(cuts[1] - 2) <= 1, cuts);
  sfx(0, 12, 1, 0); await sleep(400);
  sfx(0, 17, 1, 1, 0.25);
  const eb = env(await takeB(() => setTimeout(() => send('set B.sfx0.beats 4'), 800)), 0, 1.3);
  check('STEMS FX durata: BRAKE fermo riparte quando si cambia la durata', Math.min(...eb.slice(30, 50)) < 0.005 && Math.max(...eb.slice(85, 125)) > 0.05, { fermo: +Math.min(...eb.slice(30, 50)).toFixed(4), dopo: +Math.max(...eb.slice(85, 125)).toFixed(3) });
  sfx(0, 17, 1, 0); setParts(names);
  send('keylock B 1');
  names.forEach((_, i) => sfx(i, [11, 18, 20, 22][i], 0.6, 1));   // SPIRAL, HELIX, DOWN ECHO, BACKSPIN
  send('rate B 1.06'); send('seek B 0'); send('play B');
  await sleep(1200);
  const rb = status.restB, xb = status.xruns;
  for (let i = 0; i < 12; i++) { sfx(i % 4, 9 + i, 0.6, 1); await sleep(250); }   // si cambia effetto mentre suona
  check('STEMS FX: quattro effetti del BEAT FX insieme, cambiati mentre suonano, senza buchi', status.restB === rb && status.xruns === xb, { ripartenze: status.restB - rb, buchi: status.xruns - xb });
  // quattro effetti insieme con key lock e tempo cambiato: il thread di Signalsmith Stretch sta al passo e non ci sono buchi
  names.forEach((_, i) => sfx(i, FX.ECHO, 0.5, 1));
  send('rate B 1.06'); send('seek B 0'); send('play B');
  await sleep(1200);
  const r0 = status.restB, x0 = status.xruns, pb = status.B.pos;
  await sleep(3000);
  check('STEMS FX: quattro insieme con key lock, nessuna ripartenza e nessun buco', status.restB === r0 && status.xruns === x0 && Math.abs(status.B.pos - pb - 3.18) < 0.08, { ripartenze: status.restB - r0, buchi: status.xruns - x0, d: +(status.B.pos - pb).toFixed(3) });
  // la coda continua dopo la pausa
  send('pause B'); await sleep(150);
  check('STEMS FX: la coda dell\'eco continua dopo la pausa', status.B.play === 0 && status.B.lvl > 0.001, status.B);
  names.forEach((_, i) => sfx(i, FX.ECHO, 0.5, 0));
  send('rate B 1'); send('keylock B 0'); setParts(['voce']);
  await sleep(6500);   // la coda dell'eco finisce prima delle prove che seguono
  // tolte le parti, i volumi non agiscono più: si sente il brano intero
  send('stems B -');
  await waitEv('E stems B off');
  lvK = partLevels(await takeB());
  check('STEMS tolti: torna il brano intero anche con i volumi abbassati', partsOk(lvK, Object.keys(PARTS)), lvK);
  setParts(Object.keys(PARTS));
  // parti di un altro brano (lunghezza diversa): rifiutate
  send(`stems B ${clickF.replace('click', 'nonexistent')}`);
  check('STEMS: file mancante rifiutato', (await waitEv('E stems B')) === 'E stems B fail');
  send('unload B');
  fs.unlinkSync(stemMixF); fs.unlinkSync(stemFile);

  // ---- SEQUENCER: un colpo per riga, pattern di 16 sedicesimi
  const seqClk = mkF32('seqclk', 1, (i) => (i < 48 ? 0.5 : 0));
  send(`seqload 0 48000 ${seqClk}`);
  await waitEv('E loaded 0');
  const takeSeq = async (ms) => {
    const f = path.join(os.tmpdir(), `ds-seq-${process.pid}.wav`);
    send(`rec_start ${f}`); await waitEv('E rec started');
    await sleep(ms);
    send('rec_stop'); await waitEv('E rec stopped', 5000);
    const xs = readLeft(f); fs.unlinkSync(f); return xs;
  };
  const gaps = (xs) => { const o = onsets(xs); return o.slice(1).map((v, i) => +((v - o[i]) / SR).toFixed(4)); };
  send('set seq.vol 1'); send('set seq.g0 1'); send('set seq.src -1'); send('set seq.bpm 120'); send('set seq.swing 0');
  send('seqpat 0 4369');          // passi 0, 4, 8, 12: un colpo per beat
  send('set seq.on 1');
  await sleep(150);
  let gq = gaps(await takeSeq(2300));
  const stepNow = status.seqStep;
  check('SEQUENCER tempo interno 120 BPM: un colpo ogni 0,5 s', gq.length >= 3 && gq.every((v) => Math.abs(v - 0.5) < 0.0005), gq);
  check('SEQUENCER: il passo in corso arriva nello stato', stepNow >= 0 && stepNow < 16, { step: stepNow });
  send('seqpat 0 65535');         // tutti i sedicesimi
  gq = gaps(await takeSeq(1200));
  check('SEQUENCER sedicesimi a 120 BPM: ogni 125 ms', gq.length >= 6 && gq.every((v) => Math.abs(v - 0.125) < 0.0005), gq);
  send('set seq.swing 0.5');      // i passi dispari in ritardo di mezzo sedicesimo
  gq = gaps(await takeSeq(1200));
  const swingOk = gq.length >= 6 && gq.every((v) => Math.abs(v - 0.1875) < 0.0005 || Math.abs(v - 0.0625) < 0.0005) && gq.some((v) => v < 0.1) && gq.some((v) => v > 0.15);
  check('SEQUENCER swing: sedicesimi alternati 187,5 / 62,5 ms', swingOk, gq);
  send('set seq.swing 0');
  // agganciato al deck B (brano muto) a +10 %: la griglia del brano è a 120 BPM, quindi un beat ogni 0,4545 s
  const silentF = mkF32('silent', 10, () => 0);
  await loadB(silentF);
  send('rate B 1.1'); send('seek B 0'); send('play B');
  send('seqclock 0 0 0.5'); send('set seq.src 1'); send('seqpat 0 4369');
  await sleep(200);
  gq = gaps(await takeSeq(2300));
  check('SEQUENCER agganciato al deck (griglia 120 BPM, pitch +10 %): un colpo ogni 0,4545 s', gq.length >= 3 && gq.every((v) => Math.abs(v - 0.5 / 1.1) < 0.001), gq);
  send('set seq.on 0');
  await sleep(100);
  const quiet = await takeSeq(600);
  check('SEQUENCER spento: silenzio', Math.max(...quiet.map(Math.abs)) < 0.001);
  send('pause B'); send('unload B'); send('set seq.src -1');
  fs.unlinkSync(silentF); fs.unlinkSync(seqClk);
  send('set master 0'); send('set outmute 0');

  // BOOTH su una seconda scheda reale
  const boothDev = list.find((d) => !d.default);
  if (boothDev) {
    const x0 = status.xruns;
    send(`boothout ${boothDev.id}`);
    const bo = await waitEv('E boothout');
    send('play A');
    await sleep(800);
    send('pause A');
    send('boothout -');
    const boff = await waitEv('E boothout off');
    check('BOOTH: uscita aperta su un\'altra scheda, senza buchi, e richiusa', bo && bo.startsWith('E boothout ok') && !!boff && status.xruns === x0, { scheda: boothDev.name, bo });
  }

  // ingressi MIC e AUX: elenco, apertura della scheda di cattura predefinita, chiusura
  send('capdevices');
  const caps = await waitEv('E capdevices');
  const capList = caps ? JSON.parse(caps.slice(13)) : [];
  check('ingressi elencati', !!caps, capList.map((d) => d.name));
  if (capList.length) {
    send('set mic.vol 0'); send('set aux.vol 0');
    send('micin default');
    const mi = await waitEv('E micin');
    send('auxin default');
    const ai = await waitEv('E auxin');
    await sleep(500);
    const flowing = status.inState;
    send('micin -'); send('auxin -');
    const off = (await waitEv('E micin off')) && (await waitEv('E auxin off'));
    check('MIC e AUX: apertura e chiusura della cattura', mi && mi.startsWith('E micin ok') && ai && ai.startsWith('E auxin ok') && !!off, { mi, ai });
    check('MIC e AUX: i campioni della scheda d\'ingresso arrivano al mixer', flowing === 3, { inState: flowing });
  }
  // preascolto: un lettore a parte che suona solo nel bus cuffia, mai nel master
  {
    send('pause A'); send('set seq.on 0'); await sleep(200);
    events.length = 0;
    send(`pload P1 48000 ${pcm}`);
    const pl = await waitEv('E loaded P1 ', 20000);
    check('preascolto: caricato', !!pl, pl);
    const pdur = pl ? +pl.split(' ')[4] : 0;
    send('pseek 10'); send('pplay'); await sleep(300);
    const a = status.pv && status.pv.pos;
    await sleep(1000);
    const b = status.pv && status.pv.pos;
    check('preascolto: avanza a velocità normale', !!status.pv && status.pv.play === 1 && Math.abs(b - a - 1) < 0.05, { pv: status.pv, d: b - a });
    const f = path.join(os.tmpdir(), `ds-pv-${process.pid}.wav`);
    let cuePeak = 0;
    send(`rec_start ${f}`); await waitEv('E rec started');
    for (let i = 0; i < 100; i++) { await sleep(10); cuePeak = Math.max(cuePeak, status.pv ? status.pv.peak : 0); }
    send('rec_stop'); await waitEv('E rec stopped', 5000);
    const x = readLeft(f); fs.unlinkSync(f);
    const mpk = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    check('preascolto: non arriva al master', x.length > 20000 && mpk < 0.001, { frames: x.length, peak: mpk });
    check('preascolto: arriva al bus cuffia', cuePeak > 0.01, { cuePeak });
    send('ppause'); await sleep(150);
    const c = status.pv.pos; await sleep(300);
    check('preascolto: pausa', status.pv.play === 0 && Math.abs(status.pv.pos - c) < 0.01, { pv: status.pv });
    events.length = 0;
    send(`pseek ${(pdur - 0.5).toFixed(3)}`); send('pplay');
    const end = await waitEv('E pended', 2500);
    await sleep(50);
    check('preascolto: a fine brano si ferma da solo', !!end && status.pv.play === 0, { pv: status.pv, pdur });
    send('punload');
    // un preascolto lungo si carica a parte: mentre legge il file i comandi dei deck non aspettano
    const big = path.join(os.tmpdir(), `ds-pv-big-${process.pid}.f32`);
    const raw = fs.readFileSync(pcm);
    fs.writeFileSync(big, Buffer.concat(new Array(12).fill(raw)));
    send('seek A 5'); await sleep(200);
    events.length = 0;
    send(`pload P2 48000 ${big}`);
    send('seek A 20');
    const t0 = Date.now();
    while (Date.now() - t0 < 3000 && Math.abs(status.A.pos - 20) > 0.05) await sleep(2);
    const seekMs = Date.now() - t0;
    const bigLd = await waitEv('E loaded P2 ', 20000);
    check('preascolto lungo: i comandi dei deck non aspettano il caricamento', seekMs < 40 && !!bigLd, { seekMs, bigLd });
    // caricamento superato: uno stop arrivato dopo vince, il brano vecchio non riparte
    events.length = 0;
    send(`pload P3 48000 ${big}`); send('punload');
    await sleep(1500);
    send('pplay'); await sleep(200);
    check('preascolto: uno stop dopo un caricamento in corso vince', !events.some((e) => e.startsWith('E loaded P3')) && status.pv.play === 0, { ev: events.filter((e) => e.startsWith('E load')), pv: status.pv });
    send('punload');
    fs.unlinkSync(big);
  }
  const rec = path.join(os.tmpdir(), 'ds-engine-rec.wav');
  send('set A.fader 0'); send('play A');
  send(`rec_start ${rec}`);
  await waitEv('E rec started');
  await sleep(700);
  send('rec_stop');
  const rs = await waitEv('E rec stopped');
  const frm = rs ? +rs.split(' ')[3] : 0;
  check('registrazione del master', frm > 20000 && fs.existsSync(rec), { frames: frm });
  // oltre il limite di un WAV (qui abbassato a 100 kB) il file diventa RF64 e ffmpeg lo legge tutto
  const ffmpegFrames = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'f32le', '-'], { maxBuffer: 1 << 28 }).stdout.length / 8;
  check('registrazione normale: WAV letto tutto da ffmpeg', fs.readFileSync(rec).toString('latin1', 0, 4) === 'RIFF' && ffmpegFrames(rec) === frm, { frames: frm });
  send(`rec_start ${rec}`); await waitEv('E rec started');
  send('rec_test 100000 3'); await sleep(2600);
  const live = ffmpegFrames(rec);   // mentre registra: è quello che resterebbe se il programma morisse adesso
  send('rec_stop');
  const big = await waitEv('E rec stopped');
  const frb = big ? +big.split(' ')[3] : 0;
  check('registrazione enorme: RF64 letto tutto da ffmpeg', fs.readFileSync(rec).toString('latin1', 0, 4) === 'RF64' && frb > 48000 * 3 && ffmpegFrames(rec) === frb, { frames: frb });
  check('registrazione interrotta a metà: si legge quello già scritto', live >= 48000 * 3 && live <= frb, { live, frames: frb });
  send('pause A');
  check('nessun buco audio', status.xruns === 0, { xruns: status.xruns });

  // scheda staccata: il motore lo dice, il brano resta dov'è e riprende da lì quando si riapre una scheda
  send('set outmute 1'); send('keylock A 1'); send('play A'); await sleep(1500);
  events.length = 0;
  send('lose master');
  const lost = await waitEv('E lost master', 2000);
  await sleep(100);
  const p0 = status.A.pos; await sleep(400); const p1b = status.A.pos;
  check('scheda staccata: segnalata, brano fermo dov\'è', !!lost && p1b === p0 && status.A.play === 1, { p0, p1b });
  send(`open ${exclusive ? 1 : 0} 3 {non-esiste}`);
  const bad = await waitEv('E open');
  send(`open ${exclusive ? 1 : 0} 3 -`);
  const back = await waitEv('E open');
  const which = await waitEv('E master');
  await sleep(400);
  const p2b = status.A.pos;
  check('scheda riaperta: il brano riprende da dov\'era', bad && bad.startsWith('E open fail') && back && back.startsWith('E open ok') && !!which && p2b > p0 + 0.2 && p2b < p0 + 0.6, { bad, back, d: +(p2b - p0).toFixed(3) });
  send('pause A'); send('keylock A 0');
  send('quit');
  await sleep(300);
  console.log(ok ? 'Tutti i test del motore superati' : 'ALCUNI TEST FALLITI');
  process.exit(ok ? 0 : 1);
})();
