'use strict';
// Aggiornamenti dell'app installata (electron-updater). Non scarica mai niente da sola: controlla, avvisa e aspetta.
const { app, ipcMain } = require('electron');

// Le release si leggono da GitHub (build.publish in package.json): finché il repository è privato il controllo non le
// trova e all'avvio resta in silenzio (dalle impostazioni dice «Controllo non riuscito»). false spegne gli aggiornamenti.
const RELEASES_PUBLIC = true;
// prova senza GitHub: una cartella di release servita da questo stesso PC
const UPDATE_ENV = process.env.DAWNSET_UPDATE_URL || process.env.CUELINE_UPDATE_URL || '';
const TEST_URL = /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(UPDATE_ENV) ? UPDATE_ENV : '';
const ENABLED = app.isPackaged && (RELEASES_PUBLIC || !!TEST_URL);

let updater = null, ready = false;
function getUpdater() {
  if (updater) return updater;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = false;
  if (TEST_URL) updater.setFeedURL({ provider: 'generic', url: TEST_URL });
  updater.on('error', (e) => console.warn('[aggiornamenti]', e.message));
  return updater;
}

ipcMain.handle('update:state', () => ({ version: app.getVersion(), enabled: ENABLED }));

ipcMain.handle('update:check', async () => {
  if (!ENABLED) return null;
  const r = await getUpdater().checkForUpdates();
  if (!r || !r.isUpdateAvailable) return null;
  return { version: r.updateInfo.version, notes: typeof r.updateInfo.releaseNotes === 'string' ? r.updateInfo.releaseNotes : '' };
});

ipcMain.handle('update:download', async (event) => {
  if (!ENABLED) throw new Error('aggiornamenti spenti');
  const u = getUpdater();
  const onProgress = (p) => { if (!event.sender.isDestroyed()) event.sender.send('update:progress', p.percent); };
  u.on('download-progress', onProgress);
  try { await u.downloadUpdate(); ready = true; } finally { u.removeListener('download-progress', onProgress); }
});

// installa senza altre domande e riapre l'app; se l'utente non riavvia, l'installazione parte alla chiusura
ipcMain.handle('update:install', () => { if (ready) getUpdater().quitAndInstall(true, true); });
