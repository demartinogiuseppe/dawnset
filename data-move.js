// Dati del nome vecchio: quando l'app si chiamava Cueline i dati stavano in %APPDATA%\Cueline. Al primo avvio di Dawnset
// (finché Dawnset non ha una sua libreria) le voci si spostano nella cartella nuova, sullo stesso disco quindi subito, e nei
// JSON della libreria i percorsi dei brani salvati nella cartella vecchia puntano a quella nuova. Electron crea la cache
// prima che giri questo codice, e un primo avvio senza spostamento lascia sessione e impostazioni nuove: quello che c'è già
// lascia il posto ai dati di Cueline. Con Cueline aperta non si tocca niente. Gira prima di ogni altra cosa: tutto sincrono.
const fs = require('fs');
const path = require('path');

const list = (dir) => { try { return fs.readdirSync(dir); } catch { return null; } };

// percorso vecchio → nuovo dentro un file JSON (i percorsi sono scritti con le barre raddoppiate)
function fixPaths(file, from, to) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const a = JSON.stringify(from + path.sep).slice(1, -1), b = JSON.stringify(to + path.sep).slice(1, -1);
  if (!text.includes(a)) return false;
  fs.writeFileSync(file, text.split(a).join(b));
  return true;
}

// sposta una voce; se nella cartella nuova c'è già, quella nuova va da parte e poi si cancella. Una voce nuova che non si
// può spostare (cache aperta da Electron) resta, e resta anche la vecchia nella cartella vecchia
function moveItem(from, to) {
  if (!fs.existsSync(to)) { fs.renameSync(from, to); return true; }
  const aside = path.join(path.dirname(to), `.da-cancellare-${path.basename(to)}`);
  try { fs.renameSync(to, aside); } catch { return false; }
  fs.renameSync(from, to);
  try { fs.rmSync(aside, { recursive: true, force: true }); } catch { /* resta una copia da cancellare */ }
  return true;
}

// { moved, reason: 'spostati' | 'niente' (nessun dato vecchio) | 'pieno' (Dawnset ha già la sua libreria) | 'aperta' (Cueline aperta) }
function moveOldData({ appData, from = 'Cueline', to = 'Dawnset', isRunning }) {
  const old = path.join(appData, from), now = path.join(appData, to);
  const oldItems = list(old);
  if (!oldItems || !oldItems.length) return { moved: false, reason: 'niente' };
  if (fs.existsSync(path.join(now, 'library.json'))) return { moved: false, reason: 'pieno' };
  if (isRunning()) return { moved: false, reason: 'aperta' };
  fs.mkdirSync(now, { recursive: true });
  const kept = oldItems.filter((item) => !moveItem(path.join(old, item), path.join(now, item)));
  let fixed = 0;
  const jsons = ['library.json', 'sessione.json'].map((f) => path.join(now, f))
    .concat((list(path.join(now, 'backup')) || []).filter((f) => f.endsWith('.json')).map((f) => path.join(now, 'backup', f)));
  for (const f of jsons) if (fixPaths(f, old, now)) fixed++;
  try { fs.rmdirSync(old); } catch { /* resta la cartella vuota */ }
  return { moved: true, reason: 'spostati', items: oldItems.length - kept.length, fixed, kept };
}

module.exports = { moveOldData };
