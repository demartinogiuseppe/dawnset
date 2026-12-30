// Istantanea della serata (ripartenza dopo un blocco): cosa c'è su ogni deck, manopole e fader, parametri del motore,
// registrazione. La si manda al processo principale ogni secondo (session-ui.js); se si chiude la finestra o tutta
// Dawnset, da qui si rimettono le cose com'erano. Niente DOM: si prova anche in node (test/session.test.js).
import * as i18n from './i18n.js';

const DECKS = ['A', 'B', 'C', 'D'];

function deckSnap(d, e) {
  if (!d || !d.track || d.loading) return null;   // un brano che si stava caricando non si riprende
  const l = d.loop || {};
  const st = d.stems || {};
  return {
    trackId: d.track.id, path: d.track.path, title: d.track.title,
    pos: e.pos, playing: e.playing === 1,
    pitch: d.pitch, pitchRange: d.pitchRange, keylock: !!d.keylock,
    loop: { on: !!l.on, in: l.in ?? null, out: l.out ?? null, beats: l.beats ?? 4 },
    stems: { ready: st.state === 'ready', file: st.state === 'ready' ? st.file ?? null : null, on: Array.isArray(st.on) ? [...st.on] : [true, true, true, true] },
    sync: !!d.sync, syncCorr: d.syncCorr || 0,
    stemFxOn: Array.isArray(d.stemFx) ? d.stemFx.map((f) => !!(f && f.on)) : [false, false, false, false],
  };
}

// stati del mixer che non sono manopole: il motore li ha, lo schermo li deve riprendere
function mixSnap(app) {
  const e = app.engine, b = e.bfx || {};
  const cue = {};
  for (const id of DECKS) cue[id] = !!(e.channels && e.channels[id] && e.channels[id].cueOn);
  return {
    cue, colorType: e.colorType ?? null, xfCurve: e.xfCurve || 'mix', masterCue: !!e.masterCue, talkOver: !!e.talkOver,
    bfx: { type: b.type, ch: b.ch, on: !!b.on, depth: b.depth, beatIdx: b.beatIdx, manualMs: b.manualMs ?? null, tapBpm: b.tapBpm ?? null },
    seq: !!(app.sequencer && app.sequencer.playing),
  };
}

export function snapshotOf(app) {
  const decks = {};
  for (const id of DECKS) decks[id] = deckSnap(app.decks[id], app.engine.deck[id]);
  const controls = {};
  for (const [id, c] of Object.entries(app.controls || {})) if (c && Number.isFinite(c.value)) controls[id] = c.value;
  const r = app.recorder || {};
  return {
    v: 1, at: Date.now(), deckCount: app.deckCount, decks, controls,
    syncMaster: (app.sync && app.sync.masterId) || null, mix: mixSnap(app),
    params: [...app.engine.params],
    rec: { on: !!r.on, paths: [...(r.paths || [])], t0: r.t0 || 0 },
  };
}

// i brani dell'istantanea nella libreria di oggi: per id, poi per percorso (un brano reimportato cambia id)
export function planRestore(snap, tracks) {
  const items = [], missing = [];
  for (const id of DECKS) {
    const st = snap && snap.decks && snap.decks[id];
    if (!st) continue;
    const track = tracks.find((t) => t.id === st.trackId) || tracks.find((t) => st.path && t.path === st.path);
    if (track) items.push({ id, track, st });
    else missing.push(st.title || String(st.path || '').split(/[\\/]/).pop());
  }
  return { items, missing };
}

// avvio: si aspetta che finiscano tutti (la libreria serve alla ripresa) anche se uno sbaglia subito; il primo errore
export async function settleAll(list) {
  const r = await Promise.allSettled(list);
  const bad = r.find((x) => x.status === 'rejected');
  return bad ? bad.reason : null;
}

export function restoreMessage(mode, missing = []) {
  const base = mode === 'ui' ? i18n.t('La finestra si era chiusa: la musica non si è fermata') : i18n.t("Dawnset si era chiuso male: ho rimesso i brani dov'erano. Premi PLAY per ripartire");
  return missing.length ? i18n.t('{base} (non trovati: {list})', { base, list: missing.join(', ') }) : base;
}
