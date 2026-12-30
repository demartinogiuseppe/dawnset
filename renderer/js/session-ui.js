// Ripartenza dopo un blocco: l'istantanea della serata va al processo principale ogni secondo; all'avvio, se la finestra si
// era chiusa da sola ('ui') si riprende quello che il motore sta suonando senza fermarlo, se Dawnset si era chiuso male
// ('app') i brani tornano sui loro deck fermi al punto in cui erano.
import { snapshotOf, planRestore, restoreMessage } from './session.js';
import { toast } from './util.js';

let saver = null;

// manopole e fader salvati. TIME del BEAT FX no: girarlo lo metterebbe in TIME manuale (lo riprende applyMix se lo era).
// Il TEMPO di un deck in SYNC nemmeno: muoverlo staccherebbe il SYNC (il pitch l'ha già rimesso adopt)
function setControls(app, controls) {
  for (const [id, v] of Object.entries(controls || {})) {
    if (id === 'bfx.time' || (id.endsWith('.tempo') && app.decks[id.split('.')[0]]?.sync)) continue;
    app.controls[id]?.set(v);
  }
}

// stati del mixer che non sono manopole (session.js, mix). full = finestra ricaricata: anche TALK OVER, BEAT FX e
// sequencer, che il motore ha ancora accesi; dopo una riapertura no, niente che suoni o cambi il suono da solo
function applyMix(app, mix, full) {
  if (!mix) return;
  const e = app.engine;
  for (const [id, on] of Object.entries(mix.cue || {})) e.channels[id]?.setCue(!!on);
  if (mix.colorType !== undefined) e.setColorFx(mix.colorType);
  e.setCrossfader(e.xfader, mix.xfCurve || 'mix');
  const sel = document.querySelector('.xf-curve');
  if (sel) sel.value = mix.xfCurve || 'mix';
  e.setMasterCue(!!mix.masterCue);
  if (!full) return;
  e.setTalkOver(!!mix.talkOver);
  if (mix.bfx) e.bfx.set({ ...mix.bfx });
  if (mix.seq && app.sequencer && !app.sequencer.playing) { app.sequencer.playing = true; app.sequencer.paint(); }
}

export function startSessionSaver(app) {
  if (saver) return;
  const save = () => { try { window.api.session.save(snapshotOf(app)); } catch { /* il prossimo giro riprova */ } };
  saver = setInterval(save, 1000);
  for (const d of Object.values(app.decks)) d.on('load', () => { if (!d.loading) save(); });
}

// Dawnset chiuso male: brani caricati, tempo e mixer come erano, poi ognuno al suo punto. Niente play.
export async function restoreApp(app, snap) {
  const { decks, library } = app;
  if (snap.deckCount) app.setDeckCount(snap.deckCount);
  const { items, missing } = planRestore(snap, library.tracks);
  const ok = [];
  for (const { id, track, st } of items) {
    try {
      await decks[id].load(track, { keepTrim: true });
      library.setLoaded(id, track);
      decks[id].setPitchRange(st.pitchRange);
      decks[id].setKeylock(st.keylock);
      ok.push({ id, st });
    } catch {
      library.setLoaded(id, null);
      missing.push(st.title || track.title);
    }
  }
  // il fader del tempo rimette il pitch (con la gamma già giusta)
  setControls(app, snap.controls);
  applyMix(app, snap.mix, false);
  for (const { id, st } of ok) decks[id].seek(st.pos);
  return { missing };
}

// Finestra ricaricata mentre il motore suona: tutto mentre i comandi sono trattenuti, così il suono non cambia. Le
// manopole tornano ai valori salvati, che sono quelli che il motore sta già usando. Un brano che non si ritrova si scarica
// dal motore: niente che suoni senza poterlo comandare.
export async function resumeUi(app, snap) {
  const { decks, library, engine } = app;
  const missing = [], gone = [];
  try {
    if (snap.deckCount) app.setDeckCount(snap.deckCount);
    const plan = planRestore(snap, library.tracks);
    missing.push(...plan.missing);
    for (const id of Object.keys(decks)) if (snap.decks && snap.decks[id] && !plan.items.some((x) => x.id === id)) gone.push(id);
    for (const { id, track, st } of plan.items) {
      try {
        await decks[id].adopt(track, st);
        library.setLoaded(id, track);
        (st.stemFxOn || []).forEach((on, i) => { if (on) decks[id].setStemFx(i, { on: true }); });
      } catch {
        missing.push(st.title || track.title);
        gone.push(id);
      }
    }
    setControls(app, snap.controls);
    applyMix(app, snap.mix, true);
    if (snap.syncMaster && decks[snap.syncMaster] && decks[snap.syncMaster].track) { app.sync.masterId = snap.syncMaster; app.sync.emit('change'); }
    if (snap.rec && snap.rec.on) app.recorder.adopt(snap.rec);
  } finally {
    engine.release(snap.params || [...engine.params]);
  }
  for (const id of gone) engine.send(`unload ${id}`);
  return { missing };
}

export async function bootSession(app, boot) {
  try {
    if (boot && boot.mode === 'ui') {
      if (boot.snap) {
        const { missing } = await resumeUi(app, boot.snap);
        if (boot.reason !== 'lang' || missing.length) toast(restoreMessage('ui', missing));   // dopo il cambio di lingua non c'è niente da dire
      }
      else app.engine.release([...app.engine.params]);   // chiusa prima della prima istantanea: si riparte come si può
    } else if (boot && boot.mode === 'app' && boot.snap) {
      const { missing } = await restoreApp(app, boot.snap);
      toast(restoreMessage('app', missing));
    }
  } finally {
    startSessionSaver(app);
  }
}
