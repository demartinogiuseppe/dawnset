// Test dei nomi e dei colori degli hot cue (renderer/js/hotcues.js) e della loro importazione da rekordbox.
const assert = require('assert');

(async () => {
  const { HOTCUE_COLORS, cleanTags, cueColor, cueLabel, nearestColor, autoCues, applyAutoCues, removeAutoCues } = await import('../renderer/js/hotcues.js');
  const { parseRekordbox, fillTrack } = await import('../renderer/js/import.js');

  // senza nome e colore: lettera e colore del pad, come prima
  assert.deepStrictEqual([cueLabel(null, 1), cueColor(null, 1)], ['B', 1]);
  assert.deepStrictEqual([cueLabel({ name: 'Drop', color: 4 }, 0), cueColor({ name: 'Drop', color: 4 }, 0)], ['A Drop', 4]);
  assert.strictEqual(cueColor({ color: 0 }, 3), 0, 'il primo colore vale come gli altri');

  // dalla libreria: sempre 8 posti, i dati rovinati non passano
  assert.deepStrictEqual(cleanTags(undefined), new Array(8).fill(null));
  assert.deepStrictEqual(cleanTags([{ name: '  Drop ', color: 2 }, { name: '', color: 99 }, { name: 5 }, null, { color: 1.5, name: 'x' }]).slice(0, 5), [{ name: 'Drop', color: 2 }, null, null, null, { name: 'x' }]);
  const src = [{ name: 'a' }], copy = cleanTags(src);
  copy[0].name = 'b'; assert.strictEqual(src[0].name, 'a', 'è una copia');

  // il colore più vicino fra gli 8
  HOTCUE_COLORS.forEach((c, i) => assert.strictEqual(nearestColor(...[1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16))), i));
  assert.deepStrictEqual([nearestColor(40, 226, 20), nearestColor(230, 40, 40), nearestColor(48, 90, 255), nearestColor(180, 50, 255)], [1, 0, 2, 4]);

  // rekordbox: nome e colore arrivano con gli hot cue, non con i memory cue
  const xml = (marks) => `<DJ_PLAYLISTS><COLLECTION><TRACK TrackID="1" Name="x" Location="file://localhost/C:/m/x.mp3">${marks}</TRACK></COLLECTION></DJ_PLAYLISTS>`;
  const [t] = parseRekordbox(xml('<POSITION_MARK Name="Intro" Type="0" Start="1" Num="-1" Red="1" Green="2" Blue="3"/><POSITION_MARK Name="Drop &amp; via" Type="0" Start="32" Num="0" Red="180" Green="50" Blue="255"/><POSITION_MARK Name="" Type="0" Start="64" Num="2"/>')).tracks;
  assert.deepStrictEqual(t.hotcueTags, cleanTags([{ name: 'Drop & via', color: 4 }]));
  assert.deepStrictEqual(t.memory, [{ t: 1 }]);
  const nuovo = { hotcues: [null] }, mio = { hotcues: [5] };
  fillTrack(nuovo, t, true); fillTrack(mio, t, false);
  assert.deepStrictEqual(nuovo.hotcueTags[0], { name: 'Drop & via', color: 4 });
  assert.strictEqual(mio.hotcueTags, undefined, 'i miei hot cue non prendono i nomi di altri punti');
  // cue automatici dalle parti del brano: posto fisso per significato
  const sec = (list) => ({ sections: list.map(([label, start, end]) => ({ label, start, end })) });
  const full = sec([['intro', 0, 16], ['verse', 16, 48], ['break', 48, 64], ['chorus', 64, 96], ['outro', 96, 112]]);
  assert.deepStrictEqual(autoCues(full), [
    { t: 0, name: 'Inizio', color: 1 }, { t: 16, name: 'Fine intro', color: 2 }, { t: 48, name: 'Break', color: 3 },
    { t: 64, name: 'Ritornello', color: 0 }, { t: 96, name: 'Outro', color: 4 }, null, null, null]);
  const noIntro = autoCues(sec([['verse', 2, 30], ['chorus', 30, 60], ['verse', 60, 90]]));
  assert.deepStrictEqual(noIntro.map((c) => c && c.name), ['Inizio', null, null, 'Ritornello', null, null, null, null], 'senza intro, break e outro restano vuoti');
  const close = autoCues(sec([['intro', 0, 16], ['chorus', 16.2, 40], ['outro', 40, 60]]));
  assert.strictEqual(close[3], null, 'a meno di mezzo secondo da un altro cue resta il primo');
  assert.strictEqual(close[1].t, 16);
  assert.deepStrictEqual(autoCues(null), new Array(8).fill(null));
  assert.deepStrictEqual(autoCues({ sections: [] }), new Array(8).fill(null));

  // quando si mettono: solo sui brani con i pad tutti vuoti e una volta sola
  const vuoto = { hotcues: [null, null, null, null] };
  assert.deepStrictEqual(applyAutoCues(vuoto, full, true), [0, 1, 2, 3, 4]);
  assert.deepStrictEqual(vuoto.hotcues.slice(0, 6), [0, 16, 48, 64, 96, null]);
  assert.deepStrictEqual(vuoto.hotcueTags[3], { name: 'Ritornello', color: 0 });
  assert.deepStrictEqual(vuoto.autoCues, [0, 1, 2, 3, 4]);
  const mioCue = { hotcues: [null, null, null, null, null, 12] };
  assert.deepStrictEqual(applyAutoCues(mioCue, full, true), []);
  assert.deepStrictEqual(mioCue, { hotcues: [null, null, null, null, null, 12] }, 'un cue dell\'utente: il brano non si tocca');
  const giaFatto = { hotcues: [], autoCues: [] };
  assert.deepStrictEqual(applyAutoCues(giaFatto, full, true), []);
  const spento = { hotcues: [] };
  assert.deepStrictEqual(applyAutoCues(spento, full, false), []);
  assert.strictEqual(spento.autoCues, undefined, 'spento: nessun segno, si potranno mettere quando si riaccende');
  const senzaParti = { hotcues: [] };
  assert.deepStrictEqual(applyAutoCues(senzaParti, null, true), []);
  assert.strictEqual(senzaParti.autoCues, undefined, 'senza analisi delle parti non si segna nulla: ci si riprova');

  // tolti dall'utente: non tornano; un cue automatico rinominato dall'utente resta
  vuoto.hotcueTags[2] = { name: 'Mio break', color: 3 };
  assert.deepStrictEqual(removeAutoCues(vuoto), [0, 1, 3, 4]);
  assert.deepStrictEqual(vuoto.hotcues.slice(0, 5), [null, null, 48, null, null]);
  assert.deepStrictEqual(vuoto.autoCues, [0, 1, 2, 3, 4]);
  vuoto.hotcues[2] = null;
  assert.deepStrictEqual(applyAutoCues(vuoto, full, true), [], 'tolti una volta, non tornano');

  // import da rekordbox/Serato/Traktor dopo i cue automatici: quelli preparati dal DJ prendono il loro posto
  const auto = { hotcues: [] }; applyAutoCues(auto, full, true);
  const dalDj = { hotcues: [null, 33.5], hotcueTags: cleanTags([null, { name: 'Drop', color: 4 }]) };
  assert.strictEqual(fillTrack(auto, dalDj, false), true);
  assert.deepStrictEqual(auto.hotcues, [null, 33.5], 'i cue importati sostituiscono quelli automatici');
  assert.deepStrictEqual(auto.hotcueTags[1], { name: 'Drop', color: 4 });
  assert.deepStrictEqual(auto.autoCues, [0, 1, 2, 3, 4], 'il segno resta: i cue automatici non tornano');
  const ritoccato = { hotcues: [] }; applyAutoCues(ritoccato, full, true);
  ritoccato.hotcueTags[0] = { name: 'Mio inizio', color: 1 };
  fillTrack(ritoccato, dalDj, false);
  assert.strictEqual(ritoccato.hotcues[0], 0, 'un cue automatico rinominato è dell\'utente: l\'import non lo tocca');
  assert.notStrictEqual(ritoccato.hotcues[1], 33.5);
  console.log('hotcues: ok');
})().catch((e) => { console.error(e); process.exit(1); });
