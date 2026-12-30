// Nome e colore degli hot cue. Nel brano: hotcueTags[i] = { name?, color? } (color = indice in HOTCUE_COLORS) o null,
// accanto a hotcues[i] che è la posizione. Senza colore vale quello del pad.
import * as i18n from './i18n.js';
export const HOTCUE_COLORS = ['#ff3d6e', '#36e07a', '#3db5ff', '#ffd23d', '#c084fc', '#ff8a3d', '#2ee6d6', '#f472b6'];
export const HOTCUE_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export const cueColor = (tag, i) => tag?.color ?? i;
// nomi dei cue automatici come si vedono: nel brano restano in italiano, perché servono a riconoscerli (isAutoCue)
const AUTO_SHOWN = { 'Inizio': i18n.t('Inizio'), 'Fine intro': i18n.t('Fine intro'), 'Break': i18n.t('Break'), 'Ritornello': i18n.t('Ritornello'), 'Outro': i18n.t('Outro') };
export const shownName = (name) => (Object.hasOwn(AUTO_SHOWN, name) ? AUTO_SHOWN[name] : name);
export const cueLabel = (tag, i) => (tag?.name ? `${HOTCUE_NAMES[i]} ${shownName(tag.name)}` : HOTCUE_NAMES[i]);

// copia con sempre 8 posti e solo valori validi
export function cleanTags(tags) {
  return HOTCUE_NAMES.map((_, i) => {
    const t = Array.isArray(tags) ? tags[i] : null, r = {};
    const name = typeof t?.name === 'string' ? t.name.trim() : '';
    if (name) r.name = name;
    if (Number.isInteger(t?.color) && HOTCUE_COLORS[t.color]) r.color = t.color;
    return name || r.color != null ? r : null;
  });
}

export function nearestColor(r, g, b) {
  const dist = HOTCUE_COLORS.map((c) => { const n = parseInt(c.slice(1), 16); return (r - (n >> 16)) ** 2 + (g - ((n >> 8) & 255)) ** 2 + (b - (n & 255)) ** 2; });
  return dist.indexOf(Math.min(...dist));
}

// ---- cue automatici: dalle parti del brano (sections.js), un posto fisso per significato, così la mano impara dove stanno
const AUTO = [
  { name: 'Inizio', color: 1, pick: (s) => s[0].start },
  { name: 'Fine intro', color: 2, pick: (s) => (s[0].label === 'intro' ? s[0].end : null) },
  { name: 'Break', color: 3, pick: (s) => s.find((x) => x.label === 'break')?.start ?? null },
  { name: 'Ritornello', color: 0, pick: (s) => s.find((x) => x.label === 'chorus')?.start ?? null },
  { name: 'Outro', color: 4, pick: (s) => (s.length > 1 && s[s.length - 1].label === 'outro' ? s[s.length - 1].start : null) },
];

// sections = { sections: [{ start, end, label }] } | null → 8 posti { t, name, color } | null; a meno di mezzo secondo
// da un cue già messo resta il primo
export function autoCues(sections) {
  const out = new Array(HOTCUE_NAMES.length).fill(null);
  const s = sections && sections.sections;
  if (!s || !s.length) return out;
  AUTO.forEach((a, i) => {
    const t = a.pick(s);
    if (t == null || !Number.isFinite(t) || out.some((c) => c && Math.abs(c.t - t) < 0.5)) return;
    out[i] = { t, name: a.name, color: a.color };
  });
  return out;
}

// sul brano senza nessun hot cue e mai avuti i cue automatici: li mette e segna i posti in track.autoCues (anche
// vuoto), così tolti non tornano. Spento o senza le parti del brano non tocca nulla. Ritorna i posti messi.
export function applyAutoCues(track, sections, enabled) {
  if (!enabled || !track || track.autoCues || !sections || (track.hotcues || []).some((x) => x != null)) return [];
  const cues = autoCues(sections), slots = [];
  const hc = HOTCUE_NAMES.map((_, i) => (track.hotcues || [])[i] ?? null), tags = cleanTags(track.hotcueTags);
  cues.forEach((c, i) => { if (c) { hc[i] = c.t; tags[i] = { name: c.name, color: c.color }; slots.push(i); } });
  track.autoCues = slots;
  if (slots.length) { track.hotcues = hc; track.hotcueTags = tags; }
  return slots;
}

// il posto i ha ancora il cue automatico messo da Dawnset (non spostato né rinominato dall'utente)
export const isAutoCue = (track, i) => !!track.autoCues?.includes(i) && track.hotcues?.[i] != null && track.hotcueTags?.[i]?.name === AUTO[i]?.name;

// "Togli i cue automatici": svuota i posti messi da Dawnset che hanno ancora il loro nome (uno rinominato dall'utente
// è suo); track.autoCues resta. Ritorna i posti svuotati.
export function removeAutoCues(track) {
  const names = AUTO.map((a) => a.name), out = [];
  for (const i of track.autoCues || []) {
    if (track.hotcues?.[i] == null || track.hotcueTags?.[i]?.name !== names[i]) continue;
    track.hotcues[i] = null; track.hotcueTags[i] = null; out.push(i);
  }
  return out;
}
