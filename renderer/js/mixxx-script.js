// Script JavaScript dei controller di Mixxx eseguiti in Dawnset: qui si imita l'ambiente che Mixxx dà agli script
// (engine, midi, ColorMapper), così le mappe che fanno tutto negli script (pad, rotelle, luci, SHIFT) funzionano
// come in Mixxx. Gli script parlano con "comandi" di Mixxx (gruppo + nome, es. [Channel1] play): i valori arrivano
// da Dawnset (state) e ciò che lo script cambia esce come messaggio (post). Modulo puro: gira nel Worker chiuso
// (mixxx-worker.js) e nei test in Node. Il codice degli script si valuta con evaluate(code, globals), che il Worker
// e i test forniscono.

const SOFT_THRESHOLD = 3 / 128;   // soft takeover: distanza entro cui il controllo fisico "aggancia" quello a schermo
const MIN_TIMER_MS = 20;          // come Mixxx
const ECHO_MS = 150;              // dopo un cambio dello script, il valore vecchio che arriva da Dawnset non lo annulla
const MAX_ERRORS = 40;            // errori in 5 s oltre i quali lo script si ferma

// valori di partenza dei comandi che non valgono 0
const DEFAULTS = {
  volume: 1, pregain: 1, filterHigh: 1, filterMid: 1, filterLow: 1, gain: 1, headGain: 1, mix: 1, rateRange: 0.08,
  beatjump_size: 4, beatloop_size: 4, num_decks: 4, num_samplers: 8, num_preview_decks: 1, num_microphones: 1,
  num_auxiliaries: 1, track_samplerate: 44100, parameter1: 1, parameter2: 1, parameter3: 1, super1: 0.5,
};
const defaultOf = (group, key) => {
  if (/^\[EffectRack1_EffectUnit\d\]$/.test(group) && key === 'mix') return 0;
  return DEFAULTS[key] ?? 0;
};

// valore ↔ posizione 0…1 (setParameter / getParameter)
const BIPOLAR = new Set(['rate', 'crossfader', 'headMix', 'balance', 'pitch_adjust']);
const GAIN4 = new Set(['pregain', 'filterHigh', 'filterMid', 'filterLow', 'parameter1', 'parameter2', 'parameter3', 'gain', 'headGain']);
function toParam(key, v) {
  if (BIPOLAR.has(key)) return (v + 1) / 2;
  if (GAIN4.has(key)) return v <= 1 ? v / 2 : 0.5 + (v - 1) / 6;
  return v;
}
function fromParam(key, p) {
  if (BIPOLAR.has(key)) return p * 2 - 1;
  if (GAIN4.has(key)) return p <= 0.5 ? p * 2 : 1 + (p - 0.5) * 6;
  return p;
}

// [Master] e [Main] sono lo stesso gruppo (Mixxx 2.4 l'ha rinominato), come [App] per il numero dei deck
const normGroup = (g) => (g === '[Main]' || g === '[App]' ? '[Master]' : String(g));
const k$ = (group, key) => `${normGroup(group)}|${key}`;

class ColorMapper {
  constructor(available) {
    this.list = Object.entries(available || {}).map(([rgb, v]) => [Number(rgb), v]);
  }
  nearest(rgb) {
    let best = null, bd = Infinity;
    const r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
    for (const e of this.list) {
      const d = (r - ((e[0] >> 16) & 255)) ** 2 + (g - ((e[0] >> 8) & 255)) ** 2 + (b - (e[0] & 255)) ** 2;
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }
  getValueForNearestColor(rgb) { const e = this.nearest(rgb); return e ? e[1] : 0; }
  getNearestColor(rgb) { const e = this.nearest(rgb); const c = e ? e[0] : 0; return { red: (c >> 16) & 255, green: (c >> 8) & 255, blue: c & 255 }; }
}

// post(msg): { type: 'set', group, key, value } | { type: 'midi', data } | { type: 'scratch', deck, on } |
// { type: 'scratchTick', deck, sec } | { type: 'brake', deck, on } | { type: 'log' | 'error' | 'fatal', text }
export function createRuntime({ evaluate, post, now = () => Date.now(), timers = { setTimeout, clearTimeout, setInterval, clearInterval } }) {
  const values = new Map();       // "gruppo|nome" → valore
  const scriptAt = new Map();     // ultimo cambio fatto dallo script (per l'eco)
  const conns = new Map();        // "gruppo|nome" → [connessione]
  const pending = new Map();      // connessioni da chiamare: "gruppo|nome" → [gruppo, nome]
  const timerMap = new Map();     // id → { handle, oneShot }
  const soft = { on: new Set(), prev: new Map(), acc: new Map() };
  const scratch = new Map();      // deck → secondi di brano per tacca della rotella
  const bindings = new Map();     // "status.midino" → [{ group, key, fn }]
  let settings = {}, resolve = null, nextTimer = 1, stopped = false, errors = [], logs = 0;

  const get = (group, key) => { const v = values.get(k$(group, key)); return v === undefined ? defaultOf(normGroup(group), key) : v; };
  const queue = (group, key) => { const k = k$(group, key); if (conns.has(k)) pending.set(k, [normGroup(group), key]); };

  function fail(where, e) {
    const text = `${where}: ${(e && e.message) || e}`;
    const t = now();
    errors = errors.filter((x) => t - x < 5000);
    errors.push(t);
    post({ type: 'error', text });
    if (errors.length > MAX_ERRORS && !stopped) { stopped = true; post({ type: 'fatal', text: `troppi errori nello script (${text})` }); }
  }
  function call(where, fn, args) {
    if (stopped) return undefined;
    try { return fn(...args); } catch (e) { fail(where, e); return undefined; }
  }
  // le connessioni si chiamano dopo il messaggio, il timer o l'aggiornamento che le ha causate (come in Mixxx)
  function flush() {
    for (let round = 0; round < 20 && pending.size; round++) {
      const list = [...pending.values()];
      pending.clear();
      for (const [group, key] of list) {
        for (const c of conns.get(k$(group, key)) || []) if (c.connected) call(`${group} ${key}`, c.fn, [get(group, key), group, key]);
      }
    }
    pending.clear();
  }

  function setValue(group, key, value) {
    group = String(group); key = String(key);
    const v = Number(value);
    if (!Number.isFinite(v)) return;
    const k = k$(group, key);
    // soft takeover: il controllo fisico conta se è vicino al valore attuale, se lo scavalca o se nessun altro
    // (schermo, automix) ha mosso il comando dopo il suo ultimo valore accettato
    if (soft.on.has(k)) {
      const cur = toParam(key, get(group, key)), np = toParam(key, v), prev = soft.prev.get(k), acc = soft.acc.get(k);
      const near = Math.abs(np - cur) <= SOFT_THRESHOLD;
      const crossed = prev !== undefined && (prev - cur) * (np - cur) < 0;
      const mine = acc !== undefined && Math.abs(acc - cur) < 1e-9;
      soft.prev.set(k, np);
      if (!(near || crossed || mine)) return;
      soft.acc.set(k, np);
    }
    values.set(k, v);
    scriptAt.set(k, now());
    queue(group, key);
    post({ type: 'set', group: normGroup(group), key, value: v });
  }

  // funzione indicata per nome ("Ctl.deck[1].play.input"): si chiama come Mixxx, "(nome)(argomenti)", così
  // "this" è l'oggetto che la contiene. null se il nome non indica una funzione.
  function method(name, args) {
    let f = null;
    try { f = resolve(name); } catch { f = null; }
    if (typeof f !== 'function') return null;
    if (!/^[\w$.[\]'"\s]+$/.test(name) || !/[.[]/.test(name)) return f;
    const p = Array.from({ length: args }, (_, i) => `a${i}`).join(',');
    try { return resolve(`(function (${p}) { return (${name})(${p}); })`); } catch { return f; }
  }

  function connect(group, key, fn) {
    let name0 = null;
    if (typeof fn === 'string') { name0 = fn; const f = method(fn, 3); fn = (...a) => (f ? f(...a) : undefined); }
    if (typeof fn !== 'function') throw new TypeError(`connessione a ${group} ${key} senza funzione`);
    const k = k$(group, key);
    const c = {
      fn, name0, connected: true, group: normGroup(group), key,
      disconnect() { c.connected = false; const l = conns.get(k); if (l) conns.set(k, l.filter((x) => x !== c)); return true; },
      trigger() { if (c.connected) call(`${group} ${key}`, c.fn, [get(group, key), group, key]); },
      get isConnected() { return c.connected; },
    };
    if (!conns.has(k)) conns.set(k, []);
    conns.get(k).push(c);
    return c;
  }

  function beginTimer(ms, fn, oneShot = false) {
    if (typeof fn === 'string') { const code = fn; fn = () => resolve(code); }
    if (typeof fn !== 'function') return 0;
    const id = nextTimer++;
    const run = () => {
      if (oneShot) timerMap.delete(id);
      call('timer', fn, []);
      flush();
    };
    const t = Math.max(MIN_TIMER_MS, Number(ms) || 0);
    timerMap.set(id, { oneShot, handle: oneShot ? timers.setTimeout(run, t) : timers.setInterval(run, t) });
    return id;
  }
  function stopTimer(id) {
    const t = timerMap.get(id);
    if (!t) return false;
    if (t.oneShot) timers.clearTimeout(t.handle); else timers.clearInterval(t.handle);
    timerMap.delete(id);
    return true;
  }

  const log = (...a) => { if (logs++ < 200) post({ type: 'log', text: a.map(String).join(' ') }); };
  const deckGroup = (deck) => `[Channel${deck}]`;
  const same = (c, fn) => c.fn === fn || (typeof fn === 'string' && c.name0 === fn);

  const engine = {
    getValue: (g, k) => get(g, k),
    setValue,
    getParameter: (g, k) => toParam(String(k), get(g, k)),
    setParameter: (g, k, p) => setValue(g, k, fromParam(String(k), Number(p))),
    getParameterForValue: (g, k, v) => toParam(String(k), Number(v)),
    getDefaultValue: (g, k) => defaultOf(normGroup(g), k),
    getDefaultParameter: (g, k) => toParam(String(k), defaultOf(normGroup(g), k)),
    reset: (g, k) => setValue(g, k, defaultOf(normGroup(g), k)),
    trigger: (g, k) => { for (const c of conns.get(k$(g, k)) || []) c.trigger(); },
    makeConnection: (g, k, fn) => connect(g, k, fn),
    makeUnbufferedConnection: (g, k, fn) => connect(g, k, fn),
    // vecchia forma: connectControl(gruppo, nome, funzione o suo nome, true = scollega)
    connectControl(g, k, fn, remove) {
      const list = conns.get(k$(g, k)) || [];
      if (remove) { for (const c of list) if (same(c, fn)) c.disconnect(); return true; }
      return list.find((c) => same(c, fn)) || connect(g, k, fn);
    },
    beginTimer, stopTimer,
    softTakeover(g, k, on) { const key = k$(g, k); if (on) soft.on.add(key); else soft.on.delete(key); soft.prev.delete(key); soft.acc.delete(key); },
    softTakeoverIgnoreNextValue(g, k) { soft.prev.delete(k$(g, k)); soft.acc.delete(k$(g, k)); },
    // rotella in scratch: tacche al giro e giri al minuto del disco virtuale → secondi di brano per tacca
    scratchEnable(deck, intervalsPerRev, rpm) {
      const sec = 60 / (Number(rpm) || 33.33) / (Number(intervalsPerRev) || 128);
      scratch.set(Number(deck), sec);
      post({ type: 'scratch', deck: Number(deck), on: true });
    },
    scratchTick(deck, ticks) {
      const sec = scratch.get(Number(deck));
      if (sec != null) post({ type: 'scratchTick', deck: Number(deck), sec: (Number(ticks) || 0) * sec });
    },
    scratchDisable(deck) { scratch.delete(Number(deck)); post({ type: 'scratch', deck: Number(deck), on: false }); },
    isScratching: (deck) => scratch.has(Number(deck)),
    brake(deck, on) { post({ type: 'brake', deck: Number(deck), on: !!on }); },
    spinback(deck, on) { post({ type: 'brake', deck: Number(deck), on: !!on }); },
    softStart(deck, on) { if (on && !get(deckGroup(deck), 'play')) setValue(deckGroup(deck), 'play', 1); },
    getSetting: (name) => settings[name],
    log,
  };
  const midi = {
    sendShortMsg(status, d1, d2) {
      post({ type: 'midi', data: [Number(status) & 0xff, Number(d1) & 0x7f, Number(d2) & 0x7f] });
    },
    sendSysexMsg(data, length) {
      const a = Array.from(data || [], (x) => Number(x) & 0xff).slice(0, length || undefined);
      if (a.length) post({ type: 'midi', data: a });
    },
  };
  midi.sendShortMsgBuffered = midi.sendShortMsg;
  const consoleObj = { log, info: log, debug: () => {}, warn: log, error: log };

  return {
    // files: [{ name, text, prefix }] nell'ordine della mappa; binds: [{ status, midino, group, key }]
    load({ files, binds = [], settings: s = {}, id = '' }) {
      settings = { ...s };
      // un solo programma (così le costanti di un file si vedono negli altri, come in Mixxx); "void 0" in testa
      // evita che un "use strict" del primo file valga per tutti. Alla fine una funzione che trova i nomi.
      const code = 'void 0;\n' + files.map((f) => `${f.text}\n;`).join('\n') + '\n;(function () { return function (__expr) { return eval(__expr); }; })()';
      try {
        resolve = evaluate(code, { engine, midi, console: consoleObj, ColorMapper });
      } catch (e) {
        stopped = true;
        return { ok: false, error: `lo script non si carica: ${(e && e.message) || e}` };
      }
      if (typeof resolve !== 'function') { stopped = true; return { ok: false, error: 'lo script non si carica' }; }
      for (const b of binds) {
        const k = `${b.status}.${b.midino}`;
        if (!bindings.has(k)) bindings.set(k, []);
        bindings.get(k).push({ group: b.group, key: b.key, fn: null });
      }
      for (const f of files) {
        if (!f.prefix) continue;
        let o = null;
        try { o = resolve(f.prefix); } catch { o = null; }
        if (!o || typeof o.init !== 'function') continue;
        // si ferma solo se è init a fallire (un errore in una luce collegata durante init si segnala e basta)
        try { o.init(id, false); } catch (e) { stopped = true; for (const t of [...timerMap.keys()]) stopTimer(t); return { ok: false, error: `${f.prefix}.init non riesce: ${(e && e.message) || e}` }; }
      }
      flush();
      // le funzioni dei controlli si cercano dopo init (molti script creano lì i loro tasti); quelle che mancano
      // si riprovano alla pressione, come in Mixxx
      const missing = new Set();
      for (const list of bindings.values()) for (const b of list) { b.fn = method(b.key, 5); if (!b.fn) missing.add(b.key); }
      return { ok: true, missing: [...missing], bound: bindings.size };
    },
    handles: (status, midino) => bindings.has(`${status}.${midino}`),
    input(data) {
      const [status, d1 = 0, d2 = 0] = data;
      const list = bindings.get(`${status}.${d1}`);
      if (!list || stopped) return false;
      for (const b of list) {
        if (!b.fn) b.fn = method(b.key, 5);
        if (b.fn) call(b.key, b.fn, [status & 0x0f, d1, d2, status, b.group]);
      }
      flush();
      return true;
    },
    // valori di Dawnset: [[gruppo, nome, valore], ...]
    state(changes) {
      const t = now();
      for (const [group, key, v] of changes) {
        const k = k$(group, key);
        if (t - (scriptAt.get(k) ?? -Infinity) < ECHO_MS) continue;
        if (values.get(k) === v) continue;
        values.set(k, v);
        queue(group, key);
      }
      flush();
    },
    stop(files = []) {
      for (const f of files) {
        if (!f.prefix || stopped) continue;
        let o = null;
        try { o = resolve(f.prefix); } catch { o = null; }
        if (o && typeof o.shutdown === 'function') call(`${f.prefix}.shutdown`, () => o.shutdown(), []);
      }
      stopped = true;
      for (const id of [...timerMap.keys()]) stopTimer(id);
    },
    get: (group, key) => get(group, key),
    get stopped() { return stopped; },
  };
}
