// A simulated Cyber G used for Demo mode and offline tests.
// It speaks the same frames as the real guitar but touches no Bluetooth.
import { FrameParser, frame } from "./protocol.js";

export function createSimGuitar({ latency = 15, misbehave = null } = {}) {
  const chords = new Uint8Array(42);
  const start = [[0, 9], [7, 9], [9, 6], [5, 9], [2, 9], [4, 6], [2, 6]]; // C G Am F D Em Dm
  start.forEach(([r, t], pad) => { for (let s = 0; s < 3; s++) { chords[(pad * 3 + s) * 2] = r; chords[(pad * 3 + s) * 2 + 1] = t; } });
  const state = {
    preset: 1, playMode: 1, library: 5,
    // legacy bpm-60 (2 bytes), key, guitar mode, instrument, caxian, pick, bpm (2), kb switch, kb inst
    settings: Uint8Array.of(0, 40, 0, 0, 2, 0, 0, 0, 100, 0, 0),
    chords, bass: new Uint8Array(21).fill(255), log: [],
  };
  const parser = new FrameParser();
  const listeners = [], drops = [];
  let connected = true;
  const reply = (low, data) => setTimeout(() => {
    if (!connected) return;
    const f = frame(0x20, low, data);
    // Deliver in two pieces to exercise reassembly.
    const cut = Math.min(5, f.length);
    listeners.forEach((l) => l(f.slice(0, cut)));
    listeners.forEach((l) => l(f.slice(cut)));
  }, latency);

  function handle(f) {
    state.log.push(f);
    if (misbehave?.(f, state)) return;
    if (f.high === 0x10) {
      const data = { 0x04: Uint8Array.of(state.library), 0x10: Uint8Array.of(state.preset), 0x11: state.settings,
        0x12: state.chords, 0x15: state.bass, 0xa3: Uint8Array.of(state.playMode) }[f.low];
      if (data) reply(f.low, data.slice());
    } else if (f.high === 0x00) {
      if (f.low === 0x10) state.preset = f.data[0];
      if (f.low === 0xa3) state.playMode = f.data[0];
      if (f.low === 0x11) state.settings = f.data.slice();
      if (f.low === 0x12) state.chords = f.data.slice();
    }
  }

  return {
    state,
    name: "Demo Cyber G",
    get connected() { return connected; },
    write: async (chunk) => { for (const f of parser.feed(chunk)) handle(f); },
    onNotify: (l) => listeners.push(l),
    onDisconnect: (l) => drops.push(l),
    disconnect: async () => { connected = false; drops.forEach((d) => d()); },
    // Simulate a change made on the guitar itself.
    pushModeChange(mode) { state.playMode = mode; reply(0xa3, Uint8Array.of(mode)); },
  };
}
