// Avvio dell'applicazione: crea motore audio, deck, mixer, libreria, YouTube, sampler e collega tutto.
import { $, $$, errMsg, toast } from './util.js';
import { AudioEngine } from './engine.js';
import { Deck } from './deck.js';
import { autoTrimValue } from './analysis-core.js';
import { SyncManager } from './sync.js';
import { buildDeckUI } from './deck-ui.js';
import { buildMixer } from './mixer-ui.js';
import { ZoomWave, setAutomixMarks } from './waveform.js';
import { Sampler } from './sampler.js';
import { Library } from './library.js';
import { YouTubePanel } from './youtube.js';
import { StreamPanel, AUDIUS, jamendoService } from './audius.js';
import { Settings } from './settings.js';
import { Recorder } from './recorder.js';
import { VideoMixer } from './video.js';
import { bindKeyboard } from './keyboard.js';
import { installSelftest } from './selftest.js';
import { bootSession } from './session-ui.js';
import { settleAll } from './session.js';
import { installSoak } from './soak.js';
import { MidiMap } from './midi.js';
import { HidMk1 } from './hid-mk1.js';
import { Sequencer } from './sequencer.js';
import { Automix } from './automix.js';
import { buildAutomixUI } from './automix-ui.js';
import { MixReplay, buildReplayPanel } from './mix-replay.js';
import { buildMixUI } from './mix-ui.js';
import { buildCmdLog } from './cmdlog-ui.js';
import { initLayout } from './resize.js';
import { initPanels } from './panels.js';
import { buildUpdateUI } from './update-ui.js';
import { buildToolsUI } from './tools-ui.js';
import { buildStemsUI } from './stems-ui.js';
import { openOnboarding } from './onboarding.js';
import * as i18n from './i18n.js';

// come sta partendo la finestra: dopo una sua chiusura col motore che suona ('ui'), dopo una chiusura sbagliata di
// Dawnset ('app') o normalmente (null). Va chiesto prima del motore: in 'ui' non deve mandargli i valori predefiniti.
const boot = window.api.session.boot();
const engine = new AudioEngine(boot);
const decks = { A: new Deck('A', engine), B: new Deck('B', engine), C: new Deck('C', engine), D: new Deck('D', engine) };
const sync = new SyncManager(decks);
const library = new Library($('#tab-library'), engine.ctx);
library.setEngine(engine);
let markReady;
const app = { engine, decks, sync, library, ready: new Promise((r) => { markReady = r; }) };

// Senza deck indicato: il primo vuoto, altrimenti il primo fermo.
app.loadToDeck = async (track, id) => {
  if (!track || (!app.tools.has('ffmpeg') && !(await app.tools.need('ffmpeg')))) return;
  if (!id) id = ['A', 'B'].find((k) => !decks[k].track) || ['A', 'B'].find((k) => !decks[k].playing);
  if (id && !app.deckShown(id)) { toast(i18n.t('Il deck {id} è nascosto: mostralo con DECK, in alto', { id }), 'error'); return; }
  if (!id) { toast(i18n.t('Entrambi i deck sono in riproduzione: trascina il brano sul deck da sostituire'), 'error'); return; }
  if (app.automix && !app.automix.selfLoad) app.takeover.userInput(`${id}.load`);   // caricare a mano spegne l'automix e la rilettura
  if (decks[id].playing) { toast(i18n.t('Il deck {id} è in riproduzione: fermalo prima di caricare un altro brano', { id }), 'error'); return; }
  try {
    await decks[id].load(track);
    library.setLoaded(id, track);
  } catch (e) {
    library.setLoaded(id, null);
    toast(i18n.t('Impossibile caricare "{title}": {err}', { title: track.title, err: errMsg(e) }), 'error');
    library.checkMissing();
  }
};

// coppie di deck: A con B, C con D (INSTANT DOUBLES e confronto delle tonalità)
app.partner = sync.partner;

// numero di deck mostrati: 2 = A e B, 3 = anche C, 4 = anche D. Un deck che suona non si nasconde; uno nascosto si
// svuota, così non restano un MASTER, un video o un preascolto che non si vedono
app.deckCount = 4;
app.deckShown = (id) => 'ABCD'.indexOf(id) < app.deckCount;
app.setDeckCount = (n) => {
  if (![2, 3, 4].includes(n)) return false;
  const hide = [...'ABCD'].slice(n), busy = hide.find((id) => decks[id].playing);
  if (busy) { toast(i18n.t('Il deck {id} è in riproduzione: fermalo prima di nasconderlo', { id: busy }), 'error'); return false; }
  for (const id of hide) {
    if (decks[id].track) decks[id].eject();
    engine.channels[id].setCue(false);
  }
  if (hide.includes('ABCD'[engine.bfx.ch])) engine.bfx.set({ ch: 4 });   // BEAT FX su un canale nascosto → MASTER
  app.partner.C = n === 3 ? 'A' : 'D';
  app.deckCount = n;
  document.body.dataset.decks = n;
  window.api.setDecks(n);
  for (const b of $$('#deck-count button')) b.classList.toggle('on', +b.dataset.n === n);
  window.dispatchEvent(new Event('resize'));   // forme d'onda e dischi prendono la nuova misura
  return true;
};

// scratch tenuto (pulsanti SCR, tastiera, MIDI): il deck gira finché il tasto è premuto e il crossfader va dal lato
// del deck (A e C a sinistra, B e D a destra); quando si rilascia l'ultimo tasto il crossfader torna dov'era
const SCR_SPEED = { fast: 3, slow: 0.5 };   // secondi di brano per secondo reale
let xfBeforeHold = null;
app.scratchHold = (id, dir, mode) => {
  if (!decks[id].scratchHoldStart(dir, SCR_SPEED[mode])) return false;
  if (xfBeforeHold == null) xfBeforeHold = app.controls.xf.value;
  // il fader va verso il lato del deck ma non oltre il centro (0,5): al massimo entrambi i deck si sentono uguali
  const cur = app.controls.xf.value;
  app.controls.xf.set(id === 'A' || id === 'C' ? Math.min(cur, 0.5) : Math.max(cur, 0.5));
  return true;
};
app.scratchRelease = (id) => {
  decks[id].scratchHoldEnd();
  if (xfBeforeHold != null && !Object.values(decks).some((d) => d.holdTimer)) {
    app.controls.xf.set(xfBeforeHold);
    xfBeforeHold = null;
  }
};
// rotella sul disco: il crossfader va dal lato del deck mentre si gira, e torna al rilascio (come i tasti SCR)
app.scratchXfOn = (id) => {
  if (xfBeforeHold == null) xfBeforeHold = app.controls.xf.value;
  const cur = app.controls.xf.value;
  app.controls.xf.set(id === 'A' || id === 'C' ? Math.min(cur, 0.5) : Math.max(cur, 0.5));
};
app.scratchXfOff = () => {
  if (xfBeforeHold != null && !Object.values(decks).some((d) => d.holdTimer)) {
    app.controls.xf.set(xfBeforeHold);
    xfBeforeHold = null;
  }
};

// INSTANT DOUBLES (SHIFT + SYNC): carica sul deck lo stesso brano dell'altro, allo stesso punto e allo stesso tempo.
app.instantDouble = async (id) => {
  const d = decks[id], o = decks[app.partner[id]];
  if (!o.track) { d.emit('flash', 'doubles'); return; }
  if (d.playing) { toast(i18n.t('Il deck {id} è in riproduzione: fermalo prima di copiare l\'altro deck', { id }), 'error'); return; }
  await app.loadToDeck(o.track, id);
  if (d.track !== o.track) return;
  d.setPitchRange(o.pitchRange);
  d.setPitch(o.pitch);
  d.setKeylock(o.keylock);
  if (o.loop.in != null) d.loop = { ...o.loop };
  d.seek(o.time + (o.playing ? (o.effRate * app.engine.info.latencyMs) / 1000 : 0));
  if (o.playing) d.start();
};

// TRACK SEARCH: carica il brano precedente / successivo dell'elenco della libreria
app.trackSearch = (id, dir) => {
  const t = library.neighbor(decks[id].track, dir);
  if (t) app.loadToDeck(t, id);
  else decks[id].emit('flash', 'track');
};

// STEMS: c'è il motore di separazione? Con "separa al caricamento" (impostazioni) i deck separano da soli.
app.stemsAvailable = false;
app.stemsAuto = (() => { try { return localStorage.getItem('ds.stemsAuto') !== '0'; } catch { return true; } })();
app.setStemsAuto = (on) => {
  app.stemsAuto = on;
  try { localStorage.setItem('ds.stemsAuto', on ? '1' : '0'); } catch { /* non salvato */ }
  for (const d of Object.values(decks)) d.autoStems = app.stemsAvailable && on;
};
app.checkStems = async () => {
  const r = await window.api.stems.check().catch(() => ({ ok: false }));
  app.stemsAvailable = !!r.ok;
  app.stemsEnv = r.env || '';
  app.setStemsAuto(app.stemsAuto);
  return r;
};

// Cuffie per deck (PFL): manda il canale al preascolto, indipendentemente da fader e crossfader.
app.toggleCue = (id) => {
  const strip = engine.channels[id];
  strip.setCue(!strip.cueOn);
  if (strip.cueOn && !engine.cueAvailable) toast(i18n.t('Preascolto spento: scegli l\'uscita cuffie in "Audio e impostazioni"'), 'error');
};

// barra in alto: modalità e latenza vere del motore audio nativo
const showAudio = (i = engine.info) => {
  const v = { khz: i.sr / 1000, ms: i.latencyMs };
  $('#status-text').textContent = (engine.lost.has('master') ? i18n.t('⚠ Scheda del master scollegata, suona l\'uscita predefinita') + ' · ' : '')
    + (i.mode === 'exclusive' ? i18n.t('Audio {khz} kHz · esclusivo · latenza {ms} ms', v) : i18n.t('Audio {khz} kHz · condiviso · latenza {ms} ms', v));
};
engine.on('open', showAudio);
// schede staccate e ricollegate: il motore le riapre da solo, qui si avvisa
const LOST = {
  master: i18n.t('Scheda audio del master scollegata: la riapro appena torna'), cueout: i18n.t('Scheda audio della cuffia scollegata: la riapro appena torna'),
  boothout: i18n.t('Scheda audio del booth scollegata: la riapro appena torna'), micin: i18n.t('Scheda audio del microfono scollegata: la riapro appena torna'),
  auxin: i18n.t('Scheda audio dell\'AUX scollegata: la riapro appena torna'),
};
const BACK = {
  master: i18n.t('Scheda audio del master ricollegata'), cueout: i18n.t('Scheda audio della cuffia ricollegata'), boothout: i18n.t('Scheda audio del booth ricollegata'),
  micin: i18n.t('Scheda audio del microfono ricollegata'), auxin: i18n.t('Scheda audio dell\'AUX ricollegata'),
};
engine.on('lost', (tag) => toast(LOST[tag], 'error'));
engine.on('fallback', () => { showAudio(); toast(i18n.t('La scheda audio del master non è disponibile: suono sull\'uscita predefinita di Windows e torno su quella appena c\'è'), 'error'); });
engine.on('back', (tag) => { showAudio(); toast(BACK[tag]); });
engine.on('recfull', () => toast(i18n.t('Disco pieno: la registrazione si è fermata. Premi REC per salvare quello che c\'è'), 'error'));
// Il motore si è chiuso da solo: il processo principale lo riavvia e qui gli si ridà tutto. Prima i brani, che ripartono
// insieme dal punto in cui erano, poi campioni e sequencer.
engine.on('dead', (fatal) => toast(fatal ? i18n.t('Il motore audio non riparte: chiudi e riapri Dawnset') : i18n.t('Il motore audio si è chiuso: lo riavvio'), 'error'));
engine.on('restart', async () => {
  const n = engine.deaths, again = () => engine.deaths !== n;   // si è chiuso di nuovo: ci pensa il prossimo riavvio
  try {
    await engine.reopenAll();
    await Promise.all(Object.values(decks).map((d) => d.restore().catch(() => { if (!again()) d.eject(); })));
    if (again()) return;
    for (const d of Object.values(decks)) d.resume();
    engine.restored();
    await recorder.restart();
    await Promise.all([sampler.restore(), sequencer.restore()]);
    toast(i18n.t('Motore audio ripartito'));
  } catch (e) {
    if (!again()) toast(i18n.t('Motore audio ripartito solo in parte: {err}', { err: errMsg(e) }), 'error');
  }
});

library.on('load', (t, id) => app.loadToDeck(t, id));
for (const d of Object.values(decks)) {
  d.on('meta', () => library.persist());
  d.on('analysis', (err) => {
    if (err) toast(i18n.t('Analisi del brano non riuscita: {err}. Usa TAP per impostare il BPM.', { err: errMsg(err) }), 'error');
    // TRIM automatico: a fine analisi il trim porta il brano al livello di riferimento (±12 dB)
    // (non su un brano ripreso dopo un blocco: il TRIM è quello che il DJ aveva)
    else if (d.loudness != null && !d.keepTrim) app.controls?.[`${d.id}.trim`]?.set(autoTrimValue(d.loudness));
    library.render();
  });
  d.on('load', () => {
    d.loggedTrack = d.logEntry = null;
    if (!d.track) library.setLoaded(d.id, null);
    app.controls?.[`${d.id}.trim`]?.set(0);   // ogni caricamento riparte dal trim neutro, poi l'analisi lo regola
  });
  // cronologia: un brano entra quando parte davvero (non nel preascolto del CUE), una volta per caricamento
  d.on('state', () => {
    if (d.playing && d.track && !d.track.mix && !d.cuePreview && d.loggedTrack !== d.track) { d.loggedTrack = d.track; d.logEntry = library.markPlayed(d.track); }
    else if (d.logEntry && !d.cuePreview && d.playing === !!d.logEntry.end) library.markStopped(d.logEntry, !d.playing);
  });
}

const deckUIs = {
  A: buildDeckUI(decks.A, $('#deck-A'), app), B: buildDeckUI(decks.B, $('#deck-B'), app),
  C: buildDeckUI(decks.C, $('#deck-C'), app), D: buildDeckUI(decks.D, $('#deck-D'), app),
};
const mixer = buildMixer($('#mixer'), engine, app);
const waves = { A: new ZoomWave($('#wave-A'), decks.A), B: new ZoomWave($('#wave-B'), decks.B) };
const sampler = (app.sampler = new Sampler(engine, $('#sampler'), app));
const sequencer = (app.sequencer = new Sequencer(app, $('#sequencer')));
// pannello SAMPLER | SEQUENCER
const ptabs = $$('.ptab'), pviews = $$('.pview');   // presi una volta: staccati in un'altra finestra non si troverebbero più
for (const t of ptabs) {
  t.addEventListener('click', () => {
    for (const x of ptabs) x.classList.toggle('active', x === t);
    for (const v of pviews) v.classList.toggle('hidden', v.id !== t.dataset.view);
  });
}
app.youtubePanel = new YouTubePanel($('#tab-youtube'), library, app);
app.audiusPanel = new StreamPanel($('#tab-audius'), library, app, AUDIUS);
const video = (app.video = new VideoMixer($('#video'), decks, engine));
app.midi = new MidiMap(app);   // prima delle impostazioni, che mostrano i collegamenti MIDI
app.hidMk1 = new HidMk1(app);  // Hercules DJ Console Mk1 letta in HID (i comandi passano da app.midi)
const settings = (app.settings = new Settings($('#settings'), app));
app.jamendoPanel = new StreamPanel($('#tab-jamendo'), library, app, jamendoService(settings));   // chiave dell'utente nelle impostazioni
library.jamendoKey = () => ((settings.s.keys || {}).jamendo || '').trim();   // l'import delle playlist cerca su Jamendo solo con la chiave
const recorder = (app.recorder = new Recorder($('#btn-rec'), $('#rec-time'), engine));
// chiudendo la finestra mentre si suona o si registra, il processo principale chiede conferma
const tellBusy = () => window.api.setBusy({ playing: Object.values(decks).some((d) => d.playing), rec: recorder.on || recorder.busy });
recorder.onChange = tellBusy;
for (const d of Object.values(decks)) { d.on('state', tellBusy); d.on('load', tellBusy); }
app.deckUIs = deckUIs;
app.keymap = bindKeyboard(app, mixer);
app.mixer = mixer;
app.automix = new Automix(app);
setAutomixMarks((id) => app.automix.marksFor(id));   // punto del passaggio sulle forme d'onda, ad AUTOMIX acceso
// ▶AM in libreria: il brano scelto diventa il prossimo dell'automix; il tasto acceso segue la scelta
library.on('next', (t) => app.automix.pickNext(t));
// "Togli i cue automatici" dalla scheda del brano: anche dai deck dove il brano è caricato
library.on('autocues-off', (t, slots) => { for (const d of Object.values(decks)) if (d.track === t) for (const i of slots) d.clearHotcue(i); });
library.on('order', () => app.automix.orderChanged());
app.automix.on('change', () => library.setNext(app.automix.nextPick ? app.automix.nextPick.id : null));
app.mixReplay = new MixReplay(app);   // rilettura di un mix sulla console (solo vista)
// presa dei comandi: chi tocca un comando spegne l'automix e la rilettura
app.takeover = {
  get active() { return app.automix.active || app.mixReplay.active; },
  userInput(id) { app.automix.userInput(id); app.mixReplay.userInput(id); },
};
const automixUI = buildAutomixUI($('#mixer'), app);
const replayPanel = buildReplayPanel(app);
const mixUI = (app.mixUI = buildMixUI(app));   // schermata "Impara dai mix" (la lettura)
app.updates = buildUpdateUI(app);
app.stemsSetup = buildStemsUI(app);
app.tools = buildToolsUI(app);
library.tools = app.tools;   // la finestra delle playlist di streaming può dover installare ffmpeg
library.youtubeOn = () => app.youtube.on;   // e cerca su YouTube solo se l'utente l'ha attivato
installSelftest(app);
installSoak(app);

$('#btn-settings').addEventListener('click', () => settings.open());
for (const b of $$('#deck-count button')) b.addEventListener('click', () => { if (app.setDeckCount(+b.dataset.n)) { settings.s.deckCount = app.deckCount; settings.save(); } });
const cmdLog = buildCmdLog();
$('#btn-cmdlog').addEventListener('click', () => cmdLog.open());
initLayout();   // sezioni ridimensionabili (maniglie .split)
$('#btn-video-ext').addEventListener('click', () => video.openExternal());
const tabs = $$('.tab'), tabBodies = $$('.tab-body');
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const t of tabs) t.classList.toggle('active', t === tab);
    for (const b of tabBodies) b.classList.toggle('hidden', b.id !== `tab-${tab.dataset.tab}`);
  });
}
// YouTube spento finché l'utente non sceglie il suo yt-dlp (impostazioni): niente scheda. Spento con la scheda aperta,
// si torna alla libreria
app.youtube = { on: false };
app.setYoutube = (on) => {
  app.youtube.on = !!on;
  const btn = tabs.find((t) => t.dataset.tab === 'youtube');
  if (!btn) return;
  btn.hidden = !on;
  if (!on && btn.classList.contains('active')) tabs.find((t) => t.dataset.tab === 'library')?.click();
};
window.api.yt.state({ version: false }).then((s) => app.setYoutube(s.on)).catch(() => {});
app.panels = initPanels(app, video);   // pannelli staccabili in finestre loro
// impedisce che un file trascinato fuori da un'area di rilascio venga aperto come pagina
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// logica a 100 Hz (loop, sync, tempo degli effetti), disegno a ogni frame
setInterval(() => {
  for (const d of Object.values(decks)) d.tick();
  sync.update();
  app.automix.tick();
  app.mixReplay.tick();
  sequencer.tick();
  // tempi degli effetti: COLOR FX dal proprio deck, BEAT FX dal deck assegnato (o dal master)
  for (const d of Object.values(decks)) if (d.effBpm) engine.channels[d.id].setColorTime(60 / d.effBpm);
  // riferimento per il mix armonico: il master, altrimenti il deck che suona
  const ref = sync.master || Object.values(decks).find((d) => d.playing);
  const fxDeck = engine.bfx.ch < 4 ? decks['ABCD'[engine.bfx.ch]] : ref;
  if (fxDeck && fxDeck.effBpm) engine.bfx.setAutoBpm(fxDeck.effBpm);
  library.setRefKey(ref && ref.track ? ref.effKey : null);
  library.setRef(ref && ref.track ? ref : Object.values(decks).find((d) => d.track));
  library.setPlaying(Object.values(decks).filter((d) => d.track && d.playing && !d.cuePreview).map((d) => [d.id, d.track.id]));
}, 10);

// un ridisegno che lancia un errore non deve fermare tutta l'interfaccia: il ciclo riparte comunque
const frameErrors = new Set();
let lastFrame = 0;
function draw() {
  lastFrame = performance.now();
  try {
    for (const id in deckUIs) if (app.deckShown(id)) deckUIs[id].render();
    waves.A.render();
    waves.B.render();
    mixer.render();
    automixUI.render();
    replayPanel.render();
    mixUI.render();
    video.render();
    sequencer.render();
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (!frameErrors.has(msg)) { frameErrors.add(msg); console.error('[interfaccia] ridisegno:', e); }
  }
}
function frame() { draw(); requestAnimationFrame(frame); }
requestAnimationFrame(frame);
// console ridotta a icona: i suoi fotogrammi si fermano, ma i pannelli staccati si devono ancora muovere
setInterval(() => { if (performance.now() - lastFrame > 200 && app.panels.any()) draw(); }, 40);

(async () => {
  // si aspettano tutti anche se uno sbaglia: la ripresa dopo un blocco ha bisogno della libreria intera
  const startErr = await settleAll([library.init(), settings.init(), sampler.init(), sequencer.init(), app.midi.init(), app.hidMk1.init(), app.checkStems()]);
  if (startErr) toast(i18n.t('Errore all\'avvio: {err}', { err: errMsg(startErr) }), 'error');
  app.panels.restore();
  app.jamendoPanel.refresh();   // la chiave salvata arriva con settings.init()
  await bootSession(app, boot).catch((e) => toast(i18n.t('Ripresa della serata non riuscita: {err}', { err: errMsg(e) }), 'error'));
  markReady();
  // finestra ricaricata mentre si registrava: la registrazione continua, non è da recuperare
  if (!(boot.mode === 'ui' && boot.snap?.rec?.on)) recorder.recover();
  if (settings.s.updateCheck) app.updates.check();
  if ((await app.tools.check()).has('ffmpeg')) app.tools.need('ffmpeg');
  // primo avvio: accoglienza (mai durante l'autotest e la prova di resistenza)
  if (!settings.s.onboarded && !(await window.api.selftest.config()).enabled) openOnboarding(app);
})();

window.__app = app;
