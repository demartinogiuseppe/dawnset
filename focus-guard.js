// Primo piano (Impostazioni → «Non lasciare il primo piano agli altri programmi»): chi l'ha tolto a Dawnset?
// Windows non lo dice. È stato l'utente se teneva Alt (Alt+Tab) o il tasto Windows, se è aperta una finestra di
// dialogo di Dawnset, se Dawnset ha appena aperto un sito o una cartella, o se il mouse si è appena spostato fuori
// da Dawnset (clic su un'altra finestra o sulla barra delle applicazioni). Altrimenti è stato un altro programma.
const MOUSE_MS = 2000;   // quanto è «appena» per lo spostamento del mouse

// why: { alt, meta, inside } dalla pagina; s: { now, externalUntil, nativeBusy, cursorMoved } da main.js.
// Restituisce il motivo per lasciar stare ('' = un altro programma: Dawnset si riprende il primo piano).
function whoMovedAway(why, s) {
  if (why.alt) return 'Alt';
  if (why.meta) return 'tasto Windows';
  if (s.nativeBusy) return 'finestra di dialogo';
  if (s.now < s.externalUntil) return 'aperto da Dawnset';
  if (!why.inside && s.now - s.cursorMoved < MOUSE_MS) return 'mouse';
  return '';
}

// Subito prima di riprendersi il primo piano (50 ms dopo) si ricontrolla: s = { minimized, visible, otherDawnset,
// nativeBusy } da main.js. Restituisce il motivo per lasciar stare ('' = si riprende), da scrivere nel registro
function whyLeaveNow(s) {
  if (s.minimized) return 'Dawnset ridotto a icona';
  if (!s.visible) return 'Dawnset nascosto';
  if (s.otherDawnset) return 'un\'altra finestra di Dawnset';
  if (s.nativeBusy) return 'finestra di dialogo';
  return '';
}

// Riprendersi il primo piano lo fa il motore (comando front in native/engine/engine.cpp: si aggancia all'input della
// finestra che ce l'ha e porta davanti Dawnset); win.focus() da solo non basta, Windows non lo dà. Qui solo il limite
// contro il ping-pong con un altro programma che vuole a sua volta stare davanti: dopo PING_MAX riprese in PING_MS si
// lascia perdere per PAUSE_MS. Niente blocco dopo una singola ripresa: un programma che si riprende il primo piano
// subito dopo (provato con una finestra ladra, 250 ms) va battuto di nuovo
const PING_MAX = 5, PING_MS = 2000, PAUSE_MS = 10000;
function createPingPongGuard(clock = Date.now) {
  let times = [], pausedUntil = 0;
  return {
    startedPause: false,   // vero solo se l'ultima allow() ha fatto cominciare la pausa: si scrive una volta nel registro
    allow() {
      const now = clock();
      this.startedPause = false;
      if (now < pausedUntil) return false;
      times = times.filter((t) => now - t < PING_MS);
      if (times.length >= PING_MAX) { pausedUntil = now + PAUSE_MS; times = []; this.startedPause = true; return false; }
      times.push(now);
      return true;
    },
  };
}

module.exports = { whoMovedAway, whyLeaveNow, createPingPongGuard };
