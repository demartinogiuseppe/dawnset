// Self-test automatico (npm run selftest): carica tracce di prova, verifica analisi, audio, sync, loop,
// sampler e (opzionale) YouTube, e salva degli screenshot. Attivo solo con --selftest.
import { level } from './mix-detect.js';
import { timeAt } from './grid.js';
import { openStreamImport } from './playlist-import-ui.js';
import { parseCsv } from './streaming.js';
import { openOnboarding } from './onboarding.js';
import { openTrack } from './track-ui.js';
import { snapshotOf, restoreMessage } from './session.js';
import { bootSession } from './session-ui.js';

export function installSelftest(app) {
  window.__selftest = async () => {
    await app.ready;
    const cfg = await window.api.selftest.config();
    const R = { ok: true, checks: [] };
    const check = (name, pass, info) => {
      R.checks.push({ name, pass: !!pass, info });
      if (!pass) R.ok = false;
      console.log(`[selftest] ${pass ? 'OK ' : 'ERR'} ${name} ${info !== undefined ? JSON.stringify(info) : ''}`);
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (fn, ms = 30000) => {
      const t0 = performance.now();
      while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); }
      return true;
    };
    const { decks, engine, sync, library, sampler } = app;
    // una schermata non riuscita (schermo bloccato o spento) non deve fermare le prove
    const shot = (n) => window.api.selftest.screenshot(n).catch((e) => console.log(`[selftest] schermata ${n} non salvata: ${e.message}`));

    try {
      // i test non si sentono (schede mute, la registrazione no) e non tolgono l'audio agli altri programmi
      engine.send('set outmute 1');
      // cue automatici spenti: le prove degli hot cue si aspettano i pad vuoti; il blocco "cue automatici" li accende
      app.settings.s.autoCues = false; app.settings.apply();
      await engine.setExclusive(false);
      check('motore audio nativo aperto', engine.info.ok, engine.info);
      const outs = await engine.listOutputs();
      check('uscite audio elencate', outs.length > 0, outs.map((o) => o.label));
      check('senza cuffie configurate il preascolto è spento (niente suono doppio)', !engine.hpEnabled && !engine.cueAvailable);
      const def = outs.find((o) => o.isDefault);
      app.settings.s.cueDevice = def ? def.id : '';
      app.settings.updateHp();
      check('cuffie sulla stessa uscita del master restano spente', !engine.hpEnabled);
      const other = outs.find((o) => !o.isDefault);
      if (other) {
        app.settings.s.cueDevice = other.id;
        app.settings.updateHp();
        check('cuffie su un\'uscita diversa vengono attivate', engine.hpEnabled, other.label);
      }
      app.settings.s.cueDevice = '';
      app.settings.updateHp();
      await shot('01-vuoto');

      if (cfg.tracks.length >= 2) {
        const [tA, tB] = library.addPaths(cfg.tracks.slice(0, 2));
        await app.loadToDeck(tA, 'A');
        await app.loadToDeck(tB, 'B');
        check('analisi A', await waitFor(() => decks.A.peaks && !decks.A.analyzing), { bpm: decks.A.bpm, offset: decks.A.offset });
        check('analisi B', await waitFor(() => decks.B.peaks && !decks.B.analyzing), { bpm: decks.B.bpm, offset: decks.B.offset });
        // la tonalità deve comparire su deck e libreria e seguire il pitch quando il key lock è spento
        const keyText = document.querySelector('#deck-A .key-val').textContent;
        check('tonalità rilevata e mostrata', decks.A.key && decks.B.key && keyText.length > 0, { A: decks.A.key, B: decks.B.key, keyText });
        check('tonalità nella libreria', [...document.querySelectorAll('#tab-library td.key')].some((td) => td.textContent.trim()), tA.key);

        // numero di deck mostrati: tasti DECK 2 · 3 · 4 in alto
        {
          const btn = (n) => document.querySelector(`#deck-count [data-n="${n}"]`).click(), w = (sel) => document.querySelector(sel).getBoundingClientRect().width;
          const seen = () => [...'ABCD'].filter((id) => w(`#deck-${id}`) > 0 && w(`#mixer .mx-ch[data-ch="${id}"]`) > 0 && w(`#mixer .mx-fch[data-ch="${id}"]`) > 0).join('');
          const four = seen(), wide4 = w('#deck-A');
          await app.loadToDeck(tA, 'C');
          await waitFor(() => !decks.C.analyzing && !decks.C.loading);
          decks.C.start();
          await waitFor(() => decks.C.playing, 3000);
          // libreria: il brano che suona ha il colore del suo deck
          await sleep(100);
          const row = (t) => document.querySelector(`#tab-library tr[data-id="${t.id}"]`), bg = (t) => row(t).style.background;
          const onC = row(tA).classList.contains('play') && /--deck-c/.test(bg(tA)) && !row(tB).classList.contains('play') && getComputedStyle(row(tA)).backgroundColor !== getComputedStyle(row(tB)).backgroundColor;
          await shot('15-libreria-brano-che-suona');
          library.setPlaying([['A', tA.id], ['C', tA.id]]);   // lo stesso brano su due deck
          const both = /--deck-a.*--deck-c/.test(bg(tA)) && getComputedStyle(row(tA)).backgroundImage.startsWith('linear-gradient');
          library.render(); const redrawn = row(tA).classList.contains('play');
          btn(2); const refused = app.deckCount === 4 && seen() === 'ABCD' && decks.C.playing;
          decks.C.pause();
          await waitFor(() => !decks.C.playing, 3000);
          await sleep(100);
          check('libreria: il brano che suona è evidenziato col colore del deck (due deck: due colori), e torna normale da fermo', onC && both && redrawn && !row(tA).classList.contains('play') && !bg(tA), { onC, both, redrawn, dopo: bg(tA) });
          engine.channels.C.setCue(true); engine.bfx.set({ ch: 2 }); sync.setMaster('C');
          btn(2); await sleep(150);
          const two = seen(), wide2 = w('#deck-A'), clean = !decks.C.track && !engine.channels.C.cueOn && engine.bfx.ch === 4 && sync.masterId == null;
          await app.loadToDeck(tB, 'C'); const noLoad = !decks.C.track, keep = decks.A.track === tA && decks.B.track === tB;
          const saved2 = JSON.parse(localStorage.getItem('ds.settings')).deckCount, inside = document.documentElement.scrollWidth <= innerWidth;
          await shot('14-due-deck');
          btn(3); await sleep(150); const three = seen(), partner3 = app.partner.C;
          await shot('14-tre-deck');
          btn(4); await sleep(150); const back = seen(), wideBack = w('#deck-A');
          check('numero di deck: 2, 3 o 4; un deck che suona non si nasconde, uno nascosto si svuota e non si carica; scelta salvata',
            four === 'ABCD' && refused && two === 'AB' && wide2 > wide4 * 1.5 && clean && noLoad && keep && saved2 === 2 && inside && three === 'ABC' && partner3 === 'A' && back === 'ABCD' && app.partner.C === 'D' && wideBack === wide4,
            { four, refused, two, wide4, wide2, clean, noLoad, keep, saved2, inside, three, partner3, back });
          {
            // misure di libreria e pad salvate in una finestra più grande (1310 + 700 px): la riga in basso deve stringersi,
            // altrimenti allarga la pagina e i pulsanti in alto finiscono fuori dalla finestra
            const root = document.documentElement, vars = ['--w-br', '--w-pads'], prev = vars.map((n) => root.style.getPropertyValue(n));
            root.style.setProperty('--w-br', '1310px'); root.style.setProperty('--w-pads', '700px');
            window.dispatchEvent(new Event('resize')); await sleep(150);
            const bar = document.getElementById('topbar'), bottom = document.getElementById('bottom');
            const m = { bar: bar.scrollWidth, barBox: bar.clientWidth, actsRight: Math.round(document.querySelector('.top-actions').getBoundingClientRect().right), iw: innerWidth,
              bottom: bottom.scrollWidth, bottomBox: bottom.clientWidth, video: Math.round(document.getElementById('video').getBoundingClientRect().width) };
            vars.forEach((n, i) => (prev[i] ? root.style.setProperty(n, prev[i]) : root.style.removeProperty(n)));
            window.dispatchEvent(new Event('resize')); await sleep(100);
            check('libreria e pad più larghi della finestra (misure salvate su uno schermo grande): la riga in basso si stringe, i pulsanti in alto restano in vista',
              m.bar <= m.barBox + 1 && m.actsRight <= m.iw && m.bottom <= m.bottomBox + 1 && m.video >= 239, m);
          }
        }
        decks.A.setKeylock(false);
        decks.A.setPitch(8);
        const shifted = decks.A.effKey;
        check('senza key lock la tonalità segue il pitch (+8% ≈ +1 semitono)', shifted && shifted.tonic === (decks.A.key.tonic + 1) % 12, { key: decks.A.key, shifted });
        decks.A.setPitch(0);
        decks.A.setKeylock(true);

        decks.A.play();
        await sleep(1500);
        check('A in riproduzione', decks.A.playing && decks.A.time > 1, decks.A.time);
        const lvl = engine.channels.A.level();
        const [mL, mR] = engine.masterLevels();
        check('segnale su canale A e master', lvl > 0.05 && mL > 0.01, { lvl, mL, mR });
        check('A diventa master', sync.masterId === 'A', sync.masterId);

        sync.engage(decks.B);
        decks.B.play();
        await sleep(4000);
        check('B prende il tempo di A', Math.abs(decks.B.effBpm - decks.A.effBpm) < 0.01, { a: decks.A.effBpm, b: decks.B.effBpm, pitchB: decks.B.pitch });
        const phase = async () => {
          const errs = [];
          for (let i = 0; i < 20; i++) { errs.push(Math.abs(sync.phaseError(decks.B, decks.A))); await sleep(100); }
          return { avgMs: +((errs.reduce((a, b) => a + b, 0) / errs.length) * 1000).toFixed(1), maxMs: +(Math.max(...errs) * 1000).toFixed(1) };
        };
        let ph = await phase();
        check('B in fase con A (media < 15 ms)', ph.avgMs < 15, ph);
        decks.B.seek(decks.B.time + 0.15);       // disallineamento voluto
        await sleep(3000);
        ph = await phase();
        check('B si riaggancia dopo uno scarto di 150 ms', ph.avgMs < 15, { ...ph, leadMs: Math.round(sync.lead.B * 1000) });
        decks.B.seek(decks.B.time + 0.05);       // scarto piccolo: corretto con la velocità
        await sleep(3000);
        ph = await phase();
        check('B corregge uno scarto di 50 ms', ph.avgMs < 15, ph);

        engine.setCrossfader(0);
        check('crossfader tutto su A', engine.xfGain.B < 0.001 && engine.xfGain.A > 0.99, engine.xfGain);
        engine.setCrossfader(0.5);

        // crossfader automatico
        const mx = app.mixer;
        const autoBtn = (dir) => document.querySelector(`.xf-auto[data-dir="${dir}"]`);
        mx.xf.set(0.5);
        mx.durSel.value = '2s';
        autoBtn('AB').click();
        await sleep(1000);
        const mid = mx.xf.value;
        const litAB = autoBtn('AB').classList.contains('on');
        await sleep(1300);
        check('A → B automatico in 2 s', mid > 0.6 && mid < 0.9 && litAB && mx.xf.value === 1 && engine.xfGain.A < 0.001 && engine.xfGain.B > 0.99, { mid: +mid.toFixed(3), end: mx.xf.value });
        mx.durSel.value = '4b';
        autoBtn('BA').click();
        await sleep(500);
        autoBtn('BA').click();                              // ripremuto: si ferma
        const stoppedAt = mx.xf.value;
        await sleep(300);
        check('B → A si ferma ripremendo il pulsante', stoppedAt > 0 && stoppedAt < 1 && mx.xf.value === stoppedAt, { stoppedAt: +stoppedAt.toFixed(3) });
        mx.xf.set(1);
        const beatSecs = (4 * 60) / decks.A.effBpm;
        autoBtn('BA').click();
        await sleep(beatSecs * 1000 - 250);
        const nearEnd = mx.xf.value;
        await sleep(450);
        check('B → A dura 4 beat del master', nearEnd > 0 && mx.xf.value === 0 && engine.xfGain.B < 0.001, { secs: +beatSecs.toFixed(3), nearEnd: +nearEnd.toFixed(3) });
        mx.xf.set(0.5);

        decks.A.autoLoop(4);
        const { in: lin, out: lout } = decks.A.loop;
        await sleep(5000);
        check('loop 4 beat rispettato', decks.A.loop.on && decks.A.time >= lin - 0.05 && decks.A.time <= lout + 0.05, { lin, lout, t: decks.A.time });
        decks.A.exitLoop();

        decks.A.hotcue(0);
        check('hot cue impostato sulla griglia', decks.A.hotcues[0] != null, decks.A.hotcues[0]);

        // ---- comandi XDJ-RX3 ----
        {
          const A = decks.A, B = decks.B;
          const q = (sel) => document.querySelector(sel);
          const pads = () => [...document.querySelectorAll('#deck-A .dpad')].map((p) => p.textContent);
          A.hotcueDown(4); A.hotcueUp();
          await sleep(50);
          check('8 hot cue: il pad E si accende', A.hotcues.length === 8 && A.hotcues[4] != null && q('#deck-A .dpad[data-pad="4"]').classList.contains('set'), pads());
          // tasto destro sul pad: scheda con nome e colore, che si salvano nel brano
          {
            const pad = q('#deck-A .dpad[data-pad="4"]'), at = A.hotcues[4];
            const open = () => { pad.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return q('.hotcue-card'); };
            let card = open();
            card.querySelector('[data-s="name"]').value = 'Ritornello <b>';
            card.querySelector('[data-color="1"]').click();
            await shot('hotcue-scheda');
            card.querySelector('[data-s="ok"]').click();
            await sleep(100);
            check('hot cue: nome e colore dalla scheda del tasto destro', !q('.hotcue-card') && A.hotcues[4] === at && pad.textContent === 'E Ritornello <b>' && pad.style.getPropertyValue('--hc') === '#36e07a' && A.track.hotcueTags[4].name === 'Ritornello <b>' && A.track.hotcueTags[4].color === 1, { pad: pad.textContent, tag: A.track.hotcueTags[4] });
            await shot('hotcue-nome');
            card = open(); card.querySelector('[data-s="del"]').click();
            await sleep(100);
            check('hot cue: cancellandolo spariscono nome e colore', A.hotcues[4] == null && A.track.hotcueTags[4] == null && pad.textContent === 'E' && !open(), pad.textContent);
            A.hotcueDown(4); A.hotcueUp();
          }
          q('#deck-A [data-mode="beatloop"]').click();
          await sleep(50);
          check('PAD MODE BEAT LOOP: pad da 1/4 a 32 beat', pads().join(' ') === '1/4 1/2 1 2 4 8 16 32', pads());
          A.autoLoop(2);
          await sleep(50);
          check('BEAT LOOP 2: loop attivo e pad acceso', A.loop.on && A.loop.beats === 2 && q('#deck-A .dpad[data-pad="3"]').classList.contains('on'));
          A.exitLoop();
          q('#deck-A [data-a="shift"]').click();
          q('#deck-A [data-mode="hotcue"]').click();
          await sleep(50);
          check('SHIFT + HOT CUE = GATE CUE', q('#deck-A .mode-tag').textContent.startsWith('GATE CUE') && !q('#deck-A [data-a="shift"]').classList.contains('on'), q('#deck-A .mode-tag').textContent);
          q('#deck-A [data-mode="hotcue"]').click();

          // un secondo click sullo stesso tasto passa alla seconda modalità, il terzo torna indietro; la scritta in uso è la più grande
          {
            const seen = [], size = (el) => parseFloat(getComputedStyle(el).fontSize);
            for (const id of ['hotcue', 'sliploop', 'beatjump', 'beatloop']) {
              const b = q(`#deck-A [data-mode="${id}"]`);
              if (app.deckUIs.A.mode === id) q('#deck-A [data-mode="beatloop"]').click();
              for (let n = 0; n < 3; n++) {
                b.click();
                await sleep(250);
                if (n === 1 && id !== 'beatloop') await shot(`pad-mode-${app.deckUIs.A.mode}`);
                const small = b.querySelector('small');
                seen.push(`${app.deckUIs.A.mode}${small ? (size(small) > size(b.querySelector('span')) ? '↓' : '↑') : ''}`);
              }
            }
            check('PAD MODE: secondo click = GATE CUE, RELEASE FX, STEMS FX, e la scritta in uso si ingrandisce', seen.join(' ') === 'hotcue↑ gate↓ hotcue↑ sliploop↑ release↓ sliploop↑ beatjump↑ stemfx↓ beatjump↑ beatloop beatloop beatloop', seen);
            q('#deck-A [data-mode="hotcue"]').click();
          }

          // SLIP LOOP: al rilascio il brano riprende dove sarebbe arrivato
          let t0 = A.time, at = performance.now();
          A.slipLoopDown(0.5);
          await sleep(1500);
          const looped = A.loop.on && A.time < t0 + 0.6;
          A.slipLoopUp();
          await sleep(300);
          let expect = t0 + ((performance.now() - at) / 1000) * A.effRate;
          check('SLIP LOOP: loop mentre è premuto, poi si torna al punto giusto', looped && !A.loop.on && Math.abs(A.time - expect) < 0.15, { t: +A.time.toFixed(3), expect: +expect.toFixed(3) });

          // SLIP + scratch
          A.setSlip(true);
          t0 = A.time; at = performance.now();
          A.scratchStart();
          for (let i = 0; i < 20; i++) { A.scratchMove(-0.03); await sleep(15); }
          A.scratchEnd();
          await sleep(300);
          expect = t0 + ((performance.now() - at) / 1000) * A.effRate;
          check('SLIP: dopo lo scratch il brano riparte dal punto "fantasma"', A.playing && Math.abs(A.time - expect) < 0.15, { t: +A.time.toFixed(3), expect: +expect.toFixed(3) });
          A.setSlip(false);

          // DIRECTION REV
          A.setReverse(true);
          await sleep(200);
          const r1 = A.time;
          await sleep(1000);
          const r2 = A.time;
          const revLit = q('#deck-A .rev').classList.contains('on');
          A.setReverse(false);
          await sleep(100);
          check('REV: il brano va all\'indietro e il pulsante si accende', r1 - r2 > 0.8 && r1 - r2 < 1.2 && revLit && !q('#deck-A .rev').classList.contains('on'), { d: +(r2 - r1).toFixed(3), revLit });

          // BEAT JUMP
          await sleep(200);
          const j0 = A.time;
          A.jumpBeats(4);
          await sleep(100);
          check('BEAT JUMP 4: salto di 4 beat', Math.abs(A.time - j0 - 4 * A.beatLen - 0.1 * A.effRate) < 0.08, { d: +(A.time - j0).toFixed(3), beats4: +(4 * A.beatLen).toFixed(3) });

          // VINYL SPEED ADJ: la pausa rallenta e poi si ferma
          A.vinylSpeed = 1 / 3;   // 1 s
          A.togglePlay();
          await sleep(400);
          const braking = engine.deck.A.playing === 1 && !A.playing;
          await sleep(900);
          check('VINYL SPEED ADJ: brake di 1 s', braking && engine.deck.A.playing === 0, { braking });
          A.play();
          await sleep(1200);
          check('VINYL SPEED ADJ: ripartenza con rampa', A.playing && engine.deck.A.playing === 1);
          A.vinylSpeed = 0;

          // RELEASE FX ECHO: resta solo l'eco
          A.releaseFxDown('echo', 1);
          await sleep(250);
          const eoLvl = engine.channels.A.level();
          A.releaseFxUp();
          check('RELEASE FX ECHO: brano fermo, restano le ripetizioni', !A.playing && eoLvl > 0.002, { eoLvl });
          A.play();
          await sleep(300);
          check('play dopo il RELEASE FX: eco di uscita spenta', A.playing && !A.eoOn && engine.params.get('A.eo') === 0);

          // memory cue
          A.pause();
          A.cuePoint = 10; A.memoryAdd();
          A.cuePoint = 20; A.memoryAdd();
          A.seek(15);
          await sleep(100);
          A.memoryCall(1);
          await sleep(100);
          const c1 = A.time;
          A.memoryCall(-1);
          await sleep(100);
          const c2 = A.time;
          A.memoryDelete();
          check('MEMORY / CALL ◀ ▶ / DELETE', Math.abs(c1 - 20) < 0.05 && Math.abs(c2 - 10) < 0.05 && A.memory.length === 1 && tA.memory.length === 1, { c1, c2, memory: A.memory });
          A.memoryDelete();
          A.play();

          // BEAT FX e SOUND COLOR FX
          const bfx = engine.bfx;
          bfx.set({ ch: 0, type: 1, on: false });
          q('[data-a="bfx-on"]').click();
          await sleep(150);
          check('BEAT FX: ON, assegnato al CH1, tempo dal deck A', bfx.on && engine.params.get('bfx.on') === 1 && q('.bfx-ch[data-bch="0"]').classList.contains('on') && Math.abs(bfx.autoBpm - A.effBpm) < 0.1,
            { autoBpm: bfx.autoBpm, bpmA: A.effBpm });
          q('[data-a="bfx-on"]').click();
          bfx.set({ ch: 4 });
          q('.cfx[data-cfx="2"]').click();
          await sleep(100);
          const crush = engine.colorType === 2 && engine.params.get('A.ctype') === 2 && q('.cfx[data-cfx="2"]').classList.contains('on');
          q('.cfx[data-cfx="2"]').click();
          const none = engine.colorType == null && engine.params.get('A.ctype') === 99;
          q('.cfx[data-cfx="5"]').click();
          await sleep(100);
          check('SOUND COLOR FX: scelta, spegnimento e ritorno a FILTER', crush && none && engine.colorType === 5 && q('.cfx[data-cfx="5"]').classList.contains('on'), { crush, none, type: engine.colorType });

          // crossfader THRU, range WIDE
          engine.setCrossfader(0, 'thru');
          const thru = engine.xfGain.A === 1 && engine.xfGain.B === 1;
          engine.setCrossfader(0.5, 'mix');
          check('crossfader THRU', thru);
          A.setPitchRange(16); A.cyclePitchRange();
          check('TEMPO range WIDE', A.pitchRange === 100 && q('#deck-A [data-a="range"]').textContent === 'WIDE');
          A.setPitchRange(10);

          // INSTANT DOUBLES (SHIFT + SYNC sul deck B)
          B.pause();
          await sleep(150);
          q('#deck-B [data-a="shift"]').click();
          q('#deck-B [data-a="sync"]').click();
          await waitFor(() => B.track === A.track && B.playing, 5000);
          await sleep(300);
          check('INSTANT DOUBLES: B copia brano, punto e tempo di A', B.track === A.track && B.playing && Math.abs(B.time - A.time) < 0.08, { a: +A.time.toFixed(3), b: +B.time.toFixed(3) });
          B.pause();
          await app.loadToDeck(tB, 'B');
          await waitFor(() => B.peaks && !B.analyzing);
          sync.engage(B);
          B.play();

          // TAG LIST e TRACK SEARCH
          library.toggleTag(tA.id);
          library.setSource('tags');
          const tagged = library.view.map((t) => t.id);
          library.toggleTag(tA.id);
          library.setSource('all');
          check('TAG LIST', tagged.length === 1 && tagged[0] === tA.id && !library.tags.length, tagged);
          const n1 = library.neighbor(tA, 1), n2 = library.neighbor(tB, -1);
          check('TRACK SEARCH: brano vicino nell\'elenco', (n1 === tB && n2 === tA) || (library.neighbor(tA, -1) === tB && library.neighbor(tB, 1) === tA));

          // MIC e BOOTH: elenco degli ingressi, uscita booth spenta senza errori
          const ins = await engine.listInputs().catch((e) => ({ err: String(e) }));
          let boothErr = null;
          try { await engine.setBoothDevice(''); } catch (e) { boothErr = String(e); }
          check('MIC: ingressi elencati · BOOTH: uscita gestita', Array.isArray(ins) && !boothErr, { ins: Array.isArray(ins) ? ins.map((i) => i.label) : ins, boothErr });

          // BEAT COUNTDOWN verso il prossimo memory cue e spia del beat della battuta
          A.memory = [{ t: A.time + 9.5 * A.beatLen }];
          await sleep(150);
          const cdTxt = q('#deck-A .beat-cd').textContent;
          const dots = document.querySelectorAll('#deck-A .beat-dots i.on').length;
          await shot('07-rx3');
          A.memory = [];
          await sleep(150);
          const endTxt = q('#deck-A .beat-cd').textContent, posTxt = q('#deck-A .beat-pos').textContent;
          const toEnd = Math.ceil((A.duration - A.time) / A.beatLen);
          check('BEAT COUNTDOWN: al memory cue, altrimenti alla fine del brano; posizione e spia del beat',
            /^0[12]\.\d ▸ MEM$/.test(cdTxt) && dots === 1 && /^\d\d\.\d ▸ END$/.test(endTxt) && Math.abs(parseInt(endTxt, 10) - Math.floor(toEnd / 4)) <= 1 && /^BAR \d+\.[1-4]$/.test(posTxt),
            { cdTxt, endTxt, posTxt, dots });

          // tastiera: ogni comando dell'XDJ-RX3 ha un tasto predefinito, tutti diversi
          const { ACTIONS } = await import('./keyboard.js');
          // comandi in più di Dawnset (non dell'RX3): senza tasto predefinito, si assegnano nelle impostazioni
          const rx3 = ACTIONS.filter((a) => !/\.(loop|scrGate|stems|stem\d(fx\w*)?|pin|flex)$|^xf\.auto|^pad\d|^seq\./.test(a.id));
          const keys = ACTIONS.map((a) => a.key).filter(Boolean);
          check('tastiera: tutti i comandi XDJ-RX3 hanno un tasto predefinito, senza doppioni', rx3.every((a) => a.key) && new Set(keys).size === keys.length,
            { comandi: rx3.length, senzaTasto: rx3.filter((a) => !a.key).map((a) => a.id), doppioni: keys.length - new Set(keys).size });
          const kd = (code, shiftKey = false) => window.dispatchEvent(new KeyboardEvent('keydown', { code, shiftKey }));
          const ku = (code) => window.dispatchEvent(new KeyboardEvent('keyup', { code }));
          const press = (code, shiftKey) => { kd(code, shiftKey); ku(code); };
          // PAD MODE da tastiera: ripremuto passa alla seconda modalità e poi torna; tenuto premuto non cambia da solo
          {
            const ui = app.deckUIs.A, modes = [];
            ui.setMode('beatloop');
            for (const code of ['F5', 'F7', 'F8', 'F6']) for (let n = 0; n < 3; n++) { press(code); modes.push(ui.mode); }
            press('F5');
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F5', repeat: true })); modes.push(ui.mode);
            press('F5', true); modes.push(ui.mode); press('F5', true); modes.push(ui.mode);
            check('tastiera: PAD MODE ripremuto = seconda modalità, Maiusc la sceglie subito', modes.join(' ') === 'hotcue gate hotcue sliploop release sliploop beatjump stemfx beatjump beatloop beatloop beatloop hotcue gate gate', modes);
            ui.setMode('hotcue');
          }
          press('KeyE'); const slipKey = A.slip; press('KeyE');
          press('KeyT'); const bfxKey = engine.bfx.on; press('KeyT');
          press('F9'); const quantKey = A.quantize; press('F9');
          press('F8');                                    // PAD MODE BEAT JUMP deck A
          await sleep(50);
          const kj0 = A.time;
          press('Digit2');                                // pad 2 = +1 beat
          await sleep(250);                               // oltre i 150 ms in cui vale ancora la posizione richiesta
          const kJump = A.time - kj0 - 0.15 * A.effRate;
          press('F5');                                    // PAD MODE HOT CUE
          A.pause();
          A.seek(30);
          await sleep(100);
          press('Digit6');                                // MEMORY
          const memKey = A.memory.length;
          press('Digit6', true);                          // Maiusc + MEMORY = DELETE
          check('tastiera: SLIP (E), BEAT FX (T), QUANTIZE (F9), PAD MODE (F8) e pad 2, MEMORY e Maiusc+MEMORY = DELETE',
            slipKey && !A.slip && bfxKey && !engine.bfx.on && quantKey === false && A.quantize && Math.abs(kJump - A.beatLen - 0.1 * A.effRate) < 0.08 && memKey === 1 && A.memory.length === 0,
            { slipKey, bfxKey, quantKey, kJump: +kJump.toFixed(3), beat: +A.beatLen.toFixed(3), memKey });

          // controller MIDI (messaggi simulati, come quelli di un XDJ-RX3 via USB)
          const midi = app.midi;
          const msg = (...b) => midi.onMessage(b);
          midi.learn('A.slip'); msg(0x90, 0x10, 0x7f); msg(0x80, 0x10, 0);
          const learned = midi.sigOf('A.slip') === 'n1.16';
          msg(0x90, 0x10, 0x7f); msg(0x90, 0x10, 0);
          const midiSlip = A.slip;
          msg(0x90, 0x10, 0x7f); msg(0x90, 0x10, 0);
          midi.learn('xf'); msg(0xb0, 0x1f, 0);
          msg(0xb0, 0x1f, 127); const xfHi = app.mixer.xf.value;
          msg(0xb0, 0x1f, 0); const xfLo = app.mixer.xf.value;
          app.mixer.xf.set(0.5);
          // SHIFT del controller + pad 8 in HOT CUE = cancella hot cue H
          midi.learn('A.shift'); msg(0x90, 0x3f, 0x7f); msg(0x90, 0x3f, 0);
          midi.learn('A.pad8'); msg(0x97, 0x07, 0x7f); msg(0x97, 0x07, 0);
          msg(0x97, 0x07, 0x7f); msg(0x97, 0x07, 0);
          const hcSet = A.hotcues[7] != null;
          msg(0x90, 0x3f, 0x7f); msg(0x97, 0x07, 0x7f); msg(0x97, 0x07, 0); msg(0x90, 0x3f, 0);
          const hcCleared = A.hotcues[7] == null;
          // rotella jog (relativa, 64 = fermo) a deck fermo: scrub in avanti
          midi.learn('A.jog'); msg(0xb0, 0x21, 0x41);
          const jog0 = A.time;
          for (let i = 0; i < 10; i++) msg(0xb0, 0x21, 64 + 4);
          await sleep(150);
          const jogMoved = A.time - jog0;
          midi.learn('A.tempo'); msg(0xb0, 0x00, 64);
          msg(0xb0, 0x00, 127); const tempoHi = A.pitch;
          msg(0xb0, 0x00, 64);
          check('controller MIDI: Impara, pulsante (SLIP), crossfader, SHIFT + pad, jog e TEMPO',
            learned && midiSlip && !A.slip && xfHi === 1 && xfLo === 0 && hcSet && hcCleared && jogMoved > 0.05 && Math.abs(Math.abs(tempoHi) - A.pitchRange) < 0.01,
            { learned, midiSlip, xfHi, xfLo, hcSet, hcCleared, jogMoved: +jogMoved.toFixed(3), tempoHi });
          midi.reset();
          A.setPitch(0);
          check('controller MIDI: accesso Web MIDI disponibile', midi.ok, { error: midi.error, inputs: midi.inputs.map((i) => i.name) });

          // mappa integrata XDJ-RX3: i messaggi esatti dell'elenco Pioneer DJ (deck 1 = canale 1, pad deck 1 = canale 6, mixer = canale 5)
          midi.loadRx3();
          const rx = (...b) => midi.onMessage(b);
          const play0 = A.playing;
          rx(0x90, 0, 127); rx(0x90, 0, 0);                       // PLAY/PAUSE
          await sleep(100);
          const rxPlay = A.playing !== play0;
          if (!A.playing) A.play();
          await sleep(150);
          rx(0x95, 16 + 1, 127); rx(0x95, 16 + 1, 0);              // pad 2 in modalità BEAT LOOP = loop di 1/2 beat
          await sleep(50);
          const rxLoop = A.loop.on && A.loop.beats === 0.5 && q('#deck-A .mode-tag').textContent.startsWith('BEAT LOOP');
          rx(0x90, 11, 127); rx(0x90, 11, 0);                      // CUE/LOOP CALL ▶ durante il loop = 2X
          const rxDouble = A.loop.beats === 1;
          rx(0x90, 8, 127); rx(0x90, 8, 0);                        // RELOOP/EXIT
          const rxExit = !A.loop.on;
          rx(0x95, 6, 127); rx(0x95, 6, 0);                        // pad 7 in HOT CUE: imposta il hot cue G
          const rxHc = A.hotcues[6] != null;
          rx(0x95, 14, 127); rx(0x95, 14, 0);                      // SHIFT + pad 7 in HOT CUE: lo cancella
          const rxHcDel = A.hotcues[6] == null;
          rx(0xb4, 11, 0);                                          // CROSSFADER tutto a sinistra
          const rxXf = app.mixer.xf.value === 0;
          app.mixer.xf.set(0.5);
          rx(0xb4, 55, 127); rx(0xb4, 35, 127); rx(0xb4, 114, 127); rx(0xb4, 114, 0);   // EFFECT SELECT ECHO, CH SELECT CH2, ON
          const rxBfx = engine.bfx.type === 1 && engine.bfx.ch === 1 && engine.bfx.on;
          rx(0xb4, 114, 127); rx(0xb4, 114, 0); rx(0xb4, 41, 127);
          rx(0xb4, 86, 127); rx(0xb4, 86, 0);                      // SOUND COLOR FX CRUSH
          const rxCfx = engine.colorType === 2;
          rx(0xb4, 87, 127); rx(0xb4, 87, 0);                      // di nuovo FILTER
          rx(0xb4, 70, 127); rx(0xb4, 70, 0);                      // CH CUE canale 1
          const rxCue = engine.channels.A.cueOn;
          rx(0xb4, 70, 127); rx(0xb4, 70, 0);
          rx(0xb0, 0, 127);                                         // TEMPO tutto verso "+"
          const rxTempo = Math.abs(A.pitch - A.pitchRange) < 0.01;
          A.setPitch(0);
          rx(0x90, 44, 127); rx(0x90, 44, 0);                      // SLIP
          const rxSlip = A.slip;
          rx(0x90, 44, 127); rx(0x90, 44, 0);
          check('XDJ-RX3, mappa integrata: PLAY, pad BEAT LOOP, CALL = 2X nel loop, RELOOP/EXIT, HOT CUE e SHIFT+pad, crossfader, BEAT FX, COLOR FX, CH CUE, TEMPO, SLIP',
            rxPlay && rxLoop && rxDouble && rxExit && rxHc && rxHcDel && rxXf && rxBfx && rxCfx && rxCue && rxTempo && rxSlip && midi.isRx3,
            { rxPlay, rxLoop, rxDouble, rxExit, rxHc, rxHcDel, rxXf, rxBfx, rxCfx, rxCue, rxTempo, rxSlip });

          // luci dell'RX3: con un'uscita MIDI finta si controlla cosa riceverebbe l'apparecchio
          const sent = [];
          midi.outs = [{ name: 'XDJ-RX3 (prova)', send: (m) => sent.push(m.join(' ')) }];
          midi.ledState.clear();
          midi.rx3 = true;
          app.deckUIs.A.setMode('hotcue');
          A.hotcueDown(5); A.hotcueUp();
          midi.updateLeds();
          const ledPad = sent.includes(`${0x95} 5 ${0x3c}`) && sent.includes(`${0x90} 34 127`);   // pad 6 = hot cue F acceso, tasto HOT CUE acceso
          sent.length = 0;
          A.setSlip(true); midi.updateLeds();
          const ledSlip = sent.includes(`${0x90} 44 127`);
          sent.length = 0;
          A.setSlip(false); midi.updateLeds();
          const ledOff = sent.includes(`${0x90} 44 0`);
          sent.length = 0;
          midi.updateLeds();
          check('XDJ-RX3: le luci seguono Dawnset (pad hot cue F, PAD MODE, SLIP acceso e spento, solo i cambiamenti)', ledPad && ledSlip && ledOff && sent.length === 0, { ledPad, ledSlip, ledOff, ripetuti: sent.length });
          A.clearHotcue(5);
          midi.outs = [];
          midi.reset();
          app.keymap.reset();
          app.deckUIs.A.setMode('hotcue');

          // ---- console di altri utenti: la mappa di Mixxx dell'Hercules DJControl Inpulse 300 importata e usata ----
          const ipEntry = midi.mixxxIndex.find((e) => /Inpulse 300/.test(e.name));
          if (ipEntry) {
            const { bestMatch } = await import('./mixxx-map.js');
            check('controller riconosciuto dal nome: "DJControl Inpulse 300" → mappa Mixxx dell\'Inpulse 300', (bestMatch('DJControl Inpulse 300', midi.mixxxIndex) || {}).file === ipEntry.file);
            const ip = midi.importMixxxText(await window.api.midi.readMixxx(ipEntry.file), ipEntry.file);
            midi.applyPreset(ip.id, 'DJControl Inpulse 300');
            const bytes = (id) => { const s = Object.keys(ip.map).find((k) => ip.map[k] === id); if (!s) return null; const [, t, ch, d1] = /^([nc])(\d+)\.(\d+)$/.exec(s); return [(t === 'c' ? 0xb0 : 0x90) + (+ch - 1), +d1]; };
            const send = (id, v) => { const b = bytes(id); if (b) midi.onMessage([b[0], b[1], v]); return !!b; };
            A.pause();
            await sleep(150);
            send('A.play', 0x7f); send('A.play', 0);
            await sleep(150);
            const ipPlay = A.playing;
            A.pause();
            await sleep(200);
            send('xf', 0); const xf0 = engine.xfader; send('xf', 127); const xf1 = engine.xfader; send('xf', 64);
            const t0 = A.time;
            for (let i = 0; i < 8; i++) send('A.jog', 5);   // jog dell'Inpulse: è uno script in Mixxx, tradotto dal nome
            await sleep(250);
            const jogMoved = A.time - t0;
            check('Inpulse 300 (mappa Mixxx): PLAY, crossfader e jog funzionano con i messaggi del controller',
              ipPlay && xf0 < 0.02 && xf1 > 0.98 && jogMoved > 0.02 && midi.activeId === ip.id && midi.assoc['DJControl Inpulse 300'] === ip.id,
              { ipPlay, xf0, xf1, jogMoved: +jogMoved.toFixed(3), tradotti: ip.stats.mapped, script: ip.stats.script });
            // luci: arrivano all'uscita che ha il nome del controller
            const ipSent = [];
            midi.allOuts = [{ name: 'DJControl Inpulse 300', send: (m) => ipSent.push(m.join(' ')) }];
            midi.ledState.clear();
            midi.rx3 = false;
            A.play();
            await sleep(150);
            midi.updateLeds();
            const playLed = ip.leds.find((l) => l.state === 'A.play');
            check('Inpulse 300: le luci seguono Dawnset (PLAY del deck A acceso)', !!playLed && ipSent.includes(`${playLed.status} ${playLed.midino} ${playLed.on}`), { luci: ip.leds.length, mandate: ipSent.length });
            midi.allOuts = [];
            // condividere la mappa con un altro utente: export e import
            const shared = midi.importShared(midi.exportPreset(ip.id));
            check('mappa esportata e reimportata da file (per condividerla)', Object.keys(shared.map).length === Object.keys(ip.map).length && shared.leds.length === ip.leds.length && shared.source === 'file');
            // impostazioni: mappa in uso e elenco delle mappe di Mixxx
            await app.settings.open();
            document.querySelector('[data-a="midi-mixxx"]').click();
            await sleep(100);
            const sel = document.getElementById('set-midi-preset');
            const items = document.querySelectorAll('#set-mixxx-list .mixxx-item').length;
            check('impostazioni: mappa in uso nel menu e elenco cercabile delle mappe di Mixxx', sel.value === ip.id && items >= 100 && /Mixxx/.test(document.getElementById('set-midi-info').textContent), { inUso: sel.selectedOptions[0] && sel.selectedOptions[0].textContent, mappe: items });
            document.getElementById('settings').close();
            midi.deletePreset(shared.id);
            midi.deletePreset(ip.id);
            delete midi.assoc['DJControl Inpulse 300'];
            midi.reset();
          } else console.log('[selftest] mappe di Mixxx: Mixxx non installato, prove saltate');

          // ---- script di Mixxx: uno script di prova nel Worker chiuso, poi (se c'è Mixxx) quelli veri dell'Inpulse 300 ----
          {
            const br = midi.scripts, seen = [];
            br.apply = (g, k, v) => { seen.push(`${g} ${k} ${v}`); Object.getPrototypeOf(br).apply.call(br, g, k, v); };
            const ST = `var ST = {};
ST.init = function () {
  engine.makeConnection('[Channel1]', 'play', function (v) { engine.setValue('[Prova]', 'visto', v); });
  engine.setValue('[Prova]', 'chiuso', (typeof window === 'undefined' && typeof require === 'undefined' && typeof api === 'undefined') ? 1 : 0);
  try { fetch('app://local/index.html').then(function () { engine.setValue('[Prova]', 'rete', 1); }, function () { engine.setValue('[Prova]', 'rete', 2); }); } catch (e) { engine.setValue('[Prova]', 'rete', 2); }
};
ST.play = function (ch, ctl, v, st, g) { if (v) engine.setValue(g, 'play', !engine.getValue(g, 'play')); };`;
            const fake = { id: 'mx:Prova Script', name: 'Prova Script (Mixxx)', source: 'mixxx', scripts: { files: [{ file: 'prova.js', prefix: 'ST' }], settings: {}, binds: [{ status: 0x9f, midino: 0x70, group: '[Channel1]', key: 'ST.play' }], sigs: [] } };
            A.pause();
            await sleep(150);
            br.launch(fake, [{ name: 'prova.js', text: ST, prefix: 'ST' }]);
            await waitFor(() => br.running || br.failed, 3000);
            midi.onMessage([0x9f, 0x70, 0x7f]); midi.onMessage([0x9f, 0x70, 0]);
            await sleep(300);
            const played = A.playing;
            await waitFor(() => seen.includes('[Prova] visto 1') && seen.some((s) => s.startsWith('[Prova] rete')), 2000);
            check('script di Mixxx: un tasto dello script fa partire il deck A e lo script vede il play di Dawnset', br.running && played && seen.includes('[Prova] visto 1'), { running: br.running, failed: br.failed, played, seen: seen.slice(0, 8) });
            check('script di Mixxx: gira chiuso (niente pagina, niente Node, niente rete)', seen.includes('[Prova] chiuso 1') && seen.includes('[Prova] rete 2'), { seen: seen.filter((s) => s.startsWith('[Prova]')) });
            br.stop();
            delete br.apply;
            A.pause();
            if (ipEntry) {
              const ip2 = midi.importMixxxText(await window.api.midi.readMixxx(ipEntry.file), ipEntry.file);
              const texts = await window.api.midi.readMixxxScripts(ipEntry.file, ip2.scripts.files.map((f) => f.file));
              const pre = new Map(ip2.scripts.files.map((f) => [f.file, f.prefix]));
              const sent2 = [];
              midi.allOuts = [{ name: 'DJControl Inpulse 300', send: (m) => sent2.push(m.join(' ')) }];
              midi.assoc['DJControl Inpulse 300'] = ip2.id;
              A.exitLoop();
              A.play();
              br.launch(ip2, texts.map((t) => ({ name: t.name, text: t.text, prefix: pre.get(t.name) || '' })));
              await waitFor(() => br.running || br.failed, 5000);
              await sleep(200);
              midi.onMessage([0x91, 0x09, 0x7f]); midi.onMessage([0x91, 0x09, 0]);   // LOOP IN del deck A: nello script, loop di 4 beat
              await sleep(300);
              const looped = A.loop.on && A.loop.beats === 4;
              check('Inpulse 300 con gli script veri di Mixxx: lo script parte, manda le luci e il suo LOOP IN fa un loop di 4 beat sul deck A', br.running && sent2.length > 0 && looped, { running: br.running, failed: br.failed, luci: sent2.length, loop: A.loop });
              br.stop();
              A.exitLoop();
              midi.allOuts = [];
              midi.deletePreset(ip2.id);
              delete midi.assoc['DJControl Inpulse 300'];
              midi.reset();
            }
          }
          A.play();
        }

        // ---- scratch ----
        const A = decks.A, chA = engine.channels.A;
        const hand = async (steps, dSec, ms = 15) => {
          let peak = 0;
          for (let i = 0; i < steps; i++) { A.scratchMove(dSec); await sleep(ms); peak = Math.max(peak, chA.level()); }
          return peak;
        };
        A.pause();
        await sleep(300);
        const s0 = A.time;
        check('scratch disponibile (brano caricato nel motore)', A.scratchStart(), { ready: A.scratch.ready });
        const fwdPeak = await hand(20, 0.03);                 // avanti, ~2x
        await sleep(150);
        const sFwd = A.time;
        await sleep(500);   // il livello mostrato impiega circa mezzo secondo a scendere
        const stillLvl = chA.level();                         // mano ferma: silenzio
        const backPeak = await hand(20, -0.02);               // indietro
        await sleep(150);
        const sBack = A.time;
        check('scratch avanti suona e sposta il brano', fwdPeak > 0.02 && sFwd - s0 > 0.4, { fwdPeak, moved: +(sFwd - s0).toFixed(3) });
        check('mano ferma = silenzio', stillLvl < 0.01, { stillLvl });
        check('scratch all\'indietro suona e torna indietro', backPeak > 0.02 && sFwd - sBack > 0.25, { backPeak, moved: +(sBack - sFwd).toFixed(3) });
        A.scratchEnd();
        await sleep(200);
        // la mano ha spostato il disco di 20×0,03 − 20×0,02 = +0,2 s
        check('in pausa il rilascio lascia il brano dove l\'hai portato', !A.scratching && !A.playing && Math.abs(A.time - (s0 + 0.2)) < 0.03, { t: +A.time.toFixed(3), atteso: +(s0 + 0.2).toFixed(3) });

        // taglio per verso (SCR): ◀ = si sente solo all'indietro, ▶ = solo in avanti
        const gateTest = async (mode) => {
          A.setScratchGate(mode);
          A.scratchStart();
          const fwd = await hand(15, 0.03);
          // il piatto che rallenta in avanti (udibile in ▶) lascia una coda sub-sonica nel filtro del canale:
          // si misura l'indietro solo quando il suono in avanti è finito
          await sleep(150);
          await waitFor(() => chA.level() < 0.002, 600);
          const rev = await hand(15, -0.03);
          A.scratchEnd();
          await sleep(100);
          return { fwd: +fwd.toFixed(4), rev: +rev.toFixed(4) };
        };
        // seek a deck fermo (hot cue, rilascio dello scratch): nessun "blip" sul canale
        let blip = 0;
        await sleep(150);
        A.seek(A.time + 2);
        for (let i = 0; i < 8; i++) { await sleep(15); blip = Math.max(blip, chA.level()); }
        check('seek a deck fermo senza blip', blip < 0.003, { blip });
        const gRev = await gateTest('rev');
        check('SCR ◀: avanti muto, indietro si sente', gRev.fwd < 0.01 && gRev.rev > 0.02, gRev);
        const gFwd = await gateTest('fwd');
        check('SCR ▶: avanti si sente, indietro muto', gFwd.fwd > 0.02 && gFwd.rev < 0.01, gFwd);
        const gBoth = await gateTest('both');
        check('SCR ⇄: si sente in entrambi i versi', gBoth.fwd > 0.02 && gBoth.rev > 0.02, gBoth);
        const gBtn = document.querySelector('#deck-A [data-a="scrgate"]');
        const labels = [];
        for (let i = 0; i < 3; i++) { gBtn.click(); await sleep(50); labels.push(gBtn.textContent); }
        check('pulsante SCR cicla ⇄ → ◀ → ▶ → ⇄', labels.join(' ') === 'SCR ◀ SCR ▶ SCR ⇄', labels);

        A.play();
        await sleep(600);
        A.scratchStart();
        await hand(10, -0.04);
        await hand(10, 0.04);
        A.scratchEnd();
        // la posizione del motore campionata ogni ~10 ms durante il rilascio: nessun salto
        let prevPos = engine.deck.A.pos, maxStep = 0;
        for (let i = 0; i < 70; i++) {
          await sleep(10);
          const p = engine.deck.A.pos;
          maxStep = Math.max(maxStep, Math.abs(p - prevPos));
          prevPos = p;
        }
        check('dopo lo scratch in play il brano riparte da solo', A.playing && !A.scratching && chA.level() > 0.05, { level: chA.level() });
        check('passaggio scratch → riproduzione senza salti', maxStep < 0.06, { maxStepMs: Math.round(maxStep * 1000) });

        sampler.trigger(0);
        await sleep(200);
        check('sampler suona', sampler.playing(0) && document.querySelector('.pad[data-i="0"]').classList.contains('playing'));
        // sampler a 16 pad: il pad 16 suona, e il modo (ONE → LOOP → HOLD → ONE) torna dopo tre passaggi
        check('sampler: 16 pad', sampler.pads.length === 16 && document.querySelectorAll('.pad').length === 16);
        {
          const m0 = sampler.pads[15].mode;
          sampler.cycleMode(15); sampler.cycleMode(15); sampler.cycleMode(15);
          check('sampler: il modo dei pad torna dopo tre passaggi', sampler.pads[15].mode === m0);
          sampler.trigger(15);
          await sleep(200);
          check('sampler: il pad 16 suona', sampler.playing(15));
          sampler.stop(15);
        }

        // ---- griglia flessibile: tempo che cambia a metà (128 → 120 BPM dal beat 32) ----
        {
          const d = decks.A, o = decks.B;
          check('griglia: brano a tempo costante → griglia fissa', !d.flex && d.anchors.length === 0, { punti: d.anchors.length, trovati: d.detectedAnchors && d.detectedAnchors.length });
          const saved = { bpm: d.bpm, offset: d.offset, anchors: [] };
          const off = d.offset, l1 = 60 / 128, l2 = 60 / 120, tChange = off + 32 * l1;
          d.applyGrid({ bpm: 128, offset: off, anchors: [{ b: 0, t: off }, { b: 32, t: tChange }, { b: 64, t: tChange + 32 * l2 }] });
          check('griglia flessibile: tempo locale 128 prima del cambio e 120 dopo', d.flex && Math.abs(d.localBpm(off + 10 * l1) - 128) < 1e-6 && Math.abs(d.localBpm(tChange + 5 * l2) - 120) < 1e-6,
            { prima: d.localBpm(off + 10 * l1), dopo: d.localBpm(tChange + 5 * l2) });
          d.pause();
          d.seek(tChange + 4 * l2 + 0.05);
          await sleep(200);
          d.quantize = true;
          if (d.loop.on) d.exitLoop();
          d.autoLoop(4);
          const loopLen = d.loop.out - d.loop.in;
          check('griglia flessibile: loop di 4 beat con il tempo del tratto (4 × 0,5 s)', Math.abs(d.loop.in - (tChange + 4 * l2)) < 0.002 && Math.abs(loopLen - 4 * l2) < 0.002, { in: +d.loop.in.toFixed(4), len: +loopLen.toFixed(4) });
          d.exitLoop();
          check('griglia flessibile: QUANTIZE sui beat del secondo tratto', Math.abs(d.quantizeTime(tChange + 8 * l2 + 0.1) - (tChange + 8 * l2)) < 1e-6);
          // SYNC: lo slave segue il tempo locale del master, che cambia lungo il brano
          sync.setMaster('A');
          sync.engage(o);
          sync.update();
          const s2 = [d.effBpm, o.effBpm];
          d.seek(off + 12 * l1);
          await sleep(200);
          sync.update();
          const s1 = [d.effBpm, o.effBpm];
          check('SYNC con griglia flessibile: lo slave segue il master quando il tempo passa da 120 a 128',
            Math.abs(s2[0] - s2[1]) < 0.05 && Math.abs(s1[0] - s1[1]) < 0.05 && Math.abs(s1[0] / s2[0] - 128 / 120) < 1e-3,
            { tratto120: s2.map((v) => +v.toFixed(2)), tratto128: s1.map((v) => +v.toFixed(2)) });
          sync.disengage(o);
          o.setPitch(0);
          // PIN (a deck fermo): il beat più vicino va sulla posizione attuale (30 ms dopo il beat 10)
          d.seek(off + 10 * l1 + 0.03);
          await sleep(250);
          const pinAt = d.time, nBefore = d.anchors.length;
          const pinned = d.pinGrid();
          const p10 = d.anchors.find((a) => a.b === 10);
          // schermata con tutte le novità: griglia flessibile (punto fissato al centro), STEMS e sequencer
          document.querySelector('.ptab[data-view="sequencer"]').click();
          await waitFor(() => d.stems.state === 'ready', 60000);
          await sleep(300);
          await shot('09-stems-flex-sequencer');
          document.querySelector('.ptab[data-view="sampler"]').click();
          check('PIN: il beat 10 va esattamente sulla posizione', pinned && d.anchors.length === nBefore + 1 && p10 && Math.abs(p10.t - pinAt) < 1e-9 && Math.abs(d.beatsAfter(off, 10) - pinAt) < 1e-6,
            { punti: d.anchors.length, beat10: p10, pos: pinAt });
          d.unpinGrid();
          check('UNPIN: tolto il punto più vicino', d.anchors.length === nBefore && !d.anchors.some((a) => a.b === 10));
          check('griglia salvata nella libreria', Array.isArray(d.track.grid) && d.track.grid.length === nBefore);
          await sleep(100);
          check('pulsante FLEX acceso e tempo locale nel deck', document.querySelector('#deck-A .bpm-tools .flex').classList.contains('on') && /FLEX/.test(document.querySelector('#deck-A .bpm-orig').textContent));
          d.setFlex(false);
          check('FLEX spento: griglia fissa con il tempo del punto (128)', !d.flex && d.bpm === 128, { bpm: d.bpm });
          d.applyGrid(saved);
          d.play();
        }

        // ---- STEMS: separazione vera (Demucs sulla scheda video) e parti accese/spente nel motore ----
        if (app.stemsAvailable) {
          const d = decks.A, ch = engine.channels.A;
          d.seek(5);
          if (!d.playing) d.play();
          const tSep = performance.now();
          d.separateStems();
          await sleep(100);
          check('STEMS: separazione avviata (avanzamento sul pulsante)', d.stems.state === 'busy' || d.stems.state === 'ready', d.stems.state);
          await waitFor(() => d.stems.state === 'ready' || d.stems.state === 'error', 120000);
          check('STEMS: brano separato in voce, strumenti, basso, batteria', d.stems.state === 'ready', { stato: d.stems.state, errore: d.stems.error, secondi: +((performance.now() - tSep) / 1000).toFixed(1) });
          if (d.stems.state === 'ready') {
            const levelOver = async (ms) => { let m = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { await sleep(20); m = Math.max(m, ch.level()); } return m; };
            const full = await levelOver(400);
            for (let i = 0; i < 4; i++) d.toggleStem(i);
            await sleep(250);
            const none = await levelOver(400);
            d.soloStem(3);
            await sleep(250);
            const drums = await levelOver(400);
            const lit = [...document.querySelectorAll('#deck-A .stem.on')].map((b) => b.textContent);
            d.soloStem(3);   // già da sola: si riaccendono tutte
            await sleep(250);
            const back = await levelOver(400);
            check('STEMS: tutte spente = silenzio, solo DRUMS = la batteria, poi di nuovo il brano intero',
              full > 0.05 && none < 0.002 && drums > 0.03 && lit.join() === 'DRUMS' && back > full * 0.8 && d.stems.on.every(Boolean),
              { full: +full.toFixed(3), none: +none.toFixed(4), drums: +drums.toFixed(3), back: +back.toFixed(3), lit });
            // effetto della sola batteria, dai comandi veri sotto DRUMS: HIGH PASS al massimo toglie la cassa
            const cell = document.querySelectorAll('#deck-A .stemfx')[3], sel = cell.querySelector('select'), btn = cell.querySelector('button'), was = { ...d.stemFx[3] };
            sel.value = '3'; sel.dispatchEvent(new Event('change'));
            d.setStemFx(3, { amt: 1 });
            d.soloStem(3);
            btn.click(); await sleep(400);
            const fxOn = await levelOver(600), litFx = document.querySelectorAll('#deck-A .stemfx button.on').length;
            await shot('08-stems-effetti');
            btn.click(); await sleep(400);
            const fxOff = await levelOver(600);
            d.soloStem(3);
            check('STEMS: effetto della sola batteria acceso e spento dai comandi sotto DRUMS',
              fxOn < fxOff * 0.7 && fxOff > drums * 0.6 && litFx === 1 && !d.stemFx[3].on, { fxOn: +fxOn.toFixed(3), fxOff: +fxOff.toFixed(3), litFx });
            // SHIFT + manopola: cambia la durata, non la quantità (Maiusc + rotella, poi il tasto SHIFT del deck)
            sel.value = '9'; sel.dispatchEvent(new Event('change'));   // DELAY, 1/2 beat
            const dial = cell.querySelector('.knob-dial'), wheel = (o) => dial.dispatchEvent(new WheelEvent('wheel', { cancelable: true, ...o }));
            const beatsNow = () => engine.params.get('A.sfx3.beats'), amt9 = d.stemFx[3].amt, seen = [beatsNow()];
            wheel({ deltaX: -100, shiftKey: true }); seen.push(beatsNow());
            document.querySelector('#deck-A [data-a="shift"]').click(); wheel({ deltaY: -100 }); seen.push(beatsNow());
            const amtSame = d.stemFx[3].amt === amt9, lbl = document.querySelector('#deck-A .stemfx-lbl').textContent;
            await shot('08-stems-durata');
            for (let i = 0; i < 9; i++) wheel({ deltaX: -100, shiftKey: true });
            seen.push(beatsNow());
            wheel({ deltaY: 100 });
            check('STEMS: SHIFT + manopola cambia la durata dell\'effetto (½ → ¾ → 1 … massimo 4 beat), senza SHIFT la quantità',
              seen.join() === '0.5,0.75,1,4' && amtSame && /DRUMS\s1 beat/.test(lbl) && d.stemFx[3].amt < amt9 && beatsNow() === 4, { seen, lbl });
            d.stepStemFxBeats(3, 0);

            // effetti STEMS dalle console: pad dell'XDJ-RX3 (SHIFT + BEAT JUMP), comandi da assegnare, manopola MIDI, Hercules Mk1
            {
              const { midi, hidMk1: hm, keymap } = app, { loadStemFx } = await import('./deck.js'), F = d.stemFx, start = loadStemFx('A');
              for (let i = 0; i < 4; i++) d.setStemFx(i, { type: 9, amt: 0.5, on: false });   // DELAY, ½ beat
              const prevMap = midi.activeId, ui = app.deckUIs.A;
              midi.loadRx3();
              const rx = (ch, n) => { midi.onMessage([0x90 + ch, n, 127]); midi.onMessage([0x90 + ch, n, 0]); };
              rx(0, 41); const mode = ui.mode;
              rx(5, 112); const on1 = F[0].on;                       // pad 1: VOCAL ON
              rx(5, 117); const next2 = F[1].type;                   // pad 6: INST effetto successivo
              rx(5, 125); const back2 = F[1].type;                   // SHIFT + pad 6: precedente
              rx(5, 122); const beats3 = F[2].beats[9];              // SHIFT + pad 3: BASS durata successiva
              await sleep(100);
              const pads = [...document.querySelectorAll('#deck-A .dpad')], padTxt = pads.map((p) => p.textContent).join(), lit = pads.filter((p) => p.classList.contains('on')).length;
              await shot('08-stems-pad');
              rx(5, 112);
              check('STEMS FX dai pad dell\'XDJ-RX3: ON/OFF, effetto successivo e precedente, durata',
                mode === 'stemfx' && on1 && next2 === 10 && back2 === 9 && beats3 === 0.75 && !F[0].on && lit === 1 && padTxt === 'VOCAL,INST,BASS,DRUMS,DELAY,DELAY,DELAY,DELAY', { mode, on1, next2, back2, beats3, lit, padTxt });
              rx(0, 34);                                              // HOT CUE
              midi.activeId = prevMap;

              const h = keymap.handlers, key = { shiftKey: false }, sh = { shiftKey: true };
              h['A.stem4fx'](key); const kOn = F[3].on; h['A.stem4fx'](key);
              h['A.stem4fxNext'](key); const kNext = F[3].type; h['A.stem4fxNext'](sh);
              h['A.stem4fxBeat'](key); const kBeat = F[3].beats[9]; h['A.stem4fxBeat'](sh);
              midi.pickup.delete('A.stem4fxAmt');
              midi.dispatch('A.stem4fxAmt', false, 127, 0, 'prova'); const mAmt = F[3].amt;
              midi.shift.A = true; midi.dispatch('A.stem4fxAmt', false, 0, 0, 'prova'); midi.shift.A = false;
              const mBeat = F[3].beats[9], mKeep = F[3].amt;
              midi.dispatch('A.stem4fxAmt', false, 2, 0, 'prova'); const noJump = F[3].amt;   // la manopola è lontana: non salta
              midi.dispatch('A.stem4fxAmt', false, 126, 0, 'prova'); const caught = F[3].amt;
              check('STEMS FX da tasti e manopole assegnabili: ON/OFF, effetto, durata; SHIFT + manopola = durata, poi nessun salto',
                kOn && !F[3].on && kNext === 10 && F[3].type === 9 && kBeat === 0.75 && mAmt === 1 && mBeat === 1 / 16 && mKeep === 1 && noJump === 1 && Math.abs(caught - 126 / 127) < 1e-6,
                { kOn, kNext, kBeat, mAmt, mBeat, mKeep, noJump, caught });

              const btn1 = (id, pressed) => hm.handle({ id, type: 'button', pressed }), tap = (id) => { btn1(id, true); btn1(id, false); };
              const layer0 = hm.layer.A, trim0 = app.controls['A.trim'].value;
              hm.layer.A = 'loop'; hm.part.A = 0; tap('A.layer');
              const hLayer = hm.layer.A;
              tap('A.k1'); const hPart = hm.part.A;                     // VOCAL → INST
              tap('A.k2'); const hNext = F[1].type;
              tap('A.k3'); const hOn = F[1].on; tap('A.k3');
              hm.handle({ id: 'A.trim', type: 'rel', delta: 16 }); const hAmt = F[1].amt;
              btn1('A.k1', true); hm.handle({ id: 'A.trim', type: 'rel', delta: 4 }); btn1('A.k1', false);
              const hBeat = F[1].beats[10];                             // PING PONG: ¾ → 1
              await sleep(100);
              const picked = document.querySelector('#deck-A .stemfx.picked select');
              check('STEMS FX dalla Hercules Mk1: parte, effetto, ON/OFF, GAIN = quantità, primo tasto + GAIN = durata',
                hLayer === 'fx' && hPart === 1 && hNext === 10 && hOn && !F[1].on && hAmt === 0.75 && hBeat === 1 && hm.part.A === 1 && app.controls['A.trim'].value === trim0 && picked && picked.dataset.sfxType === '1',
                { hLayer, hPart, hNext, hOn, hAmt, hBeat, part: hm.part.A });
              tap('A.layer');
              const cycle = hm.layer.A; hm.layer.A = layer0;

              const again = loadStemFx('A');   // quello che si rilegge alla riapertura
              check('STEMS FX: tipo, quantità e durata salvati (l\'ON/OFF no); la Mk1 torna agli hot cue',
                cycle === 'cue' && again.every((s, i) => s.type === F[i].type && s.amt === F[i].amt && !s.on && s.beats.join() === F[i].beats.join()) && again[1].type === 10 && again[1].beats[10] === 1, { again: again.map((s) => [s.type, s.amt]) });
              start.forEach((s, i) => { F[i].beats = s.beats; d.setStemFx(i, { type: s.type }); app.controls[`A.stem${i + 1}fxAmt`].set(s.amt); });
            }
            sel.value = was.type; sel.dispatchEvent(new Event('change')); d.setStemFx(3, was);
          }
        } else console.log('[selftest] STEMS: motore non installato, prove saltate');

        // ---- SEQUENCER ----
        {
          const q = app.sequencer;
          document.querySelector('.ptab[data-view="sequencer"]').click();
          check('pannello SEQUENCER visibile con 8 righe × 16 passi', !document.getElementById('sequencer').classList.contains('hidden') && document.querySelectorAll('#sequencer .seq-cell').length === 128);
          q.setSource('int');
          q.setBpm(120);
          q.selectSlot(0);
          q.setPlaying(true);
          await sleep(100);
          // a 120 BPM i sedicesimi sono 8 al secondo: si contano i passi avanzati (anche oltre il giro di 16)
          // rispetto al tempo trascorso, letti dallo stato del motore
          const samples = [];
          const t0 = performance.now();
          while (performance.now() - t0 < 2000) { await sleep(15); samples.push([performance.now(), engine.seqStep]); }
          let adv = 0, maxGap = 0;
          for (let i = 1; i < samples.length; i++) {
            const dt = (samples[i][0] - samples[i - 1][0]) / 1000, want = dt * 8;
            let ds = samples[i][1] - samples[i - 1][1];
            ds += 16 * Math.round((want - ds) / 16);
            adv += ds;
            maxGap = Math.max(maxGap, dt);
          }
          const secs = (samples[samples.length - 1][0] - samples[0][0]) / 1000;
          check('SEQUENCER: i passi avanzano a 8 sedicesimi al secondo (tempo interno 120)', samples.every((s) => s[1] >= 0) && Math.abs(adv - secs * 8) <= 1.5,
            { passi: adv, attesi: +(secs * 8).toFixed(1), pausaMassimaMs: Math.round(maxGap * 1000) });
          const cell = document.querySelector('#sequencer .seq-row[data-r="5"] .seq-cell[data-s="3"]');
          const had = !!(q.pattern[5] & 8);
          cell.click();
          check('SEQUENCER: click su un passo lo accende e lo spegne', !!(q.pattern[5] & 8) !== had && cell.classList.contains('on') !== had);
          cell.click();
          q.setSource('master');
          await sleep(150);
          check('SEQUENCER agganciato al MASTER: stesso tempo del deck A', q.clockFrom === 'A' && Math.abs(q.liveBpm - decks.A.effBpm) < 0.01 && engine.params.get('seq.src') === 0, { from: q.clockFrom, bpm: q.liveBpm, deck: decks.A.effBpm });
          await shot('08-sequencer');
          q.setPlaying(false);
          await sleep(150);
          check('SEQUENCER fermo', engine.seqStep === -1 && !document.querySelector('#sequencer .seq-cell.now'));
          document.querySelector('.ptab[data-view="sampler"]').click();
        }

        // ---- AUTOMIX: un passaggio breve A → B con lo scambio dei bassi (strutture forzate: i brani di prova
        // hanno i bassi dall'inizio alla fine) ----
        {
          const C = app.controls, am = app.automix;
          decks.A.pause(); decks.B.pause();
          for (const d of [decks.A, decks.B]) if (d.sync) sync.disengage(d);
          for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
          if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(300);
          const bassOut = Math.ceil(beatA() / 4) * 4 + 24;
          const seen = {};
          const off = am.on('step', (s) => {
            if (s.control === 'play' && s.deck === 'B' && !seen.play) {
              seen.play = true;
              setTimeout(() => { seen.phase = sync.phaseError(decks.B, decks.A); }, 1000);
            }
          });
          const run = am.runTransition('A', tB, 'mix', { a: { bassOut }, b: { bassIn: 16 }, bars: 4, stems: false });
          await waitFor(() => am.script, 15000);
          check('automix: passaggio pianificato con lo scambio dei bassi', am.active && am.script && am.script.style === 'bassSwap',
            am.script && { style: am.script.style, start: am.script.start, cue: am.script.cue, now: beatA() });
          await waitFor(() => am.clock >= 12.5, 30000);
          check('automix: bassi scambiati (A senza bassi, B con i bassi)', C['A.low'].value === -1 && C['B.low'].value === 0, { a: C['A.low'].value, b: C['B.low'].value });
          check('automix: fader B arriva al livello di A', Math.abs(C['B.fader'].value - 0.9) < 0.02, C['B.fader'].value);
          const res = await run;
          off();
          check('automix: B parte a tempo (errore di fase < 20 ms)', seen.phase != null && Math.abs(seen.phase) < 0.02, seen.phase);
          check('automix: passaggio completato', res === 'done' && !am.active, res);
          check('automix: A in pausa, B master senza SYNC', !decks.A.playing && decks.B.playing && sync.master === decks.B && !decks.B.sync,
            { aPlaying: decks.A.playing, bPlaying: decks.B.playing, master: sync.master && sync.master.id, bSync: decks.B.sync });
          check('automix: EQ e fader di A tornati normali', C['A.low'].value === 0 && Math.abs(C['A.fader'].value - 0.9) < 0.02, { low: C['A.low'].value, fader: C['A.fader'].value });
          decks.B.pause();
        }

        // ---- MIXA ORA: il passaggio previsto lontano comincia all'inizio della prossima frase di A ----
        {
          const C = app.controls, am = app.automix, nowBtn = document.querySelector('.mx-automix .am-now');
          const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'bloccato')]);
          decks.A.pause(); decks.B.pause();
          for (const d of [decks.A, decks.B]) if (d.sync) sync.disengage(d);
          for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
          if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
          if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(300);
          const run = am.runTransition('A', tB, 'mix', { a: { bassOut: Math.ceil(beatA() / 4) * 4 + 128 }, b: { bassIn: 16 }, bars: 4, stems: false });
          await waitFor(() => am.script, 15000);
          await sleep(200);   // il tasto si accende al disegno dopo
          const start0 = am.script && am.script.start.beat, can = am.canMixNow, btnOn = !!nowBtn && !nowBtn.disabled;
          const pressedAt = beatA();
          if (btnOn) nowBtn.click(); else am.mixNow();
          const s = am.script;
          const prepAt = s ? s.start.beat + Math.min(...s.steps.map((x) => x.at)) : null;
          check('MIXA ORA: attivo mentre il passaggio aspetta', can && btnOn, { can, btnOn, start0, now: pressedAt });
          check('MIXA ORA: il passaggio comincia prima, all\'inizio di una frase, dopo la preparazione',
            !!s && s.start.beat < start0 && s.info.soon === 'phrase' && prepAt >= pressedAt - 0.5 && s.start.beat - pressedAt <= 32 + 8 + 4,
            s && { start0, start: s.start.beat, soon: s.info.soon, prepAt, pressedAt });
          // premuto: lampeggia con il conto alla rovescia (m:ss), sempre più in fretta, poi "MIX IN CORSO"
          await sleep(150);
          const cd = () => { const m = /^MIXA ORA (\d+):(\d\d)$/.exec(nowBtn.textContent); return m ? +m[1] * 60 + +m[2] : null; };
          const cd0 = cd(), paces = [];
          const t0 = performance.now();
          while (am.clock < 0.5 && performance.now() - t0 < 40000) {
            const p = ['p-slow', 'p-mid', 'p-fast', 'p-mix'].find((k) => nowBtn.classList.contains(k));
            if (p && paces[paces.length - 1] !== p) paces.push(p);
            await sleep(100);
          }
          const secs0 = s && ((s.start.beat - beatA()) * 60) / decks.A.effBpm + (performance.now() - t0) / 1000;
          check('MIXA ORA: premuto lampeggia con il conto alla rovescia fino all\'inizio del passaggio',
            nowBtn.classList.contains('on') && cd0 != null && Math.abs(cd0 - secs0) <= 2, { cd0, secs0, text: nowBtn.textContent });
          check('MIXA ORA: il lampeggio accelera verso l\'inizio', /^(p-slow,)?(p-mid,)?p-fast(,p-mix)?$/.test(paces.join()), { paces });
          await sleep(200);
          check('MIXA ORA: spento a passaggio cominciato', !am.canMixNow && (!nowBtn || nowBtn.disabled), { can: am.canMixNow, clock: am.clock });
          check('MIXA ORA: a passaggio in corso lampeggia velocissimo e lo dice',
            nowBtn.classList.contains('on') && nowBtn.classList.contains('p-mix') && nowBtn.textContent === 'MIX IN CORSO', { cls: nowBtn.className, text: nowBtn.textContent });
          const res = await within(run, 40000);
          check('MIXA ORA: passaggio completato', res === 'done' && !decks.A.playing && decks.B.playing, { res, a: decks.A.playing, b: decks.B.playing });
          await sleep(150);
          check('MIXA ORA: a passaggio finito il tasto torna normale', !nowBtn.classList.contains('on') && nowBtn.textContent === 'MIXA ORA', { cls: nowBtn.className, text: nowBtn.textContent });
          decks.B.pause();
        }

        // ---- AUTOMIX con gli STEMS: B entra con la sola batteria, poi gli strumenti; allo scambio voce e basso
        // passano da A a B; a fine passaggio A torna intero ----
        if (app.stemsAvailable) {
          const C = app.controls, am = app.automix;
          decks.A.pause(); decks.B.pause();
          for (const d of [decks.A, decks.B]) if (d.sync) sync.disengage(d);
          for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
          if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
          if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
          for (const d of [decks.A, decks.B]) d.separateStems();
          await waitFor(() => [decks.A, decks.B].every((d) => d.stems.state === 'ready' || d.stems.state === 'error'), 180000);
          const ready = [decks.A, decks.B].every((d) => d.stems.state === 'ready');
          check('automix STEMS: parti pronte su tutti e due i deck', ready, { A: decks.A.stems.state, B: decks.B.stems.state });
          if (ready) {
            const parts = (d) => d.stems.on.map(Number).join('');
            const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
            decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
            decks.A.play();
            await sleep(300);
            const bassOut = Math.ceil(beatA() / 4) * 4 + 24;
            const run = am.runTransition('A', tB, 'mix', { a: { bassOut }, b: { bassIn: 16 }, bars: 4, style: 'stems' });
            await waitFor(() => am.script, 15000);
            check('automix STEMS: con le parti pronte lo stile è STEMS', am.script && am.script.style === 'stems', am.script && am.script.style);
            // 4 battute = 16 battiti: strumenti di B a 4, scambio a 8, fine a 16
            await waitFor(() => am.clock >= 1, 30000);
            const p1 = parts(decks.B);
            await waitFor(() => am.clock >= 5, 30000);
            const p2 = parts(decks.B);
            await waitFor(() => am.clock >= 9, 30000);
            const p3 = `${parts(decks.A)},${parts(decks.B)}`;
            const res = await run;
            check('automix STEMS: B solo batteria, poi con gli strumenti; allo scambio A perde voce e basso e B le ha tutte',
              p1 === '0001' && p2 === '0101' && p3 === '0101,1111', { p1, p2, p3 });
            check('automix STEMS: a fine passaggio A ha di nuovo tutte le parti', res === 'done' && parts(decks.A) === '1111', { res, A: parts(decks.A) });
            decks.B.pause();
          }
        }

        // ---- AUTOMIX, menu Stile e stili senza sovrapposizione: frenata e partenza, taglio secco, backspin,
        // loop che si stringe (A si chiude all'uno della battuta, B parte da lì al suo tempo) ----
        {
          const C = app.controls, am = app.automix, sel = document.querySelector('.am-style');
          check('automix: menu Stile con i 14 stili e Auto', sel && [...sel.options].map((o) => o.value).join()
            === 'classic,auto,stems,brake,cut,backspin,loopRoll,introLoop,loopFilter,scratchIn,scratchOut,reverbOut,rollEcho,noiseRise,flanger',
            sel && [...sel.options].map((o) => o.value));
          sel.value = 'cut'; sel.dispatchEvent(new Event('change'));
          check('automix: lo stile scelto nel menu passa all\'automix', am.style === 'cut', am.style);
          sel.value = 'classic'; sel.dispatchEvent(new Event('change'));
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          for (const k of ['brake', 'cut', 'backspin', 'loopRoll']) {
            decks.A.pause(); decks.B.pause();
            for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
            for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
            if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
            if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
            decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
            decks.A.play();
            await sleep(300);
            const bassOut = Math.ceil(beatA() / 4) * 4 + (k === 'loopRoll' ? 24 : 12);
            const seen = { loops: [] };
            const off = am.on('step', (s) => {
              if (s.control === 'loop') { if (!seen.loopT) seen.loopT = performance.now(); setTimeout(() => seen.loops.push(decks.A.loop.on && decks.A.loop.beats), 50); }
              if (s.control === 'backspin') setTimeout(() => { seen.spin = { aPlaying: decks.A.playing, aEngine: engine.deck.A.playing }; }, 100);
              if ((s.control === 'play' || s.control === 'spinUp') && s.deck === 'B' && !seen.drop) {
                seen.drop = performance.now();
                seen.bpmA = decks.A.effBpm;
                seen.b0 = decks.B.time;
                setTimeout(() => {
                  seen.at = { aPlaying: decks.A.playing, bPlaying: decks.B.playing, aFader: C['A.fader'].value, bFader: C['B.fader'].value, aLoop: decks.A.loop.on };
                }, 150);
                const bar = (4 * 60) / decks.A.effBpm;
                setTimeout(() => { seen.bMoved = decks.B.time - seen.b0; seen.bar = bar; }, bar * 1000 + 300);
              }
            });
            const run = am.runTransition('A', tB, 'mix', { a: { bassOut }, b: { bassIn: 16 }, style: k });
            await waitFor(() => am.script, 15000);
            check(`automix ${k}: stile scelto`, am.script && am.script.style === k, am.script && am.script.style);
            const res = await run;
            await waitFor(() => seen.bMoved != null, 5000);   // lo spostamento di B si misura una battuta (+0,3 s) dopo l'uno
            off();
            const at = seen.at || {};
            check(`automix ${k}: all'uno B suona a volume pieno e A è giù o fermo`,
              at.bPlaying && Math.abs(at.bFader - 0.9) < 0.02 && (k === 'brake' ? !at.aPlaying : at.aFader === 0) && !at.aLoop, at);
            if (k === 'brake') {
              // B parte da fermo: in una battuta più 0,3 s fa meno strada che a velocità piena (con la rampa, circa metà battuta in più)
              check('automix brake: B parte da fermo e accelera (meno strada della velocità piena)', seen.bMoved > 0.1 && seen.bMoved < 0.8 * (seen.bar + 0.3),
                { moved: seen.bMoved && +seen.bMoved.toFixed(2), bar: seen.bar && +seen.bar.toFixed(2) });
            } else if (k === 'cut') {
              check('automix cut: B a velocità piena da subito', seen.bMoved > 0.9 * (seen.bar + 0.3), { moved: seen.bMoved && +seen.bMoved.toFixed(2), bar: seen.bar && +seen.bar.toFixed(2) });
            } else if (k === 'backspin') {
              check('automix backspin: A gira all\'indietro prima dell\'uno', seen.spin && !seen.spin.aPlaying, seen.spin);
            } else {
              check('automix loopRoll: loop di 4, 2, 1, ½ battito', seen.loops.join() === '4,2,1,0.5', seen.loops);
              // dal primo loop all'uno passano 16 battiti veri: l'orologio conta anche i giri del loop
              const want = (16 * 60) / seen.bpmA, got = (seen.drop - seen.loopT) / 1000;
              check('automix loopRoll: B entra dopo 16 battiti di loop (±0,1 s)', Math.abs(got - want) < 0.1, { want: +want.toFixed(3), got: +got.toFixed(3) });
            }
            check(`automix ${k}: passaggio completato, A fermo e a posto, B master`, res === 'done' && !decks.A.playing && decks.B.playing && sync.master === decks.B
              && Math.abs(C['A.fader'].value - 0.9) < 0.02 && !decks.A.loop.on,
              { res, aPlaying: decks.A.playing, bPlaying: decks.B.playing, master: sync.master && sync.master.id, aFader: C['A.fader'].value });
            decks.B.pause();
          }
        }

        // ---- AUTOMIX, stili con loop, scratch ed effetti: loop dell'intro, loop e filtro, scratch d'entrata e d'uscita,
        // riverbero in uscita, roll ed eco, salita di rumore, passaggio con flanger ----
        {
          const C = app.controls, am = app.automix, bfx = engine.bfx;
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          for (const k of ['introLoop', 'loopFilter', 'scratchIn', 'scratchOut', 'reverbOut', 'rollEcho', 'noiseRise', 'flanger']) {
            decks.A.pause(); decks.B.pause();
            for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
            for (const ch of ['A', 'B']) { for (const b of ['hi', 'mid', 'low', 'color']) C[`${ch}.${b}`].set(0); C[`${ch}.fader`].set(0.9); }
            bfx.set({ on: false });
            if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
            if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
            decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
            decks.A.play();
            await sleep(300);
            const overlap = k === 'introLoop' || k === 'flanger';
            const bassOut = Math.ceil(beatA() / 4) * 4 + (overlap || k === 'loopFilter' || k === 'noiseRise' ? 24 : 12);
            const before = { color: engine.colorType, beatIdx: bfx.beatIdx };
            const seen = { fx: [], moved: 0 };
            let probe = null;
            const off = am.on('step', (s) => {
              if (s.control === 'fxOn') seen.fx.push({ type: bfx.type, beats: bfx.beats, ch: bfx.ch, on: bfx.on });
              if (s.control === 'scratch') {
                const d = decks[s.deck], p0 = engine.deck[s.deck].pos;
                seen.scratching = d.scratching;
                probe = setInterval(() => { seen.moved = Math.max(seen.moved, Math.abs(engine.deck[s.deck].pos - p0)); }, 10);
              }
              if (s.control === 'scratchEnd') { clearInterval(probe); seen.cue = timeAt(decks.B.grid, am.script.cue.beat); }
              if (s.deck === 'B' && ['play', 'scratchEnd'].includes(s.control) && !seen.drop) {
                seen.drop = performance.now();
                seen.color = { type: engine.colorType, a: C['A.color'].value };
                setTimeout(() => {
                  seen.at = { bPlaying: decks.B.playing, bFader: C['B.fader'].value, aFader: C['A.fader'].value, aPlaying: decks.A.playing,
                    aLoop: decks.A.loop.on, bLoop: decks.B.loop.on && decks.B.loop.beats, bSync: decks.B.sync, bTime: decks.B.time };
                }, 600);
              }
            });
            const run = am.runTransition('A', tB, 'mix', { a: { bassOut }, b: { bassIn: 16 }, style: k, ...(overlap ? { bars: 4 } : {}) });
            await waitFor(() => am.script, 15000);
            check(`automix ${k}: stile scelto`, am.script && am.script.style === k, am.script && am.script.style);
            const res = await run;
            await waitFor(() => seen.at, 5000);
            off();
            clearInterval(probe);
            const at = seen.at || {};
            if (k === 'introLoop') {
              check('automix introLoop: B parte con SYNC in loop di 1 battuta', at.bPlaying && at.bLoop === 4 && at.bSync, at);
            } else if (k === 'flanger') {
              check('automix flanger: FLANGER su A dallo scambio dei bassi', seen.fx.length === 1 && seen.fx[0].type === 7 && seen.fx[0].ch === 0 && seen.fx[0].on && seen.fx[0].beats === 8, seen.fx);
            } else {
              check(`automix ${k}: all'uno B suona a volume pieno`, at.bPlaying && Math.abs(at.bFader - 0.9) < 0.02 && !at.aLoop, at);
            }
            if (k === 'loopFilter' || k === 'noiseRise') {
              const want = k === 'loopFilter' ? { type: 5, a: 0.8 } : { type: 4, a: 0.9 };
              check(`automix ${k}: COLOR FX ${want.type === 5 ? 'FILTER' : 'NOISE'} al massimo all'uno`, seen.color && seen.color.type === want.type && Math.abs(seen.color.a - want.a) < 0.02, seen.color);
            }
            if (k === 'scratchIn' || k === 'scratchOut') {
              check(`automix ${k}: il disco va avanti e indietro`, seen.scratching && seen.moved > 0.05, { scratching: seen.scratching, moved: +seen.moved.toFixed(3) });
            }
            if (k === 'scratchIn') {
              // lasciato il disco, B riparte dal suo primo battito: in 0,6 s fa poco meno di 0,6 s (il piatto prende velocità)
              const ran = at.bTime - seen.cue;
              check('automix scratchIn: lasciato il disco B parte dal suo primo battito', ran > 0.3 && ran < 0.65, { ran: ran && +ran.toFixed(3) });
            }
            if (k === 'scratchOut') check('automix scratchOut: A si ferma all\'uno', !at.aPlaying && Math.abs(at.aFader) < 0.02, at);
            if (k === 'reverbOut') check('automix reverbOut: REVERB su A', seen.fx.length === 1 && seen.fx[0].type === 4 && seen.fx[0].ch === 0 && seen.fx[0].on, seen.fx);
            if (k === 'rollEcho') {
              const got = seen.fx.map((f) => `${f.type}:${f.beats}`).join();
              check('automix rollEcho: SLIP ROLL ½, ¼, ⅛ poi ECHO ¾', got === '10:0.5,10:0.25,10:0.125,1:0.75' && seen.fx.every((f) => f.on && f.ch === 0), got);
            }
            if (seen.fx.length) check(`automix ${k}: effetto spento e lunghezza del BEAT FX come prima`, !bfx.on && bfx.beatIdx === before.beatIdx, { on: bfx.on, beatIdx: bfx.beatIdx, before: before.beatIdx });
            check(`automix ${k}: passaggio completato, A fermo e a posto, B master, COLOR FX come prima`, res === 'done' && !decks.A.playing && decks.B.playing && sync.master === decks.B
              && Math.abs(C['A.fader'].value - 0.9) < 0.02 && C['A.color'].value === 0 && !decks.A.loop.on && !decks.B.loop.on && engine.colorType === before.color && !decks.B.scratching,
            { res, aPlaying: decks.A.playing, bPlaying: decks.B.playing, master: sync.master && sync.master.id, aFader: C['A.fader'].value, color: engine.colorType, bLoop: decks.B.loop.on });
            decks.B.pause();
          }
        }

        // ---- AUTOMIX sulla playlist: un brano illeggibile in mezzo si salta; a fine playlist si spegne ----
        {
          const am = app.automix;
          decks.A.pause(); decks.B.pause();
          const [bad] = library.addPaths([`${cfg.tracks[0]}.manca.wav`]);
          const pl = library.createPlaylist('Automix prova');
          library.addToPlaylist(pl, [tA.id, bad.id, tB.id]);
          library.setSource(pl.id);
          const test = { bars: 2, a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 16 }), b: { bassIn: 16 } };
          let statusText = '';
          const offStep = am.on('step', () => { statusText = statusText || document.querySelector('.am-status').textContent; });
          document.querySelector('.am-mode').value = 'mix';
          // stile Auto, scelto dal menu come farebbe l'utente (poi si rimette quello di prima)
          const styleSel = document.querySelector('.am-style'), prevStyle = styleSel.value;
          const hasAuto = [...styleSel.options].some((o) => o.value === 'auto');
          styleSel.value = 'auto'; styleSel.dispatchEvent(new Event('change'));
          check('automix: nel menu Stile c\'è Auto', hasAuto && am.style === 'auto', { hasAuto, style: am.style });
          // menu Battute: Auto, 4, 8, 16, 32, 64; la scelta passa all'automix e resta salvata; Auto = null
          {
            const barsSel = document.querySelector('.mx-automix .am-bars');
            const opts = barsSel ? [...barsSel.options].map((o) => o.value).join() : null;
            barsSel.value = '8'; barsSel.dispatchEvent(new Event('change'));
            const picked = am.barsPref, saved = localStorage.getItem('ds.automixBars');
            barsSel.value = ''; barsSel.dispatchEvent(new Event('change'));
            check('automix: menu Battute (Auto, 4, 8, 16, 32, 64): la scelta arriva all\'automix e resta salvata',
              opts === ',4,8,16,32,64' && picked === 8 && saved === '8' && am.barsPref === null, { opts, picked, saved, after: am.barsPref });
          }
          const run = am.start('mix', test);
          check('automix: pulsante AUTOMIX acceso', await waitFor(() => document.querySelector('.am-btn').classList.contains('on'), 5000));
          check('automix: il pulsante AUTOMIX lampeggia mentre è attivo', getComputedStyle(document.querySelector('.am-btn')).animationName === 'blink',
            getComputedStyle(document.querySelector('.am-btn')).animationName);
          await sleep(100);   // il pulsante si ridisegna al fotogramma successivo (via il lampeggio veloce del passaggio di prima)
          check('automix: prima del passaggio il pulsante lampeggia lento', getComputedStyle(document.querySelector('.am-btn')).animationDuration === '1s',
            getComputedStyle(document.querySelector('.am-btn')).animationDuration);
          const reachedB = await waitFor(() => am.script && am.script.to === 'B' && decks.B.track === tB, 60000);
          check('automix: salta il brano illeggibile e passa al successivo', reachedB, { bTrack: decks.B.track && decks.B.track.title });
          // Auto ha scelto uno stile e la riga di stato lo dice; il punto del passaggio è segnato in azzurro sulla
          // panoramica del brano che esce (il colore del tasto AUTOMIX acceso) e sul brano che entra
          {
            const sc = am.script, mk = sc && am.marksFor(sc.from), mkB = sc && am.marksFor(sc.to);
            await sleep(80);   // un fotogramma
            const st = document.querySelector('.am-status').textContent;
            check('automix Auto: stile scelto e scritto nella riga di stato', !!sc && !!sc.info.auto && /stile: Auto → /.test(st), { auto: sc && sc.info.auto, style: sc && sc.style, st });
            const d = sc && decks[sc.from], cv = document.querySelector(`#deck-${sc && sc.from} canvas.overview`);
            const px = mk && cv ? [...cv.getContext('2d').getImageData(Math.round((mk.point / d.duration) * cv.width), 1, 1, 1).data] : null;
            const accent = getComputedStyle(document.querySelector('.am-btn')).backgroundColor;
            check('automix: punto del passaggio segnato sulla panoramica, nel colore del tasto AUTOMIX',
              !!mk && mk.from <= mk.point && mk.point <= mk.to && mk.point > d.time && !!mkB && !!px && Math.abs(px[0] - 34) + Math.abs(px[1] - 211) + Math.abs(px[2] - 238) < 30 && accent === 'rgb(34, 211, 238)',
              { mk, mkB, px, accent, t: d && d.time });
          }
          // conto alla rovescia sul pulsante (m:ss) fino all'inizio del passaggio
          const amBtn = document.querySelector('.am-btn');
          const counted = await waitFor(() => /^AUTOMIX \d+:\d\d$/.test(amBtn.textContent), 30000);
          const amCd = amBtn.textContent, cdM = /(\d+):(\d\d)$/.exec(amCd), cdLeft = am.secsToStart;
          check('automix: il pulsante AUTOMIX mostra il conto alla rovescia al passaggio',
            counted && !!cdM && cdLeft > 0 && Math.abs(+cdM[1] * 60 + +cdM[2] - cdLeft) <= 1.5, { amCd, cdLeft });
          const fastBlink = await waitFor(() => document.querySelector('.am-btn').classList.contains('mixing')
            && getComputedStyle(document.querySelector('.am-btn')).animationDuration === '0.4s', 60000);
          check('automix: durante il passaggio il pulsante lampeggia veloce', fastBlink,
            getComputedStyle(document.querySelector('.am-btn')).animationDuration);
          // sulla forma d'onda grande del brano che esce: lo stile e la mossa del momento, nel colore del tasto AUTOMIX
          {
            const sc = am.script, mk = sc && am.marksFor(sc.from);
            await sleep(60);
            const el = sc && document.querySelector(`#wave-${sc.from}`), cv = el && (el.tagName === 'CANVAS' ? el : el.querySelector('canvas'));
            const dpr = window.devicePixelRatio || 1;
            const px = cv ? [...cv.getContext('2d').getImageData(Math.round(28 * dpr), Math.round(8 * dpr), 1, 1).data] : null;
            check('automix: sulla forma d\'onda lo stile (Auto → …) e la mossa del momento, in azzurro',
              !!mk && /^Auto → /.test(mk.label) && !!mk.move && !!px && Math.abs(px[0] - 34) + Math.abs(px[1] - 211) + Math.abs(px[2] - 238) < 30,
              { label: mk && mk.label, move: mk && mk.move, px });
          }
          await run;
          offStep();
          await sleep(100);   // il pulsante si ridisegna al fotogramma successivo
          check('automix: riga di stato con il prossimo brano', /Prossimo: /.test(statusText), statusText);
          check('automix: a fine playlist si spegne e l\'ultimo brano continua', !am.active && decks.B.playing && !document.querySelector('.am-btn').classList.contains('on'),
            { active: am.active, bPlaying: decks.B.playing });
          check('automix: spento, il pulsante torna "AUTOMIX"', document.querySelector('.am-btn').textContent === 'AUTOMIX', document.querySelector('.am-btn').textContent);
          check('automix: spento, niente segni del passaggio', !am.marksFor('A') && !am.marksFor('B'));
          styleSel.value = prevStyle; styleSel.dispatchEvent(new Event('change'));
          decks.B.pause();
          library.deletePlaylist(pl);
        }

        // ---- ▶AM: il prossimo brano dell'automix lo sceglie l'utente dalla libreria (fuori dall'ordine della playlist);
        // se il passaggio verso il brano già caricato non è cominciato, si rifà con quello scelto ----
        {
          const am = app.automix, within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'bloccato')]);
          decks.A.pause(); decks.B.pause();
          const pl = library.createPlaylist('Automix scelta');
          library.addToPlaylist(pl, [tA.id, tB.id]);
          library.setSource(pl.id);
          const run = am.start('mix', { bars: 2, a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 96 }), b: { bassIn: 16 } });
          const planned = await waitFor(() => am.script && decks.B.track === tB, 30000);
          await sleep(100);
          const btnOf = (t) => document.querySelector(`#tab-library tr[data-id="${t.id}"] [data-next]`);
          const nb = btnOf(tA);
          if (nb) nb.click(); else am.pickNext(tA);
          const swapped = await waitFor(() => am.script && decks.B.track === tA, 30000);
          await sleep(100);
          const st = document.querySelector('.am-status').textContent;
          check('▶AM: il brano scelto sostituisce quello caricato, la riga di stato e il tasto lo dicono',
            planned && !!nb && swapped && am.nextPick === tA && /\(scelto da te\)/.test(st) && btnOf(tA).classList.contains('on') && !btnOf(tB).classList.contains('on'),
            { planned, button: !!nb, swapped, bTrack: decks.B.track && decks.B.track.title, st });
          btnOf(tA).click();   // ripremuto: tolto (il passaggio già preparato resta)
          await sleep(50);
          check('▶AM: ripremuto si toglie', am.nextPick === null && !btnOf(tA).classList.contains('on'));
          am.stop();
          await within(run, 10000);
          decks.A.pause(); decks.B.pause();
          library.deletePlaylist(pl);
        }

        // ---- playlist riordinata mentre l'automix suona: il brano in arrivo cambia ----
        {
          const am = app.automix, within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'bloccato')]);
          const other = tA.path.includes('\\') ? tA.path.replace(/\\/g, '/') : tA.path.replace(/\//g, '\\');   // lo stesso file, come terzo brano
          const [t3] = library.addPaths([other]);
          const pl = library.createPlaylist('Automix riordino');
          library.addToPlaylist(pl, [tA.id, tB.id, t3.id]);
          library.setSource(pl.id);
          const run = am.start('mix', { bars: 2, a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 96 }), b: { bassIn: 16 } });
          const planned = await waitFor(() => am.script && decks.B.track === tB, 30000);
          library.moveInOrder(t3.id, tB.id, false);
          const swapped = await waitFor(() => am.script && decks.B.track === t3, 30000);
          check('automix: spostando un brano subito dopo quello che suona, è lui il prossimo', planned && swapped && decks.A.playing && pl.trackIds.join() === [tA.id, t3.id, tB.id].join(),
            { planned, swapped, bTrack: decks.B.track && decks.B.track.title });
          am.stop();
          await within(run, 10000);
          decks.A.pause(); decks.B.pause();
          library.deletePlaylist(pl);
          library.remove(t3.id);
        }

        // ---- Hercules DJ Console Mk1 in HID: i report della console (simulati) muovono i comandi di Dawnset ----
        {
          const hm = app.hidMk1, C = app.controls;
          const hex = (s) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
          const base = '00 00 00 40 5b 12 00 00 82 84 ff 7f 7f 00 00 e9 01 80 80';   // vero, dalla console dell'utente
          const rep = (i, v) => { const b = hex(base); b[i] = v; return b; };
          decks.A.pause(); decks.B.pause();
          if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
          const real = hm.connected;
          // l'automix ha mosso crossfader e bassi: azzera l'aggancio morbido (qui si prova la traduzione dei report)
          for (const id of ['xf', 'A.low']) { app.midi.pickup.delete(id); app.midi.pickPrev.delete(id); }
          hm.last = null;
          hm.onReport(hex(base));                       // il primo report fissa solo lo stato
          const xf0 = C.xf.value;
          hm.onReport(rep(10, 0x00));                   // crossfader tutto a sinistra
          const xfLeft = C.xf.value;
          hm.onReport(rep(7, 0xff));                    // bassi A al massimo (nel report vero sono a 0)
          const lowMax = C['A.low'].value;
          hm.onReport(hex(base)); hm.onReport(rep(0, 0x80)); hm.onReport(hex(base));   // PLAY A premuto e rilasciato
          await sleep(200);
          const played = decks.A.playing;
          decks.A.pause();
          const hcBefore = decks.A.hotcues[0];
          if (hcBefore != null) decks.A.clearHotcue(0);
          hm.layer.A = 'cue';
          hm.onReport(rep(1, 0x40)); hm.onReport(hex(base));   // primo dei tre tasti: hot cue A
          await sleep(100);
          check('Hercules Mk1 (HID): crossfader, bassi, PLAY e hot cue dai report della console',
            xfLeft <= C.xf.min + 1e-6 && xfLeft !== xf0 && lowMax >= C['A.low'].max - 1e-6 && played && decks.A.hotcues[0] != null,
            { real, xf0, xfLeft, lowMax, played, hotcue: decks.A.hotcues[0] });
          if (real) check('Hercules Mk1 (HID): la console collegata si è aperta da sola', true);
          C.xf.set((C.xf.min + C.xf.max) / 2); C['A.low'].set(0);
          decks.A.clearHotcue(0);
          hm.last = null;
        }

        // ---- ASSISTITO: durante l'automix tocchi un comando e lo tieni tu fino a fine passaggio; l'automix continua.
        // Spento, toccare un comando ferma l'automix come prima ----
        {
          const am = app.automix, C = app.controls, within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'bloccato')]);
          const asBtn = document.querySelector('.mx-automix .am-assist');
          decks.A.pause(); decks.B.pause();
          for (const d of [decks.A, decks.B]) if (d.sync) sync.disengage(d);
          for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
          if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(300);
          if (asBtn && !asBtn.classList.contains('on')) asBtn.click();
          await sleep(100);   // il tasto si accende al fotogramma dopo
          const on = !!asBtn && am.assisted && asBtn.classList.contains('on');
          const run = am.runTransition('A', tB, 'mix', { a: { bassOut: Math.ceil(beatA() / 4) * 4 + 32 }, b: { bassIn: 16 }, bars: 4, stems: false, style: 'classic' });
          await waitFor(() => am.script, 15000);
          app.takeover.userInput('A.fader');   // come un clic sul fader di A
          C['A.fader'].set(0.5);
          await sleep(150);
          const st = document.querySelector('.am-status').textContent;
          check('ASSISTITO: toccare un comando non ferma l\'automix; la riga di stato dice che quel comando è tuo',
            on && am.active && !!am.script && am.mine.has('A.fader') && /tieni tu: fader A/.test(st), { on, active: am.active, st });
          const res = await within(run, 40000);
          check('ASSISTITO: il passaggio finisce, il fader di A resta dove l\'hai messo, il resto lo fa l\'automix',
            res === 'done' && Math.abs(C['A.fader'].value - 0.5) < 0.02 && C['A.low'].value === 0 && C['B.low'].value === 0 && !decks.A.playing && decks.B.playing,
            { res, aFader: C['A.fader'].value, aLow: C['A.low'].value, bLow: C['B.low'].value, a: decks.A.playing, b: decks.B.playing });
          // spento: come prima, toccare un comando dell'automix lo ferma
          asBtn.click();
          await sleep(100);
          decks.B.pause();
          C['A.fader'].set(0.9);
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(300);
          const run2 = am.runTransition('A', tB, 'mix', { a: { bassOut: Math.ceil(beatA() / 4) * 4 + 64 }, b: { bassIn: 16 }, bars: 4, stems: false, style: 'classic' });
          await waitFor(() => am.script, 15000);
          app.takeover.userInput('A.low');
          const res2 = await within(run2, 5000);
          check('ASSISTITO spento: toccare un comando ferma l\'automix', !am.assisted && !asBtn.classList.contains('on') && res2 === 'stopped' && !am.active, { res2, active: am.active });
          decks.A.pause(); decks.B.pause();
        }

        // ---- AUTOMIX in Learning mode: spiega la mossa, la musica va in loop finché non premi Avanti ----
        {
          const am = app.automix;
          decks.A.pause(); decks.B.pause();
          for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
          for (const ch of ['A', 'B']) { app.controls[`${ch}.low`].set(0); app.controls[`${ch}.fader`].set(0.9); }
          await app.loadToDeck(tA, 'A');
          await waitFor(() => !decks.A.analyzing && decks.A.peaks, 30000);
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(300);
          const bassOut = Math.ceil(beatA() / 4) * 4 + 24;
          const at = [];
          const offStep = am.on('step', (s) => { at.push({ want: am.script.start.beat + s.at, got: beatA() }); });
          const run = am.runTransition('A', tB, 'learn', { a: { bassOut }, b: { bassIn: 16 }, bars: 2 });
          await waitFor(() => am.script, 15000);
          await sleep(100);
          const panel = document.getElementById('am-panel');
          check('learning: il pannello spiega la mossa in arrivo', !panel.classList.contains('hidden') && panel.textContent.includes('Prepariamo'), panel.textContent.slice(0, 80));
          check('learning: aspetta Avanti con la musica in loop di 4 battute', await waitFor(() => am.waiting, 20000) && decks.A.loop.on && decks.A.loop.beats === 16,
            { waiting: am.waiting, loop: decks.A.loop });
          await sleep(100);
          check('learning: il comando da muovere lampeggia', !!document.querySelector('.am-hint'), am.hint);
          await shot('10-automix-learning');
          const g0 = am.group;
          am.advance(); am.advance(); am.advance();
          await waitFor(() => am.group !== g0, 20000);
          await sleep(50);
          check('learning: Avanti ripetuto non salta mosse', am.group === g0 + 1 && !am.granted, { g0, group: am.group, granted: am.granted });
          check('learning: la mossa parte nel suo punto della musica (alla fine del giro del loop)', at.length > 0 && Math.abs(at[0].got - at[0].want) < 0.3 && !decks.A.loop.on, at[0]);
          // il resto del passaggio: Avanti premuto in anticipo, le mosse partono al loro momento senza attese
          let res = null;
          run.then((r) => { res = r; });
          while (res == null) { if (!am.granted) am.advance(); await sleep(50); }
          offStep();
          check('learning: passaggio completato', res === 'done' && !decks.A.playing && decks.B.playing, res);
          check('learning: ogni mossa nel suo punto (±0,3 battiti)', at.every((x) => Math.abs(x.got - x.want) < 0.3), at.map((x) => +(x.got - x.want).toFixed(2)));
          decks.B.pause();
        }

        // ---- IMPARA DAI MIX — console: rilettura di una lettura fatta a mano sul file di tA (due brani, un passaggio
        // a 16 battute, un eco); i comandi si muovono solo a schermo, uscendo torna tutto com'era ----
        {
          const mr = app.mixReplay, C = app.controls;
          check('console: rilettura presente', !!mr && !!app.takeover);
          if (mr) {
            for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
            if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
            if (decks.B.track !== tB) await app.loadToDeck(tB, 'B');
            await waitFor(() => decks.A.peaks && !decks.A.analyzing, 30000);
            const peaks = decks.A.peaks, g = { bpm: decks.A.bpm, offset: decks.A.offset, anchors: [], gaps: [] };
            const tOf = (b) => g.offset + (b * 60) / g.bpm;
            const key = decks.A.key;
            const lettura = {
              version: 2, source: { file: tA.path, title: 'Mix di prova', duration: decks.A.duration }, stems: false, grid: g,
              tracks: [{ from: 0, to: tOf(64), bpm: g.bpm, key }, { from: tOf(64), to: decks.A.duration, bpm: g.bpm, key }],
              events: [
                { t: tOf(32), beat: 32, kind: 'transition', conf: 0.8, params: { bars: 16, fromBpm: g.bpm, toBpm: g.bpm }, tracks: [1, 2], why: null },
                { t: tOf(104), beat: 104, kind: 'echo', conf: 0.8, params: { period: 0.5, decayBars: 1 }, tracks: [2], why: null },
              ],
            };
            decks.A.play(); decks.B.play();
            await sleep(200);
            check('console: con i deck in play non si entra', (await mr.enter(lettura, { file: tA.path, peaks })) === false && !mr.active);
            decks.A.pause(); decks.B.pause();
            decks.A.seek(10);
            await sleep(300);
            const before = { time: decks.A.time, vals: Object.fromEntries(Object.entries(C).map(([id, c]) => [id, c.value])) };
            const ok = await mr.enter(lettura, { file: tA.path, peaks });
            check('console: a deck fermi si entra, il mix è sul deck A con i picchi della lettura',
              ok === true && mr.active && decks.A.track && decks.A.track.path === tA.path && decks.A.track !== tA && decks.A.peaks === peaks,
              { ok, active: mr.active, path: decks.A.track && decks.A.track.path });
            const eng = { bFader: engine.params.get('B.fader'), aLow: engine.params.get('A.eqlow') };
            mr.show(0);
            const loopOk = await waitFor(() => mr.waiting && decks.A.loop.on, 5000);
            check('console: attesa in loop di 16 battiti che finisce sul battito della mossa',
              loopOk && Math.abs(decks.A.loop.in - tOf(16)) < 0.01 && Math.abs(decks.A.loop.out - tOf(32)) < 0.01,
              { waiting: mr.waiting, loop: decks.A.loop, want: [tOf(16), tOf(32)] });
            await sleep(150);
            const panel = document.getElementById('mix-panel');
            check('console: pannello visibile con la mossa "di solito"', panel && !panel.classList.contains('hidden') && panel.textContent.includes('di solito'),
              panel && panel.textContent.slice(0, 120));
            check('console: il comando da muovere lampeggia', !!document.querySelector('.am-hint'), mr.hint);
            mr.advance();
            await waitFor(() => !mr.waiting && C['B.fader'].value > 0.05, 20000);
            check('console: solo vista — il fader B si muove a schermo, il motore no',
              C['B.fader'].value > 0 && engine.params.get('B.fader') === eng.bFader && engine.params.get('A.eqlow') === eng.aLow,
              { view: C['B.fader'].value, eng, now: { bFader: engine.params.get('B.fader'), aLow: engine.params.get('A.eqlow') } });
            // la preparazione porta il tempo di B a 0 a schermo; un ritorno al tempo dell'automix rimasto non lo sposta
            check('console: il tempo di B a schermo è quello della mossa', C['B.tempo'].value === 0, C['B.tempo'].value);
            await shot('12-mix-console');
            app.takeover.userInput('A.fader');
            check('console: toccare un fader fa uscire', !mr.active);
            await waitFor(() => decks.A.track === tA && !decks.A.loading, 15000);
            await sleep(300);
            const diff = Object.keys(before.vals).filter((id) => C[id].value !== before.vals[id]);
            check('console: uscendo tornano brano, posizione e comandi di prima',
              decks.A.track === tA && Math.abs(decks.A.time - before.time) < 0.1 && !diff.length && !decks.A.loop.on,
              { track: decks.A.track && decks.A.track.title, time: decks.A.time, want: before.time, diff });

            // ---- casi della revisione ----
            const am = app.automix;
            const settle = async () => { await waitFor(() => decks.A.track === tA && !decks.A.loading, 15000); await sleep(300); };
            // 1) B in SYNC: durante la rilettura il deck B del motore resta fermo (pitch compreso); uscendo SYNC, MASTER e
            // corsa del pitch di B tornano com'erano
            decks.A.setPitch(4);
            sync.setMaster('A');
            sync.engage(decks.B);
            await sleep(200);
            const bBefore = { pitch: decks.B.pitch, range: decks.B.pitchRange, sync: decks.B.sync, master: sync.masterId };
            await mr.enter(lettura, { file: tA.path, peaks });
            mr.show(0);
            await sleep(1500);
            check('console: con B in SYNC il deck B del motore non si muove e il tempo a schermo resta della mossa',
              bBefore.sync && decks.B.pitch === bBefore.pitch && C['B.tempo'].value === 0,
              { before: bBefore, pitch: decks.B.pitch, view: C['B.tempo'].value });
            await mr.exit();
            await settle();
            check('console: uscendo tornano SYNC, MASTER e corsa del pitch di B',
              decks.B.sync && sync.masterId === bBefore.master && decks.B.pitchRange === bBefore.range && Math.abs(decks.B.pitch - bBefore.pitch) < 0.01,
              { before: bBefore, after: { pitch: decks.B.pitch, range: decks.B.pitchRange, sync: decks.B.sync, master: sync.masterId } });
            if (decks.B.sync) sync.disengage(decks.B);
            decks.A.setPitch(0);
            // 2) automix e rilettura non girano insieme
            await mr.enter(lettura, { file: tA.path, peaks });
            const amRun = am.start('mix');
            await sleep(500);
            check('console: AUTOMIX non parte durante la rilettura', !am.active && mr.active && decks.A.track && decks.A.track.mix,
              { automix: am.active, replay: mr.active, track: decks.A.track && decks.A.track.title });
            if (am.active) am.stop();
            await amRun;
            await mr.exit();
            await settle();
            am.active = true;   // come durante il caricamento del primo brano dell'automix: deck fermi, automix acceso
            const refused = (await mr.enter(lettura, { file: tA.path, peaks })) === false && !mr.active;
            am.active = false;
            check('console: con l\'automix acceso non si entra', refused);
            if (mr.active) { await mr.exit(); await settle(); }
            // 3) uscire mentre il mix si carica: il motore tiene il brano di prima, non il mix arrivato dopo
            const pEnter = mr.enter(lettura, { file: tB.path, peaks });   // file mai decodificato come mix: decodifica lenta
            await mr.exit();
            await pEnter;
            await window.api.engine.decode(tB.path, { mix: true });   // la stessa decodifica del mix: finita quando finisce quella
            await sleep(800);
            const loadedA = (engine.loadedPcm || {}).A;
            check('console: uscendo durante il caricamento il motore tiene il brano di prima',
              decks.A.track === tA && loadedA === decks.A.pcmPath && !/pcm-mix/.test(loadedA || ''),
              { track: decks.A.track && decks.A.track.title, engine: loadedA, deck: decks.A.pcmPath });
            // 4) una nuova rilettura non riparte dalla mossa della precedente
            await mr.enter(lettura, { file: tA.path, peaks });
            mr.show(1);
            await sleep(200);
            await mr.exit();
            await settle();
            await mr.enter(lettura, { file: tA.path, peaks });
            await sleep(150);
            check('console: una nuova rilettura parte senza mossa', mr.current === -1 && document.getElementById('mix-panel').classList.contains('hidden'),
              { current: mr.current });
            await mr.exit();
            await settle();
          }
        }

        // ---- IMPARA DAI MIX — lettura: la schermata con il mix di prova (3 brani: un passaggio, un roll, un eco in uscita
        // e uno scratch che la lettura tiene nascosto). Annulla, o un altro mix aperto mentre il primo si analizza,
        // fermano l'analisi in corso: lo schermo mostra solo l'ultimo e il primo non finisce in cache ----
        if (cfg.mix) {
          const ui = app.mixUI, mr = app.mixReplay, btn = document.getElementById('btn-mix'), view = document.getElementById('mix-view');
          check('lettura: schermata e pulsante presenti', !!ui && !!btn && !!view);
          if (ui && btn && view) {
            decks.A.pause(); decks.B.pause();
            const q = (sel) => view.querySelector(sel);
            const shown = (el) => !!el && !el.closest('.hidden');
            const busy = () => shown(q('.mv-busy'));
            const analysing = () => busy() && ui.state.pct > 0;   // avanzamento vero: c'è un'analisi che lavora
            btn.click();
            check('lettura: "Impara dai mix" apre la schermata a tutta pagina', !view.classList.contains('hidden'));
            // Annulla durante l'analisi: si torna alle fonti, senza lettura
            ui.open(cfg.mix);
            const sawA = await waitFor(analysing, 15000);
            q('.mv-cancel').click();
            await sleep(400);
            check('lettura: Annulla ferma l\'analisi e torna alle fonti', sawA && !busy() && !ui.state.lettura && shown(q('.mv-from-lib')),
              { sawA, state: { phase: ui.state.phase, pct: ui.state.pct } });
            // un altro mix (il brano tA, dalla libreria) mentre il primo si analizza: resta solo il secondo. Gli inviluppi
            // STEMS di tA falliscono apposta (aggancio del self-test): la riga "Miglioro…" non deve restare
            const failHook = !!window.api.selftest.failMixStems;
            if (failHook) await window.api.selftest.failMixStems(tA.path);
            const stemsLine = () => /STEMS/.test(q('.mv-head').textContent);
            ui.open(cfg.mix);
            const sawB = await waitFor(analysing, 15000);
            library.selected = tA.id;
            q('.mv-from-lib').click();
            await waitFor(() => ui.state.phase === 'read', 20000);
            const onlyNew = () => ui.state.file === tA.path && ui.state.lettura && ui.state.lettura.source.file === tA.path;
            const first = onlyNew();
            await sleep(3000);   // il mix di prova, se non fosse annullato, avrebbe finito
            const stayed = onlyNew();
            check('lettura: un brano solo → "Nessun passaggio trovato"', shown(q('.mv-empty')) && /Nessun passaggio trovato in questo mix/.test(q('.mv-empty').textContent),
              { phase: ui.state.phase, file: ui.state.file });
            check('lettura: STEMS fallito → la riga "Miglioro lo scambio dei bassi…" sparisce', failHook && !stemsLine(),
              { failHook, head: q('.mv-head').textContent.trim().slice(0, 160) });
            // riaprendo il mix l'analisi riparte da capo (niente in cache): quella di prima era davvero annullata
            ui.open(cfg.mix);
            const sawC = await waitFor(analysing, 15000);
            check('lettura: aprire un altro mix durante l\'analisi annulla quella vecchia e mostra solo il nuovo',
              sawB && first && stayed && sawC, { sawB, first, stayed, sawC });
            // di nuovo, ma ora tA è in cache: anche così l'analisi del mix si ferma (riaprendolo riparte da capo)
            q('.mv-from-lib').click();
            await waitFor(() => ui.state.phase === 'read' && ui.state.file === tA.path, 20000);
            await sleep(1500);
            const cachedShown = onlyNew();
            check('lettura: STEMS già fallito per quel mix → nessuna riga "Miglioro…"', failHook && cachedShown && !stemsLine(),
              { cachedShown, head: q('.mv-head').textContent.trim().slice(0, 160) });
            await sleep(1500);
            // percentuale di STEMS: la si raccoglie dalla testata finché il mix non è migliorato
            const pcts = [];
            const poll = setInterval(() => { const m = /Miglioro lo scambio dei bassi con STEMS… (\d+)%/.exec(q('.mv-head').textContent); if (m) pcts.push(+m[1]); }, 50);
            ui.open(cfg.mix);
            const sawD = await waitFor(analysing, 15000);
            await waitFor(() => ui.state.phase === 'read', 60000);
            await sleep(300);   // la schermata si ridisegna al frame dopo
            check('lettura: aprire un mix già in cache durante l\'analisi annulla quella vecchia', cachedShown && sawD, { cachedShown, sawD });
            const L = ui.state.lettura || { events: [] };
            const joins = L.events.filter((e) => e.kind === 'transition' || e.kind === 'cut');
            const echoI = L.events.findIndex((e) => e.kind === 'echo' && level(e.conf) !== 'hidden');
            check('lettura: il mix di prova, dopo la barra di avanzamento, ha ≥ 2 giunzioni e un eco',
              sawD && ui.state.file === cfg.mix && joins.length >= 2 && echoI >= 0,
              L.events.map((e) => `${e.t.toFixed(1)} ${e.kind} ${e.conf}`));
            const rows = () => [...view.querySelectorAll('.mv-table tbody tr')].map((r) => +r.dataset.i);
            const visible = L.events.map((e, i) => (level(e.conf) !== 'hidden' ? i : -1)).filter((i) => i >= 0);
            check('lettura: una riga della tabella per ogni mossa visibile', rows().join() === visible.join(), { rows: rows(), visible });
            const nHidden = L.events.length - visible.length;
            q('.mv-show-hidden').click();
            await sleep(100);
            check('lettura: "mostra" fa comparire le mosse nascoste', nHidden > 0 && rows().length === L.events.length, { nHidden, rows: rows().length });
            q('.mv-show-hidden').click();
            await sleep(100);
            view.querySelector(`.mv-table tbody tr[data-i="${echoI}"]`)?.click();
            await sleep(300);
            check('lettura: la riga scelta mostra il dettaglio con i tre pulsanti',
              /Eco/.test(q('.mv-detail').textContent) && /Ascolta da qui/.test(q('.mv-listen').textContent) && shown(q('.mv-review')) && shown(q('.mv-all')),
              q('.mv-detail').textContent.slice(0, 120));
            await shot('11-mix-lettura');
            // "Ascolta da qui": la rilettura suona restando sulla lettura; il pulsante diventa "■ Ferma"
            q('.mv-listen').click();
            const listening = await waitFor(() => mr.active && decks.A.playing, 20000);
            await sleep(200);
            check('lettura: "Ascolta da qui" suona restando sulla lettura, il pulsante diventa "■ Ferma"',
              listening && !view.classList.contains('hidden') && q('.mv-listen').textContent.trim() === '■ Ferma', { listening, text: q('.mv-listen').textContent });
            q('.mv-listen').click();
            await waitFor(() => !mr.active && decks.A.track === tA && !decks.A.loading, 15000);
            await sleep(300);
            // "Rivedi sulla console" sull'eco: si entra nella rilettura, in attesa sull'eco
            const before = { track: decks.A.track, time: decks.A.time };
            q('.mv-review').click();
            const waiting = await waitFor(() => mr.active && mr.waiting && mr.current === echoI, 20000);
            await sleep(200);
            check('lettura: "Rivedi sulla console" sull\'eco entra nella rilettura in attesa sull\'eco',
              waiting && view.classList.contains('hidden') && btn.textContent.trim() === 'Torna alla lettura',
              { waiting, current: mr.current, echoI, btn: btn.textContent });
            btn.click();
            await waitFor(() => !mr.active && decks.A.track === before.track && !decks.A.loading, 15000);
            await sleep(300);
            check('lettura: "Torna alla lettura" esce dalla rilettura, ripristina il deck A e riapre la lettura',
              !mr.active && decks.A.track === before.track && Math.abs(decks.A.time - before.time) < 0.1 && !view.classList.contains('hidden')
              && btn.textContent.trim() === 'Impara dai mix',
              { active: mr.active, track: decks.A.track && decks.A.track.title, time: decks.A.time, want: before.time });
            // STEMS (se c'è): la lettura si ridisegna da sola con gli inviluppi di basso e batteria
            if (app.stemsAvailable && app.stemsAuto) {
              const better = await waitFor(() => ui.state.lettura && ui.state.lettura.stems === true, 150000);
              await sleep(200);
              check('lettura: con STEMS la testata dice "Miglioro lo scambio dei bassi con STEMS… n%", poi la lettura si aggiorna e lo dice',
                pcts.length > 0 && better && /Lettura migliorata con STEMS/.test(q('.mv-head').textContent),
                { pcts: [...new Set(pcts)].slice(0, 12), better, head: q('.mv-head').textContent.trim().slice(0, 200) });
            }
            clearInterval(poll);
            // cambi di brano segnati dall'utente: le bandierine partono dai brani trovati; clic sulla forma d'onda = ascolto
            // da lì; "＋ Cambio qui", trascinare, "Togli"; "Rileggi con i miei cambi" rifà la lettura con quei cambi
            // (passaggi "segnato da te"); "Torna ai cambi trovati dall'app" rifà quella di prima
            {
              const L0 = ui.state.lettura, d = L0.source.duration, cv = q('.mv-strip canvas'), m0 = ui.state.marks;
              check('cambi: le bandierine partono dai brani trovati dall\'app, niente da rileggere',
                m0.length === L0.tracks.length - 1 && m0.every((t, i) => Math.abs(t - L0.tracks[i + 1].from) < 0.01)
                && q('.mv-mark-apply').disabled && q('.mv-mark-auto').classList.contains('hidden') && q('.mv-mark-add').disabled,
                { m0, from: L0.tracks.map((t) => t.from) });
              // il punto più lontano dalle bandierine (e dai bordi)
              let tClick = null, best = 0;
              for (let k = 1; k < 20; k++) {
                const t = (k / 20) * d, gap = Math.min(t - 10, d - 10 - t, ...m0.map((m) => Math.abs(m - t)));
                if (gap > best) { best = gap; tClick = t; }
              }
              const r = cv.getBoundingClientRect(), px = (t) => r.left + (t / d) * r.width, py = r.top + r.height * 0.6;
              const ptr = (type, t) => cv.dispatchEvent(new PointerEvent(type, { clientX: px(t), clientY: py, pointerId: 1, bubbles: true }));
              ptr('pointerdown', tClick);
              const heard = await waitFor(() => mr.active && decks.A.playing && Math.abs(decks.A.time - tClick) < 3, 20000);
              await sleep(400);
              check('cambi: clic sulla forma d\'onda → il mix suona da lì e "＋ Cambio qui" si accende',
                best >= 22 && heard && !q('.mv-mark-add').disabled, { best, heard, time: decks.A.time, tClick });
              q('.mv-mark-add').click();
              await sleep(150);
              const m1 = ui.state.marks, tNew = m1.find((t) => !m0.includes(t));
              check('cambi: "＋ Cambio qui" mette un cambio dove suona il mix, e c\'è da rileggere',
                m1.length === m0.length + 1 && tNew != null && Math.abs(tNew - tClick) < 3 && !q('.mv-mark-apply').disabled, { m1, tClick });
              ptr('pointerdown', tNew); ptr('pointermove', tNew + 5); ptr('pointerup', tNew + 5);
              await sleep(150);
              const m2 = ui.state.marks;
              check('cambi: la bandierina si trascina', m2.length === m1.length && Math.abs(m2[ui.state.selMark] - (tNew + 5)) < 1, { m2, sel: ui.state.selMark });
              // via la bandierina spostata e la prima trovata dall'app
              q('.mv-mark-del').click();
              await sleep(100);
              const m3 = ui.state.marks;
              ptr('pointerdown', m3[0]); ptr('pointerup', m3[0]);
              await sleep(100);
              q('.mv-mark-del').click();
              await sleep(100);
              q('.mv-mark-add').click();   // e di nuovo un cambio dove suona
              await sleep(150);
              const want = ui.state.marks;
              check('cambi: "Togli" toglie la bandierina scelta', m3.length === m1.length - 1 && want.length === m0.length && !want.includes(m0[0]), { m3, want, m0 });
              q('.mv-mark-apply').click();
              const reread = await waitFor(() => ui.state.phase === 'busy', 10000) && await waitFor(() => ui.state.phase === 'read', 60000);
              await sleep(400);
              const L1 = ui.state.lettura || { events: [], tracks: [] };
              const mj = L1.events.filter((e) => e.kind === 'transition' || e.kind === 'cut');
              const badges = [...view.querySelectorAll('.mv-table .mv-badge.mine')].length;
              check('cambi: "Rileggi con i miei cambi" rifà la lettura con quei cambi, passaggi "segnato da te"',
                reread && !mr.active && Array.isArray(L1.cuts) && L1.cuts.length === want.length && L1.cuts.every((t, i) => Math.abs(t - want[i]) < 0.01)
                && L1.tracks.length === want.length + 1 && mj.length === want.length && mj.every((e) => e.marked) && badges === mj.length
                && q('.mv-mark-apply').disabled && !q('.mv-mark-auto').classList.contains('hidden'),
                { reread, cuts: L1.cuts, want, tracks: L1.tracks.length, joins: mj.map((e) => `${e.t.toFixed(1)} ${e.kind} ${e.marked}`), badges });
              await shot('13-mix-cambi-segnati');
              // riaprendo il mix i cambi restano (lettura in cache, niente analisi)
              let analysed = 0;
              const unsubP = window.api.mix.onProgress(() => { analysed++; });
              ui.open(cfg.mix);
              await waitFor(() => ui.state.phase === 'read' && ui.state.lettura && ui.state.lettura !== L1, 20000);
              await sleep(200);
              unsubP();
              const L2 = ui.state.lettura || {};
              check('cambi: riaprendo il mix restano i cambi segnati (dalla cache, senza rifare l\'analisi)',
                analysed === 0 && JSON.stringify(L2.cuts) === JSON.stringify(L1.cuts), { analysed, cuts: L2.cuts });
              // "Rileggi" annullato: restano i cambi di prima, anche sul disco (riaprendo, niente analisi)
              {
                const mk = ui.state.marks;
                ptr('pointerdown', mk[0]); ptr('pointerup', mk[0]);
                await sleep(100);
                q('.mv-mark-del').click();
                await sleep(100);
                const changed = !q('.mv-mark-apply').disabled;
                q('.mv-mark-apply').click();
                const wentBusy = await waitFor(() => ui.state.phase === 'busy', 10000);
                q('.mv-cancel').click();
                await waitFor(() => ui.state.phase === 'read', 20000);
                await sleep(500);
                let again = 0;
                const unsubQ = window.api.mix.onProgress(() => { again++; });
                ui.open(cfg.mix);
                await waitFor(() => ui.state.phase === 'read' && ui.state.lettura && ui.state.lettura.cuts, 20000);
                await sleep(200);
                unsubQ();
                check('cambi: "Rileggi" annullato lascia i cambi di prima (anche riaprendo il mix)',
                  changed && wentBusy && again === 0 && JSON.stringify(ui.state.lettura.cuts) === JSON.stringify(L1.cuts),
                  { changed, wentBusy, again, cuts: ui.state.lettura && ui.state.lettura.cuts, want: L1.cuts });
              }
              q('.mv-mark-auto').click();
              const back = await waitFor(() => ui.state.phase === 'busy', 10000) && await waitFor(() => ui.state.phase === 'read', 60000);
              await sleep(400);
              const L3 = ui.state.lettura || {};
              check('cambi: "Torna ai cambi trovati dall\'app" rifà la lettura di prima',
                back && !('cuts' in L3) && (L3.tracks || []).length === L0.tracks.length && q('.mv-mark-auto').classList.contains('hidden')
                && ui.state.marks.length === m0.length && !L3.events.some((e) => e.marked),
                { back, cuts: L3.cuts, tracks: (L3.tracks || []).length, want: L0.tracks.length });
            }
            // "Ascolta da qui", poi "Apri un altro mix…": senza la lettura non c'è più "■ Ferma", quindi la rilettura
            // deve finire e il deck A tornare com'era
            {
              const L2 = ui.state.lettura || { events: [] };
              let li = L2.events.findIndex((e) => e.kind === 'echo' && level(e.conf) !== 'hidden');
              if (li < 0) li = L2.events.findIndex((e) => level(e.conf) !== 'hidden');
              view.querySelector(`.mv-table tbody tr[data-i="${li}"]`)?.click();
              await sleep(300);
              const before2 = { track: decks.A.track, time: decks.A.time };
              q('.mv-listen')?.click();
              const listening2 = await waitFor(() => mr.active && decks.A.playing, 20000);
              await sleep(300);
              q('.mv-other').click();
              const restored = await waitFor(() => !mr.active && decks.A.track === before2.track && !decks.A.loading, 15000);
              await sleep(300);
              check('lettura: "Apri un altro mix…" durante "Ascolta da qui" ferma la rilettura e ripristina il deck A',
                li >= 0 && listening2 && restored && !mr.active && !decks.A.playing && decks.A.track === before2.track
                && Math.abs(decks.A.time - before2.time) < 0.1 && shown(q('.mv-from-lib')),
                { li, listening2, restored, active: mr.active, playing: decks.A.playing, track: decks.A.track && decks.A.track.title, time: decks.A.time, want: before2.time });
            }
            // "separa al caricamento" spento (impostazioni): aprendo un mix non parte STEMS e la testata non dice "Miglioro…"
            if (app.stemsAvailable) {
              const auto = app.stemsAuto, seen = [];
              const unsub = window.api.mix.onStems((d) => seen.push(d));
              app.stemsAuto = false;   // senza setStemsAuto: l'impostazione salvata non cambia
              ui.open(tB.path);
              await waitFor(() => ui.state.phase === 'read' && ui.state.file === tB.path, 30000);
              await sleep(1500);
              const head = q('.mv-head').textContent.trim().slice(0, 160);
              app.stemsAuto = auto;
              unsub();
              // di nuovo il mix di prova (in cache): se un STEMS fosse partito su tB, si ferma qui e tB resta senza inviluppi
              ui.open(cfg.mix);
              await waitFor(() => ui.state.phase === 'read' && ui.state.file === cfg.mix, 30000);
              check('lettura: con "separa al caricamento" spento nessun STEMS sul mix e nessuna riga "Miglioro…"',
                seen.some((d) => d.off) && !seen.some((d) => d.pct != null) && !/Miglioro/.test(head), { seen, head });
            }
            btn.click();
            check('lettura: ripremendo il pulsante si torna alla console', view.classList.contains('hidden'));
          }
        }

        // ---- AUTOMIX: chi tocca un comando prende i comandi; i fader fisici non saltano (aggancio morbido) ----
        {
          const am = app.automix, C = app.controls;
          const beatA = () => ((decks.A.time - decks.A.offset) * decks.A.bpm) / 60;
          const begin = async () => {
            decks.B.pause();
            for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
            if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
            if (!decks.A.playing) { decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm); decks.A.play(); }
            await sleep(200);
            const run = am.runTransition('A', tB, 'mix', { a: { bassOut: Math.ceil(beatA() / 4) * 4 + 32 }, b: { bassIn: 16 }, bars: 4 });
            await waitFor(() => am.script, 15000);
            return { run };   // in un oggetto: un async che restituisce una promessa aspetterebbe la fine del passaggio
          };
          const down = (el) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          const stops = [];
          const offStop = am.on('stopped', (r) => stops.push(r));
          const st = () => ({ active: am.active, script: am.script && am.script.style, clock: am.clock && +am.clock.toFixed(1), stops: stops.length });
          let { run } = await begin();
          down(C['A.fader'].el);
          check('automix: muovere un fader a schermo lo spegne', !am.active && (await run) === 'stopped', st());
          ({ run } = await begin());
          down(document.querySelector('.pfl[data-ch="A"]'));
          check('automix: il CUE in cuffia non lo spegne', am.active, st());
          app.midi.dispatch('A.trim', true, 64, 0, 'c1.2'); app.midi.dispatch('A.trim', true, 66, 0, 'c1.2'); app.midi.dispatch('A.trim', true, 64, 0, 'c1.2');
          check('MIDI: disturbo sotto il 3% non spegne l\'automix', am.active, st());
          app.midi.dispatch('B.low', true, 64, 0, 'c1.1'); app.midi.dispatch('B.low', true, 90, 0, 'c1.1');
          check('automix: un comando MIDI lo spegne', !am.active && (await run) === 'stopped', st());
          ({ run } = await begin());
          // TRACK SEARCH verso un brano che c'è (l'ordine della libreria dipende dall'ora di aggiunta)
          app.keymap.handlers[library.neighbor(decks.A.track, 1) ? 'A.trackNext' : 'A.trackPrev']({ shiftKey: false, repeat: false });
          check('automix: cambiare brano a mano lo spegne', !am.active && (await run) === 'stopped', st());
          offStop();
          // aggancio morbido: l'automix ha portato il fader B a 0.9, quello fisico è a 0
          am.setValue('B.fader', 0.9);
          const vals = [0, 30, 60].map((v) => { app.midi.dispatch('B.fader', true, v, 0, 'c1.19'); return C['B.fader'].value; });
          app.midi.dispatch('B.fader', true, 115, 0, 'c1.19');
          const caught = C['B.fader'].value;
          app.midi.dispatch('B.fader', true, 100, 0, 'c1.19');
          check('aggancio morbido: il fader fisico non salta, poi segue', vals.every((v) => v === 0.9) && Math.abs(caught - 115 / 127) < 0.01 && Math.abs(C['B.fader'].value - 100 / 127) < 0.01,
            { vals, caught, after: C['B.fader'].value });
          decks.A.pause();
        }

        // ---- AUTOMIX, casi trovati dalla revisione ----
        {
          const am = app.automix, C = app.controls;
          const beatOf = (d) => ((d.time - d.offset) * d.bpm) / 60;
          const clean = () => {
            for (const d of [decks.A, decks.B]) { if (d.sync) sync.disengage(d); if (d.loop.on) d.exitLoop(); }
            for (const ch of ['A', 'B']) { C[`${ch}.low`].set(0); C[`${ch}.fader`].set(0.9); }
          };
          const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'bloccato')]);
          if (am.active) am.stop();
          decks.A.pause(); decks.B.pause(); clean();
          if (decks.A.track !== tA) await app.loadToDeck(tA, 'A');
          // 1) A sta per finire: il passaggio (eco) si completa comunque, anche se A si ferma prima dell'ultima mossa
          decks.A.seek(decks.A.duration - (6 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(100);
          const r1 = await within(am.runTransition('A', tB, 'mix'), 25000);
          check('automix: con A quasi finito il passaggio si completa (niente blocco)', r1 === 'done' && decks.B.playing && !am.active,
            { r1, style: am.script && am.script.style, bPlaying: decks.B.playing, active: am.active });
          if (am.active) am.stop();
          decks.B.pause(); clean();
          // 2) un passaggio vero con ritorno al tempo, poi il successivo: la rampa del tempo di B non si interrompe
          decks.A.seek(decks.A.offset + (16 * 60) / decks.A.bpm);
          decks.A.play();
          await sleep(200);
          const r2 = await within(am.runTransition('A', tB, 'mix', { a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 24 }), b: { bassIn: 16 }, bars: 4 }), 40000);
          const tempoRamp = () => am.ramps.some((r) => r.control === 'B.tempo');
          check('automix: dopo il passaggio parte il ritorno al tempo di B', r2 === 'done' && tempoRamp(), { r2, ramps: am.ramps.map((r) => r.control) });
          const next = am.runTransition('B', tA, 'mix', { a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 64 }), b: { bassIn: 16 }, bars: 4 });
          await waitFor(() => am.script && am.script.from === 'B', 20000);
          check('automix: il ritorno al tempo continua durante il passaggio dopo', tempoRamp(), am.ramps.map((r) => r.control));
          // 3) MIDI realistico: un fader mosso piano (valori 1 alla volta) prende i comandi
          app.midi.dispatch('B.hi', true, 64, 0, 'c2.9');
          for (let v = 65; v <= 75 && am.active; v++) app.midi.dispatch('B.hi', true, v, 0, 'c2.9');
          check('automix: una manopola MIDI girata piano lo spegne', !am.active && (await within(next, 3000)) === 'stopped', { active: am.active });
          // 4) aggancio morbido: un fader fisico mosso veloce che scavalca la posizione a schermo aggancia lo stesso
          am.setValue('A.fader', 0.5);
          app.midi.dispatch('A.fader', true, 10, 0, 'c2.19');
          app.midi.dispatch('A.fader', true, 127, 0, 'c2.19');
          check('aggancio morbido: il fader che scavalca la posizione aggancia', Math.abs(C['A.fader'].value - 1) < 0.01, C['A.fader'].value);
          // 5) avvio con B che suona un brano fuori dalla playlist: si parte mixando da B, non sopra di lui
          const pl = library.createPlaylist('Automix revisione');
          library.addToPlaylist(pl, [tA.id]);
          library.setSource(pl.id);
          decks.A.pause(); clean();
          if (!decks.B.playing) decks.B.play();
          const run5 = am.start('mix', { a: (now) => ({ bassOut: Math.ceil(now / 4) * 4 + 64 }), b: { bassIn: 16 }, bars: 4 });
          await waitFor(() => am.script, 20000);
          check('automix: con B già in play parte con un passaggio da B', am.script && am.script.from === 'B' && am.script.to === 'A' && !decks.A.playing,
            am.script && { from: am.script.from, to: am.script.to, aPlaying: decks.A.playing });
          // 6) la rotella sulla forma d'onda fa solo zoom: non spegne l'automix
          document.getElementById('wave-A').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
          check('automix: lo zoom sulla forma d\'onda non lo spegne', am.active);
          am.stop();
          await within(run5, 5000);
          // 7) entrambi i deck in play: non parte e lo dice
          decks.A.play();
          await am.start('mix');
          check('automix: con entrambi i deck in play non parte', !am.active);
          decks.A.pause(); decks.B.pause(); clean();
          library.deletePlaylist(pl);
        }

        // cuffie per deck: pulsante del deck, del mixer e tasto H
        document.querySelector('#deck-A .btn.hp').click();
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyH', key: 'h' }));
        await sleep(150);
        const lit = (sel) => document.querySelector(sel).classList.contains('on');
        check('cuffie A e B attivabili per deck (deck, mixer, tastiera)',
          engine.channels.A.cueOn && engine.channels.B.cueOn && lit('#deck-A .btn.hp') && lit('.pfl[data-ch="A"]') && lit('#deck-B .btn.hp')
          && engine.params.get('A.cue') === 1,
          { a: engine.channels.A.cueOn, b: engine.channels.B.cueOn, deckBtn: lit('#deck-A .btn.hp'), mixBtn: lit('.pfl[data-ch="A"]'), deckB: lit('#deck-B .btn.hp') });
        document.querySelector('.pfl[data-ch="A"]').click();
        await sleep(150);
        check('cuffie A disattivate dal mixer (B resta attiva)', !engine.channels.A.cueOn && !lit('#deck-A .btn.hp') && engine.channels.B.cueOn
          && engine.params.get('A.cue') === 0);

        // uscite audio: master e cuffia su due schede diverse
        const real = outs.filter((o) => !o.isDefault);
        if (real.length >= 2) {
          let err = null;
          try {
            await engine.setMasterDevice(real[0].id);
            engine.hpEnabled = true;
            await engine.setCueDevice(real[1].id);
          } catch (e) { err = String(e); }
          check('master e cuffia su uscite diverse', !err && engine.info.ok && engine.masterDeviceId === real[0].id, { master: real[0].label, cue: real[1].label, err });
          engine.hpEnabled = false;
          await engine.setCueDevice('');
          await engine.applyCueOut();
          await engine.setMasterDevice('');
        }

        // registrazione del mix (1 s), scritta dal motore
        const recPath = await window.api.recTempPath();
        await engine.startRec(recPath);
        await sleep(1000);
        const recRes = await engine.stopRec();
        check('registrazione del mix produce audio', recRes.frames > 40000, { frames: recRes.frames });

        // il motore si chiude mentre si suona e si registra: riparte da solo con brano, parti, velocità e registrazione
        {
          const A = decks.A, was = A.playing;
          if (!was) A.play();
          await sleep(200);
          await app.recorder.start();
          const before = { pos: engine.deck.A.pos, stems: A.stems.state, rate: A.effRate };
          await window.api.selftest.killEngine();
          await waitFor(() => engine.dead, 3000);
          const back = await waitFor(() => !engine.dead, 20000);
          await sleep(1500);   // anche sampler, sequencer e registrazione
          const after = { pos: engine.deck.A.pos, stems: A.stems.state, rate: A.effRate, mot: engine.deck.A.playing, pezzi: app.recorder.paths.length, giri: engine.deaths };
          check('motore chiuso: riparte da solo e il brano riprende da dov\'era', back !== false && after.mot === 1 && after.stems === before.stems && after.rate === before.rate && Math.abs(after.pos - before.pos) < 4 && after.pezzi === 2, { before, after });
          engine.send('lose master');
          await sleep(1500);
          check('scheda staccata: si riapre da sola e il brano continua', !engine.lost.size && engine.info.ok && engine.deck.A.playing === 1 && engine.deck.A.pos > after.pos, { pos: engine.deck.A.pos, prima: after.pos });
          await engine.stopRec();
          app.recorder.on = false;   // senza salvare: aprirebbe la finestra di Windows
          clearInterval(app.recorder.timer);
          document.querySelector('#btn-rec').classList.remove('on');
          if (!was) A.pause();
          await sleep(150);
        }

        // libreria: file spariti segnati e contati
        {
          const L = app.library, t = L.addPaths(['C:\\non-esiste\\Prova - Sparito.mp3'])[0];
          await L.checkMissing();
          const b = document.querySelector('[data-a="relocate"]');
          check('libreria: un file che non c\'è è segnato e offre «Ritrova file»', L.missing.has(t.id) && document.querySelector(`tr[data-id="${t.id}"]`)?.classList.contains('gone') && !b.classList.contains('hidden') && b.textContent === `Ritrova file (${L.missing.size})`, { testo: b.textContent, n: L.missing.size });
          L.remove(t.id);
          await L.checkMissing();
        }

        // tastiera: F = play/pausa deck A
        const wasPlaying = decks.A.playing;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f' }));
        await sleep(150);
        check('tasto F mette in pausa/play il deck A', decks.A.playing !== wasPlaying);
        if (!decks.A.playing) decks.A.play();

        // tasti personalizzati: play del deck A spostato da F a Y, cattura dalla finestra impostazioni
        await app.settings.open();
        document.querySelector('[data-key="A.play"]').click();
        const dlg = document.getElementById('settings');
        dlg.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', key: 'y', bubbles: true }));
        dlg.close();
        const before = decks.A.playing;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyF', key: 'f' }));
        await sleep(100);
        const fStill = decks.A.playing === before;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', key: 'y' }));
        await sleep(150);
        check('scorciatoia cambiata: Y fa play/pausa, F non più', fStill && decks.A.playing !== before && app.keymap.map['A.play'] === 'KeyY',
          { map: app.keymap.map['A.play'], saved: JSON.parse(localStorage.getItem('ds.keys'))['A.play'] });
        const freed = app.keymap.set('B.play', 'KeyY');
        check('tasto già usato viene spostato e liberato dall\'altro comando', freed && freed.id === 'A.play' && app.keymap.map['A.play'] === '', freed && freed.id);
        app.keymap.reset();
        check('ripristino tasti predefiniti', app.keymap.map['A.play'] === 'KeyF' && app.keymap.map['B.play'] === 'KeyJ');
        if (!decks.A.playing) decks.A.play();

        await shot('02-in-riproduzione');
        await app.settings.open();
        await sleep(400);
        await shot('04-impostazioni');
        document.getElementById('settings').close();
        decks.A.pause();
        decks.B.pause();

        // libreria grande: 10.000 brani finti, senza salvarli (si ripristina la libreria vera alla fine)
        const realTracks = library.tracks;
        clearTimeout(library.saveTimer);
        const fake = Array.from({ length: 10000 }, (_, i) => ({
          id: `fake-${i}`, path: `C:/fake/${i}.mp3`, title: `Brano di prova ${i}`, artist: `Artista ${i % 700}`,
          bpm: 90 + (i % 90), key: { tonic: i % 12, mode: i % 3 ? 'minor' : 'major' }, duration: 200 + (i % 200), source: 'local', addedAt: i,
        }));
        library.tracks = [...realTracks, ...fake];
        for (const t of fake) library.index(t);
        const ms = (fn) => { const t0 = performance.now(); fn(); return +(performance.now() - t0).toFixed(1); };
        const tOpen = ms(() => library.render());
        const allShown = library.status.textContent.startsWith(`${library.tracks.length} brani`);
        library.search.value = 'artista 42';
        const tSearch = ms(() => library.render());
        const found = library.view.length;
        library.search.value = '';
        library.sort = { key: 'bpm', dir: 1 };
        const tSort = ms(() => library.render());
        library.wrap.scrollTop = library.wrap.scrollHeight / 2;
        const tScroll = ms(() => library.renderRows());
        const domRows = library.tbody.querySelectorAll('tr[data-id]').length;
        const midRow = library.tbody.querySelector('tr[data-id]');
        check('libreria da 10.000 brani: tutte scorribili, ricerca e ordinamento veloci',
          allShown && found > 0 && domRows < 120 && tOpen < 150 && tSearch < 100 && tSort < 150 && tScroll < 16,
          { tOpen, tSearch, tSort, tScroll, found, domRows, firstVisible: midRow && library.get(midRow.dataset.id).title });
        await shot('05-libreria-10000');
        for (const t of fake) { library.byId.delete(t.id); library.byPath.delete(t.path); }
        library.tracks = realTracks;
        library.sort = { key: 'addedAt', dir: -1 };
        library.wrap.scrollTop = 0;
        library.render();

        // cronologia e playlist
        check('cronologia: i brani andati in onda sono registrati', library.history.some((h) => h.id === tA.id) && library.history.some((h) => h.id === tB.id), library.history.length);
        const pl = library.createPlaylist('Serata prova');
        library.addToPlaylist(pl, [tB.id, tA.id, tB.id]);
        library.setSource(pl.id);
        const order = library.view.map((t) => t.id);
        check('playlist: aggiunta senza doppioni e nell\'ordine di inserimento', order.length === 2 && order[0] === tB.id && order[1] === tA.id, order);
        library.moveInOrder(tA.id, tB.id, false);
        const moved = library.view.map((t) => t.id).join() === [tA.id, tB.id].join();
        library.moveInOrder(tA.id, tB.id, true);
        check('playlist: un brano si sposta prima o dopo un altro', moved && pl.trackIds.join() === order.join(), pl.trackIds);
        const sideTxt = library.side.textContent;
        check('playlist visibile nella barra laterale con il conteggio', sideTxt.includes('Serata prova') && library.side.querySelector(`[data-src="${pl.id}"] .cnt`).textContent === '2');
        library.selected = tB.id;
        library.wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        check('Canc in una playlist toglie il brano solo dalla playlist', pl.trackIds.length === 1 && library.get(tB.id), pl.trackIds);
        await shot('06-playlist');

        // tasto ✕ della riga: il primo clic chiede conferma, il secondo toglie il brano da libreria e playlist
        library.setSource('all');
        const [tDel] = library.addPaths(['C:/selftest/da-eliminare.mp3']);
        library.addToPlaylist(pl, [tDel.id]);
        library.render();
        const delBtn = () => library.tbody.querySelector(`tr[data-id="${tDel.id}"] [data-del]`);
        delBtn()?.click();
        const armed = !!delBtn()?.classList.contains('armed') && /Elimina\?/.test(delBtn().textContent) && !!library.get(tDel.id);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));   // schermata dopo il ridisegno
        await shot('06b-elimina-conferma');
        library.tbody.querySelector(`tr[data-id="${tA.id}"]`)?.click();
        const disarmed = !!delBtn() && !delBtn().classList.contains('armed') && !!library.get(tDel.id);
        delBtn()?.click(); delBtn()?.click();
        check('tasto ✕: chiede conferma, un clic altrove annulla, il secondo clic elimina da libreria e playlist',
          armed && disarmed && !library.get(tDel.id) && !pl.trackIds.includes(tDel.id), { armed, disarmed, left: !!library.get(tDel.id) });
        library.setSource(pl.id);
        library.deletePlaylist(pl);
        // ⇅ Riordina: il primo resta, poi il più adatto a quello prima; ↶ Annulla rimette l'ordine di prima
        {
          const rs = library.addPaths(['C:/selftest/riordina-1.mp3', 'C:/selftest/riordina-2.mp3', 'C:/selftest/riordina-3.mp3']);
          [124, 140, 124.5].forEach((bpm, i) => { rs[i].bpm = bpm; rs[i].key = { tonic: 9, mode: 'minor' }; });
          const plR = library.createPlaylist('Riordina prova'), ids = () => plR.trackIds.join();
          library.addToPlaylist(plR, rs.map((t) => t.id));
          library.setSource(plR.id);
          const btn = (a) => library.root.querySelector(`[data-a="${a}"]`), hidden = (a) => btn(a).classList.contains('hidden');
          const shown = !hidden('reorder') && hidden('unreorder');
          btn('reorder').click();
          const sorted = ids() === [rs[0].id, rs[2].id, rs[1].id].join() && !hidden('unreorder');
          btn('unreorder').click();
          check('⇅ Riordina mette dopo il brano più adatto, ↶ Annulla rimette l\'ordine di prima', shown && sorted && ids() === rs.map((t) => t.id).join() && hidden('unreorder'), { shown, sorted, ids: plR.trackIds });
          library.deletePlaylist(plR);
          // su Tutti i brani (qui filtrati con la ricerca) Riordina crea una playlist nuova, già in ordine
          library.setSource('all');
          library.search.value = 'riordina-';
          library.sort = { key: 'title', dir: 1 };   // il primo che si vede è riordina-1
          library.render();
          const before = library.playlists.length, visible = !hidden('reorder');
          btn('reorder').click();
          const plN = library.playlist(library.source);
          check('⇅ Riordina su Tutti i brani: playlist nuova, normale e già riordinata', visible && library.playlists.length === before + 1 && plN && !plN.smart && plN.trackIds.join() === [rs[0].id, rs[2].id, rs[1].id].join(), plN && { name: plN.name, ids: plN.trackIds });
          if (plN) library.deletePlaylist(plN);
          library.search.value = '';
          for (const t of rs) library.remove(t.id);
        }
        // ⇩: da dove importare (rekordbox o M3U, Traktor, Serato, playlist di streaming); la lettura di Serato gira nel processo principale
        {
          library.chooseImport();
          const box = document.querySelector('dialog.import'), kinds = box ? [...box.querySelectorAll('[data-s]')].map((b) => b.dataset.s) : [];
          box?.querySelector('[data-s="cancel"]').click();
          const err = await window.api.readSerato('C:/selftest-non-esiste/_Serato_').then(() => '', (e) => String(e.message || e));
          check('⇩ importa da rekordbox, Traktor, Serato e playlist di streaming; Serato senza libreria lo dice', kinds.join() === 'rekordbox,traktor,serato,stream,cancel' && !document.querySelector('dialog.import') && /libreria di Serato/.test(err), { kinds, err });
          if (cfg.serato) {
            const d = await window.api.readSerato(cfg.serato).catch((e) => ({ err: String(e.message || e) })), uno = d.tracks?.find((x) => x.title === 'Uno');
            check('Serato: libreria e crate dalla cartella _Serato_, hot cue e griglia dentro MP3, FLAC e M4A', d.tracks?.length === 3 && d.playlists?.[0]?.name === 'Serate / Sabato' && d.playlists[0].items.length === 2
              && uno?.hotcues?.[0] === 8.474 && uno.hotcueTags[0].name === 'Drop' && uno.grid?.length > 0 && d.tracks.every((x) => x.hotcues?.[0] != null && x.memory?.length === 1),
            d.err || { n: d.tracks?.length, pl: d.playlists, hot: d.tracks?.map((x) => x.hotcues?.[0]), paths: d.tracks?.map((x) => x.path) });
          }
        }
        library.setSource('all');
        // pannelli staccati: la libreria in una finestra sua continua a funzionare, poi torna al suo posto
        {
          const P = app.panels, out = P.undock('browser');
          await sleep(300);
          const away = library.root.ownerDocument !== document && !document.querySelector('#browser');
          library.setSource('all');
          const rows = library.tbody.querySelectorAll('tr[data-id]').length;
          P.dock('browser');
          check('pannelli: la libreria si stacca, funziona e torna al suo posto', out && away && rows > 0 && !!document.querySelector('#bottom > #browser') && library.root.ownerDocument === document, { out, away, rows });
        }

        // importazione: un brano nuovo con i suoi cue, uno che c'è già non perde i suoi, playlist senza doppioni
        {
          const tNew = 'C:/selftest/importato.mp3', bpm = tA.bpm, before = library.tracks.length;
          const data = { tracks: [{ path: tNew, title: 'Importato', bpm: 100, offset: 0.1, grid: [], hotcues: [null, 3], memory: [] }, { path: tA.path.toUpperCase(), bpm: 77, title: 'altro' }], playlists: [{ name: 'Prova import', items: [1, 0] }], skipped: 0 };
          await library.applyImport(data, [0, 1], data.playlists);
          await library.applyImport(data, [0, 1], data.playlists);
          const p = library.playlist(library.source), t = library.tracks.find((x) => x.path === tNew);
          check('importazione: brani e playlist senza doppioni, quelli che ci sono già non cambiano', p?.name === 'Prova import' && p.trackIds.join() === [tA.id, t?.id].join() && t.hotcues[1] === 3 && tA.bpm === bpm && library.tracks.length === before + 1, { n: library.tracks.length - before, bpm: tA.bpm });
          if (p) library.deletePlaylist(p);
          if (t) library.remove(t.id);
        }

        // playlist intelligente, voto, suggeriti
        library.edit(tB, { rating: 4 });
        library.saveSmart(null, 'Prova intelligente', { match: 'all', rules: [{ field: 'rating', op: 'min', value: '4' }], order: 'added', limit: 0 });
        const sp = library.playlist(library.source), inSmart = library.view.includes(tB);
        library.edit(tB, { rating: undefined });
        check('playlist intelligente: il brano entra con 4 stelle ed esce senza', !!sp && inSmart && !library.view.includes(tB) && library.order() === null, { inSmart });
        library.deletePlaylist(sp);
        library.setRef(decks.A);
        library.setSource('suggest');
        check('suggeriti: dal più adatto, senza i brani già sui deck', library.view.every((t, i, v) => t !== decks.A.track && t !== decks.B.track && (!i || library.match.get(v[i - 1].id).score >= library.match.get(t.id).score)), library.view.length);
        library.setSource('history');
        document.querySelector('[data-a="setlist"]').click();
        const setRows = document.querySelectorAll('.setlist .set-list label').length;
        document.querySelector('.setlist')?.close();
        library.setSource('all');
        check('cronologia: la finestra Scaletta elenca i brani della serata', setRows > 0 && document.querySelector('[data-a="setlist"]').classList.contains('hidden'), setRows);
        check('playlist eliminata', !library.playlists.includes(pl) && library.source === 'all');
      }

      if (cfg.yt) {
        const res = await window.api.ytSearch(cfg.yt);
        check('ricerca YouTube', res.length > 0, res.slice(0, 3).map((r) => r.title));
        if (res.length) {
          const meta = await window.api.ytDownload({ id: res[0].id, url: res[0].url, audioOnly: false });
          check('download YouTube (video)', !!meta.path, meta);
          const t = library.addStream(meta, 'youtube', res[0].thumb);
          await app.loadToDeck(t, 'B');
          check('video YouTube caricato sul deck B', decks.B.track === t && decks.B.hasVideo, { hasVideo: decks.B.hasVideo, dur: decks.B.duration });
          check('analisi del video YouTube', await waitFor(() => decks.B.peaks && !decks.B.analyzing, 60000), { bpm: decks.B.bpm });
          decks.B.play();
          await sleep(2500);
          check('audio dal video YouTube', engine.channels.B.level() > 0.01, engine.channels.B.level());
          app.video.openExternal();
          await sleep(800);
          const ev = app.video.ext && app.video.ext.document.getElementById('vB');
          check('finestra video esterna riceve il video', !!(ev && ev.srcObject && ev.srcObject.getVideoTracks().length), {});
          if (app.video.ext) app.video.ext.close();
          await shot('03-youtube');
          decks.B.pause();
        }
      }
      if (cfg.audius) {
        // scheda Audius come la usa l'utente: cerca, poi A sul primo risultato
        for (const d of [decks.A, decks.B]) d.pause();
        const panel = app.audiusPanel;
        await panel.search(cfg.audius);
        check('ricerca su Audius', panel.results.length > 0 && panel.results.every((r) => r.artist), panel.results.slice(0, 3).map((r) => `${r.artist} - ${r.title}`));
        if (panel.results.length) {
          // il primo brano che si può scaricare: quelli con il download in vendita non hanno il tasto A
          const btnA = panel.list.querySelector('.yt-item [data-act="A"]'), r0 = btnA && panel.results[+btnA.closest('.yt-item').dataset.i];
          btnA?.click();
          const loaded = await waitFor(() => decks.A.track && decks.A.track.source === 'audius', 90000);
          const t = decks.A.track;
          check('brano di Audius scaricato e caricato sul deck A, con l\'artista', loaded && r0 && t.artist === r0.artist && t.audiusId === r0.id, t && { artist: t.artist, title: t.title });
          check('analisi del brano di Audius (BPM di Dawnset)', await waitFor(() => decks.A.peaks && !decks.A.analyzing && decks.A.bpm > 0, 60000), { bpm: decks.A.bpm });
          check('nella libreria il brano di Audius ha il suo segno', !!library.root.querySelector(`tr[data-id="${t && t.id}"] .src.audius`) || !library.view.includes(t), {});
        }
      }
      {
        // Jamendo: ogni utente usa la sua chiave. Senza chiave la scheda spiega come averla e non cerca; la chiave si
        // incolla nella scheda o nelle Impostazioni; nell'import delle playlist Jamendo si chiama solo se c'è la chiave
        const keys0 = { ...(app.settings.s.keys || {}) };
        app.settings.s.keys = { ...keys0, jamendo: '' };
        const jp = app.jamendoPanel;
        const search0 = jp.svc.search, jsearched = [];
        let jfail = null;   // errore da far dare alla ricerca finta
        jp.svc.search = async (q) => { jsearched.push(q); if (jfail) throw new Error(jfail); return [{ id: 'jr-prova', title: 'Risultato Qxzv', artist: 'Artista Kzzq', duration: 200, genre: 'house', license: 'http://creativecommons.org/licenses/by/3.0/', permalink: 'https://www.jamendo.com/track/1' }]; };
        const toastText = () => (document.getElementById('toast') || {}).textContent || '';
        await jp.search('house');
        const help = jp.list.querySelector('.key-help');
        check('Jamendo senza chiave: la scheda spiega come averla e non cerca', !!help && !jp.results.length && /devportal\.jamendo\.com/.test(help.textContent), { html: jp.list.textContent.slice(0, 100) });
        help.querySelector('input').value = '  chiave-di-prova  ';
        help.querySelector('[data-a="key-save"]').click();
        await sleep(50);   // salvata la chiave parte la ricerca chiesta: la si lascia finire
        const setIn = document.querySelector('#set-jamendo');
        check('chiave di Jamendo incollata nella scheda: salvata ripulita, la vedono anche le Impostazioni', app.settings.s.keys.jamendo === 'chiave-di-prova' && !!setIn && !jp.list.querySelector('.key-help'), { k: app.settings.s.keys.jamendo, set: !!setIn });
        setIn.value = ' altra ';
        setIn.dispatchEvent(new Event('change'));
        check('chiave di Jamendo dalle Impostazioni (sezione Servizi online)', app.settings.s.keys.jamendo === 'altra', { k: app.settings.s.keys.jamendo });
        // Salva a vuoto lo dice; Invio nel campo salva; dopo il salvataggio la ricerca chiesta parte da sola
        app.settings.s.keys.jamendo = '';
        jp.results = [];
        jsearched.length = 0;
        await jp.search('techno');
        let kh = jp.list.querySelector('.key-help');
        kh.querySelector('[data-a="key-save"]').click();
        check('Jamendo: Salva senza chiave dice di incollarla', /Client ID/.test(toastText()) && !!jp.list.querySelector('.key-help') && app.settings.s.keys.jamendo === '', { toast: toastText() });
        kh.querySelector('input').value = ' chiave-invio ';
        kh.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await sleep(50);
        check('Jamendo: Invio nel campo della chiave la salva', app.settings.s.keys.jamendo === 'chiave-invio', { k: app.settings.s.keys.jamendo });
        check('Jamendo: salvata la chiave, la ricerca chiesta parte da sola', jsearched.join() === 'techno' && jp.results.length === 1 && !!jp.list.querySelector('.yt-item'), { searched: jsearched });
        // chiave rifiutata da Jamendo → il campo ricompare nella scheda, con la chiave da correggere; troppe richieste no
        jfail = "Error invoking remote method 'jamendo:search': Error: la chiave di Jamendo non è valida: controllala nelle Impostazioni (Servizi online)";
        await jp.search('techno');
        kh = jp.list.querySelector('.key-help');
        check('Jamendo: chiave rifiutata, il campo ricompare nella scheda con la chiave da correggere', !!kh && kh.querySelector('input').value === 'chiave-invio', { html: jp.list.textContent.slice(0, 80) });
        jfail = null;
        kh.querySelector('input').value = 'chiave-giusta';
        kh.querySelector('[data-a="key-save"]').click();
        await sleep(50);
        jfail = "Error invoking remote method 'jamendo:search': Error: Jamendo: troppe richieste, riprova tra un po'";
        await jp.search('techno');
        check('Jamendo: chiave corretta dalla scheda; con troppe richieste il campo non ricompare', app.settings.s.keys.jamendo === 'chiave-giusta' && !jp.list.querySelector('.key-help'), { k: app.settings.s.keys.jamendo });
        jfail = null;
        jp.svc.search = search0;
        jp.results = [];
        // import di una playlist con un brano che c'è solo su Jamendo (servizio finto: niente rete)
        const jcalls = [];
        const fakeJ = { id: 'jt-prova', title: 'Brano Jamendo Qxzv', artist: 'Artista Kzzq', duration: 0, bpm: null, key: null, genre: 'house', permalink: 'https://www.jamendo.com/track/1', license: 'http://creativecommons.org/licenses/by/3.0/', download: 'https://prod-1.storage.jamendo.com/x' };
        const api = { ...window.api, audiusSearch: async () => [], jamendoSearch: async (q, k) => { jcalls.push(k); return [fakeJ]; },
          jamendoDownload: async (t) => ({ jamendoId: t.id, path: 'C:/dawnset-prova-jamendo/jt-prova.mp3', title: t.title, artist: t.artist, duration: 200, genre: t.genre, permalink: t.permalink, license: t.license }) };
        const jcsv = 'Track name,Artist name\n"Brano Jamendo Qxzv","Artista Kzzq"\n';
        app.settings.s.keys.jamendo = '';
        let jb = openStreamImport(library, parseCsv(jcsv, 'Prova Jamendo.csv'), { youtube: false, api });
        await Promise.race([jb.ready, sleep(20000)]);
        check('import senza chiave di Jamendo: Jamendo non si chiama, nessun "servizio che non risponde"', jcalls.length === 0 && !jb.rows()[0].pick && !/non hanno risposto/.test(jb.textContent), { calls: jcalls.length });
        const ytLabel = () => jb.querySelector('[data-s="yt"]').closest('label').textContent;
        check('import senza chiave di Jamendo: la casella di YouTube non nomina Jamendo', !/Jamendo/.test(ytLabel()), { label: ytLabel() });
        jb.close();
        app.settings.s.keys.jamendo = 'altra';
        jb = openStreamImport(library, parseCsv(jcsv, 'Prova Jamendo.csv'), { youtube: false, api });
        await Promise.race([jb.ready, sleep(20000)]);
        const jpick = jb.rows()[0].pick;
        check('import con la chiave: la casella di YouTube nomina anche Jamendo', /Jamendo/.test(ytLabel()), { label: ytLabel() });
        jb.querySelector('[data-s="ok"]').click();
        const jpl = await Promise.race([jb.finished, sleep(20000)]);
        const jt = library.tracks.find((t) => t.jamendoId === 'jt-prova');
        library.setSource('all');
        await sleep(100);
        check('import con la chiave: brano trovato su Jamendo, in libreria con il segno Jamendo e la licenza', jcalls[0] === 'altra' && jpick?.src === 'jamendo' && jt?.source === 'jamendo' && jt.license && !!library.root.querySelector(`tr[data-id="${jt.id}"] .src.jamendo`) && jpl?.trackIds.includes(jt.id),
          { calls: jcalls, src: jpick?.src, t: jt && { s: jt.source, l: jt.license } });
        const jbadge = jt && library.root.querySelector(`tr[data-id="${jt.id}"] .src.jamendo`);
        check('brano di Jamendo in libreria: la licenza si legge sul segno Jamendo', !!jbadge && /CC BY/.test(jbadge.title) && /Kzzq/.test(jbadge.title), { title: jbadge && jbadge.title });
        jb.close();
        if (jpl) library.deletePlaylist(jpl);
        if (jt) library.remove(jt.id);
        app.settings.s.keys = keys0;
        app.settings.save();
        if (cfg.jamendoKey) {
          // prova dal vivo con la chiave vera dell'utente: cerca, poi A sul primo risultato
          app.settings.s.keys = { ...keys0, jamendo: cfg.jamendoKey };
          for (const d of [decks.A, decks.B]) d.pause();
          await jp.search('house');
          check('ricerca su Jamendo (chiave dell\'utente)', jp.results.length > 0 && jp.results.every((r) => r.artist && r.license), jp.results.slice(0, 3).map((r) => `${r.artist} - ${r.title}`));
          if (jp.results.length) {
            jp.list.querySelector('.yt-item [data-act="A"]').click();
            const ok = await waitFor(() => decks.A.track && decks.A.track.source === 'jamendo', 90000);
            check('brano di Jamendo scaricato e caricato sul deck A', ok && decks.A.track.jamendoId === jp.results[0].id, decks.A.track && decks.A.track.title);
          }
          app.settings.s.keys = keys0;
        }
      }
      {
        // preascolto dalla libreria: suona solo in cuffia (lettore P del motore); senza uscita cuffia non suona
        const same = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
        const pvT = library.tracks.filter((t) => t.source === 'local' && cfg.tracks.some((p) => same(p, t.path)));
        if (pvT.length >= 2) {
          const [p1, p2] = pvT;
          const setCue = (v) => Object.defineProperty(engine, 'cueAvailable', { get: () => v, configurable: true });
          const toastPv = () => (document.getElementById('toast') || {}).textContent || '';
          const bar = () => library.root.querySelector('.pv-bar');
          const barOn = () => !!bar() && !bar().classList.contains('hidden');
          const press = (id) => { const b = library.root.querySelector(`tr[data-id="${id}"] [data-pv]`); if (b) b.click(); else library.preview(id); };
          library.setSource('all');
          await sleep(100);
          const dA = decks.A.track, dB = decks.B.track;
          setCue(false);
          press(p1.id);
          await sleep(300);
          check('preascolto senza cuffia: avviso e non suona', /Preascolto spento/.test(toastPv()) && library.previewId == null && !barOn(), { toast: toastPv() });
          setCue(true);
          press(p1.id);
          const pvOk = await waitFor(() => engine.preview.playing === 1 && library.previewId === p1.id, 20000);
          check('preascolto: suona in cuffia, la barra mostra il brano, il tasto è acceso', pvOk && barOn() && bar().textContent.includes(p1.title) && !!library.root.querySelector(`tr[data-id="${p1.id}"] .pv.on`) && decks.A.track === dA && decks.B.track === dB,
            { playing: engine.preview.playing, id: library.previewId, bar: bar() && bar().textContent.slice(0, 60) });
          await shot('16-preascolto');
          check('preascolto: parte dal punto forte (Ritornello, poi il primo cue, poi un terzo del brano)', library.previewStart({ hotcues: [1, null, null, 42], hotcueTags: [null, null, null, { name: 'Ritornello', color: 0 }], duration: 300 }) === 42
            && library.previewStart({ hotcues: [null, 7], duration: 300 }) === 7 && library.previewStart({ hotcues: [], duration: 300 }) === 100 && library.previewStart({ duration: 0 }) === 0);
          if (barOn()) {
            const tr = bar().querySelector('.pv-track'), rc = tr.getBoundingClientRect();
            tr.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2 }));
            await sleep(400);
          }
          const pdur = library.previewDur || 0;
          check('preascolto: clic sulla barra salta lì', pdur > 0 && Math.abs(engine.preview.pos - pdur / 2) < pdur * 0.05, { pos: engine.preview.pos, dur: pdur });
          press(p1.id);   // ferma
          await sleep(300);
          press(p2.id); press(p1.id);   // due clic veloci: vale l'ultimo
          await waitFor(() => engine.preview.playing === 1 && library.previewId === p1.id, 20000);
          await sleep(600);
          check('preascolto: due clic veloci, suona l\'ultimo scelto', library.previewId === p1.id && barOn() && bar().textContent.includes(p1.title) && !library.root.querySelector(`tr[data-id="${p2.id}"] .pv.on`),
            { id: library.previewId, bar: bar() && bar().textContent.slice(0, 60) });
          press(p1.id);
          await sleep(300);
          check('preascolto: ripremere ferma', library.previewId == null && !barOn() && engine.preview.playing === 0, { id: library.previewId, playing: engine.preview.playing });
          library.root.querySelector(`tr[data-id="${p1.id}"] [data-pv]`)?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          await sleep(600);
          check('preascolto: il doppio clic sul tasto 🎧 non carica il brano su un deck', decks.A.track === dA && decks.B.track === dB, { A: decks.A.track?.title, B: decks.B.track?.title });
          library.stopPreview();
          const fake = { ...p2, id: 'pv-prova', title: 'Prova preascolto' };
          library.tracks.push(fake); library.byId.set(fake.id, fake);
          await library.preview(fake.id);
          await waitFor(() => engine.preview.playing === 1, 20000);
          library.remove(fake.id);
          library.byPath.set(p2.path, p2);
          await sleep(300);
          check('preascolto: brano eliminato, si ferma', library.previewId == null && !barOn() && engine.preview.playing === 0, { id: library.previewId, playing: engine.preview.playing });
          await library.preview(p2.id);
          engine.emit('preview-ended');
          await sleep(100);
          check('preascolto: a fine brano barra nascosta e tasto spento', library.previewId == null && !barOn() && !library.root.querySelector('.pv.on'), { id: library.previewId });
          library.stopPreview();
          delete engine.cueAvailable;
        }
      }
      {
        // cue automatici: sui brani senza hot cue, dalle parti del brano; tolti non tornano; spenti dall'impostazione
        const same = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
        const base = library.tracks.find((t) => t.source === 'local' && cfg.tracks.some((p) => same(p, t.path)));
        if (base) {
          const dA0 = decks.A.track, ac0 = app.settings.s.autoCues;
          const mk = (id) => { const t = { ...base, id, title: `Prova cue ${id}`, hotcues: [null, null, null, null], memory: [] }; delete t.hotcueTags; delete t.autoCues; library.tracks.push(t); library.byId.set(id, t); return t; };
          const loadA = async (t) => { await app.loadToDeck(t, 'A'); await waitFor(() => decks.A.track === t && !decks.A.analyzing && !decks.A.loading, 30000); await sleep(150); };
          const names = new Set(['Inizio', 'Fine intro', 'Break', 'Ritornello', 'Outro']);
          for (const d of [decks.A, decks.B]) d.pause();
          app.settings.s.autoCues = true; app.settings.apply();
          // brano mai analizzato (senza BPM): i cue arrivano già al primo caricamento
          const t0 = mk('ac-prova-0');
          t0.bpm = null; t0.offset = 0; t0.key = null; delete t0.grid;
          await loadA(t0);
          check('cue automatici: già al primo caricamento di un brano mai analizzato', t0.hotcueTags?.[0]?.name === 'Inizio' && decks.A.hotcues[0] != null, { hc: t0.hotcues, bpm: t0.bpm });
          decks.A.eject();
          const t1 = mk('ac-prova-1');
          await loadA(t1);
          check('cue automatici: messi da soli sul brano senza cue', t1.hotcues[0] != null && t1.hotcueTags?.[0]?.name === 'Inizio' && t1.hotcueTags[0].color === 1 && decks.A.hotcues[0] === t1.hotcues[0]
            && t1.autoCues?.length >= 1 && t1.autoCues.every((i) => names.has(t1.hotcueTags[i]?.name)), { hc: t1.hotcues, tags: t1.hotcueTags, auto: t1.autoCues, sections: decks.A.sections && decks.A.sections.sections.map((x) => x.label) });
          await shot('17-cue-automatici');
          openTrack(library, t1);
          await sleep(300); await shot('17b-togli-cue-automatici');
          const card = library.root.ownerDocument.querySelector('dialog.track-card');
          card?.querySelector('[data-s="auto-off"]')?.click();
          await sleep(150);
          check('cue automatici: tolti dalla scheda, anche sul deck', !!card && t1.hotcues.every((x) => x == null) && decks.A.hotcues.every((x) => x == null), { hc: t1.hotcues, deck: decks.A.hotcues });
          card?.close();
          decks.A.eject();
          await loadA(t1);
          check('cue automatici: non tornano dopo averli tolti', t1.hotcues.every((x) => x == null) && decks.A.hotcues.every((x) => x == null), { hc: t1.hotcues });
          app.settings.s.autoCues = false; app.settings.apply();
          const t2 = mk('ac-prova-2');
          await loadA(t2);
          check('cue automatici: spenti dall\'impostazione', t2.hotcues.every((x) => x == null) && t2.autoCues === undefined, { hc: t2.hotcues, auto: t2.autoCues });
          // Analizza su un brano caricato su un deck: niente cue dal tasto (li metterebbe solo nel brano, non nel deck)
          library.autoCuesOn = true;
          const batch = library.batchAutoCues ? library.batchAutoCues(t2, { peaks: decks.A.peaks, peaksRate: decks.A.peaksRate, duration: decks.A.duration }) : null;
          check('cue automatici: Analizza non tocca un brano caricato su un deck', Array.isArray(batch) && !batch.length && t2.hotcues.every((x) => x == null), { batch, hc: t2.hotcues });
          decks.A.eject();
          if (dA0) await loadA(dA0);
          for (const t of [t0, t1, t2]) library.remove(t.id);
          library.byPath.set(base.path, base);
          app.settings.s.autoCues = ac0; app.settings.apply();
        }
      }
      {
        // ripartenza dopo una chiusura sbagliata (simulata nella stessa finestra): istantanea, deck vuotati e manopole
        // cambiate, poi la ripresa che fa l'avvio dopo un blocco ('app'): brani fermi dov'erano, tempo e mixer come prima
        const same = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
        const mine = cfg.tracks.map((p) => library.tracks.find((t) => t.source === 'local' && same(p, t.path))).filter(Boolean);
        if (mine.length >= 2) {
          const C = app.controls;
          const toastTxt = () => (document.getElementById('toast') || {}).textContent || '';
          const keep = { A: decks.A.track, B: decks.B.track, xf: C.xf.value, fader: C['A.fader'].value, range: decks.A.pitchRange, keylock: decks.A.keylock, tempo: C['A.tempo'].value };
          const loadOn = async (t, id) => { await app.loadToDeck(t, id); await waitFor(() => decks[id].track === t && !decks[id].loading, 30000); };
          for (const d of Object.values(decks)) d.pause();
          await loadOn(mine[0], 'A'); await loadOn(mine[1], 'B');
          decks.A.setPitchRange(10); C['A.tempo'].set(0.2); decks.A.setKeylock(false);
          decks.A.seek(20); decks.A.play(); decks.B.seek(35);
          C.xf.set(0.3); C['A.fader'].set(0.6);
          const cf0 = engine.colorType, cfx = cf0 === 1 ? 2 : 1, curve0 = engine.xfCurve;
          C['A.trim'].set(0.3); engine.channels.A.setCue(true); engine.setColorFx(cfx); engine.setCrossfader(engine.xfader, 'cut');
          await waitFor(() => !decks.A.analyzing && !decks.B.analyzing, 20000);
          await sleep(400);
          const snap = snapshotOf(app);
          decks.A.eject(); decks.B.eject();
          C.xf.set(0.5); C['A.fader'].set(0.9);
          C['A.trim'].set(0); engine.channels.A.setCue(false); engine.setColorFx(cf0); engine.setCrossfader(engine.xfader, 'mix');
          await bootSession(app, { mode: 'app', snap });
          await sleep(300);
          check('ripartenza: dopo una chiusura sbagliata i brani tornano sui loro deck, fermi', decks.A.track?.id === mine[0].id && decks.B.track?.id === mine[1].id && !decks.A.playing && !decks.B.playing && engine.deck.A.playing === 0,
            { A: decks.A.track?.title, B: decks.B.track?.title, playA: engine.deck.A.playing });
          check('ripartenza: posizioni, tempo, key lock e mixer come prima', Math.abs(engine.deck.A.pos - snap.decks.A.pos) < 0.1 && Math.abs(engine.deck.B.pos - snap.decks.B.pos) < 0.1
            && Math.abs(decks.A.pitch - 2) < 0.01 && decks.A.keylock === false && C.xf.value === 0.3 && C['A.fader'].value === 0.6,
            { posA: engine.deck.A.pos, snapA: snap.decks.A?.pos, posB: engine.deck.B.pos, snapB: snap.decks.B?.pos, pitch: decks.A.pitch, keylock: decks.A.keylock, xf: C.xf.value, fader: C['A.fader'].value });
          check('ripartenza: avviso giusto', toastTxt() === restoreMessage('app', []), { toast: toastTxt() });
          await waitFor(() => !decks.A.analyzing, 20000);
          check('ripartenza: TRIM del DJ anche dopo l\'analisi, CUE, COLOR FX e curva come prima, BEAT FX a tempo', C['A.trim'].value === 0.3 && engine.channels.A.cueOn === true
            && engine.colorType === cfx && engine.xfCurve === 'cut' && document.querySelector('.xf-curve')?.value === 'cut' && engine.bfx.manualMs == null,
            { trim: C['A.trim'].value, cue: engine.channels.A.cueOn, color: engine.colorType, curve: engine.xfCurve, sel: document.querySelector('.xf-curve')?.value, manualMs: engine.bfx.manualMs });
          const snap2 = { ...snap, decks: { ...snap.decks, B: { ...snap.decks.B, trackId: 'sparito', path: 'C:/non/esiste.wav', title: 'Brano sparito' } } };
          decks.A.eject(); decks.B.eject();
          await bootSession(app, { mode: 'app', snap: snap2 });
          check('ripartenza: un brano sparito lascia il deck vuoto e l\'avviso lo nomina', decks.B.track == null && decks.A.track?.id === mine[0].id && toastTxt().includes('Brano sparito'),
            { A: decks.A.track?.title, B: decks.B.track?.title, toast: toastTxt() });
          // come prima
          decks.A.eject(); decks.B.eject();
          decks.A.setPitchRange(keep.range); C['A.tempo'].set(keep.tempo); decks.A.setKeylock(keep.keylock); C.xf.set(keep.xf); C['A.fader'].set(keep.fader);
          C['A.trim'].set(0); engine.channels.A.setCue(false); engine.setColorFx(cf0); engine.setCrossfader(engine.xfader, curve0);
          const sel = document.querySelector('.xf-curve'); if (sel) sel.value = curve0;
          if (keep.A) await loadOn(keep.A, 'A');
          if (keep.B) await loadOn(keep.B, 'B');
        }
      }
      {
        // playlist di streaming da CSV: un brano della libreria, uno inventato, (con la rete) uno di Audius, e il primo ripetuto
        const own = library.tracks.find((t) => t.source === 'local' && t.artist && t.title);
        if (own) {   // senza brani di prova (DECK_SELFTEST_TRACKS) non c'è un brano della libreria da ritrovare
        const au = cfg.audius ? (await window.api.audiusSearch(cfg.audius).catch(() => []))[1] || null : null;
        const line = (t, a) => `"${t.replace(/"/g, '""')}","${a.replace(/"/g, '""')}"`;
        const csv = ['Track name,Artist name', line(own.title, own.artist), line('Brano Inventato Zqxw', 'Nessuno Vqkj'), ...(au ? [line(au.title, au.artist)] : []), line(own.title, own.artist)].join('\n');
        const box = openStreamImport(library, parseCsv(csv, 'Prova streaming.csv'), { youtube: false });
        const tooLong = (ms) => new Promise((r) => setTimeout(() => r('troppo lento'), ms));
        await Promise.race([box.ready, tooLong(60000)]);
        const rows = box.rows(), res = rows.map((r) => (r.pick ? r.pick.src : null));
        check('playlist di streaming: il brano della libreria trovato nei tuoi file, quello inventato no', res[0] === 'local' && rows[0].pick.x === own && res[1] === null && res[res.length - 1] === 'local', res);
        if (au) check('playlist di streaming: il brano di Audius trovato', ['audius', 'local'].includes(res[2]), rows[2].pick && rows[2].pick.label);
        box.querySelector('[data-s="ok"]').click();
        const p = await Promise.race([box.finished, tooLong(120000)]);
        const want = [own.id, ...(au ? [library.tracks.find((t) => t.audiusId === au.id || (rows[2].pick && t === rows[2].pick.x))?.id] : [])];
        check('playlist di streaming creata con lo stesso nome e ordine, il brano ripetuto una volta sola', p && p.name === 'Prova streaming' && JSON.stringify(p.trackIds) === JSON.stringify(want)
          && (!au || library.tracks.filter((t) => t.audiusId === au.id).length <= 1), p && { name: p.name, ids: p.trackIds.length, want: want.length });
        box.close();
        library.setSource('all');
        }
      }
      {
        // accoglienza: percorso DJ con Avanti fino in fondo; tour per chi è alle prime armi che va avanti da solo con PLAY, SYNC e crossfader
        const two = library.tracks.filter((t) => t.source === 'local').slice(0, 2);
        const dj = openOnboarding(app, 'dj');
        for (let i = 0; i < 5; i++) dj.box.querySelector('[data-ob="next"]')?.click();
        const djRes = await Promise.race([dj.done, sleep(5000).then(() => 'ferma')]);
        check('accoglienza per DJ: cinque passi con Avanti, poi si chiude e si ricorda', djRes === 'dj' && app.settings.s.onboarded === 'dj' && !document.querySelector('.ob-box'), { djRes, onboarded: app.settings.s.onboarded });
        if (two.length === 2) {
          const nw = openOnboarding(app, 'new', { music: two });
          nw.box.querySelector('[data-ob="next"]').click();   // passo dell'uscita audio
          const at = (id) => waitFor(() => nw.step() === id, 15000);
          const steps = [await at('playA')];
          document.querySelector('#deck-A [data-a="play"]').click();
          steps.push(await at('wave'));
          for (const id of ['eq', 'cue', 'playB']) { document.querySelector('.ob-bubble [data-ob="next"]').click(); steps.push(await at(id)); }
          document.querySelector('#deck-B [data-a="play"]').click();
          steps.push(await at('syncB'));
          document.querySelector('#deck-B [data-a="sync"]').click();
          steps.push(await at('xfade'));
          app.controls.xf.set(1);
          steps.push(await at('automix'));
          document.querySelector('.ob-bubble [data-ob="next"]').click();
          steps.push(await at('library'));
          document.querySelector('.ob-bubble [data-ob="next"]').click();
          const nwRes = await Promise.race([nw.done, sleep(5000).then(() => 'ferma')]);
          check('accoglienza alle prime armi: il tour va avanti da solo con PLAY, SYNC e crossfader fino al primo mix', steps.every(Boolean) && nwRes === 'new' && decks.A.track === two[0] && decks.B.track === two[1] && !document.querySelector('.ob-bubble'), { steps, nwRes });
          for (const d of [decks.A, decks.B]) d.pause();
          // chiusa a metà: niente fumetti rimasti, la risposta resta
          const half = openOnboarding(app, 'new', { music: two });
          half.box.querySelector('[data-ob="next"]').click();
          await waitFor(() => half.step() === 'playA', 15000);
          document.querySelector('.ob-bubble [data-ob="close"]').click();
          await Promise.race([half.done, sleep(3000)]);
          check('accoglienza chiusa a metà: nessun fumetto rimasto, risposta salvata', !document.querySelector('.ob-bubble, .ob-ring, .ob-box') && app.settings.s.onboarded === 'new', {});
          for (const d of [decks.A, decks.B]) d.pause();
          // dopo la revisione: la finestra non copre la richiesta di ffmpeg; una sola accoglienza aperta; i tasti
          // non tengono il fuoco (la tastiera resta alla console); deck che suona: niente tour né crossfader spostato;
          // brano che non si carica: nessun tour su deck vuoti; ffmpeg rifiutato: si dice perché
          const corner = document.createElement('dialog');
          corner.className = 'update-box';
          corner.innerHTML = '<h2>x</h2><p>prova</p><div class="up-actions"><button>Non ora</button><button>Installa</button></div>';
          document.body.append(corner); corner.show();
          const o1 = openOnboarding(app), o2 = openOnboarding(app);
          const a = o2.box.getBoundingClientRect(), b = corner.getBoundingClientRect();
          const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
          o2.box.querySelector('[data-ob="dj"]').dispatchEvent(md);
          check('accoglienza: non copre la richiesta di ffmpeg, una sola aperta, i tasti non rubano la tastiera', apart && document.querySelectorAll('.ob-box').length === 1 && md.defaultPrevented, { a: [a.left, a.top, a.right, a.bottom], b: [b.left, b.top, b.right, b.bottom], n: document.querySelectorAll('.ob-box').length });
          corner.remove();
          o2.box.querySelector('[data-ob="skip"]').click();
          await Promise.race([o1.done, o2.done, sleep(2000)]);
          app.controls.xf.set(0.5);
          const xf0 = app.engine.xfader, trB = decks.B.track;
          decks.A.play();
          const busy = openOnboarding(app, 'new', { music: [two[1], two[0]] });
          busy.box.querySelector('[data-ob="next"]').click();
          await sleep(1500);
          check('accoglienza con un deck che suona: niente tour, crossfader e deck B lasciati stare', !busy.step() && /ferma/i.test(busy.box.textContent) && app.engine.xfader === xf0 && decks.B.track === trB, { step: busy.step(), xf: app.engine.xfader, xf0, text: busy.box.textContent.slice(0, 120) });
          busy.box.querySelector('[data-ob="close"]').click();
          decks.A.pause();
          const bad = openOnboarding(app, 'new', { music: [{ ...two[0], id: 'manca', path: 'C:/non-esiste/manca.wav' }, two[1]] });
          bad.box.querySelector('[data-ob="next"]').click();
          await waitFor(() => bad.box.querySelector('[data-ob="retry"]') || bad.step(), 15000);
          check('accoglienza con un brano che non si carica: nessun tour su deck vuoti, c\'è Riprova', !bad.step() && !!bad.box.querySelector('[data-ob="retry"]'), { step: bad.step() });
          bad.box.querySelector('[data-ob="close"]').click();
          const tools = app.tools;
          app.tools = { ...tools, has: () => false, need: async () => false, check: tools.check, missing: ['ffmpeg'] };
          const noff = openOnboarding(app, 'new', { music: two });
          noff.box.querySelector('[data-ob="next"]').click();
          await sleep(800);
          check('accoglienza senza ffmpeg: si dice che serve, nessun tour', !noff.step() && /ffmpeg/.test(noff.box.textContent), { text: noff.box.textContent.slice(0, 120) });
          noff.box.querySelector('[data-ob="close"]').click();
          app.tools = tools;
        }
      }
      {
        // YouTube spento di serie (l'autotest gira senza DAWNSET_YTDLP): niente scheda, niente ricerca su YouTube nell'import
        const ytTab = document.querySelector('.tab[data-tab="youtube"]');
        const yst = await window.api.yt.state();   // con DAWNSET_YTDLP (prove YouTube vere) YouTube è acceso: le prove "spento" non valgono
        const gone = (n) => !n || getComputedStyle(n).display === 'none';   // nascosto davvero, non solo l'attributo
        if (yst.env) { app.setYoutube?.(false); console.log('[selftest] YouTube acceso da DAWNSET_YTDLP: prove "spento di serie" saltate'); }
        else check('YouTube spento di serie: niente scheda YouTube', !!ytTab && gone(ytTab) && app.youtube?.on === false, { hidden: ytTab?.hidden, on: app.youtube?.on });
        const real = library.tools;
        const csv2 = 'Track name,Artist name\n"Brano Inventato Zqxw","Nessuno Vqkj"\n"Altro Inventato Kqzv","Nessuno Vqkj"\n';
        let asks = [], modalWhenAsked = null;
        library.tools = { has: () => false, need: async (...n) => { asks.push(...n); modalWhenAsked = !!document.querySelector('dialog.stream-import:modal'); return false; } };
        let box = openStreamImport(library, parseCsv(csv2, 'x.csv'));
        let r = await Promise.race([box.ready.then(() => 'finita'), sleep(60000).then(() => 'bloccata')]);
        const ytRow = box.querySelector('[data-s="yt"]')?.closest('label');
        check('YouTube spento: l\'import non offre YouTube, non chiede yt-dlp e finisce', r === 'finita' && gone(ytRow) && asks.length === 0, { r, rowHidden: gone(ytRow), asks });
        const siHint = box.querySelector('.si-src .hint')?.textContent || '';
        box.close();
        library.chooseImport();   // il tasto "Playlist di streaming…" sta nella finestra "Importa da…"
        const ib = [...document.querySelectorAll('dialog.setlist.import')].pop();
        const siTitle = ib?.querySelector('[data-s="stream"]')?.title || '';
        ib?.close();
        check('YouTube spento: i testi dell\'import e del suo tasto non lo nominano', !!siTitle && !/YouTube/.test(siHint) && !/YouTube/.test(siTitle), { siHint, siTitle });
        // acceso: la richiesta degli strumenti è solo ffmpeg (yt-dlp è dell'utente), cliccabile, una volta sola
        app.setYoutube?.(true);
        asks = [];
        box = openStreamImport(library, parseCsv(csv2, 'x.csv'));
        r = await Promise.race([box.ready.then(() => 'finita'), sleep(60000).then(() => 'bloccata')]);
        check('playlist di streaming senza ffmpeg: richiesta solo di ffmpeg, cliccabile, una volta sola, poi la ricerca finisce', r === 'finita' && asks.length === 1 && asks[0] === 'ffmpeg' && modalWhenAsked === false && box.open, { r, asks, modalWhenAsked, open: box.open });
        box.close();
        // yt-dlp vecchio (YouTube cambiato): l'import lo dice, invece di dare la colpa alla connessione
        library.tools = { has: () => true, need: async () => true };
        const jk = app.settings.s.keys.jamendo;
        app.settings.s.keys.jamendo = '';
        const ytBad = { ...window.api, audiusSearch: async () => [], ytSearch: async () => { throw new Error('ERROR: [youtube] Sign in to confirm you are not a bot'); } };
        box = openStreamImport(library, parseCsv(csv2, 'x.csv'), { api: ytBad });
        r = await Promise.race([box.ready.then(() => 'finita'), sleep(60000).then(() => 'bloccata')]);
        const said = box.querySelector('[data-s="status"]').textContent;
        check('import con yt-dlp che non risponde: lo dice e propone di aggiornarlo, non parla di connessione', r === 'finita' && /yt-dlp/.test(said) && /Aggiorna yt-dlp/.test(said) && !/connessione/.test(said), { r, said });
        box.close();
        // diritti: prima di scaricare da YouTube una finestra chiede di confermare di avere i diritti sul brano
        const rightsBox = () => [...document.querySelectorAll('dialog.yt-rights')].find((d) => d.open);
        const waitRights = async () => { for (let i = 0; i < 100 && !rightsBox(); i++) await sleep(50); return rightsBox(); };
        const fakeYt = (id, title) => ({ id, url: `https://www.youtube.com/watch?v=${id}`, title, channel: 'Nessuno Vqkj', duration: 200, thumb: '' });
        let dls = [];
        const ytFake = { ...window.api, audiusSearch: async () => [], ytDownload: async (o) => { dls.push(o.id); return { path: `${cfg.tracks[0]}.prova-${o.id}.wav`, title: `Prova ${o.id}`, artist: 'Nessuno Vqkj', duration: 200, ytId: o.id }; } };
        const panel = app.youtubePanel, realApi = panel?.api;
        if (panel) panel.api = ytFake;
        const item = fakeYt('zqxwDiritti1', 'Brano Diritti Zqxw'), rowEl = document.createElement('div');
        let act = panel?.act(item, 'lib', rowEl);
        let rb = await waitRights();
        const rtext = rb?.textContent || '';
        rb?.querySelector('[data-r="no"]')?.click();
        await act;
        const noDl = dls.length === 0 && !library.tracks.some((t) => t.ytId === item.id);
        act = panel?.act(item, 'lib', rowEl);
        (await waitRights())?.querySelector('[data-r="yes"]')?.click();
        await act;
        const dlsYes = dls.length, added = library.tracks.find((t) => t.ytId === item.id);
        act = panel?.act(item, 'lib', rowEl);
        await sleep(300);
        const askedAgain = !!rightsBox();
        rightsBox()?.querySelector('[data-r="no"]')?.click();
        await act;
        check('scheda YouTube: prima di aggiungere un brano chiede i diritti (titolo, legge 633/1941, limiti di legge); Annulla non scarica, la conferma sì; un brano già in libreria non la chiede più',
          /Brano Diritti Zqxw/.test(rtext) && /633\/1941/.test(rtext) && /Nei limiti consentiti dalla legge/.test(rtext) && /pirateria/.test(rtext) && noDl && dlsYes === 1 && !!added && !askedAgain,
          { rtext: rtext.slice(0, 120), noDl, dlsYes, added: !!added, askedAgain });
        if (panel) panel.api = realApi;
        if (added) library.remove(added.id);
        // import con due brani da YouTube: una sola conferma per tutta l'importazione
        dls = [];
        const csv3 = 'Track name,Artist name\n"Diritti Uno Zqxw","Nessuno Vqkj"\n"Diritti Due Zqxw","Nessuno Vqkj"\n';
        const ytFind = { ...ytFake, ytSearch: async (q) => [/Uno/.test(q) ? fakeYt('zqxwImport1', 'Diritti Uno Zqxw') : fakeYt('zqxwImport2', 'Diritti Due Zqxw')] };
        const plCount = library.playlists.length;
        box = openStreamImport(library, parseCsv(csv3, 'Prova diritti.csv'), { api: ytFind });
        await Promise.race([box.ready, sleep(30000)]);
        box.querySelector('[data-s="ok"]').click();
        rb = await waitRights();
        const itext = rb?.textContent || '';
        rb?.querySelector('[data-r="no"]')?.click();
        await sleep(300);
        const declined = dls.length === 0 && library.playlists.length === plCount && !rightsBox();
        box.close();
        box = openStreamImport(library, parseCsv(csv3, 'Prova diritti.csv'), { api: ytFind });
        await Promise.race([box.ready, sleep(30000)]);
        box.querySelector('[data-s="ok"]').click();
        (await waitRights())?.querySelector('[data-r="yes"]')?.click();
        const fin = await Promise.race([box.finished, sleep(10000).then(() => null)]);
        check('import di playlist: una sola conferma dei diritti per 2 brani da YouTube; Annulla non scarica e non crea la playlist, la conferma scarica tutti e due',
          /2 brani/.test(itext) && /633\/1941/.test(itext) && declined && dls.length === 2 && !!fin, { itext: itext.slice(0, 120), declined, dls, fin: !!fin });
        box.close();
        rightsBox()?.close();
        if (fin) library.playlists = library.playlists.filter((x) => x !== fin);
        for (const t of library.tracks.filter((x) => /^zqxwImport/.test(x.ytId || ''))) library.remove(t.id);
        library.persist();
        app.settings.s.keys.jamendo = jk;
        library.tools = real;
        // la scheda torna; spegnendo con la scheda aperta si torna alla libreria
        const shownOn = !!ytTab && !gone(ytTab);
        ytTab?.click();
        app.setYoutube?.(false);
        check('YouTube acceso: la scheda torna; spento con la scheda aperta: si torna alla libreria', shownOn && gone(ytTab) && document.getElementById('tab-youtube').classList.contains('hidden'), { shownOn, hidden: ytTab?.hidden });
        if (!yst.env) {   // un file che Dawnset non ha proposto (qui un brano) non si salva
          const bad = await window.api.yt.set(cfg.tracks[0]);
          const st = await window.api.yt.state();
          check('impostazioni: un file non scelto con "Scegli…" non si salva', bad.ok === false && st.on === false, { bad, on: st.on });
        }
        // impostazioni chiuse con l'avviso di YouTube aperto: alla riapertura l'avviso non c'è più
        const sdlg = document.getElementById('settings');
        await app.settings.open();
        sdlg.querySelector('#set-yt-ask').hidden = false;
        sdlg.close();
        await app.settings.open();
        const askLeft = !sdlg.querySelector('#set-yt-ask').hidden;
        sdlg.close();
        check('impostazioni chiuse con l\'avviso di YouTube aperto: alla riapertura l\'avviso non c\'è', !askLeft, { askLeft });
        app.setYoutube?.(yst.on);
      }
      {
        // diritti di Jamendo e Audius: serate a pagamento sì/no, download riservati non salvati, crediti, avviso
        const ap = app.audiusPanel, realResults = ap.results, realGig = app.settings.s.gigOnly;
        app.settings.s.gigOnly = false;
        ap.results = [
          { id: 'gOk', title: 'Libero Zqxw', artist: 'Ana', duration: 200, license: '', gated: false, permalink: '/ana/libero' },
          { id: 'gBuy', title: 'In Vendita Zqxw', artist: 'Bo', duration: 200, license: '', gated: true, permalink: '/bo/vendita' },
          { id: 'gNo', title: 'Riservato Zqxw', artist: 'Cy', duration: 200, license: 'All rights reserved', gated: false, permalink: '/cy/riservato' },
        ];
        ap.render();
        const auRows = [...ap.list.querySelectorAll('.yt-item')], txt = (i) => auRows[i]?.textContent || '';
        check('Audius: ogni brano dice se si può suonare a pagamento, con la licenza in chiaro', /Serate a pagamento: sì/.test(txt(0)) && /Open Music License/.test(txt(0)) && /Serate a pagamento: no/.test(txt(2)) && /Tutti i diritti riservati/.test(txt(2)), { a: txt(0), c: txt(2) });
        check('Audius: un brano con il download a pagamento non si scarica, si apre su Audius', !!auRows[1] && !auRows[1].querySelector('[data-act]') && !!auRows[1].querySelector('[data-a="buy"]') && /Download a pagamento/.test(txt(1)) && !!auRows[0]?.querySelector('[data-act="lib"]'), { b: txt(1) });
        const gigBox = ap.root?.querySelector('.gig-only input');
        if (gigBox) { gigBox.checked = true; gigBox.dispatchEvent(new Event('change', { bubbles: true })); }
        const shown = ap.list.querySelectorAll('.yt-item').length, said = ap.status.textContent;
        check('Audius: "Solo brani per serate a pagamento" nasconde i "no" e dice quanti', !!gigBox && shown === 2 && /1 nascost/.test(said) && app.settings.s.gigOnly === true, { gigBox: !!gigBox, shown, said });
        if (gigBox) { gigBox.checked = false; gigBox.dispatchEvent(new Event('change', { bubbles: true })); }
        ap.results = realResults;
        app.settings.s.gigOnly = realGig;
        app.settings.save?.();
        ap.results.length ? ap.render() : ap.refresh();
        // libreria: la scritta accanto alla fonte
        const rowOf = (t) => { const tb = document.createElement('tbody'); tb.innerHTML = library.rowHtml({ id: 'x', path: 'x', hotcues: [], ...t }); return tb.querySelector('tr'); };
        const rNo = rowOf({ title: 'R', artist: 'Cy', source: 'audius', license: 'All rights reserved' }), rYes = rowOf({ title: 'J', artist: 'Ana', source: 'jamendo', license: 'https://creativecommons.org/licenses/by-sa/3.0/' }), rOld = rowOf({ title: 'O', artist: 'Do', source: 'audius' });
        check('libreria: serate a pagamento sì/no accanto alla fonte, niente scritta se la licenza non si sa', !!rNo?.querySelector('.gig.no') && !!rYes?.querySelector('.gig.ok') && !rOld?.querySelector('.gig') && /Serate a pagamento: no/.test(rNo?.querySelector('.gig')?.title || ''), { no: rNo?.querySelector('.gig')?.outerHTML, yes: rYes?.querySelector('.gig')?.outerHTML });
        // import delle playlist: un brano di Audius con il download riservato non si sceglie
        const gApi = { ...window.api, audiusSearch: async () => [{ id: 'gBuy2', title: 'Vendita Unica Zqxw', artist: 'Nessuno Vqkj', duration: 200, license: '', gated: true, permalink: '/x/y' }] };
        const gBox = openStreamImport(library, parseCsv('Track name,Artist name\n"Vendita Unica Zqxw","Nessuno Vqkj"\n', 'x.csv'), { youtube: false, api: gApi });
        await Promise.race([gBox.ready, sleep(30000)]);
        const gRow = gBox.rows()[0];
        check('import di playlist: un brano di Audius con il download riservato non si sceglie', !!gRow && !gRow.pick && !(gRow.opts || []).some((c) => c.src === 'audius'), { pick: gRow?.pick, opts: gRow?.opts?.map((c) => c.src) });
        gBox.close();
        // scaletta: crediti della serata
        if (library.history.length) {
          library.root.querySelector('[data-a="setlist"]').click();
          const sd = [...document.querySelectorAll('dialog.setlist')].find((d) => d.open && d.querySelector('[data-s="what"]'));
          const opt = sd && [...sd.querySelectorAll('[data-s="what"] option')].map((o) => o.textContent);
          if (sd) { sd.querySelector('[data-s="what"]').value = 'credits'; sd.querySelector('[data-s="what"]').dispatchEvent(new Event('change')); sd.querySelector('[data-s="copy"]').click(); }
          await sleep(300);
          const toasted = /Crediti copiati/.test(document.getElementById('toast')?.textContent || '');
          check('scaletta: si possono copiare i crediti della serata (artisti, licenze, link)', !!sd && opt.includes('Crediti') && toasted, { dialog: !!sd, opt, toasted });
          [...document.querySelectorAll('dialog.setlist')].forEach((d) => d.open && d.close());
        } else console.log('[selftest] cronologia vuota: prova dei crediti saltata');
        // avviso: gratis da ascoltare non vuol dire gratis da suonare a pagamento
        await app.settings.open();
        const setTxt = document.getElementById('settings').textContent;
        document.getElementById('settings').close();
        const auEmpty = (() => { const keep = ap.results; ap.results = []; ap.refresh(); const t = ap.list.textContent; ap.results = keep; if (keep.length) ap.render(); return t; })();
        check('avviso sulle serate a pagamento e sulla SIAE nelle impostazioni e nella scheda Audius', /Gratis da ascoltare non vuol dire gratis da suonare a pagamento/.test(setTxt) && /SIAE/.test(setTxt) && /Gratis da ascoltare/.test(auEmpty), { inSettings: /Gratis da ascoltare/.test(setTxt), auEmpty: auEmpty.slice(0, 80) });
      }
      {
        // informazioni e licenze (GPL): la sezione nelle impostazioni, il testo della licenza e i componenti di terze parti
        await app.settings.open();
        const setEl = document.getElementById('settings'), aboutTxt = setEl.textContent;
        const readAbout = async (id) => {
          setEl.querySelector(`#${id}`)?.click();
          await waitFor(() => document.querySelector('dialog.about-text[open] .about-body')?.textContent, 3000);
          const d = document.querySelector('dialog.about-text[open]'), t = d?.querySelector('.about-body')?.textContent || '';
          d?.close();
          return t;
        };
        const licTxt = await readAbout('set-license'), notTxt = await readAbout('set-notices');
        const aboutBtns = ['set-license', 'set-notices', 'set-privacy'].map((id) => setEl.querySelector(`#${id}`)?.getBoundingClientRect());
        const inBox = setEl.getBoundingClientRect();
        const privTxt = await readAbout('set-privacy');
        setEl.close();
        check('impostazioni: tasto Privacy con l\'informativa, i tre tasti sulla stessa riga dentro la finestra',
          /Informativa sulla privacy di Dawnset/.test(privTxt) && /non raccoglie, non riceve e non conserva/.test(privTxt)
          && aboutBtns.every((r) => r && r.width > 0 && Math.abs(r.top - aboutBtns[0].top) < 2 && r.right <= inBox.right),
          { privacy: privTxt.slice(0, 60), tasti: aboutBtns.map((r) => r && [Math.round(r.left), Math.round(r.top), Math.round(r.right)]), finestra: Math.round(inBox.right) });
        check('impostazioni: Informazioni e licenze, con il testo della GPL e i componenti di terze parti',
          /Informazioni e licenze/.test(aboutTxt) && /SENZA ALCUNA GARANZIA/.test(aboutTxt) && /sorgente/.test(aboutTxt) && /GNU GENERAL PUBLIC LICENSE/.test(licTxt) && /Signalsmith Stretch/.test(notTxt),
          { sezione: /Informazioni e licenze/.test(aboutTxt), gpl: /GNU GENERAL PUBLIC LICENSE/.test(licTxt), terze: /Signalsmith Stretch/.test(notTxt) });
        // marchi: avviso nelle impostazioni, KEY LOCK e COLOR FX al posto dei nomi di Pioneer
        const klTxt = [...document.querySelectorAll('.btn.keylock')].map((b) => b.textContent.trim());
        const cfxTitle = document.querySelector('.cfx[data-cfx="0"]')?.title || '';
        check('marchi: avviso nelle impostazioni, pulsanti KEY LOCK e COLOR FX',
          /rispettivi proprietari/.test(aboutTxt) && /non è affiliato/.test(aboutTxt) && klTxt.length >= 2 && klTxt.every((t) => t === 'KEY LOCK') && /^COLOR FX /.test(cfxTitle),
          { avviso: /rispettivi proprietari/.test(aboutTxt), keylock: klTxt, cfxTitle });
      }
      // bassa latenza: WASAPI esclusivo (per un istante gli altri programmi restano muti)
      const excl = await engine.setExclusive(true).then(() => ({ ...engine.info })).catch((e) => ({ err: String(e) }));
      check('uscita a bassa latenza: WASAPI esclusivo, latenza d\'uscita ≤ 10 ms', excl.mode === 'exclusive' && excl.latencyMs <= 10, excl);
      const hpOut = outs.find((o) => !o.isDefault);
      if (hpOut) {
        // cuffia su un'altra scheda: il motore misura i due ritardi e ritarda le casse perché suonino insieme
        engine.hpEnabled = true;
        await engine.setCueDevice(hpOut.id).catch(() => {});
        const t0 = performance.now();
        while (!engine.info.alignMs && performance.now() - t0 < 4000) await sleep(100);
        await sleep(2000);
        check('cuffia su altra scheda allineata alle casse (esclusivo), senza vuoti', engine.info.alignMs > 0 && engine.info.latencyMs <= 20 && engine.cueUnder === 0,
          { cue: hpOut.label, alignMs: engine.info.alignMs, latencyMs: engine.info.latencyMs, cueUnder: engine.cueUnder });
        engine.hpEnabled = false;
        await engine.setCueDevice('');
        await engine.applyCueOut();
      }
      check('nessun buco audio durante i test', engine.xruns === 0, { xruns: engine.xruns });
      await engine.setExclusive(false);
    } catch (e) {
      check('eccezione', false, String((e && e.stack) || e));
    }
    return R;
  };

  // Prova vera della finestra che si chiude da sola (caso 2 della ripartenza): la guida il processo principale (main.js)
  // dopo l'autotest. __crashPrep fa suonare il deck A con tempo, crossfader e fader spostati e la registrazione accesa;
  // il processo principale chiude l'interfaccia, che si ricarica; __crashCheck controlla che abbia ripreso tutto.
  const sleep2 = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor2 = async (fn, ms) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep2(50); } return true; };
  window.__crashPrep = async () => {
    await app.ready;
    const { decks, engine, library, recorder } = app, C = app.controls;
    const cfg = await window.api.selftest.config();
    const same = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
    const mine = cfg.tracks.map((p) => library.tracks.find((x) => x.source === 'local' && same(p, x.path))).filter(Boolean);
    if (mine.length < 2) return null;   // senza due brani di prova (DECK_SELFTEST_TRACKS) la prova non si fa
    const t = mine[0];
    for (const d of Object.values(decks)) d.eject();
    await app.loadToDeck(t, 'A');
    await app.loadToDeck(mine[1], 'B');
    await waitFor2(() => decks.A.track === t && decks.B.track === mine[1] && !decks.A.loading && !decks.B.loading && !decks.A.analyzing && !decks.B.analyzing, 30000);
    decks.A.setPitchRange(10); C['A.tempo'].set(0.3); C.xf.set(0.3); C['A.fader'].set(0.6);
    C['A.trim'].set(0.3); engine.channels.A.setCue(true); engine.setColorFx(engine.colorType === 1 ? 2 : 1); engine.setCrossfader(engine.xfader, 'cut');
    engine.bfx.set({ type: 2, ch: 0 }); engine.setTalkOver(true);
    decks.B.seek(5); decks.B.play();
    decks.A.seek(5); decks.A.play();
    app.sync.setMaster('B'); app.sync.engage(decks.A);
    await recorder.start();
    await sleep2(1500);
    let level = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 1000) { level = Math.max(level, engine.mL); await sleep2(20); }
    return { trackId: t.id, pitch: decks.A.pitch, xf: C.xf.value, fader: C['A.fader'].value, pos: engine.deck.A.pos, at: Date.now(), rate: decks.A.effRate, xruns: engine.xruns, level, paths: [...recorder.paths],
      trim: C['A.trim'].value, colorType: engine.colorType };
  };
  window.__crashCheck = async (prep) => {
    const out = [];
    const check = (name, pass, info) => {
      out.push({ name, pass: !!pass, info });
      console.log(`[selftest] ${pass ? 'OK ' : 'ERR'} ${name} ${info !== undefined ? JSON.stringify(info) : ''}`);
    };
    await app.ready;
    const { decks, engine, recorder } = app, C = app.controls;
    const toastTxt = () => (document.getElementById('toast') || {}).textContent || '';
    const back = await waitFor2(() => decks.A.track?.id === prep.trackId && !decks.A.loading, 30000);
    check('finestra chiusa: avviso giusto', toastTxt().includes('La finestra si era chiusa'), { toast: toastTxt() });
    await sleep2(300);
    check('finestra chiusa: il deck A mostra lo stesso brano, in play', back && decks.A.playing && engine.deck.A.playing === 1, { A: decks.A.track?.title ?? null, play: engine.deck.A.playing });
    const want = prep.pos + ((Date.now() - prep.at) / 1000) * prep.rate;
    check('finestra chiusa: la musica è andata avanti senza fermarsi', Math.abs(engine.deck.A.pos - want) < 0.5, { pos: engine.deck.A.pos, atteso: want });
    check('finestra chiusa: tempo, crossfader e fader come prima', Math.abs(decks.A.pitch - prep.pitch) < 0.01 && C.xf.value === prep.xf && C['A.fader'].value === prep.fader,
      { pitch: decks.A.pitch, xf: C.xf.value, fader: C['A.fader'].value, prima: [prep.pitch, prep.xf, prep.fader] });
    check('finestra chiusa: nessun buco audio', engine.xruns === prep.xruns, { xruns: engine.xruns, prima: prep.xruns });
    await waitFor2(() => !decks.A.analyzing, 20000);
    await sleep2(300);
    check('finestra chiusa: il TRIM resta quello del DJ anche dopo l\'analisi', C['A.trim'].value === prep.trim, { trim: C['A.trim'].value, prima: prep.trim });
    const bpmA = decks.A.bpm * decks.A.effRate, bpmB = decks.B.bpm * decks.B.effRate;
    check('finestra chiusa: SYNC ripreso, deck A a tempo con il master B', decks.A.sync === true && app.sync.masterId === 'B' && Math.abs(bpmA - bpmB) < 0.1, { sync: decks.A.sync, master: app.sync.masterId, bpmA, bpmB });
    check('finestra chiusa: CUE, COLOR FX, curva, BEAT FX e TALK OVER come prima', engine.channels.A.cueOn === true && engine.colorType === prep.colorType && engine.xfCurve === 'cut'
      && document.querySelector('.xf-curve')?.value === 'cut' && engine.bfx.type === 2 && engine.bfx.ch === 0 && engine.bfx.manualMs == null && engine.talkOver === true,
      { cue: engine.channels.A.cueOn, color: engine.colorType, curve: engine.xfCurve, sel: document.querySelector('.xf-curve')?.value, bfx: [engine.bfx.type, engine.bfx.ch, engine.bfx.manualMs], talk: engine.talkOver });
    check('finestra chiusa: la registrazione continua', recorder.on && JSON.stringify(recorder.paths) === JSON.stringify(prep.paths), { on: recorder.on, paths: recorder.paths, prima: prep.paths });
    // la registrazione si ferma senza salvare (aprirebbe la finestra di Windows), i deck si fermano
    await engine.stopRec().catch(() => {});
    recorder.on = false;
    clearInterval(recorder.timer);
    document.querySelector('#btn-rec')?.classList.remove('on');
    for (const d of Object.values(decks)) d.pause();
    engine.setTalkOver(false);
    return out;
  };
}
