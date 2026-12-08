// Offline tests: no Bluetooth. Run with `node --test test/`.
import test from "node:test";
import assert from "node:assert/strict";
import * as P from "../js/protocol.js";
import { CyberG } from "../js/guitar.js";
import { createSimGuitar } from "../js/sim.js";
import * as S from "../js/songs.js";

const h = (b) => P.toHex(b);

test("frames match the original Python helper byte for byte", () => {
  assert.equal(h(P.presetFrame(2)), "aa550003001001eb");
  assert.equal(h(P.playModeFrame("assisted")), "aa55000300a30158");
  assert.equal(h(P.queryFrame(0x12)), "aa5500021012db");
  const st = Uint8Array.of(0, 40, 0, 0, 2, 0, 0, 0, 100, 0, 0);
  assert.equal(h(P.instrumentFrame(st, "piano")), "aa55000d0011002800000000000064000055");
  const block = S.padsToBlock(["G", "Em", "C", "D", null, null, null], new Uint8Array(42));
  assert.equal(h(P.chordFrame(block)),
    "aa55002c001207090709070904060406040600090009000902090209020900000000000000000000000000000000000037");
});

test("parser handles split, joined and corrupted notifications", () => {
  const p = new P.FrameParser();
  const a = P.frame(0x20, 0x10, Uint8Array.of(1)), b = P.frame(0x20, 0xa3, Uint8Array.of(0));
  const bad = a.slice(); bad[bad.length - 1] ^= 1;
  const all = Uint8Array.from([0x01, ...bad, ...a, ...b]);
  const out = [...p.feed(all.slice(0, 7)), ...p.feed(all.slice(7))];
  assert.deepEqual(out.map((f) => [f.low, f.data[0]]), [[0x10, 1], [0xa3, 0]]);
  assert.ok(p.rejected >= 1);
});

test("chord names", () => {
  assert.equal(P.normalizeChordName("Bb"), "A#");
  assert.equal(P.normalizeChordName("F#m"), "F#m");
  assert.throws(() => P.parseChordName("G7"));
});

const fast = { timeout: 300, settleMs: 1 };
function memStore() {
  const m = new Map(); let n = 0;
  return { saveBackup: async (b) => { const id = ++n; m.set(id, structuredClone(b)); return id; }, loadBackup: async (id) => m.get(id), m };
}

test("read everything from the guitar", async () => {
  const g = new CyberG(createSimGuitar(), fast);
  const s = await g.readAll();
  assert.equal(s.preset, 2);
  assert.equal(s.playMode, 1);
  assert.equal(s.settings.key, "C");
  assert.equal(s.settings.bpm, 100);
  assert.equal(s.settings.instrument, "Electric Guitar");
  assert.deepEqual(s.chords.filter((_, i) => i % 3 === 0), ["C", "G", "Am", "F", "D", "Em", "Dm"]);
  assert.equal(s.instruments.length, 5);
});

test("preset, mode and instrument changes are confirmed by readback", async () => {
  const sim = createSimGuitar();
  const g = new CyberG(sim, fast);
  assert.deepEqual(await g.selectPreset(3), { changed: true });
  assert.equal(sim.state.preset, 2);
  assert.deepEqual(await g.selectPreset(3), { changed: false });
  await g.selectInstrument("piano");
  assert.equal(sim.state.settings[4], 0);
  await g.selectPlayMode("simplified");
  assert.equal(sim.state.playMode, 0);
  await assert.rejects(g.selectInstrument("electric-guitar"), /Assisted/);
});

test("chord pad write: backup first, only changed pads move", async () => {
  const sim = createSimGuitar(); const store = memStore();
  const g = new CyberG(sim, { ...fast, store });
  const before = sim.state.chords.slice();
  const target = S.padsToBlock(["G", "Em", "C", "D", null, null, null], before);
  const r = await g.writeChordBlock(target, { label: "Last Kiss" });
  assert.equal(r.changed, true);
  assert.deepEqual(P.decodeChords(sim.state.chords).slice(0, 12), ["G", "G", "G", "Em", "Em", "Em", "C", "C", "C", "D", "D", "D"]);
  assert.deepEqual(sim.state.chords.slice(24), before.slice(24));
  assert.equal(store.m.get(r.backupId).chords, P.toHex(before));
  // Restoring the backup is the same guarded write.
  await g.writeChordBlock(P.fromHex(store.m.get(r.backupId).chords));
  assert.deepEqual(sim.state.chords, before);
});

test("chord pad write refuses unsafe states and sends nothing", async () => {
  for (const [setup, msg] of [
    [(s) => { s.playMode = 0; }, /Assisted/],
    [(s) => { s.settings[2] = 7; }, /key is C/],
    [(s) => { s.bass[0] = 4; }, /bass note/],
  ]) {
    const sim = createSimGuitar(); setup(sim.state);
    const g = new CyberG(sim, fast);
    const target = S.padsToBlock(["A", null, null, null, null, null, null], sim.state.chords);
    await assert.rejects(g.writeChordBlock(target), msg);
    assert.ok(!sim.state.log.some((f) => f.high === 0x00), "no write frame sent");
  }
});

test("a guitar that changes something else is reported, not retried", async () => {
  const sim = createSimGuitar({ misbehave: (f, s) => { if (f.high === 0 && f.low === 0xa3) s.preset = 0; } });
  const g = new CyberG(sim, fast);
  await assert.rejects(g.selectPlayMode("simplified"), /Other settings changed \(preset\)/);
  assert.equal(sim.state.log.filter((f) => f.high === 0 && f.low === 0xa3).length, 1);
});

test("silent guitar times out without retrying", async () => {
  const sim = createSimGuitar({ misbehave: () => true });
  const g = new CyberG(sim, fast);
  await assert.rejects(g.selectPreset(1), /didn't answer/);
  assert.equal(sim.state.log.length, 1);
});

test("unsolicited mode change from the guitar is reported as a frame", async () => {
  const sim = createSimGuitar(); const g = new CyberG(sim, fast);
  const seen = new Promise((r) => g.addEventListener("frame", (e) => r(e.detail)));
  sim.pushModeChange(0);
  const f = await seen;
  assert.equal(f.low, 0xa3); assert.equal(f.data[0], 0);
});

test("song charts", () => {
  const { bars, errors } = S.parseChart("[Verse] G Em x2\nC/D -\n# comment\nH");
  assert.equal(errors.length, 1);
  assert.deepEqual(bars.map((b) => b.chords.join("/")), ["G", "Em", "G", "Em", "C/D", "D"]);
  assert.equal(bars[0].section, "Verse");
  const lk = S.BUILT_IN[0];
  const tl = S.buildTimeline(lk);
  assert.equal(tl.bars.length, 87);
  assert.ok(Math.abs(tl.duration - 87 * 4 * 60 / 112) < 1e-9);
  assert.deepEqual(S.defaultPads(tl.bars).slice(0, 4), ["G", "Em", "C", "D"]);
  assert.throws(() => S.defaultPads(S.parseChart("A B C D E F G Am").bars), /8 different chords/);
});
