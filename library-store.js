'use strict';
// Libreria su disco (library.json) con copie di sicurezza nella cartella backup. Una copia al giorno, all'avvio, e una in
// più prima di un salvataggio che toglie di colpo metà dei brani. Se il file non si legge, si mette da parte e si riparte
// dalla copia più recente che si legge: una libreria rovinata non diventa mai una libreria vuota senza dirlo.
const fsp = require('fs').promises;
const path = require('path');

const KEEP = 15;
const NAME = /^library-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})\d{2}\.json$/;

function libraryStore(dir) {
  const file = path.join(dir, 'library.json'), folder = path.join(dir, 'backup');
  let count = 0;                       // brani nel file su disco
  let queue = Promise.resolve();       // un salvataggio alla volta

  const stamp = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };
  const parse = async (f) => {
    const d = JSON.parse(await fsp.readFile(f, 'utf8'));
    if (!d || !Array.isArray(d.tracks)) throw new Error('non è una libreria');
    return d;
  };
  // un antivirus o un backup possono tenere occupato il file per un momento: non vuol dire che sia rovinato
  const patient = async (fn) => {
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (i >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  };
  const write = async (data) => {
    const tmp = file + '.tmp';
    const h = await fsp.open(tmp, 'w');
    try { await h.writeFile(JSON.stringify(data)); await h.sync(); } finally { await h.close(); }   // sul disco davvero, prima di prendere il posto del vecchio
    await patient(() => fsp.rename(tmp, file));
    count = data.tracks.length;
  };
  const names = async () => (await fsp.readdir(folder).catch(() => [])).filter((f) => NAME.test(f)).sort().reverse();
  const backup = async () => {
    await fsp.mkdir(folder, { recursive: true });
    await fsp.copyFile(file, path.join(folder, `library-${stamp()}.json`));
    for (const f of (await names()).slice(KEEP)) await fsp.unlink(path.join(folder, f)).catch(() => {});
  };

  return {
    async load() {
      try {
        const d = await patient(() => parse(file));
        count = d.tracks.length;
        const [last] = await names();
        if (count && !(last && last.startsWith(`library-${stamp().slice(0, 10)}`))) await backup().catch(() => {});
        return d;
      } catch (e) {
        const list = await names();
        if (e.code === 'ENOENT' && !list.length) return { tracks: [] };   // prima volta
        if (e.code !== 'ENOENT') await fsp.copyFile(file, path.join(dir, `library-illeggibile-${stamp()}.json`)).catch(() => {});
        for (const f of list) {
          const d = await parse(path.join(folder, f)).catch(() => null);
          if (!d) continue;
          await write(d);
          return { ...d, recovered: f };
        }
        return { tracks: [], unreadable: true };
      }
    },
    save(data) {
      const job = queue.then(async () => {
        if (count >= 10 && data.tracks.length < count / 2) await backup().catch(() => {});
        await write(data);
      });
      queue = job.catch(() => {});
      return job;
    },
    // copie disponibili, dalla più recente: { name, at: 'aaaa-mm-gg hh:mm', tracks }
    async list() {
      const out = [];
      for (const f of await names()) {
        const d = await parse(path.join(folder, f)).catch(() => null), [, day, h, m] = NAME.exec(f);
        if (d) out.push({ name: f, at: `${day} ${h}:${m}`, tracks: d.tracks.length });
      }
      return out;
    },
    // torna a una copia; quella di adesso finisce anche lei fra le copie
    async restore(name) {
      if (!NAME.test(name)) throw new Error('copia sconosciuta');
      const d = await parse(path.join(folder, name));
      const job = queue.then(async () => { await backup().catch(() => {}); await write(d); });
      queue = job.catch(() => {});
      await job;
      return true;
    },
  };
}

module.exports = { libraryStore, KEEP };
