// Registrazione del mix (uscita master dopo il limiter), scritta dal motore nativo in WAV senza perdite.
// Al termine si sceglie dove salvare: MP3 (320 kbit/s) o WAV. Se il motore si chiude e riparte, la registrazione
// continua in un secondo file: al salvataggio i pezzi diventano uno solo.
import { errMsg, setText, toast } from './util.js';
import { t } from './i18n.js';

export class Recorder {
  constructor(btn, timeEl, engine) {
    this.btn = btn;
    this.timeEl = timeEl;
    this.engine = engine;
    this.on = false;
    this.busy = false;
    this.paths = [];
    this.onChange = () => {};
    btn.addEventListener('click', () => (this.on ? this.stop() : this.start()));
  }

  async open() {
    const path = await window.api.recTempPath();
    await this.engine.startRec(path);
    this.paths.push(path);
  }

  async start() {
    if (this.busy) return;
    this.busy = true;
    this.paths = [];
    try {
      await this.open();
    } catch (e) {
      toast(t('Registrazione non avviata: {err}', { err: errMsg(e) }), 'error');
      return;
    } finally {
      this.busy = false;
    }
    this.on = true;
    this.onChange();
    this.t0 = Date.now();   // anche nell'istantanea della serata: la finestra ricaricata riprende il contatore
    this.clock();
  }

  clock() {
    this.btn.classList.add('on');
    clearInterval(this.timer);
    const tick = () => {
      const s = Math.floor((Date.now() - this.t0) / 1000);
      setText(this.timeEl, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    };
    tick();
    this.timer = setInterval(tick, 500);
  }

  // finestra ricaricata mentre si registrava: il motore sta ancora scrivendo, si riprende da dove era
  adopt({ paths, t0 }) {
    this.on = true;
    this.paths = [...paths];
    this.t0 = t0 || Date.now();
    this.clock();
    this.onChange();
  }

  // motore ripartito mentre si registrava: si continua in un altro file
  async restart() {
    if (!this.on) return;
    await this.open().catch(() => toast(t('La registrazione si è interrotta: premi REC per salvare quello che c\'è'), 'error'));
  }

  async stop() {
    if (this.busy) return;
    this.busy = true;
    this.on = false;
    clearInterval(this.timer);
    this.btn.classList.remove('on');
    setText(this.timeEl, '');
    try {
      // se il motore non risponde il file c'è lo stesso, valido fino agli ultimi secondi
      if (!this.engine.dead) await this.engine.stopRec().catch(() => {});
      this.report(await window.api.saveRecording(this.paths));
    } catch (e) {
      toast(t('Registrazione non salvata: {err}', { err: errMsg(e) }), 'error');
    } finally {
      this.busy = false;
      this.onChange();
    }
  }

  report(r) {
    if (r.warning) toast(r.warning, 'error');
    else if (r.path) toast(t('Mix salvato in {path}', { path: r.path }));
    else toast(r.deleted ? t('Registrazione eliminata') : t('Registrazione tenuta da parte: la ritrovi alla prossima apertura'));
  }

  // registrazioni rimaste da una sessione chiusa male o rimandate
  async recover() {
    this.engine.send('rec_stop');   // se si è ricaricata solo l'interfaccia, il motore sta ancora registrando
    await new Promise((r) => setTimeout(r, 300));
    for (const r of await window.api.recoverRecordings().catch(() => [])) this.report(r);
  }
}
