// Mappe dei controller di Mixxx (file .midi.xml, licenza GPL come Dawnset) tradotte in mappe Dawnset,
// così chiunque può collegare la propria console: Mixxx ne ha centinaia, scritte e provate dai suoi utenti.
// Si traducono i comandi standard di Mixxx (play, cue, sync, hot cue, loop, EQ, fader, crossfader, jog, browser,
// sampler…) e, dove la mappa usa uno script, quelli il cui nome dice chiaramente cosa fanno (jogWheel, shift,
// playButton…). Il resto (logiche fatte negli script JavaScript di Mixxx) si conta e si segnala: si completa
// con "Impara". Modulo puro (niente DOM): si prova anche in Node.

// ---- lettura del file ----
const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (block, name) => {
  const m = new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(block);
  return m ? decodeXml(m[1]) : '';
};
const num = (s) => { const t = String(s || '').trim(); const v = /^0x/i.test(t) ? parseInt(t, 16) : parseInt(t, 10); return Number.isFinite(v) ? v : null; };

export function parseMixxxXml(text) {
  const x = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  if (!/<MixxxMIDIPreset|<MixxxControllerPreset/i.test(x)) throw new Error('non è una mappa MIDI di Mixxx (.midi.xml)');
  const info = (/<info>([\s\S]*?)<\/info>/.exec(x) || [])[1] || '';
  const ctl = /<controller\s+id="([^"]*)"/.exec(x);
  const controls = [], outputs = [];
  for (const m of x.matchAll(/<control>([\s\S]*?)<\/control>/g)) {
    const b = m[1];
    const opts = new Set([...b.matchAll(/<([a-z0-9-]+)\s*\/>/gi)].map((o) => o[1].toLowerCase()));
    controls.push({ group: tag(b, 'group'), key: tag(b, 'key'), status: num(tag(b, 'status')), midino: num(tag(b, 'midino')), opts });
  }
  for (const m of x.matchAll(/<output>([\s\S]*?)<\/output>/g)) {
    const b = m[1];
    outputs.push({
      group: tag(b, 'group'), key: tag(b, 'key'), status: num(tag(b, 'status')), midino: num(tag(b, 'midino')),
      on: num(tag(b, 'on')) ?? 0x7f, off: num(tag(b, 'off')) ?? 0,
    });
  }
  // file degli script (nell'ordine) e impostazioni della mappa con il loro valore di partenza (engine.getSetting)
  const attr = (s, n) => { const a = new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`).exec(s); return a ? decodeXml(a[1]) : ''; };
  const scriptFiles = [...x.matchAll(/<file\b([^>]*)\/?>/g)].map((m) => ({ file: attr(m[1], 'filename'), prefix: attr(m[1], 'functionprefix') })).filter((f) => /\.js$/i.test(f.file));
  const settings = {};
  for (const m of x.matchAll(/<option\b([^>]*?)(?:\/>|>([\s\S]*?)<\/option>)/g)) {
    const name = attr(m[1], 'variable'), type = attr(m[1], 'type').toLowerCase();
    if (!name) continue;
    let v = attr(m[1], 'default');
    if (type === 'enum') { const d = /<value\b[^>]*\bdefault="true"[^>]*>([^<]*)</.exec(m[2] || '') || /<value\b[^>]*>([^<]*)</.exec(m[2] || ''); v = d ? decodeXml(d[1].trim()) : ''; }
    settings[name] = type === 'boolean' ? v === 'true' : (type === 'integer' || type === 'real') && v !== '' ? Number(v) : v;
  }
  return { name: tag(info, 'name') || (ctl && decodeXml(ctl[1])) || 'Controller', author: tag(info, 'author'), controllerId: ctl ? decodeXml(ctl[1]) : '', controls, outputs, scriptFiles, settings };
}

// ---- traduzione ----
// Mixxx [Channel1]/[Channel3] = sinistra (A), [Channel2]/[Channel4] = destra (B)
const deckOf = (n) => (n % 2 === 1 ? 'A' : 'B');
const CH = /^\[Channel(\d)\]$/;

// comandi di deck Mixxx → comando Dawnset (tasti)
const DECK_KEYS = {
  play: 'play', cue_default: 'cue', cue_cdj: 'cue', cue_gotoandplay: 'cup', cue_gotoandstop: 'cueStop', cue_set: 'cueSet',
  cue_goto: 'cueGoto', play_stutter: 'cup', sync_enabled: 'sync', beatsync: 'sync', beatsync_tempo: 'sync', sync_leader: 'master', sync_master: 'master',
  pfl: 'hp', keylock: 'keylock', slip_enabled: 'slip', quantize: 'quantize', reverse: 'rev', reverseroll: 'rev',
  rate_temp_down: 'bendDown', rate_temp_up: 'bendUp', rate_temp_down_small: 'bendDown', rate_temp_up_small: 'bendUp',
  back: 'searchBack', fwd: 'searchFwd', LoadSelectedTrack: 'load', eject: 'eject', stop: 'stop', start_stop: 'stop',
  loop_in: 'loopInPlain', loop_out: 'loopOut', reloop_exit: 'reloop', reloop_toggle: 'reloop', reloop_andstop: 'reloop',
  loop_halve: 'loopHalf', loop_double: 'loopDouble', beatloop_activate: 'loop', bpm_tap: 'tap', beats_translate_curpos: 'gridHere',
  beatjump_forward: 'jumpLoop.1', beatjump_backward: 'jumpLoop.-1', scratch2_enable: 'jogTouch',
};
// manopole e fader
const DECK_ABS = { rate: 'tempo', volume: 'fader', pregain: 'trim', filterHigh: 'hi', filterMid: 'mid', filterLow: 'low' };
const MASTER_ABS = { crossfader: 'xf', gain: 'master', volume: 'master', headMix: 'hp.mixing', headGain: 'hp.level', headVolume: 'hp.level', booth_gain: 'booth' };
const LIB_KEYS = { SelectNextTrack: 'lib.next', SelectPrevTrack: 'lib.prev', MoveDown: 'lib.next', MoveUp: 'lib.prev', GoToItem: 'lib.load', LoadSelectedIntoFirstStopped: 'lib.load' };
const LIB_REL = { MoveVertical: 'lib.scroll', SelectTrackKnob: 'lib.scroll' };

// script di Mixxx: si capisce cosa fanno dal nome (es. "DJCi300.deck[1].playButton.input", "MyCtl.wheelTurn").
// [espressione, comando (null = da non tradurre), 'c' = solo control change (rotelle, fader) | 'b' = tasto]
// L'ordine conta: prima le esclusioni (schermi touch, strisce, metà bassa dei fader a 14 bit, tasti con SHIFT).
const SCRIPT_RULES = [
  [/touchscreen|needle|strip|lsb|rotary|layer|reset|temppitch|bend|fx|select|cuemix/, null, 'b'],
  [/scratch_?(button|toggle|mode)|togglescratch|vinyl/, 'vinyl', 'b'],
  [/touch|scratch(?!ing)/, 'jogTouch', 'b'],
  [/jog|wheel|platter/, 'jog', 'c'],
  [/(^|[.\]])shift(button|key)?(\.input)?$/, 'shift', 'b'],
  [/shift/, null, 'b'],
  [/^(?!.*(tone|list|stutter|sampler)).*play/, 'play', 'b'],
  [/headphone|pfl/, 'hp', 'b'],
  [/^(?!.*(hot|sampler|loop|pad|cue\d|cues|cuelayer)).*cue/, 'cue', 'b'],
  [/sync/, 'sync', 'b'],
  [/^(?!.*sampler).*load/, 'load', 'b'],
  [/keylock|key_lock/, 'keylock', 'b'],
  [/slip/, 'slip', 'b'],
  [/quantize/, 'quantize', 'b'],
  [/loop_?in/, 'loopInPlain', 'b'],
  [/loop_?out/, 'loopOut', 'b'],
  [/^(?!.*bend).*(pitch|rate|tempo)/, 'tempo', 'c'],
];
// deck nominato dentro lo script: "deck[0]", "deck1", "leftDeck", "decks[2]"…
function scriptDeck(key) {
  const k = key.toLowerCase();
  if (/left/.test(k)) return 'A';
  if (/right/.test(k)) return 'B';
  const m = /decks?(\[)?(\d)/.exec(k);
  if (!m) return null;
  return m[1] ? deckOf(+m[2] + 1) : deckOf(+m[2]);   // deck[0] = primo, deck1 = primo
}

function translateOne(c) {
  const { group, key, opts } = c;
  const isCC = (c.status & 0xf0) === 0xb0;
  if (opts.has('script-binding')) {
    const k = key.toLowerCase().replace(/^[^.]*\./, '');   // senza il prefisso del controller
    const ch = CH.exec(group);
    const d = ch ? deckOf(+ch[1]) : scriptDeck(key);
    if (!d) return null;
    for (const [re, id, type] of SCRIPT_RULES) {
      if (!re.test(k)) continue;
      if (!id || (type === 'c' && !isCC)) return null;
      return { id: `${d}.${id}`, abs: id === 'tempo', enc: id === 'jog' ? 'auto' : null, script: true };
    }
    return null;
  }
  let m = CH.exec(group);
  if (m) {
    const d = deckOf(+m[1]);
    if (DECK_KEYS[key]) return { id: `${d}.${DECK_KEYS[key]}` };
    if (DECK_ABS[key]) return { id: `${d}.${DECK_ABS[key]}`, abs: true };
    if (key === 'jog' || key === 'wheel') return { id: `${d}.jog`, enc: key === 'wheel' ? 'off64' : null };
    let k = /^hotcue_(\d+)_activate$/.exec(key);
    if (k && +k[1] <= 8) return { id: `${d}.hotcue.${k[1]}` };
    k = /^hotcue_(\d+)_clear$/.exec(key);
    if (k && +k[1] <= 8) return { id: `${d}.hotcueClear.${k[1]}` };
    k = /^beatloop_([\d.]+)_(toggle|activate)$/.exec(key);
    if (k) return { id: `${d}.beatloop.${+k[1]}` };
    k = /^beatlooproll_([\d.]+)_activate$/.exec(key);
    if (k) return { id: `${d}.sliploop.${+k[1]}` };
    k = /^beatjump_([\d.]+)_(forward|backward)$/.exec(key);
    if (k) return { id: `${d}.jump.${k[2] === 'forward' ? +k[1] : -k[1]}` };
    return null;
  }
  m = /^\[EqualizerRack1_\[Channel(\d)\]_Effect1\]$/.exec(group);
  if (m) { const b = { parameter1: 'low', parameter2: 'mid', parameter3: 'hi' }[key]; return b ? { id: `${deckOf(+m[1])}.${b}`, abs: true } : null; }
  m = /^\[QuickEffectRack1_\[Channel(\d)\]\]$/.exec(group);
  if (m) return key === 'super1' ? { id: `${deckOf(+m[1])}.color`, abs: true } : null;
  m = /^\[Sampler(\d+)\]$/.exec(group);
  if (m) return +m[1] <= 8 && /^(cue_gotoandplay|start_play|play|start_stop|cue_default|cue_gotoandstop)$/.test(key) ? { id: `pad${m[1]}` } : null;
  if (group === '[Master]' || group === '[Mixer]') return MASTER_ABS[key] ? { id: MASTER_ABS[key], abs: true } : null;
  if (group === '[Library]' || group === '[Playlist]') {
    if (LIB_KEYS[key]) return { id: LIB_KEYS[key] };
    if (LIB_REL[key]) return { id: LIB_REL[key], enc: 'auto' };
    return null;
  }
  if (/^\[EffectRack1_EffectUnit\d\]$/.test(group)) {
    if (key === 'mix' || key === 'super1') return { id: 'bfx.depth', abs: true };
    if (key === 'enabled') return { id: 'bfx.on' };
    if (key === 'next_effect') return { id: 'bfx.next' };
    return null;
  }
  return null;
}

// codifica degli encoder relativi dalle opzioni di Mixxx
function encOf(opts, t) {
  if (t.enc) return t.enc;
  if (opts.has('diff')) return 'diff';
  if (opts.has('spread64') || opts.has('rot64') || opts.has('rot64fast') || opts.has('rot64inv')) return 'off64';
  if (opts.has('selectknob') || opts.has('herc-jog') || opts.has('herc-jog-fast')) return 'twos';
  return 'auto';
}

// stati di Dawnset che accendono le luci (nomi delle uscite di Mixxx)
const LED_DECK = {
  play_indicator: 'play', play: 'play', cue_indicator: 'cue', cue_default: 'cue', sync_enabled: 'sync', beatsync: 'sync',
  sync_leader: 'master', sync_master: 'master', pfl: 'hp', keylock: 'keylock', slip_enabled: 'slip', quantize: 'quantize',
  loop_enabled: 'loop', reverse: 'rev',
};

// { name, map: firma → comando, opts: firma → { enc, invert }, leds: [...], stats }
export function translateMixxx(parsed) {
  const map = {}, opts = {}, leds = [];
  const stats = { total: 0, mapped: 0, fromScript: 0, script: 0, skipped: 0, ignored: [] };
  const seen = new Set();
  // controlli affidati agli script: con gli script di Mixxx in funzione (mixxx-script.js) vanno a loro, e i
  // comandi indovinati dal nome dello script (scriptSigs) non valgono
  const binds = [], scriptSigs = new Set();
  for (const c of parsed.controls) {
    if (c.status != null && c.midino != null && c.opts.has('script-binding') && c.key) binds.push({ status: c.status, midino: c.midino, group: c.group, key: c.key });
  }
  for (const c of parsed.controls) {
    if (c.status == null || c.midino == null) continue;
    const type = c.status & 0xf0;
    if (type !== 0x80 && type !== 0x90 && type !== 0xb0) continue;           // pitch bend, sysex: non si traducono
    if (c.opts.has('fourteen-bit-lsb')) continue;                            // 14 bit: basta la parte alta
    const sig = `${type === 0xb0 ? 'c' : 'n'}${(c.status & 0x0f) + 1}.${c.midino}`;
    if (seen.has(sig)) continue;                                             // stesso controllo (nota spenta, livelli dello script)
    seen.add(sig);
    stats.total++;
    const t = translateOne(c);
    if (!t) {
      if (c.opts.has('script-binding')) stats.script++;
      else { stats.skipped++; if (stats.ignored.length < 40) stats.ignored.push(`${c.group} ${c.key}`); }
      continue;
    }
    map[sig] = t.id;
    stats.mapped++;
    if (t.script) { stats.fromScript++; scriptSigs.add(sig); }
    const o = {};
    if (/\.jog$|^lib\.scroll$/.test(t.id)) o.enc = encOf(c.opts, t);
    if (c.opts.has('invert')) o.invert = true;
    if (Object.keys(o).length) opts[sig] = o;
  }
  for (const o of parsed.outputs) {
    if (o.status == null || o.midino == null) continue;
    const m = CH.exec(o.group);
    let state = null;
    if (m) {
      const d = deckOf(+m[1]);
      if (LED_DECK[o.key]) state = `${d}.${LED_DECK[o.key]}`;
      const h = /^hotcue_(\d+)_(enabled|status)$/.exec(o.key);
      if (h && +h[1] <= 8) state = `${d}.hotcue.${h[1]}`;
    }
    if (state) leds.push({ status: o.status, midino: o.midino, on: o.on, off: o.off, state });
  }
  const scripts = parsed.scriptFiles && parsed.scriptFiles.length ? { files: parsed.scriptFiles, settings: parsed.settings, binds, sigs: [...scriptSigs] } : null;
  return { name: parsed.name, author: parsed.author, controllerId: parsed.controllerId, map, opts, leds, stats, scripts };
}

// comando Dawnset di un comando di Mixxx cambiato da uno script ("A.play", "xf"…), con abs = manopola o fader
export function mixxxTarget(group, key) {
  const t = translateOne({ group, key, opts: new Set(), status: 0xb0 });
  return t ? { id: t.id, abs: !!t.abs } : null;
}

export const importMixxx = (text) => translateMixxx(parseMixxxXml(text));

// ---- quale mappa per quale controller: confronto dei nomi ----
const VENDOR = new Set(['hercules', 'pioneer', 'numark', 'native', 'instruments', 'reloop', 'denon', 'behringer', 'vestax', 'akai', 'roland', 'midi', 'dj', 'usb', 'audio', 'controller', 'xml']);
const words = (s) => String(s || '').toLowerCase().replace(/\.midi\.xml$/, '').replace(/[_\-]+/g, ' ').match(/[a-z]+|\d+/g) || [];

// quanto il nome di un ingresso MIDI somiglia al nome di una mappa (0 = per niente): i numeri del modello
// devono coincidere e devono esserci in comune almeno due parole che non siano la marca
export function nameScore(inputName, mapName) {
  const a = words(inputName), b = words(mapName).filter((w) => !VENDOR.has(w));
  if (!b.length) return 0;
  const sa = new Set(a);
  const numsB = b.filter((w) => /^\d+$/.test(w));
  if (numsB.some((n) => !sa.has(n))) return 0;
  // un numero di modello nell'ingresso che la mappa non ha (es. Inpulse 500 contro la mappa Inpulse 300)
  if (numsB.length && a.some((w) => /^\d{2,4}$/.test(w) && !numsB.includes(w))) return 0;
  const hits = b.filter((w) => sa.has(w)).length;
  if (hits < Math.min(2, b.length) || hits / b.length < 0.6) return 0;
  return hits / b.length + hits * 0.01;
}

// la mappa più somigliante al nome del controller, o null
export function bestMatch(inputName, entries) {
  let best = null;
  for (const e of entries) {
    const s = Math.max(nameScore(inputName, e.name), nameScore(inputName, e.controllerId || ''), nameScore(inputName, e.file || ''));
    if (s > 0 && (!best || s > best.s)) best = { ...e, s };
  }
  return best;
}
