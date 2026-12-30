// Impostazioni: uscita master e cuffia (schede audio), modalità split, quantize, range pitch, scorciatoie.
import { $, errMsg, escapeHtml, toast } from './util.js';
import { PITCH_RANGES, fmtRange } from './deck.js';
import { ACTIONS, keyLabel, keyCombo } from './keyboard.js';
import { MIDI_CONTROLS, midiLabel } from './midi.js';
import { platterCfg } from './platter.js';
import { openOnboarding } from './onboarding.js';
import { GIG_NOTICE } from './streaming.js';
import { mdToHtml, withoutTitle } from './md-text.js';
import { t, LANGS, currentLang } from './i18n.js';

// testo di un file dell'app (licenza, componenti di terze parti, privacy) in una finestra sopra le impostazioni;
// i file .md si leggono senza i segni del Markdown, la licenza resta testo semplice
async function showText(title, name) {
  let text;
  try { text = await window.api.aboutRead(name); } catch (e) { toast(t('Non riesco a leggere {file}: {err}', { file: name, err: errMsg(e) }), 'error'); return; }
  const box = document.createElement('dialog');
  box.className = 'setlist about-text';
  box.innerHTML = `<h2>${escapeHtml(title)}</h2>${name.endsWith('.md') ? `<div class="about-body about-md">${mdToHtml(withoutTitle(text, title))}</div>` : `<pre class="about-body">${escapeHtml(text)}</pre>`}
    <div class="up-actions"><button type="button" class="tbtn primary">${t('Chiudi')}</button></div>`;
  document.body.append(box);
  box.querySelector('button').addEventListener('click', () => box.close());
  box.addEventListener('close', () => box.remove());
  box.showModal();
}

const KEY = 'ds.settings';
// avviso da accettare per accendere YouTube (yt-dlp è dell'utente, non di Dawnset)
export const YT_NOTICE = t('YouTube non permette di scaricare i suoi contenuti fuori dal suo lettore. yt-dlp è un programma tuo, non di Dawnset: lo usi sotto la tua responsabilità. Scarica solo contenuti tuoi, liberi o per cui hai il permesso.');
const MODIFIERS = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

export class Settings {
  constructor(dialog, app) {
    this.dialog = dialog;
    this.app = app;
    this.s = { masterDevice: '', cueDevice: '', boothDevice: '', micDevice: '', auxDevice: '', exclusive: true, split: false, quantize: true, pitchRange: 10, wheelScratch: 0.002, updateCheck: true, deckCount: 4, keys: {}, autoCues: true, releaseOnBlur: true, holdFocus: false };
    dialog.innerHTML = `
      <form method="dialog" class="settings-form">
        <h2>${t('Audio e impostazioni')}</h2>
        <section>
          <h3>${t('Lingua')}</h3>
          <div class="row"><label for="set-lang">${t('Lingua dell\'interfaccia')}</label><select id="set-lang">${LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('')}</select><span></span></div>
          <p class="hint">${t('Cambiando lingua la finestra si ricarica: la musica non si ferma.')}</p>
        </section>
        <section>
          <h3>${t('Uscite audio')}</h3>
          <div class="row"><label for="set-master">${t('Master (casse)')}</label><select id="set-master"></select><button type="button" class="tbtn" data-test="master">${t('Prova')}</button></div>
          <div class="row"><label for="set-cue">${t('Preascolto (cuffie)')}</label><select id="set-cue"></select><button type="button" class="tbtn" data-test="cue">${t('Prova')}</button></div>
          <p class="hint warn" id="set-cue-hint"></p>
          <div class="row"><label for="set-booth">${t('Booth (monitor in consolle)')}</label><select id="set-booth"></select><span></span></div>
          <div class="row"><label for="set-mic">${t('Microfono (ingresso)')}</label><select id="set-mic"></select><span></span></div>
          <div class="row"><label for="set-aux">${t('AUX (ingresso di linea)')}</label><select id="set-aux"></select><span></span></div>
          <label class="chk"><input type="checkbox" id="set-excl"> ${t('Bassa latenza (WASAPI esclusivo): Dawnset usa da solo la scheda del master, gli altri programmi restano muti finché è aperto')}</label>
          <label class="chk"><input type="checkbox" id="set-split"> ${t('Modalità split: master a sinistra e cuffia a destra sulla stessa uscita (cavo splitter, una sola scheda audio)')}</label>
          <p class="hint" id="set-latency"></p>
        </section>
        <section>
          <h3>${t('Mixaggio')}</h3>
          <label class="chk"><input type="checkbox" id="set-quantize"> ${t('Quantize: cue, loop e hot cue si agganciano alla griglia dei beat')}</label>
          <label class="chk"><input type="checkbox" id="set-autocues"> ${t('Cue automatici sui brani senza hot cue: dopo l\'analisi Dawnset mette Inizio, Fine intro, Break, Ritornello e Outro. Non tocca mai i cue che hai messo tu o importato; se li togli (scheda del brano) non tornano')}</label>
          <label class="chk"><input type="checkbox" id="set-flexauto"> ${t('Analisi dinamica del tempo: se il tempo del brano cambia (registrazioni dal vivo, brani vecchi) usa da sola la griglia flessibile. Spenta: il pulsante FLEX diventa giallo quando c\'è e la attivi tu')}</label>
          <div class="row"><label for="set-range">${t('Range pitch iniziale')}</label><select id="set-range">${PITCH_RANGES.map((r) => `<option value="${r}">${fmtRange(r)}</option>`).join('')}</select><span></span></div>
          <div class="row"><label for="set-wheel">${t('Rotella sul disco: velocità dello scratch')}</label><input type="range" id="set-wheel" min="0.0005" max="0.008" step="0.0001" value="0.002"><span id="set-wheel-v">100%</span></div>
        </section>
        <section>
          <h3>${t('YouTube')}</h3>
          <label class="chk"><input type="checkbox" id="set-yt-on"> ${t('Usa YouTube con il tuo yt-dlp')}</label>
          <p class="hint" id="set-yt">${t('Verifica di yt-dlp…')}</p>
          <div class="row"><button type="button" class="tbtn" id="set-yt-pick">${t('Scegli…')}</button><button type="button" class="tbtn" id="set-yt-update" hidden>${t('Aggiorna yt-dlp')}</button></div>
          <div id="set-yt-ask" hidden>
            <p class="hint">${YT_NOTICE}</p>
            <p class="hint" id="set-yt-file"></p>
            <div class="row"><button type="button" class="tbtn" id="set-yt-no">${t('Annulla')}</button><button type="button" class="tbtn primary" id="set-yt-yes">${t('Ho capito, attiva')}</button></div>
          </div>
          <button type="button" class="tbtn" id="set-tools-get" hidden></button>
        </section>
        <section>
          <h3>${t('Servizi online')}</h3>
          <p class="hint">${t('Audius non chiede chiavi e YouTube usa il tuo yt-dlp. Jamendo sì: ognuno usa la sua, gratuita, per uso non commerciale. La chiave resta su questo PC e va solo a Jamendo.')}</p>
          <p class="hint">${GIG_NOTICE}</p>
          <div class="row"><label for="set-jamendo">${t('Jamendo: Client ID')}</label><input type="text" id="set-jamendo" spellcheck="false" autocomplete="off" placeholder="${t('Incolla qui il Client ID')}"><button type="button" class="tbtn" data-a="jamendo-help" title="${t('Apre devportal.jamendo.com: crei un account, poi un\'applicazione, e copi il suo Client ID')}">${t('Come averla…')}</button></div>
        </section>
        <section>
          <h3>${t('STEMS (voce, strumenti, basso, batteria)')}</h3>
          <p class="hint" id="set-stems">${t('Verifica del motore STEMS…')}</p>
          <button type="button" class="tbtn" id="set-stems-get" hidden>${t('Installa gli STEMS…')}</button>
          <label class="chk"><input type="checkbox" id="set-stems-auto"> ${t('Separa le parti appena un brano viene caricato (con la scheda video NVIDIA ~10–30 s a brano, poi restano in cache)')}</label>
        </section>
        <section>
          <h3>${t('Controller MIDI')}</h3>
          <p class="hint" id="set-midi-devs"></p>
          <div class="row"><label for="set-hid-scratch">${t('Scratch con la Mk1: rapporto della rotella')}</label><input type="range" id="set-hid-scratch" min="0.25" max="8" step="0.05" value="4"><span id="set-hid-scratch-v">400%</span></div>
          <div class="row"><label for="set-midi-preset">${t('Mappa in uso')}</label><select id="set-midi-preset"></select><button type="button" class="tbtn" data-a="midi-del" title="${t('Elimina questa mappa importata')}">${t('Elimina')}</button></div>
          <p class="hint" id="set-midi-info"></p>
          <div class="keys-actions">
            <button type="button" class="tbtn" data-a="midi-mixxx" title="${t('Le mappe dei controller di Mixxx installato su questo PC')}">${t('Mappe di Mixxx…')}</button>
            <button type="button" class="tbtn" data-a="midi-import" title="${t('Una mappa di Mixxx (.midi.xml) o una mappa Dawnset condivisa da un altro utente (.json)')}">${t('Importa file…')}</button>
            <button type="button" class="tbtn" data-a="midi-export" title="${t('Salva la mappa in uso in un file da dare ad altri utenti Dawnset')}">${t('Esporta / condividi…')}</button>
          </div>
          <div class="mixxx-pick hidden" id="set-mixxx">
            <input type="search" id="set-mixxx-q" placeholder="${t('Cerca il tuo controller (es. Inpulse, DDJ-400, Mixtrack)')}">
            <div class="mixxx-list" id="set-mixxx-list"></div>
          </div>
        </section>
        <section>
          <h3>${t('Scorciatoie da tastiera')}</h3>
          <p class="hint">${t('Clicca su un tasto e premi quello nuovo · Esc annulla · Canc o ⌫ lo toglie. Se il tasto era già usato, viene spostato qui.')}</p>
          <label class="chk"><input type="checkbox" id="set-release-blur"> ${t('Se Dawnset perde il primo piano, rilascia i comandi tenuti premuti (pad, scratch, CUE, pitch bend, LOOP IN): il rilascio del tasto andrebbe all\'altra finestra e il comando resterebbe acceso')}</label>
          <label class="chk"><input type="checkbox" id="set-hold-focus"> ${t('Non lasciare il primo piano agli altri programmi: se un\'altra finestra si mette davanti mentre suoni, Dawnset se lo riprende subito. Clic su un\'altra finestra, Alt+Tab, il tasto Windows e la barra delle applicazioni funzionano come sempre')}</label>
          <div class="keys" id="set-keys"></div>
          <p class="hint" id="set-midi-status"></p>
          <div class="keys-actions"><button type="button" class="tbtn" data-a="keys-reset">${t('Ripristina tasti predefiniti')}</button><button type="button" class="tbtn" data-a="midi-rx3">${t('Mappa XDJ-RX3 (integrata)')}</button><button type="button" class="tbtn" data-a="midi-reset">${t('Cancella collegamenti MIDI')}</button></div>
        </section>
        <section>
          <h3>${t('Aggiornamenti')}</h3>
          <p class="hint" id="set-update"></p>
          <label class="chk"><input type="checkbox" id="set-update-auto"> ${t('Controlla gli aggiornamenti all\'avvio (nessuno scaricamento senza la tua conferma)')}</label>
          <div class="keys-actions"><button type="button" class="tbtn" id="set-update-now">${t('Controlla ora')}</button></div>
        </section>
        <section>
          <h3>${t('Accoglienza')}</h3>
          <p class="hint">${t('La guida del primo avvio: i passi per chi è già DJ o il tour per chi è alle prime armi.')}</p>
          <div class="keys-actions"><button type="button" class="tbtn" id="set-onboard">${t('Rifai l\'accoglienza')}</button></div>
        </section>
        <section>
          <h3>${t('Libreria e registro')}</h3>
          <p class="hint">${t('Dawnset tiene da solo una copia della libreria per ogni giorno di uso.')}</p>
          <div class="keys-actions"><select id="set-backup"></select><button type="button" class="tbtn" id="set-backup-go">${t('Torna a questa copia')}</button>
            <button type="button" class="tbtn" id="set-log">${t('Apri il registro errori')}</button></div>
        </section>
        <section>
          <h3>${t('Informazioni e licenze')}</h3>
          <p class="hint">${t('Dawnset è software libero con licenza GNU GPL versione 2 o successiva: puoi usarlo, studiarlo, ridistribuirlo e modificarlo alle condizioni della licenza. È distribuito SENZA ALCUNA GARANZIA. Il sorgente completo di questa versione accompagna l\'installer (il file che finisce con «-sorgente.zip»): se hai ricevuto Dawnset senza, chiedilo a chi te l\'ha data. Contiene componenti di altri autori, ognuno con la sua licenza.')}</p>
          <p class="hint">${t('Pioneer DJ, AlphaTheta, rekordbox, XDJ-RX3, Hercules, Traktor, Serato, Mixxx, YouTube, Audius, Jamendo, Spotify, Apple Music, TIDAL, Deezer, SoundCloud e gli altri nomi citati sono marchi dei rispettivi proprietari. Sono nominati solo per descrivere compatibilità e funzioni: Dawnset non è affiliato a loro né approvato da loro.')}</p>
          <div class="keys-actions"><button type="button" class="tbtn" id="set-license">${t('Licenza (GPL)')}</button><button type="button" class="tbtn" id="set-notices">${t('Componenti di terze parti')}</button><button type="button" class="tbtn" id="set-privacy">${t('Privacy')}</button></div>
        </section>
        <div class="settings-actions"><button class="tbtn primary" value="close">${t('Chiudi')}</button></div>
      </form>`;
    this.master = $('#set-master', dialog);
    this.cue = $('#set-cue', dialog);
    this.master.addEventListener('change', () => this.setDevice('master', this.master.value));
    this.cue.addEventListener('change', () => this.setDevice('cue', this.cue.value));
    this.booth = $('#set-booth', dialog);
    this.mic = $('#set-mic', dialog);
    this.aux = $('#set-aux', dialog);
    this.booth.addEventListener('change', () => this.setSideDevice('boothDevice', this.booth.value));
    this.mic.addEventListener('change', () => this.setSideDevice('micDevice', this.mic.value));
    this.aux.addEventListener('change', () => this.setSideDevice('auxDevice', this.aux.value));
    $('#set-excl', dialog).addEventListener('change', async (e) => {
      this.s.exclusive = e.target.checked;
      this.save();
      try { await app.engine.setExclusive(this.s.exclusive); } catch (err) { toast(t('Uscita audio: {err}', { err: errMsg(err) }), 'error'); }
      this.showLatency();
    });
    $('#set-split', dialog).addEventListener('change', (e) => { this.s.split = e.target.checked; this.apply(); this.save(); });
    $('#set-quantize', dialog).addEventListener('change', (e) => { this.s.quantize = e.target.checked; this.apply(); this.save(); });
    $('#set-backup-go', dialog).addEventListener('click', () => this.restoreLibrary($('#set-backup', dialog).value));
    $('#set-log', dialog).addEventListener('click', () => window.api.openLog());
    $('#set-license', dialog).addEventListener('click', () => showText(t('Licenza: GNU GPL versione 2'), 'LICENSE'));
    $('#set-notices', dialog).addEventListener('click', () => showText(t('Componenti di terze parti'), 'THIRD_PARTY_NOTICES.md'));
    $('#set-privacy', dialog).addEventListener('click', () => showText(t('Informativa sulla privacy'), currentLang() === 'it' ? 'PRIVACY.md' : 'PRIVACY.en.md'));
    // chiave di Jamendo dell'utente (la scheda Jamendo la usa subito)
    $('#set-jamendo', dialog).addEventListener('change', (e) => {
      this.s.keys = { ...(this.s.keys || {}), jamendo: e.target.value.trim() };
      e.target.value = this.s.keys.jamendo;
      this.save();
      app.jamendoPanel?.refresh();
    });
    $('[data-a="jamendo-help"]', dialog).addEventListener('click', () => window.api.openWeb('https://devportal.jamendo.com/'));
    $('#set-lang', dialog).addEventListener('change', async (e) => {
      this.s.lang = e.target.value;
      this.save();
      await app.library.flush();
      window.api.setLang(this.s.lang, true);
    });
    $('#set-onboard', dialog).addEventListener('click', () => { dialog.close(); openOnboarding(app); });
    $('#set-update-auto', dialog).addEventListener('change', (e) => { this.s.updateCheck = e.target.checked; this.save(); });
    $('#set-update-now', dialog).addEventListener('click', () => { dialog.close(); app.updates.check(true); });   // l'avviso sta sotto questa finestra
    $('#set-tools-get', dialog).addEventListener('click', () => { dialog.close(); app.tools.need(...app.tools.missing); });
    // YouTube: si accende solo scegliendo un yt-dlp proprio e accettando l'avviso; Dawnset controlla che sia yt-dlp
    const yt = window.api.yt, ask = $('#set-yt-ask', dialog), ytOn = $('#set-yt-on', dialog);
    const askFor = (p) => { this.ytPending = p; $('#set-yt-file', dialog).textContent = t('File: {file}', { file: p }); ask.hidden = false; };
    const pick = async () => {
      const p = await yt.choose(this.yt?.path || this.yt?.suggest || '');
      if (p) askFor(p); else ytOn.checked = !!this.yt?.on;
    };
    ytOn.addEventListener('change', async () => {
      if (ytOn.checked) { if (this.yt?.suggest && !this.yt?.path) askFor(this.yt.suggest); else await pick(); return; }
      ask.hidden = true;
      const off = await yt.set(null);
      if (!off.ok) toast(t('YouTube non spento: {err}', { err: off.error }), 'error');
      app.setYoutube?.(false);
      await this.showYoutube();
    });
    $('#set-yt-pick', dialog).addEventListener('click', () => { ytOn.checked = true; pick(); });
    $('#set-yt-no', dialog).addEventListener('click', () => { ask.hidden = true; ytOn.checked = !!this.yt?.on; });
    $('#set-yt-yes', dialog).addEventListener('click', async () => {
      ask.hidden = true;
      const r = await yt.set(this.ytPending);
      if (r.ok) { app.setYoutube?.(true); toast(t('YouTube attivo (yt-dlp {v})', { v: r.version })); } else toast(t('yt-dlp non attivato: {err}', { err: r.error }), 'error');
      await this.showYoutube();
    });
    $('#set-yt-update', dialog).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;   // un secondo clic lancerebbe un secondo aggiornamento
      toast(t('Aggiorno yt-dlp…'));
      const r = await yt.update().finally(() => { btn.disabled = false; });
      toast(r.text || (r.ok ? t('yt-dlp aggiornato') : t('Aggiornamento non riuscito')), r.ok ? undefined : 'error');
      await this.showYoutube();
    });
    $('#set-stems-get', dialog).addEventListener('click', () => { dialog.close(); app.stemsSetup.open(); });   // il riquadro sta sotto questa finestra
    $('#set-stems-auto', dialog).addEventListener('change', (e) => app.setStemsAuto(e.target.checked));
    $('#set-flexauto', dialog).addEventListener('change', (e) => { this.s.flexAuto = e.target.checked; this.apply(); this.save(); });
    $('#set-autocues', dialog).addEventListener('change', (e) => { this.s.autoCues = e.target.checked; this.apply(); this.save(); });
    $('#set-release-blur', dialog).addEventListener('change', (e) => { this.s.releaseOnBlur = e.target.checked; this.apply(); this.save(); });
    $('#set-hold-focus', dialog).addEventListener('change', (e) => { this.s.holdFocus = e.target.checked; this.apply(); this.save(); });
    // rotella sul disco (scratch): 100% = il valore predefinito, più alto = scratch più veloce
    $('#set-wheel', dialog).addEventListener('input', (e) => {
      this.s.wheelScratch = +e.target.value;
      platterCfg.wheelScratch = this.s.wheelScratch;
      $('#set-wheel-v', dialog).textContent = `${Math.round((this.s.wheelScratch / 0.002) * 100)}%`;
      this.save();
    });
    // scratch con la Mk1: 100% = 1:1 (il disco segue la rotella passo per passo); sotto 100% il disco va più piano
    $('#set-hid-scratch', dialog).addEventListener('input', (e) => {
      this.s.hidScratch = +e.target.value;
      app.hidMk1.scratchGain = this.s.hidScratch;
      $('#set-hid-scratch-v', dialog).textContent = `${Math.round(this.s.hidScratch * 100)}%`;
      this.save();
    });
    $('#set-range', dialog).addEventListener('change', (e) => {
      this.s.pitchRange = +e.target.value;
      for (const d of Object.values(app.decks)) if (!d.sync) d.setPitchRange(this.s.pitchRange);
      this.save();
    });
    dialog.addEventListener('click', (e) => {
      const t = e.target.closest('[data-test]');
      if (t) app.engine.testTone(t.dataset.test);
      const cap = e.target.closest('[data-key]');
      if (cap) { app.midi.cancelLearn(); this.capturing = cap.dataset.key; this.renderKeys(); return; }
      const mcap = e.target.closest('[data-midi]');
      if (mcap) { this.capturing = null; app.midi.learn(mcap.dataset.midi); this.renderKeys(); return; }
      if (this.capturing || app.midi.learning) { this.capturing = null; app.midi.cancelLearn(); this.renderKeys(); }
      if (e.target.closest('[data-a="keys-reset"]')) { app.keymap.reset(); this.renderKeys(); toast(t('Tasti predefiniti ripristinati')); }
      if (e.target.closest('[data-a="midi-reset"]')) { app.midi.reset(); this.renderKeys(); toast(t('Collegamenti MIDI cancellati')); }
      if (e.target.closest('[data-a="midi-rx3"]')) { app.midi.loadRx3(); this.renderKeys(); toast(t('Mappa XDJ-RX3 caricata')); }
      if (e.target === dialog) dialog.close();
    });
    // cattura del nuovo tasto (prima che Esc chiuda la finestra)
    // MIDI imparato: si aggiorna l'elenco
    app.midi.onLearn = (id, sig) => { this.renderKeys(); toast(t('{ctl} collegato', { ctl: midiLabel(sig) })); };
    dialog.addEventListener('keydown', (e) => {
      if (app.midi.learning) {   // Esc annulla, Canc toglie il collegamento MIDI
        if (e.code !== 'Escape' && e.code !== 'Delete' && e.code !== 'Backspace') return;
        e.preventDefault(); e.stopPropagation();
        const id = app.midi.learning;
        app.midi.cancelLearn();
        if (e.code !== 'Escape') app.midi.clear(id);
        this.renderKeys();
        return;
      }
      if (!this.capturing || MODIFIERS.has(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      const id = this.capturing;
      this.capturing = null;
      if (e.code === 'Escape') { this.renderKeys(); return; }
      const code = !e.altKey && (e.code === 'Backspace' || e.code === 'Delete') ? '' : keyCombo(e);   // anche Alt+tasto
      const freed = app.keymap.set(id, code);
      if (freed) toast(t('Tasto {key} tolto da "{action}"', { key: keyLabel(code), action: freed.label }));
      this.renderKeys();
    }, true);
    dialog.addEventListener('cancel', (e) => { if (this.capturing || app.midi.learning) e.preventDefault(); });
    // mappe dei controller MIDI
    dialog.addEventListener('click', (e) => this.onMidiClick(e));
    $('#set-midi-preset', dialog).addEventListener('change', (e) => { app.midi.applyPreset(e.target.value, this.soloDevice()); this.renderKeys(); });
    $('#set-mixxx-q', dialog).addEventListener('input', () => this.renderMixxxList());
    app.midi.onChange = () => { if (dialog.open) this.renderKeys(); };
    if (app.hidMk1) app.hidMk1.onChange = () => { if (dialog.open) this.renderKeys(); };
  }

  renderKeys() {
    const map = this.app.keymap.map, midi = this.app.midi;
    // pulsante MIDI "Impara": si clicca e si tocca il tasto, la manopola o il fader del controller
    const midiCap = (id) => {
      const learning = midi.learning === id, sig = midi.sigOf(id);
      return `<button type="button" class="keycap midicap${learning ? ' capturing' : ''}${sig ? '' : ' empty'}" data-midi="${id}" title="${t('Controller MIDI: clicca e tocca il controllo · Canc lo toglie')}">${learning ? t('Tocca il controller…') : escapeHtml(midiLabel(sig))}</button>`;
    };
    const row = (a) => {
      const cap = this.capturing === a.id;
      return `<div class="key-row"><span>${escapeHtml(a.label)}</span><button type="button" class="keycap${cap ? ' capturing' : ''}${map[a.id] ? '' : ' empty'}" data-key="${a.id}">${cap ? t('Premi un tasto…') : escapeHtml(keyLabel(map[a.id]))}</button>${midiCap(a.id)}</div>`;
    };
    const midiRow = (c) => `<div class="key-row"><span>${escapeHtml(c.label)}</span>${midiCap(c.id)}</div>`;
    const group = (title, list, cls = '', fn = row) => `<div class="key-group ${cls}"><h4>${title}</h4>${list.map(fn).join('')}</div>`;
    $('#set-midi-status', this.dialog).textContent = !midi.ok ? (midi.error ? t('Controller MIDI non disponibili ({err}).', { err: midi.error }) : t('Controller MIDI non disponibili.'))
      : (midi.inputs.length ? t('Controller collegati: {list}.', { list: midi.inputs.map((i) => i.name).join(', ') }) : t('Nessun controller MIDI collegato: collega l\'XDJ-RX3 (o un altro controller) via USB e riapri questa finestra.'))
        + (midi.isRx3 ? ' ' + t('Mappa XDJ-RX3 attiva (costruita dall\'elenco dei messaggi MIDI pubblicato da AlphaTheta / Pioneer DJ): tutti i tasti, le manopole, i fader, la rotella e i pad dell\'RX3 comandano già Dawnset.') : '')
        // Hercules DJ Console Mk1: letta in HID con la sua mappa (hid-mk1.js), non dalla porta MIDI del driver Hercules
        + (this.app.hidMk1 && this.app.hidMk1.connected ? ' ' + t('Hercules DJ Console Mk1 collegata (HID, mappa pronta): PLAY, CUE, SYNC, pitch bend, ◀◀ ▶▶, LOAD, EQ, volumi, GAIN, crossfader, jog, cuffia A e B; BEATLOCK = scratch con la rotella; i tre tasti = hot cue A, B, C (il tasto sopra li passa ai loop 4, 8, uscita e poi agli effetti STEMS: parte, effetto, ON/OFF, con GAIN = quantità).') : '');
    $('#set-keys', this.dialog).innerHTML =
      group('Deck A', ACTIONS.filter((a) => a.id.startsWith('A.')))
      + group('Deck B', ACTIONS.filter((a) => a.id.startsWith('B.')))
      + group(t('Mixer e sampler'), ACTIONS.filter((a) => !/^[AB]\./.test(a.id)), 'wide')
      + group(t('Controller MIDI: SHIFT, jog, fader e manopole'), MIDI_CONTROLS, 'wide', midiRow);
    this.renderMidi();
  }

  // ---- controller MIDI: mappe ----
  // se è collegato un solo controller, la mappa scelta si lega al suo nome (si ricarica quando lo si collega)
  soloDevice() { const ins = this.app.midi.inputs; return ins.length === 1 ? ins[0].name : null; }

  renderMidi() {
    const midi = this.app.midi, d = this.dialog;
    $('#set-midi-preset', d).innerHTML = midi.list().map((p) => `<option value="${escapeHtml(p.id)}"${p.id === midi.activeId ? ' selected' : ''}>${escapeHtml(t(p.name))}</option>`).join('');   // i nomi delle mappe di Dawnset (salvati in italiano) si traducono qui
    $('#set-midi-devs', d).textContent = !midi.ok ? (midi.error ? t('MIDI non disponibile ({err}).', { err: midi.error }) : t('MIDI non disponibile.'))
      : midi.inputs.length ? `${t('Collegati:')} ${midi.inputs.map((i) => { const p = midi.preset(midi.assoc[i.name]); return p ? `${i.name} → ${t(p.name)}` : i.name; }).join(' · ')}`
        : t('Nessun controller collegato: collega la console via USB (Windows deve vederla come dispositivo MIDI).');
    const p = midi.active, n = Object.keys(p.map).length, devs = midi.devicesOf(p.id);
    const missing = t('Quello che manca si collega con il pulsante MIDI accanto a ogni comando in "Scorciatoie da tastiera".');
    const from = p.author ? t('Dalla mappa di Mixxx di {author}', { author: p.author }) : t('Dalla mappa di Mixxx');
    const lights = p.leds && p.leds.length ? t(', {n} luci', { n: p.leds.length }) : '';
    let info;
    if (p.source === 'mixxx') {
      const s = p.stats || {};
      info = p.scripts
        ? `${from}: ${t('{n} controlli tradotti', { n: s.mapped ?? n })}${lights}. ${midi.scripts.statusOf(p)} ${missing}`
        : `${from}: ${t('{n} controlli tradotti', { n: s.mapped ?? n })}`
          + `${s.script ? t(', {n} affidati agli script di Mixxx e non tradotti', { n: s.script }) : ''}${lights}. ${missing}`;
    } else if (p.id === 'rx3') info = t('Costruita dall\'elenco dei messaggi MIDI pubblicato da AlphaTheta / Pioneer DJ: tasti, manopole, fader, rotella, pad e luci dell\'XDJ-RX3 (in modalità MIDI CONTROL).');
    else if (p.source === 'file') info = `${p.author ? t('Mappa condivisa da {author}', { author: p.author }) : t('Mappa condivisa')}: ${t('{n} controlli', { n })}${lights}. ${missing}`;
    else info = n ? t('{n} controlli collegati con "Impara".', { n }) : t('Vuota: scegli una mappa pronta (Mappe di Mixxx, Importa file) o collega i controlli uno per uno con "Impara".');
    $('#set-midi-info', d).textContent = info + (devs.length ? ' ' + t('Si carica da sola con: {list}.', { list: devs.join(', ') }) : '');
    $('[data-a="midi-del"]', d).disabled = p.id === 'custom' || p.id === 'rx3';
  }

  renderMixxxList() {
    const list = $('#set-mixxx-list', this.dialog), q = $('#set-mixxx-q', this.dialog).value.trim().toLowerCase();
    const idx = this.app.midi.mixxxIndex;
    if (!idx.length) {
      list.innerHTML = `<p class="hint">${t('Mixxx non è installato su questo PC. Le mappe sono nella cartella <b>controllers</b> di Mixxx (gratuito, mixxx.org): copia il file <b>.midi.xml</b> del tuo controller e usa «Importa file…».')}</p>`;
      return;
    }
    const items = idx.filter((e) => !q || `${e.name} ${e.controllerId}`.toLowerCase().includes(q)).slice(0, 300);
    list.innerHTML = items.map((e) => `<button type="button" class="mixxx-item" data-mixxx="${escapeHtml(e.file)}">${escapeHtml(e.name)}</button>`).join('') || `<p class="hint">${t('Nessuna mappa con questo nome.')}</p>`;
  }

  async onMidiClick(e) {
    const midi = this.app.midi;
    const a = e.target.closest('[data-a]'), act = a && a.dataset.a, item = e.target.closest('[data-mixxx]');
    const imported = (p) => toast(t('Mappa "{name}" in uso: {n} controlli', { name: t(p.name), n: Object.keys(p.map).length }) + (p.scripts ? t(', con gli script di Mixxx') : p.stats && p.stats.script ? ' ' + t('({n} affidati agli script di Mixxx: completali con Impara)', { n: p.stats.script }) : ''));
    try {
      if (item) {
        const p = midi.importMixxxText(await window.api.midi.readMixxx(item.dataset.mixxx), item.dataset.mixxx);
        midi.applyPreset(p.id, this.soloDevice());
        $('#set-mixxx', this.dialog).classList.add('hidden');
        imported(p);
      } else if (act === 'midi-mixxx') {
        const box = $('#set-mixxx', this.dialog);
        box.classList.toggle('hidden');
        this.renderMixxxList();
        if (!box.classList.contains('hidden')) $('#set-mixxx-q', this.dialog).focus();
        return;
      } else if (act === 'midi-import') {
        const f = await window.api.midi.openFile();
        if (!f) return;
        const p = /\.json$/i.test(f.file) ? midi.importShared(f.text) : midi.importMixxxText(f.text, '');
        midi.applyPreset(p.id, this.soloDevice());
        imported(p);
      } else if (act === 'midi-export') {
        const saved = await window.api.midi.saveFile(midi.active.name, midi.exportPreset());
        if (saved) toast(t('Mappa salvata in {file}: chi la riceve la apre con «Importa file…»', { file: saved }));
        return;
      } else if (act === 'midi-del') {
        midi.deletePreset(midi.activeId);
      } else return;
    } catch (err) { toast(t('Mappa non importata: {err}', { err: errMsg(err) }), 'error'); }
    this.renderKeys();
  }

  save() { localStorage.setItem(KEY, JSON.stringify(this.s)); }

  // la chiave di Jamendo nel campo delle impostazioni (anche quando la si incolla nella scheda Jamendo)
  showKeys() { $('#set-jamendo', this.dialog).value = (this.s.keys || {}).jamendo || ''; }

  apply() {
    const { engine, decks } = this.app;
    engine.setSplit(this.s.split);
    for (const d of Object.values(decks)) { d.quantize = this.s.quantize; d.flexAuto = !!this.s.flexAuto; d.autoCuesOn = this.s.autoCues !== false; }
    this.app.library.autoCuesOn = this.s.autoCues !== false;
    // primo piano: rilascio dei comandi tenuti (tastiera) e «Non lasciare il primo piano agli altri programmi» (main.js)
    if (this.app.keymap) this.app.keymap.releaseOnBlur = this.s.releaseOnBlur !== false;
    if (window.api && window.api.holdFocus) window.api.holdFocus(!!this.s.holdFocus);
  }

  async init() {
    try { Object.assign(this.s, JSON.parse(localStorage.getItem(KEY)) || {}); } catch { /* impostazioni predefinite */ }
    if (!PITCH_RANGES.includes(this.s.pitchRange)) this.s.pitchRange = 10;   // range delle versioni precedenti (±8, ±50)
    this.apply();
    this.showKeys();
    if (!this.app.setDeckCount(this.s.deckCount)) this.app.setDeckCount(4);
    for (const d of Object.values(this.app.decks)) d.setPitchRange(this.s.pitchRange);
    // rotella sul disco: valore salvato (predefinito 0,002)
    if (typeof this.s.wheelScratch !== 'number') this.s.wheelScratch = 0.002;
    platterCfg.wheelScratch = this.s.wheelScratch;
    $('#set-wheel', this.dialog).value = this.s.wheelScratch;
    $('#set-wheel-v', this.dialog).textContent = `${Math.round((this.s.wheelScratch / 0.002) * 100)}%`;
    // scratch con la Mk1 (predefinito 1:1)
    if (typeof this.s.hidScratch !== 'number') this.s.hidScratch = 4;
    this.app.hidMk1.scratchGain = this.s.hidScratch;
    $('#set-hid-scratch', this.dialog).value = this.s.hidScratch;
    $('#set-hid-scratch-v', this.dialog).textContent = `${Math.round(this.s.hidScratch * 100)}%`;
    // si apre sempre la scheda del master: quella salvata se c'è ancora, altrimenti la predefinita
    const { engine } = this.app;
    engine.exclusive = this.s.exclusive;
    // le schede salvate ma scollegate restano scelte: il motore le apre appena compaiono
    this.outs = await engine.listOutputs();
    try { await engine.setMasterDevice(this.s.masterDevice); } catch (e) { toast(t('Nessuna uscita audio: {err}', { err: errMsg(e) }), 'error'); }
    if (this.s.cueDevice) await engine.setCueDevice(this.s.cueDevice).catch(() => {});
    this.updateHp();
    if (this.s.boothDevice) await engine.setBoothDevice(this.s.boothDevice).catch(() => engine.missing('boothout'));
    if (this.s.micDevice) await engine.setInputDevice('mic', this.s.micDevice).catch(() => { toast(t('Il microfono salvato non è disponibile'), 'error'); engine.missing('micin'); });
    if (this.s.auxDevice) await engine.setInputDevice('aux', this.s.auxDevice).catch(() => { toast(t('L\'ingresso AUX salvato non è disponibile'), 'error'); engine.missing('auxin'); });
  }

  // BOOTH, microfono e AUX: si aprono subito, il valore vuoto li spegne
  async setSideDevice(key, id) {
    const { engine } = this.app;
    const sel = { boothDevice: this.booth, micDevice: this.mic, auxDevice: this.aux }[key];
    try {
      if (key === 'boothDevice') await engine.setBoothDevice(id);
      else await engine.setInputDevice(key === 'auxDevice' ? 'aux' : 'mic', id);
      this.s[key] = id;
      this.save();
    } catch (e) {
      toast(t('Impossibile usare questo dispositivo: {err}', { err: errMsg(e) }), 'error');
      sel.value = this.s[key];
    }
  }

  // La cuffia suona solo su un dispositivo fisico diverso dal master: sulla stessa uscita
  // si sentirebbe il brano due volte, sfasato dalla latenza del percorso cuffia.
  updateHp() {
    const def = (this.outs || []).find((o) => o.isDefault);
    const group = (id) => id || (def && def.id) || 'default';
    const cue = this.s.cueDevice;
    const same = !!cue && group(cue) === group(this.s.masterDevice);
    this.app.engine.setHpEnabled(!!cue && !same);
    const hint = $('#set-cue-hint', this.dialog);
    hint.textContent = !cue
      ? t('Preascolto spento: scegli la scheda o l\'uscita a cui sono collegate le cuffie (oppure usa la modalità split).')
      : same ? t('È la stessa uscita del master: preascolto spento per evitare di sentire il brano doppio.') : '';
  }

  async setDevice(which, id) {
    const { engine } = this.app;
    try {
      if (which === 'master') { await engine.setMasterDevice(id); this.s.masterDevice = id; this.showLatency(); }
      else { if (id) await engine.setCueDevice(id); this.s.cueDevice = id; }
      this.save();
    } catch (e) {
      toast(t('Impossibile usare questa uscita: {err}', { err: errMsg(e) }), 'error');
    }
    this.updateHp();
  }

  // la copia prende il posto della libreria di adesso, che finisce anche lei fra le copie
  async restoreLibrary(name) {
    const { library, decks } = this.app;
    try {
      clearTimeout(library.saveTimer);   // un salvataggio in attesa rimetterebbe la libreria di prima
      await window.api.restoreLibrary(name);
      await library.init();
      for (const d of Object.values(decks)) if (d.track) d.track = library.byPath.get(d.track.path) || d.track;
      toast(t('Libreria ripristinata: {n} brani', { n: library.tracks.length }));
      await this.listBackups();
    } catch (e) { toast(t('Copia non ripristinata: {err}', { err: errMsg(e) }), 'error'); }
  }

  async listBackups() {
    const list = await window.api.libraryBackups();
    $('#set-backup', this.dialog).innerHTML = list.map((b) => `<option value="${b.name}">${b.at.replace(/^(\d+)-(\d+)-(\d+)/, '$3/$2/$1')} · ${t('{n} brani', { n: b.tracks })}</option>`).join('') || `<option value="">${t('Ancora nessuna copia')}</option>`;
    $('#set-backup-go', this.dialog).disabled = !list.length;
  }

  showLatency() {
    const i = this.app.engine.info;
    $('#set-latency', this.dialog).textContent = !i.ok ? t('Uscita audio non aperta.')
      : `${i.mode === 'exclusive' ? t('WASAPI esclusivo') : t('WASAPI condiviso')} · ${i.sr} Hz · ${t('buffer {n} campioni ({ms} ms)', { n: i.frames, ms: i.periodMs })} · ${t('latenza d\'uscita {ms} ms', { ms: i.latencyMs })}`
        + (i.alignMs ? ' ' + t('(di cui {ms} ms per allineare le casse alla cuffia)', { ms: i.alignMs }) : '')
        + (this.s.exclusive && i.mode !== 'exclusive' ? ' · ' + t('esclusivo non disponibile ({why})', { why: i.note || t('scheda occupata da un altro programma') }) : '');
  }

  // stato di YouTube nella sezione delle impostazioni
  async showYoutube() {
    const d = this.dialog, st = this.yt = await window.api.yt.state();
    $('#set-yt-on', d).checked = st.on;
    $('#set-yt-on', d).disabled = $('#set-yt-pick', d).disabled = st.env;
    $('#set-yt-update', d).hidden = !st.on;
    $('#set-yt', d).textContent = st.on
      ? (st.version ? t('yt-dlp {v} attivo: {file}. I brani scaricati restano nella cartella dati dell\'app e si possono riusare offline.', { v: st.version, file: st.path }) : t('yt-dlp non risponde: {file}. Scegli di nuovo il file.', { file: st.path }))
      : t('Spento. Dawnset non scarica yt-dlp: se lo hai installato tu, sceglilo qui.') + (st.suggest ? ' ' + t('Ne ho trovato uno su questo PC.') : '');
  }

  async open() {
    const { engine } = this.app;
    const outs = (this.outs = await engine.listOutputs());
    const list = (devs, sel) => devs.map((o) => `<option value="${escapeHtml(o.id)}" ${o.id === sel ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')
      + (sel && !devs.some((o) => o.id === sel) ? `<option value="${escapeHtml(sel)}" selected>${t('Scheda scelta (scollegata)')}</option>` : '');
    const opts = (sel) => list(outs, sel);
    this.master.innerHTML = `<option value="">${t('Predefinita di Windows')}</option>${opts(this.s.masterDevice)}`;
    this.cue.innerHTML = `<option value="">${t('Nessuna (preascolto spento)')}</option>${opts(this.s.cueDevice)}`;
    this.booth.innerHTML = `<option value="">${t('Nessuna (booth spento)')}</option>${opts(this.s.boothDevice)}`;
    const ins = await engine.listInputs().catch(() => []);
    const inOpts = (cur) => list(ins, cur);
    this.mic.innerHTML = `<option value="">${t('Nessuno (microfono spento)')}</option>${inOpts(this.s.micDevice)}`;
    this.aux.innerHTML = `<option value="">${t('Nessuno (AUX spento)')}</option>${inOpts(this.s.auxDevice)}`;
    this.updateHp();
    $('#set-excl', this.dialog).checked = this.s.exclusive;
    $('#set-split', this.dialog).checked = this.s.split;
    $('#set-quantize', this.dialog).checked = this.s.quantize;
    $('#set-flexauto', this.dialog).checked = !!this.s.flexAuto;
    $('#set-autocues', this.dialog).checked = this.s.autoCues !== false;
    $('#set-release-blur', this.dialog).checked = this.s.releaseOnBlur !== false;
    $('#set-hold-focus', this.dialog).checked = !!this.s.holdFocus;
    $('#set-lang', this.dialog).value = currentLang();
    this.showKeys();
    $('#set-range', this.dialog).value = String(this.s.pitchRange);
    this.capturing = null;
    this.renderKeys();
    this.showLatency();
    this.listBackups().catch(() => {});
    $('#set-yt-ask', this.dialog).hidden = true;   // chiuse con l'avviso aperto: alla riapertura non c'è
    this.dialog.showModal();
    const up = await window.api.update.state();
    $('#set-update', this.dialog).textContent = t('Versione installata: {v}.', { v: up.version }) + (up.enabled ? '' : ' ' + t('Gli aggiornamenti non sono ancora attivi in questa versione.'));
    $('#set-update-auto', this.dialog).checked = this.s.updateCheck;
    $('#set-update-auto', this.dialog).disabled = $('#set-update-now', this.dialog).disabled = !up.enabled;
    this.showYoutube().catch(() => {});   // yt-dlp può metterci qualche secondo a rispondere: il resto non aspetta
    const lack = [...await this.app.tools.check()];
    $('#set-tools-get', this.dialog).hidden = !lack.length;
    $('#set-tools-get', this.dialog).textContent = t('Installa {what}…', { what: lack.join(t(' e ')) });
    await this.app.checkStems();
    $('#set-stems', this.dialog).textContent = this.app.stemsAvailable
      ? t('Motore STEMS pronto (Demucs v4, {env}). Ogni deck ha i tasti VOCAL, INST, BASS e DRUMS: click per spegnere o riaccendere una parte, SHIFT o click destro per sentirla da sola.', { env: this.app.stemsEnv })
      : this.app.stemsSetup.running ? t('Installazione in corso.') : t('Non ancora installati. Si installano una volta sola e Dawnset scarica da solo quello che serve.');
    $('#set-stems-get', this.dialog).hidden = this.app.stemsAvailable;
    $('#set-stems-get', this.dialog).textContent = this.app.stemsSetup.running ? t('Mostra l\'avanzamento') : t('Installa gli STEMS…');
    $('#set-stems-auto', this.dialog).checked = this.app.stemsAuto;
    $('#set-stems-auto', this.dialog).disabled = !this.app.stemsAvailable;
  }
}
