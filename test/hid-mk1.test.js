// Test della Hercules DJ Console Mk1 in HID (renderer/js/hid-mk1.js): dai report d'ingresso (19 byte, report 1, senza
// l'id) agli eventi dei comandi di Dawnset, e dallo stato delle luci ai 3 byte del report d'uscita.
// I report sono quelli veri mandati dalla console dell'utente il 2026-11-20 (crossfader, GAIN e jog del deck A).
const assert = require('assert');

const hex = (s) => Uint8Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
const BASE = '00 00 00 40 5b 12 00 00 82 84 ff 7f 7f 00 00 e9 01 80 80';
const withByte = (s, i, v) => { const b = hex(s); b[i] = v; return b; };

(async () => {
  const H = await import('../renderer/js/hid-mk1.js');
  const ev = (a, b) => H.mk1Events(a, b);

  // il primo report fissa solo lo stato: niente salti di volume o di rotella all'apertura
  assert.deepStrictEqual(ev(null, hex(BASE)), [], 'primo report: nessun evento');
  assert.deepStrictEqual(ev(hex(BASE), hex(BASE)), [], 'report uguale: nessun evento');

  // crossfader (byte 10): ff → e4 → valore 0..127
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 10, 0xe4)), [{ id: 'xf', type: 'abs', value: 0x72 }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 10, 0x00)), [{ id: 'xf', type: 'abs', value: 0 }]);
  // EQ e volumi: bassi A (byte 7), bassi B (byte 4), volume A (11), volume B (12)
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 7, 0xff)), [{ id: 'A.low', type: 'abs', value: 127 }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 4, 0x80)), [{ id: 'B.low', type: 'abs', value: 64 }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 11, 0x00)), [{ id: 'A.fader', type: 'abs', value: 0 }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 12, 0xff)), [{ id: 'B.fader', type: 'abs', value: 127 }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 9, 0x40)), [{ id: 'A.hi', type: 'abs', value: 32 }]);

  // GAIN A (byte 13) e jog A (byte 15): contatori a 8 bit, conta la differenza (anche a cavallo di 255 → 0)
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 13, 0x01)), [{ id: 'A.trim', type: 'rel', delta: 1 }]);
  assert.deepStrictEqual(ev(withByte(BASE, 15, 0xe9), withByte(BASE, 15, 0xe8)), [{ id: 'A.jog', type: 'rel', delta: -1 }]);
  assert.deepStrictEqual(ev(withByte(BASE, 15, 0xff), withByte(BASE, 15, 0x01)), [{ id: 'A.jog', type: 'rel', delta: 2 }]);
  assert.deepStrictEqual(ev(withByte(BASE, 15, 0x01), withByte(BASE, 15, 0xfd)), [{ id: 'A.jog', type: 'rel', delta: -4 }]);
  assert.deepStrictEqual(ev(withByte(BASE, 16, 0x10), withByte(BASE, 16, 0x13)), [{ id: 'B.jog', type: 'rel', delta: 3 }]);

  // pulsanti: CUE A (byte 1, 0x01) premuto e rilasciato; PLAY A (byte 0, 0x80); PLAY B (byte 0, 0x02)
  const cueOn = withByte(BASE, 1, 0x01);
  assert.deepStrictEqual(ev(hex(BASE), cueOn), [{ id: 'A.cue', type: 'button', pressed: true }]);
  assert.deepStrictEqual(ev(cueOn, hex(BASE)), [{ id: 'A.cue', type: 'button', pressed: false }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 0, 0x80)), [{ id: 'A.play', type: 'button', pressed: true }]);
  assert.deepStrictEqual(ev(hex(BASE), withByte(BASE, 0, 0x02)), [{ id: 'B.play', type: 'button', pressed: true }]);
  // più cambi nello stesso report: tutti, nell'ordine dei byte
  const many = withByte(BASE, 0, 0x82); many[10] = 0x00;
  assert.deepStrictEqual(ev(hex(BASE), many).map((e) => e.id), ['A.play', 'B.play', 'xf']);
  // nessun pulsante sui byte dei fader e delle rotelle (la mappa di Mixxx metteva il tasto cuffia A+B sui bassi B)
  for (const [id, [i]] of Object.entries(H.MK1_BUTTONS)) assert.ok(i <= 3, `${id}: byte ${i} dei pulsanti`);
  // tutti i pulsanti della mappa hanno un bit diverso
  const bits = Object.values(H.MK1_BUTTONS).map(([i, m]) => `${i}.${m}`);
  assert.strictEqual(new Set(bits).size, bits.length, 'un bit per pulsante');
  for (const id of ['A.play', 'A.cue', 'A.sync', 'A.bendUp', 'A.bendDown', 'A.load', 'A.beatlock', 'A.layer', 'A.k1', 'A.k2', 'A.k3', 'A.trackPrev', 'A.trackNext',
    'B.play', 'B.cue', 'B.sync', 'B.bendUp', 'B.bendDown', 'B.load', 'B.beatlock', 'B.layer', 'B.k1', 'B.k2', 'B.k3', 'B.trackPrev', 'B.trackNext', 'hp.A', 'hp.B']) {
    assert.ok(H.MK1_BUTTONS[id], `pulsante ${id} nella mappa`);
  }
  // report troppo corto (console scollegata a metà): niente eccezioni, niente eventi
  assert.deepStrictEqual(ev(hex(BASE), new Uint8Array(3)), []);

  // luci: 3 byte (report 1). PLAY A = byte 1 bit 0x01, CUE B = byte 0 bit 0x20, SYNC A = byte 1 0x10, BEATLOCK (scratch) A = byte 0 0x01
  assert.deepStrictEqual([...H.mk1Leds({ A: { layer: 'fx' }, B: { layer: 'cue' } })], [0x80 | 0x10, 0x40, 0], 'effetti STEMS: luci hot cue e loop insieme');
  const off = { play: false, cue: false, sync: false, scratch: false, layer: 'cue' };
  assert.deepStrictEqual([...H.mk1Leds({ A: { ...off, layer: 'cue' }, B: { ...off, layer: 'cue' } })], [0x80 | 0x10, 0, 0], 'solo le luci hot cue dei due deck');
  assert.deepStrictEqual([...H.mk1Leds({ A: { ...off, play: true, sync: true, scratch: true, layer: 'loop' }, B: { ...off, cue: true, layer: 'loop' } })],
    [0x01 | 0x20, 0x01 | 0x10 | 0x40 | 0x80, 0], 'PLAY, SYNC, scratch A, CUE B, luci loop');
  console.log('hid-mk1: tutti i test OK');
})().catch((e) => { console.error(e); process.exit(1); });
