// Comandi dell'automix nel mixer: pulsante AUTOMIX, modalità (Mix / Learning) e riga di stato.
import { escapeHtml, setClass, setText, toast } from './util.js';
import { explain, WAIT_TEXT } from './automix-text.js';
import * as i18n from './i18n.js';   // «t» qui è il testo della mossa o l'elemento toccato: le frasi passano per i18n.t

const STYLE_NAMES = {
  bassSwap: i18n.t('scambio dei bassi'), stems: i18n.t('STEMS (batteria, strumenti, poi voce e basso)'), filter: i18n.t('filtro'), echoOut: i18n.t('eco in uscita'), fixed: i18n.t('ricetta fissa'),
  brake: i18n.t('frenata e partenza'), cut: i18n.t('taglio secco'), backspin: 'backspin', loopRoll: i18n.t('loop che si stringe'),
  introLoop: i18n.t('loop dell\'intro'), loopFilter: i18n.t('loop e filtro'), scratchIn: i18n.t('scratch d\'entrata'), scratchOut: i18n.t('scratch d\'uscita'),
  reverbOut: i18n.t('riverbero in uscita'), rollEcho: i18n.t('roll ed eco'), noiseRise: i18n.t('salita di rumore'), flanger: i18n.t('passaggio con flanger'),
};
// stili tra cui sceglie l'utente; Classico = quello di sempre (scambio dei bassi, filtro, eco o ricetta fissa, senza parti)
const PICKS = [
  ['classic', i18n.t('Classico'), i18n.t('sceglie da solo tra scambio dei bassi, filtro, eco e ricetta fissa')],
  ['auto', 'Auto', i18n.t('a ogni passaggio lo stile più adatto ai due brani: frenata o salita di rumore se i tempi sono lontani, STEMS se le parti sono pronte, eco se le tonalità non vanno d\'accordo, loop dell\'intro se l\'intro è corta, altrimenti lo scambio dei bassi')],
  ['stems', 'STEMS', i18n.t('il brano nuovo entra con la batteria, poi gli strumenti, poi voce e basso (serve "separa al caricamento")')],
  ['brake', i18n.t('Frenata e partenza'), i18n.t('il brano vecchio rallenta fino a fermarsi in una battuta, il nuovo parte da fermo nello stesso istante')],
  ['cut', i18n.t('Taglio secco'), i18n.t('sull\'uno della frase si passa di colpo dal vecchio al nuovo')],
  ['backspin', 'Backspin', i18n.t('il brano vecchio gira all\'indietro, il nuovo parte all\'uno')],
  ['loopRoll', i18n.t('Loop che si stringe'), i18n.t('loop di 4, 2, 1, ½ battito sul brano vecchio, poi il nuovo all\'uno')],
  ['introLoop', i18n.t('Loop dell\'intro'), i18n.t('il brano nuovo ripete la sua prima battuta finché il vecchio non è uscito, poi il loop si apre')],
  ['loopFilter', i18n.t('Loop e filtro'), i18n.t('il brano vecchio va in loop di 1 battuta e il filtro gli toglie i bassi in 4 battute, poi il nuovo all\'uno')],
  ['scratchIn', i18n.t('Scratch d\'entrata'), i18n.t('nell\'ultima battuta del vecchio si scratcha il primo colpo del nuovo, che all\'uno parte')],
  ['scratchOut', i18n.t('Scratch d\'uscita'), i18n.t('nell\'ultima battuta il vecchio si scratcha sul suo ultimo colpo mentre il volume scende, poi il nuovo all\'uno')],
  ['reverbOut', i18n.t('Riverbero in uscita'), i18n.t('il vecchio svanisce nella coda del REVERB, il nuovo entra pulito')],
  ['rollEcho', i18n.t('Roll ed eco'), i18n.t('SLIP ROLL di ½, ¼, ⅛ di battito sul vecchio, poi il nuovo parte e il vecchio esce con l\'ECHO')],
  ['noiseRise', i18n.t('Salita di rumore'), i18n.t('il NOISE del COLOR FX sale sul vecchio per 4 battute, all\'uno sparisce ed entra il nuovo')],
  ['flanger', i18n.t('Passaggio con flanger'), i18n.t('lo scambio dei bassi del Classico, con il FLANGER sul vecchio mentre esce')],
];
const STYLE_KEY = 'ds.automixStyle';
const BARS = [0, 4, 8, 16, 32, 64];   // scelte del menu Battute (0 = Auto)
const BARS_KEY = 'ds.automixBars';
const ASSIST_KEY = 'ds.automixAssist';
// conto alla rovescia sui tasti AUTOMIX e MIXA ORA: secondi (arrotondati in su) come m:ss
const mmss = (secs) => { const c = Math.ceil(secs); return `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`; };

export function buildAutomixUI(root, app) {
  const am = app.automix;
  const row = document.createElement('div');
  row.className = 'mx-automix';
  row.innerHTML = `
    <button class="btn small am-btn" title="${escapeHtml(i18n.t('AUTOMIX: mixa da solo i brani della playlist aperta nella libreria, nel suo ordine (ripremi per fermare)'))}">AUTOMIX</button>
    <button class="btn small am-assist" title="${escapeHtml(i18n.t('ASSISTITO: durante l\'automix puoi toccare i comandi senza fermarlo: il comando che tocchi resta tuo fino alla fine del passaggio, il resto lo fa l\'automix. Spento: toccare un comando ferma l\'automix'))}">${escapeHtml(i18n.t('ASSISTITO'))}</button>
    <select class="am-mode" title="${escapeHtml(i18n.t('Mix: va da solo · Learning: lentamente, spiegando ogni mossa'))}">
      <option value="mix">Mix</option><option value="learn">Learning</option>
    </select>
    <select class="am-style" title="${escapeHtml(i18n.t('Stile dei passaggi'))}">
      ${PICKS.map(([v, name, what]) => `<option value="${v}" title="${escapeHtml(what)}">${escapeHtml(name)}</option>`).join('')}
    </select>
    <select class="am-bars" title="${escapeHtml(i18n.t('Battute del passaggio: quanto dura quando i brani suonano insieme (scambio dei bassi, STEMS, filtro, loop dell\'intro, ricetta fissa, flanger), la salita prima dell\'uno (rumore, loop che si stringe, loop e filtro) o la coda (eco, riverbero, roll ed eco). Batt. auto: le decide l\'automix. Se non c\'entrano, la durata più lunga che c\'entra. Taglio, frenata, backspin e scratch restano colpi secchi. Vale dal prossimo passaggio'))}">
      ${BARS.map((n) => `<option value="${n || ''}">${escapeHtml(n ? i18n.t('{n} batt.', { n }) : i18n.t('Batt. auto'))}</option>`).join('')}
    </select>
    <button class="btn small am-now" title="${escapeHtml(i18n.t('MIXA ORA: il passaggio comincia all\'inizio della prossima frase del brano che suona, senza aspettare la fine. Premuto, lampeggia e conta i secondi all\'inizio del passaggio'))}" disabled>${escapeHtml(i18n.t('MIXA ORA'))}</button>
    <span class="am-status"></span>`;
  root.appendChild(row);
  const btn = row.querySelector('.am-btn'), mode = row.querySelector('.am-mode'), status = row.querySelector('.am-status');
  const style = row.querySelector('.am-style');
  try { const v = localStorage.getItem(STYLE_KEY); if (PICKS.some(([k]) => k === v)) am.style = v; } catch { /* stile predefinito */ }
  style.value = am.style;
  style.addEventListener('change', () => {
    am.style = style.value;
    try { localStorage.setItem(STYLE_KEY, style.value); } catch { /* non salvato */ }
  });
  // battute dei passaggi sovrapposti: si possono cambiare anche ad automix acceso (valgono dal prossimo passaggio)
  const bars = row.querySelector('.am-bars');
  try { const v = +localStorage.getItem(BARS_KEY); if (BARS.includes(v) && v) am.barsPref = v; } catch { /* Auto */ }
  bars.value = am.barsPref ? String(am.barsPref) : '';
  bars.addEventListener('change', () => {
    am.barsPref = +bars.value || null;
    try { localStorage.setItem(BARS_KEY, bars.value); } catch { /* non salvato */ }
  });
  btn.addEventListener('click', () => (am.active ? am.stop() : am.start(mode.value)));
  // ASSISTITO: si accende e spegne anche ad automix acceso; resta memorizzato
  const assist = row.querySelector('.am-assist');
  try { am.assisted = localStorage.getItem(ASSIST_KEY) === '1'; } catch { /* spento */ }
  assist.addEventListener('click', () => {
    am.assisted = !am.assisted;
    try { localStorage.setItem(ASSIST_KEY, am.assisted ? '1' : '0'); } catch { /* non salvato */ }
  });
  const now = row.querySelector('.am-now');
  now.addEventListener('click', () => {
    if (!am.canMixNow) return;   // il passaggio è appena cominciato (il tasto si spegne al disegno dopo)
    if (!am.mixNow()) toast(i18n.t('Mixa ora: il passaggio è già al punto più vicino'));
  });
  am.on('stopped', (reason) => toast(reason));

  // presa dei comandi col mouse: clic, rotella e doppio clic su deck, mixer e forme d'onda. L'id del comando
  // toccato decide se conta (Automix.userInput): il CUE in cuffia, MASTER, microfono… non spengono l'automix.
  const idOf = (t) => {
    if (!(t instanceof Element) || t.closest('.mx-automix, #am-panel, #mix-panel')) return null;
    for (const [id, c] of Object.entries(app.controls)) if (c.el && c.el.contains(t)) return id;
    const deck = t.closest('#deck-A, #deck-B'), X = deck && deck.id.slice(-1);
    if (deck) {
      const b = t.closest('[data-a]');
      if (b) return `${X}.${b.dataset.a}`;
      if (t.closest('canvas.platter')) return `${X}.jog`;
      if (t.closest('canvas.overview')) return `${X}.seek`;
      if (t.closest('[data-pad], .pad')) return `${X}.pad`;
      return null;
    }
    const w = t.closest('#wave-A, #wave-B');
    if (w) return `${w.id.slice(-1)}.seek`;
    const a = t.closest('[data-a]');
    if (a && a.dataset.a.startsWith('bfx')) return `bfx.${a.dataset.a.slice(4) || 'on'}`;
    if (t.closest('[data-cfx]')) return 'cfx.select';
    if (t.closest('[data-bch]')) return 'bfx.ch';
    if (t.closest('.bfx-type, .bfx-tap')) return 'bfx.type';
    if (t.closest('.xf-auto, .xf-curve')) return 'xf.auto';
    return null;
  };
  for (const sel of ['#deck-A', '#deck-B', '#mixer', '#waves']) {
    const el = document.querySelector(sel);
    // sulle forme d'onda la rotella fa solo zoom: non tocca il brano
    for (const ev of sel === '#waves' ? ['pointerdown', 'dblclick'] : ['pointerdown', 'wheel', 'dblclick']) {
      el.addEventListener(ev, (e) => { if (app.takeover.active) app.takeover.userInput(idOf(e.target)); }, { capture: true, passive: true });
    }
  }

  // ---- Learning mode: pannello con la mossa in arrivo e Avanti; il comando da muovere lampeggia ----
  const panel = document.getElementById('am-panel');
  panel.innerHTML = `
    <div class="am-head"></div>
    <div class="am-moves"></div>
    <div class="am-foot"><span class="am-when"></span><button class="btn small am-next">${escapeHtml(i18n.t('Avanti ›'))}</button></div>`;
  const head = panel.querySelector('.am-head'), moves = panel.querySelector('.am-moves');
  const when = panel.querySelector('.am-when'), next = panel.querySelector('.am-next');
  next.addEventListener('click', () => am.advance());
  let shown = null, hinted = null;

  function hintEl(id) {
    if (!id) return null;
    if (app.controls[id]) return app.controls[id].el;
    const m = /^([AB])\.(play|sync|cue|master|stems)$/.exec(id);
    if (m) return document.querySelector(`#deck-${m[1]} [data-a="${m[2]}"]`);
    if (id === 'bfx.on') return document.querySelector('.bfx-on');
    return null;
  }

  function renderPanel() {
    const g = am.mode === 'learn' ? am.pending : null;
    setClass(panel, 'hidden', !g);
    const el = hintEl(g ? am.hint : app.mixReplay.hint);   // anche la rilettura di un mix
    if (el !== hinted) {
      if (hinted) hinted.classList.remove('am-hint');
      if (el) el.classList.add('am-hint');
      hinted = el;
    }
    if (!g) { shown = null; return; }
    const s = am.script;
    if (shown !== g) {
      shown = g;
      head.textContent = i18n.t('Passaggio {from} → {to} · mossa {i} di {n}', { from: s.from, to: s.to, i: am.group + 1, n: am.groups.length });
      const says = [...new Set(g.steps.map((x) => x.say))];
      moves.innerHTML = says.map((k) => {
        const t = explain(k, s, g.steps);
        return `<div class="am-title">${escapeHtml(t.title)}</div><div class="am-body">${escapeHtml(t.body)}</div>`;
      }).join('');
    }
    const bars = Math.ceil((g.at - am.clock) / 4);
    setText(when, am.waiting ? WAIT_TEXT : bars > 0 ? (bars === 1 ? i18n.t('Tra {n} battuta', { n: bars }) : i18n.t('Tra {n} battute', { n: bars })) : '');
    setClass(next, 'on', am.granted);
    setText(next, am.granted ? i18n.t('Pronto ✓') : i18n.t('Avanti ›'));
  }

  function render() {
    renderPanel();
    setClass(btn, 'on', am.active);
    setClass(assist, 'on', am.assisted);
    mode.disabled = am.active;
    style.disabled = am.active;
    now.disabled = !am.canMixNow;
    // MIXA ORA premuto: il tasto lampeggia sempre più in fretta fino all'inizio del passaggio, con il conto alla
    // rovescia, poi velocissimo mentre il passaggio è in corso (durante l'attesa delle parti STEMS non c'è ancora l'ora)
    const armed = am.active && am.nowArmed, secs = armed ? am.secsToStart : null;
    const pace = !armed ? '' : secs == null ? 'p-slow' : secs <= 0 ? 'p-mix' : secs <= 5 ? 'p-fast' : secs <= 15 ? 'p-mid' : 'p-slow';
    setClass(now, 'on', armed);
    for (const k of ['p-slow', 'p-mid', 'p-fast', 'p-mix']) setClass(now, k, pace === k);
    setText(now, !armed ? i18n.t('MIXA ORA') : secs == null ? i18n.t('MIXA ORA…') : secs > 0 ? i18n.t('MIXA ORA {time}', { time: mmss(secs) }) : i18n.t('MIX IN CORSO'));
    // AUTOMIX acceso: conto alla rovescia al prossimo passaggio (senza ora finché il passaggio non è preparato)
    const toNext = am.active ? am.secsToStart : null;
    setText(btn, toNext > 0 ? `AUTOMIX ${mmss(toNext)}` : 'AUTOMIX');
    if (document.activeElement !== style && style.value !== am.style) style.value = am.style;
    const s = am.status;
    setClass(btn, 'mixing', !!s && s.beatsToStart === 0);   // passaggio in corso: lampeggia più veloce
    let text = '';
    if (s) {
      const bars = Math.ceil(s.beatsToStart / 4);
      text = [
        s.picked ? i18n.t('Prossimo: {title} (scelto da te)', { title: s.nextTitle }) : i18n.t('Prossimo: {title}', { title: s.nextTitle }),
        !bars ? i18n.t('passaggio in corso') : bars === 1 ? i18n.t('passaggio tra {n} battuta', { n: bars }) : i18n.t('passaggio tra {n} battute', { n: bars }),
        i18n.t('stile: {style}', { style: `${s.auto ? 'Auto → ' : ''}${STYLE_NAMES[s.style]}` }),
        ...(s.mine.length ? [i18n.t('tieni tu: {list}', { list: s.mine.join(', ') })] : []),
      ].join(' · ');
    } else if (am.active) text = i18n.t('Automix: preparo il prossimo brano…');
    setText(status, text);
    status.title = text;
  }
  return { render };
}
