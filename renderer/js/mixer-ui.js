// Mixer a 2 canali come quello di un XDJ-RX3: MIC (LEVEL, EQ HI/LOW, TALK OVER), COLOR FX con PARAMETER,
// per canale TRIM, EQ HI/MID/LOW (a sinistra tutto = kill), COLOR, CUE, fader e VU; al centro MASTER, BOOTH,
// MIXING, LEVEL cuffia e MASTER CUE; a destra la sezione BEAT FX; crossfader con curve e THRU.
import { $, $$, setClass, setText } from './util.js';
import { knob, fader } from './controls.js';
import { BEAT_FX, COLOR_FX, BFX_CH, fmtBeats } from './fx.js';
import * as i18n from './i18n.js';   // «t» qui è anche il tipo di COLOR FX: le frasi passano per i18n.t

const SEGS = 20;
export const HEADPHONE_ICON = '<svg class="ico-hp" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3" fill="none" stroke="currentColor" stroke-width="2.2"/><rect x="2.5" y="14" width="5.5" height="7.5" rx="1.6" fill="currentColor"/><rect x="16" y="14" width="5.5" height="7.5" rx="1.6" fill="currentColor"/></svg>';
const TAP_HOLD_MS = 800;

function drawMeter(c, peak) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (!W || !H) return;
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  const db = 20 * Math.log10(Math.max(peak, 1e-6));
  const lit = Math.round(Math.max(0, Math.min(1, (db + 42) / 45)) * SEGS);
  const sh = H / SEGS;
  for (let i = 0; i < SEGS; i++) {
    const on = i < lit;
    const color = i >= SEGS - 2 ? '#f43f5e' : i >= SEGS - 6 ? '#facc15' : '#4ade80';
    g.fillStyle = on ? color : '#1a1f29';
    g.fillRect(0, H - (i + 1) * sh + 1, W, sh - 2);
  }
}

export function buildMixer(root, engine, app) {
  const css = getComputedStyle(document.documentElement);
  const col = { A: css.getPropertyValue('--deck-a').trim(), B: css.getPropertyValue('--deck-b').trim(), C: css.getPropertyValue('--deck-c').trim(), D: css.getPropertyValue('--deck-d').trim() };
  const bfx = engine.bfx;
  const C = (app.controls = app.controls || {});   // manopole e fader che un controller MIDI può muovere
  const chHtml = (ch) => `
    <div class="mx-fch" data-ch="${ch}">
      <button class="btn pfl" data-ch="${ch}" title="${ch === 'A' || ch === 'B' ? i18n.t('CUE: ascolta il deck {ch} in preascolto (tasto {k})', { ch, k: ch === 'A' ? 'G' : 'H' }) : i18n.t('CUE: ascolta il deck {ch} in preascolto', { ch })}">${HEADPHONE_ICON}CUE</button>
      <div class="mx-fader-row"><div class="mx-fader"></div><div class="vu-wrap"><canvas class="vu"></canvas></div></div>
    </div>`;
  root.innerHTML = `
    <div class="mx-mic">
      <span class="mx-sec">MIC</span><span class="mic-led" title="${i18n.t('Segnale dal microfono')}"></span>
      <div class="mic-knobs"></div>
      <button class="btn mini talk" data-a="talk" title="${i18n.t('TALK OVER: quando parli la musica si abbassa di 18 dB')}">TALK OVER</button>
      <span class="mx-sec">AUX</span>
      <div class="aux-knob"></div>
    </div>
    <div class="mx-top">
      <div class="mx-color">
        <span class="mx-sec">COLOR FX</span>
        ${COLOR_FX.map((n, i) => `<button class="btn mini cfx" data-cfx="${i}" title="${i18n.t('COLOR FX {n}: lo dosa la manopola COLOR di ogni canale (ripremi per spegnere)', { n })}">${n}</button>`).join('')}
        <div class="cfx-param"></div>
      </div>
      <div class="mx-ch" data-ch="C"><div class="mx-knobs"></div></div>
      <div class="mx-ch" data-ch="A"><div class="mx-knobs"></div></div>
      <div class="mx-center"><div class="mx-mknobs"></div><button class="btn mini mcue" data-a="mcue" title="${i18n.t('MASTER CUE: il master nel preascolto')}">${HEADPHONE_ICON}MASTER</button></div>
      <div class="mx-ch" data-ch="B"><div class="mx-knobs"></div></div>
      <div class="mx-ch" data-ch="D"><div class="mx-knobs"></div></div>
      <div class="mx-bfx">
        <span class="mx-sec">BEAT FX</span>
        <select class="bfx-type" title="${i18n.t('Effetto')}">${BEAT_FX.map((n, i) => `<option value="${i}">${n}</option>`).join('')}</select>
        <div class="bfx-disp"><span class="bfx-beat"></span><span class="bfx-bpm"></span></div>
        <div class="bfx-row"><button class="btn mini" data-a="bfx-beat-" title="${i18n.t('BEAT ◀: metà')}">◀</button><button class="btn mini" data-a="bfx-beat+" title="${i18n.t('BEAT ▶: doppio')}">▶</button></div>
        <div class="bfx-row ch">${BFX_CH.map((c, i) => `<button class="btn mini bfx-ch" data-bch="${i}" title="${i18n.t('Assegna il BEAT FX a {ch}', { ch: c === 'M' ? 'MASTER' : `CH ${i + 1}` })}">${c === 'M' ? 'MST' : i + 1}</button>`).join('')}</div>
        <button class="btn mini bfx-tap" title="${i18n.t('TAP: batti il tempo dell\'effetto · tieni premuto: torna al BPM del deck')}">TAP</button>
        <div class="bfx-knobs"></div>
        <button class="btn small bfx-on" data-a="bfx-on" title="BEAT FX ON/OFF">ON/OFF</button>
      </div>
    </div>
    <div class="mx-faders">
      ${chHtml('C')}
      ${chHtml('A')}
      <div class="mx-master"><div class="vu-wrap"><canvas class="vu" data-m="0"></canvas></div><div class="vu-wrap"><canvas class="vu" data-m="1"></canvas></div><span>L R</span></div>
      ${chHtml('B')}
      ${chHtml('D')}
    </div>
    <div class="mx-xf">
      <span class="xf-tag c">C</span><span class="xf-tag a">A</span><div class="xf-slot"></div><span class="xf-tag b">B</span><span class="xf-tag d">D</span>
    </div>
    <div class="mx-auto">
      <button class="btn small xf-auto" data-dir="BA" title="${i18n.t('Porta il crossfader verso A in automatico (ripremi per fermare)')}">B → A</button>
      <select class="xf-dur" title="${i18n.t('Durata del movimento automatico')}">
        <option value="4b">4 beat</option><option value="8b" selected>8 beat</option><option value="16b">16 beat</option><option value="32b">32 beat</option>
        <option value="2s">2 s</option><option value="5s">5 s</option><option value="10s">10 s</option>
      </select>
      <button class="btn small xf-auto" data-dir="AB" title="${i18n.t('Porta il crossfader verso B in automatico (ripremi per fermare)')}">A → B</button>
      <select class="xf-curve" title="${i18n.t('CROSSFADER CURVE (THRU: il crossfader non agisce)')}">
        <option value="thru">THRU</option><option value="mix" selected>${i18n.t('Mix (morbida)')}</option><option value="power">${i18n.t('Potenza costante')}</option><option value="cut">${i18n.t('Scratch (taglio)')}</option>
      </select>
    </div>`;

  const peaks = { A: 0, B: 0, C: 0, D: 0, L: 0, R: 0 };
  const meters = {};
  const pfls = {};
  const pct = (v) => `${Math.round(v * 100)}%`;
  const eqFmt = (v) => (v <= -0.99 ? 'KILL' : v < 0 ? `${(20 * Math.log10(1 + v)).toFixed(1)} dB` : `+${(v * 6).toFixed(1)} dB`);
  const db12 = (v) => `${v >= 0 ? '+' : ''}${(v * 12).toFixed(1)} dB`;

  // ---- MIC ----
  const mic = $('.mic-knobs', root);
  C['mic.level'] = knob(mic, { label: 'LEVEL', min: 0, max: 1, value: 0, def: 0, size: 24, color: '#e5e9f0', onChange: (v) => engine.setMic({ vol: v }), format: (v) => (v < 0.01 ? i18n.t('spento') : pct(v)) });
  C['mic.hi'] = knob(mic, { label: 'HI', min: -1, max: 1, value: 0, def: 0, bipolar: true, size: 24, color: '#e5e9f0', onChange: (v) => engine.setMic({ hi: v }), format: db12 });
  C['mic.low'] = knob(mic, { label: 'LOW', min: -1, max: 1, value: 0, def: 0, bipolar: true, size: 24, color: '#e5e9f0', onChange: (v) => engine.setMic({ low: v }), format: db12 });
  C['aux.trim'] = knob($('.aux-knob', root), { label: 'TRIM', min: 0, max: 1, value: 0, def: 0, size: 24, color: '#e5e9f0', onChange: (v) => engine.setAux(v), format: (v) => i18n.t('AUX {v} (ingresso in "Audio e impostazioni")', { v: v < 0.01 ? i18n.t('spento') : pct(v) }) });

  // ---- COLOR FX ----
  const cfxBtns = $$('.cfx', root);
  C['cfx.param'] = knob($('.cfx-param', root), { label: 'PARAM', min: 0, max: 1, value: 0.5, def: 0.5, size: 26, color: '#a78bfa', onChange: (v) => engine.setColorParam(v), format: pct });

  // ---- canali ----
  for (const ch of ['A', 'B', 'C', 'D']) {
    const strip = engine.channels[ch];
    const box = $(`.mx-ch[data-ch="${ch}"] .mx-knobs`, root);
    const opt = { min: -1, max: 1, value: 0, def: 0, bipolar: true, color: col[ch], size: 34 };
    C[`${ch}.trim`] = knob(box, { ...opt, label: 'TRIM', onChange: (v) => strip.setTrim(v), format: (v) => `${(v * 12).toFixed(1)} dB` });
    C[`${ch}.hi`] = knob(box, { ...opt, label: 'HI', onChange: (v) => strip.setEq('high', v), format: eqFmt });
    C[`${ch}.mid`] = knob(box, { ...opt, label: 'MID', onChange: (v) => strip.setEq('mid', v), format: eqFmt });
    C[`${ch}.low`] = knob(box, { ...opt, label: 'LOW', onChange: (v) => strip.setEq('low', v), format: eqFmt });
    C[`${ch}.color`] = knob(box, {
      ...opt, label: 'COLOR', onChange: (v) => strip.setColor(v),
      format: (v) => {
        const t = engine.colorType;
        if (t == null) return i18n.t('nessun COLOR FX scelto');
        return Math.abs(v) < 0.02 ? `${COLOR_FX[t]}: OFF` : `${COLOR_FX[t]} ${v < 0 ? '◀' : '▶'} ${pct(Math.abs(v))}`;
      },
    });

    const fch = $(`.mx-fch[data-ch="${ch}"]`, root);
    C[`${ch}.fader`] = fader($('.mx-fader', fch), { orient: 'v', min: 0, max: 1, value: 0.9, def: 0.9, onChange: (v) => strip.setFader(v) });
    strip.setFader(0.9);
    meters[ch] = $('.vu', fch);
    pfls[ch] = $('.pfl', fch);
    pfls[ch].addEventListener('click', () => app.toggleCue(ch));
  }

  // ---- master, booth, cuffia ----
  const mk = $('.mx-mknobs', root);
  C['master'] = knob(mk, { label: 'MASTER', min: 0, max: 1, value: 0.85, def: 0.85, size: 36, color: '#e5e9f0', onChange: (v) => engine.setMasterVolume(v), format: pct });
  C['booth'] = knob(mk, { label: 'BOOTH', min: 0, max: 1, value: 0.5, def: 0.5, size: 28, color: '#e5e9f0', onChange: (v) => engine.setBooth(v), format: (v) => i18n.t('BOOTH MONITOR {v} (uscita in "Audio e impostazioni")', { v: pct(v) }) });
  C['hp.mixing'] = knob(mk, { label: 'MIXING', min: 0, max: 1, value: 0.25, def: 0.5, size: 28, color: '#facc15', onChange: (v) => engine.setHpMix(v), format: (v) => `cue ${pct(1 - v)} · master ${pct(v)}` });
  C['hp.level'] = knob(mk, { label: 'LEVEL', min: 0, max: 1, value: 0.8, def: 0.8, size: 28, color: '#facc15', onChange: (v) => engine.setHpVolume(v), format: (v) => i18n.t('cuffia {v}', { v: pct(v) }) });
  meters.L = $('.mx-master [data-m="0"]', root);
  meters.R = $('.mx-master [data-m="1"]', root);

  // ---- BEAT FX ----
  const bfxType = $('.bfx-type', root);
  bfxType.value = String(bfx.type);
  bfxType.addEventListener('change', () => bfx.set({ type: +bfxType.value }));
  const bk = $('.bfx-knobs', root);
  C['bfx.time'] = knob(bk, { label: 'TIME', min: 0, max: 1, value: 0.5, def: 0.5, size: 26, color: '#a78bfa', onChange: (v) => bfx.setManualMs(Math.round(10 * 400 ** v)), format: () => i18n.t('TIME {ms} ms (BEAT ◀ ▶ torna a tempo)', { ms: Math.round(bfx.seconds * 1000) }) });
  C['bfx.depth'] = knob(bk, { label: 'DEPTH', min: 0, max: 1, value: 0.5, def: 0.5, size: 26, color: '#a78bfa', onChange: (v) => bfx.set({ depth: v }), format: (v) => `LEVEL/DEPTH ${pct(v)}` });
  const tapBtn = $('.bfx-tap', root);
  let tapTimer = null;
  tapBtn.addEventListener('pointerdown', (e) => {
    tapBtn.setPointerCapture(e.pointerId);
    tapTimer = setTimeout(() => { tapTimer = null; bfx.autoTempo(); }, TAP_HOLD_MS);
  });
  tapBtn.addEventListener('pointerup', () => { if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; bfx.tap(); } });
  tapBtn.addEventListener('pointercancel', () => { clearTimeout(tapTimer); tapTimer = null; });
  const bfxCh = $$('.bfx-ch', root);
  const bfxOn = $('.bfx-on', root);
  const bfxBeat = $('.bfx-beat', root), bfxBpm = $('.bfx-bpm', root);

  const talkBtn = $('.talk', root), mcueBtn = $('.mcue', root), micLed = $('.mic-led', root);
  let micHold = 0;
  root.addEventListener('click', (e) => {
    const c = e.target.closest('[data-cfx]');
    if (c) engine.setColorFx(engine.colorType === +c.dataset.cfx ? null : +c.dataset.cfx);
    const bc = e.target.closest('[data-bch]');
    if (bc) { bfx.set({ ch: +bc.dataset.bch }); bfx.autoTempo(); }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'talk') engine.setTalkOver(!engine.talkOver);
    if (a.dataset.a === 'mcue') engine.setMasterCue(!engine.masterCue);
    if (a.dataset.a === 'bfx-on') bfx.set({ on: !bfx.on });
    if (a.dataset.a === 'bfx-beat-') bfx.beat(-1);
    if (a.dataset.a === 'bfx-beat+') bfx.beat(1);
  });

  const xf = fader($('.xf-slot', root), { orient: 'h', min: 0, max: 1, value: 0.5, def: 0.5, cls: 'xf', onChange: (v) => engine.setCrossfader(v) });
  C.xf = xf;
  $('.xf-curve', root).addEventListener('change', (e) => engine.setCrossfader(engine.xfader, e.target.value));

  // ---- crossfader automatico A → B / B → A ----
  const auto = { timer: null, dir: null };
  const durSel = $('.xf-dur', root);
  const autoBtns = { AB: $('.xf-auto[data-dir="AB"]', root), BA: $('.xf-auto[data-dir="BA"]', root) };
  function stopAuto() {
    clearInterval(auto.timer);
    auto.timer = null;
    auto.dir = null;
  }
  function autoFade(dir) {
    if (auto.dir === dir) { stopAuto(); return; }
    stopAuto();
    const target = dir === 'AB' ? 1 : 0;
    const from = xf.value;
    if (Math.abs(target - from) < 0.001) return;
    const n = parseFloat(durSel.value);
    const playing = Object.values(app.decks).find((d) => d.playing && d.effBpm);
    const bpm = (app.sync.master && app.sync.master.effBpm) || (playing && playing.effBpm) || 120;
    const secs = durSel.value.endsWith('b') ? (n * 60) / bpm : n;   // in beat: la transizione chiude a tempo
    const t0 = performance.now();
    auto.dir = dir;
    auto.timer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / (secs * 1000));
      xf.set(from + (target - from) * k);
      if (k >= 1) stopAuto();
    }, 15);
  }
  for (const [dir, b] of Object.entries(autoBtns)) b.addEventListener('click', () => autoFade(dir));
  xf.el.addEventListener('pointerdown', stopAuto);   // toccare il crossfader interrompe il movimento automatico

  function render() {
    const [l, r] = engine.masterLevels();
    const lv = { A: engine.channels.A.level(), B: engine.channels.B.level(), C: engine.channels.C.level(), D: engine.channels.D.level(), L: l, R: r };
    for (const k of ['A', 'B', 'C', 'D', 'L', 'R']) {
      peaks[k] = Math.max(lv[k], peaks[k] * 0.88);
      drawMeter(meters[k], peaks[k]);
    }
    for (const ch of ['A', 'B', 'C', 'D']) setClass(pfls[ch], 'on', engine.channels[ch].cueOn);
    for (const [dir, b] of Object.entries(autoBtns)) setClass(b, 'on', auto.dir === dir);
    // rilettura di un mix: BEAT FX e COLOR FX mostrano la mossa dedotta (app.fxView), non il motore
    const fv = app.fxView;
    const cType = fv ? fv.colorType : engine.colorType, bType = fv ? fv.type : bfx.type;
    cfxBtns.forEach((b, i) => setClass(b, 'on', cType === i));
    bfxCh.forEach((b, i) => setClass(b, 'on', (fv ? fv.ch : bfx.ch) === i));
    setClass(bfxOn, 'on', fv ? fv.on : bfx.on);
    setClass(talkBtn, 'on', !!engine.talkOver);
    setClass(mcueBtn, 'on', !!engine.masterCue);
    // spia MIC: spenta senza ingresso, grigia se l'ingresso è aperto, verde quando arriva voce
    micHold = Math.max(engine.micPeak || 0, micHold * 0.9);
    setClass(micLed, 'live', !!(engine.inState & 1));
    setClass(micLed, 'sig', micHold > 0.02);
    if (bfxType.value !== String(bType)) bfxType.value = String(bType);
    setText(bfxBeat, bfx.manualMs != null ? `${bfx.manualMs} ms` : fmtBeats(bfx.beats));
    setText(bfxBpm, `${bfx.tapBpm ? 'TAP' : 'AUTO'} ${bfx.bpm.toFixed(1)}`);
  }

  return { render, xf, autoFade, stopAuto, durSel };
}
