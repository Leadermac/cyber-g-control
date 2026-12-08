// Guarded Cyber G actions. Ported from CyberG in Neon Fret's cyberg_ble.py.
// Rules kept from the original:
//  * Read the guitar's state before and after every change.
//  * Only send packets this file builds itself (no arbitrary bytes).
//  * Refuse anything unrecognised. Never retry or roll back automatically.
import * as P from "./protocol.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GuitarError extends Error {}

export class CyberG extends EventTarget {
  constructor(transport, { timeout = 5000, settleMs = 250, store = null } = {}) {
    super();
    this.t = transport;
    this.timeout = timeout;
    this.settleMs = settleMs;
    this.store = store; // {saveBackup(obj) -> Promise<id>, loadBackup(id)}
    this.parser = new P.FrameParser();
    this.waiters = [];
    this.chain = Promise.resolve();
    this.allowedOnce = null;
    this.lastSwitch = 0;
    this.busy = false;
    transport.onNotify((bytes) => this._onData(bytes));
    transport.onDisconnect?.(() => {
      for (const w of this.waiters) w.reject(new GuitarError("Guitar disconnected"));
      this.waiters = [];
      this.dispatchEvent(new Event("disconnected"));
    });
  }

  _onData(bytes) {
    for (const f of this.parser.feed(bytes)) {
      this.dispatchEvent(new CustomEvent("frame", { detail: f }));
      const i = this.waiters.findIndex((w) => f.high === 0x20 && f.low === w.feature);
      if (i >= 0) { const [w] = this.waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(f); }
    }
  }

  // Serialise transactions so two taps never interleave packets.
  _exclusive(fn) {
    const run = this.chain.then(async () => {
      this.busy = true; this.dispatchEvent(new Event("busy"));
      try { return await fn(); } finally { this.busy = false; this.dispatchEvent(new Event("idle")); }
    });
    this.chain = run.catch(() => {});
    return run;
  }

  async _write(packet) {
    const allowed = [
      ...[1, 2, 3].map(P.presetFrame),
      ...Object.values(P.F).map(P.queryFrame),
      ...Object.keys(P.PLAY_MODES).map(P.playModeFrame),
    ];
    if (this.allowedOnce) allowed.push(this.allowedOnce);
    if (!allowed.some((a) => P.bytesEqual(a, packet))) throw new GuitarError("Packet is outside the verified allowlist");
    if (!this.t.connected) throw new GuitarError("Guitar is disconnected");
    this.dispatchEvent(new CustomEvent("transmit", { detail: packet }));
    // The Enya app splits writes into 20-byte chunks; one header + checksum overall.
    for (let i = 0; i < packet.length; i += 20) {
      const chunk = packet.slice(i, i + 20);
      await withTimeout(this.t.write(chunk), this.timeout,
        "Bluetooth write timed out. It may have reached the guitar; nothing was retried.");
    }
  }

  async _writeOnce(packet) {
    this.allowedOnce = packet;
    try { await this._write(packet); } finally { this.allowedOnce = null; }
  }

  _query(feature) {
    const p = new Promise((resolve, reject) => {
      const w = { feature, resolve, reject };
      w.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new GuitarError("The guitar didn't answer. Nothing was retried."));
      }, this.timeout);
      this.waiters.push(w);
    });
    return this._write(P.queryFrame(feature)).then(() => p, (e) => { p.catch(() => {}); throw e; });
  }

  async _readExact(feature, len, name) {
    const f = await this._query(feature);
    if (f.data.length !== len) throw new GuitarError(`Unexpected ${name} reply from the guitar; stopped.`);
    return f.data;
  }

  async _protected() {
    const preset = await this._readExact(P.F.PRESET, 1, "preset");
    if (preset[0] > 2) throw new GuitarError("Unexpected preset slot from the guitar; stopped.");
    const settings = await this._readExact(P.F.SETTINGS, P.SETTINGS_LEN, "settings");
    const chords = await this._readExact(P.F.CHORDS, P.CHORD_BLOCK_LEN, "chord");
    return { preset, settings, chords };
  }

  async _mode() {
    const m = await this._readExact(P.F.PLAY_MODE, 1, "Play Mode");
    if (m[0] > 1) throw new GuitarError("Unknown Play Mode on the guitar; stopped.");
    return m[0];
  }

  // ---------- Reads ----------
  readAll() {
    return this._exclusive(async () => {
      const s = await this._protected();
      const mode = await this._mode();
      const lib = await this._query(P.F.LIBRARY);
      const bass = await this._readExact(P.F.BASS, P.BASS_LEN, "bass");
      return {
        preset: s.preset[0] + 1,
        settings: P.decodeSettings(s.settings), settingsRaw: s.settings,
        chords: P.decodeChords(s.chords), chordsRaw: s.chords,
        playMode: mode,
        libraryType: lib.data[0],
        instruments: P.availableInstruments(lib.data[0]),
        bassRaw: bass,
      };
    });
  }

  // ---------- Writes ----------
  selectPreset(slot) {
    if (![1, 2, 3].includes(slot)) throw new GuitarError("Preset must be 1, 2 or 3");
    return this._exclusive(async () => {
      const cur = await this._readExact(P.F.PRESET, 1, "preset");
      if (cur[0] > 2) throw new GuitarError("Unexpected preset reply; nothing sent.");
      if (cur[0] + 1 === slot) return { changed: false };
      await sleep(Math.max(0, this.settleMs - (Date.now() - this.lastSwitch)));
      await this._write(P.presetFrame(slot));
      this.lastSwitch = Date.now();
      await sleep(this.settleMs);
      const after = await this._readExact(P.F.PRESET, 1, "preset");
      if (after[0] + 1 !== slot) throw new GuitarError(`Sent, but the guitar still reports preset ${after[0] + 1}.`);
      return { changed: true };
    });
  }

  selectPlayMode(mode) {
    const packet = P.playModeFrame(mode);
    const target = P.PLAY_MODES[mode];
    return this._exclusive(async () => {
      const before = await this._protected();
      const cur = await this._mode();
      const changed = cur !== target;
      if (changed) { await this._write(packet); await sleep(this.settleMs); }
      const observed = await this._mode();
      const after = await this._protected();
      const diff = ["preset", "settings", "chords"].filter((k) => !P.bytesEqual(before[k], after[k]));
      if (diff.length) throw new GuitarError(`Other settings changed (${diff.join(", ")}). Check the guitar; nothing was undone.`);
      if (observed !== target) throw new GuitarError("Play Mode didn't confirm. Nothing was retried.");
      return { changed };
    });
  }

  selectInstrument(instrument) {
    if (!(instrument in P.INSTRUMENT_CHOICES)) throw new GuitarError("Unsupported instrument");
    return this._exclusive(async () => {
      const before = await this._protected();
      const mode = await this._mode();
      if (mode !== 1) throw new GuitarError("Solo sound can only be changed in Assisted mode. Nothing sent.");
      const lib = await this._query(P.F.LIBRARY);
      if (!(lib.data[0] in P.LIBRARY_INSTRUMENTS)) throw new GuitarError("Unknown sound library on the guitar. Nothing sent.");
      if (!P.LIBRARY_INSTRUMENTS[lib.data[0]].has(P.INSTRUMENT_CHOICES[instrument]))
        throw new GuitarError(`${P.INSTRUMENT_LABELS[instrument]} isn't in this guitar's sound library. Nothing sent.`);
      const packet = P.instrumentFrame(before.settings, instrument);
      const expected = packet.slice(6, -1);
      const changed = !P.bytesEqual(expected, before.settings);
      if (changed) { await this._writeOnce(packet); await sleep(this.settleMs); }
      const after = await this._protected();
      const modeAfter = await this._mode();
      const diff = ["preset", "chords"].filter((k) => !P.bytesEqual(before[k], after[k]));
      if (mode !== modeAfter) diff.push("play mode");
      const strip = (s) => Uint8Array.from([...s.slice(0, 4), ...s.slice(5)]);
      if (!P.bytesEqual(strip(before.settings), strip(after.settings))) diff.push("other settings");
      if (diff.length) throw new GuitarError(`Other settings changed (${diff.join(", ")}). Check the guitar; nothing was undone.`);
      if (!P.bytesEqual(after.settings, expected)) throw new GuitarError("The new sound didn't confirm. Nothing was retried.");
      return { changed };
    });
  }

  // Write a full chord layout (target 42-byte block). Only spots that differ
  // are considered "changed"; every other spot must stay exactly the same.
  // Guards from the verified Last Kiss write: Assisted mode, key C, and no
  // explicit bass note on any spot being changed. A verified backup is
  // saved before anything is sent.
  writeChordBlock(target, { label = "Chord layout" } = {}) {
    P.validateChordBlock(target);
    for (let i = 0; i < P.CHORD_BLOCK_LEN; i += 2)
      if (!(target[i + 1] in P.CHORD_TYPES)) throw new GuitarError("Only major, minor and dim chords can be written.");
    return this._exclusive(async () => {
      const before = await this._protected();
      P.validateChordBlock(before.chords);
      const mode = await this._mode();
      if (mode !== 1) throw new GuitarError("Switch to Assisted mode before changing chord pads. Nothing sent.");
      if (before.settings[2] !== 0) throw new GuitarError(`Chord pads can only be written while the guitar's key is C (it's ${P.KEYS[before.settings[2]] ?? "unknown"}). Nothing sent.`);
      const bass = await this._readExact(P.F.BASS, P.BASS_LEN, "bass");
      const changedSpots = [];
      for (let s = 0; s < 21; s++)
        if (before.chords[s * 2] !== target[s * 2] || before.chords[s * 2 + 1] !== target[s * 2 + 1]) changedSpots.push(s);
      if (!changedSpots.length) return { changed: false, spots: [] };
      const withBass = changedSpots.filter((s) => bass[s] !== 255);
      if (withBass.length)
        throw new GuitarError(`Pad ${Math.floor(withBass[0] / 3) + 1} has a custom bass note set in the Enya app, which this app can't keep safe yet. Nothing sent.`);

      const backup = {
        label, createdAt: new Date().toISOString(),
        preset: P.toHex(before.preset), settings: P.toHex(before.settings),
        chords: P.toHex(before.chords), playMode: mode, bass: P.toHex(bass),
        requested: P.toHex(target),
      };
      let backupId = null;
      if (this.store) {
        backupId = await this.store.saveBackup(backup);
        const check = await this.store.loadBackup(backupId);
        if (!check || check.chords !== backup.chords) throw new GuitarError("Couldn't verify the backup. Nothing sent.");
      }
      this.dispatchEvent(new CustomEvent("backup", { detail: { id: backupId, backup } }));

      await this._writeOnce(P.chordFrame(target));
      await sleep(this.settleMs);

      const after = await this._protected();
      const modeAfter = await this._mode();
      const bassAfter = await this._readExact(P.F.BASS, P.BASS_LEN, "bass");
      const diff = ["preset", "settings"].filter((k) => !P.bytesEqual(before[k], after[k]));
      if (mode !== modeAfter) diff.push("play mode");
      if (!P.bytesEqual(bass, bassAfter)) diff.push("bass notes");
      for (let s = 0; s < 21; s++) {
        if (changedSpots.includes(s)) continue;
        if (before.chords[s * 2] !== after.chords[s * 2] || before.chords[s * 2 + 1] !== after.chords[s * 2 + 1]) {
          diff.push("pads you didn't change"); break;
        }
      }
      if (diff.length) throw new GuitarError(`Other settings changed (${diff.join(", ")}). A backup was saved; nothing was undone.`);
      if (!P.bytesEqual(after.chords, target)) throw new GuitarError("The new chords didn't confirm. A backup was saved; nothing was retried.");
      return { changed: true, spots: changedSpots, backupId };
    });
  }

  disconnect() { return this.t.disconnect(); }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new GuitarError(message)), ms); }),
  ]);
}

// ---------- Web Bluetooth transport (Chrome on Android) ----------
export async function connectWebBluetooth({ showAll = false } = {}) {
  if (!navigator.bluetooth) throw new GuitarError("This browser can't use Bluetooth. Open the app in Chrome on Android.");
  const device = await navigator.bluetooth.requestDevice(
    showAll ? { acceptAllDevices: true, optionalServices: [P.SERVICE] }
            : { filters: [{ services: [P.SERVICE] }], optionalServices: [P.SERVICE] });
  const server = await device.gatt.connect();
  let service;
  try { service = await server.getPrimaryService(P.SERVICE); }
  catch { server.disconnect(); throw new GuitarError("That device isn't a Cyber G (no AB11 service)."); }
  const write = await service.getCharacteristic(P.WRITE_CHAR);
  const notify = await service.getCharacteristic(P.NOTIFY_CHAR);
  if (!(notify.properties.notify || notify.properties.indicate)) throw new GuitarError("Guitar doesn't offer notifications.");
  const withResponse = write.properties.write;
  if (!withResponse && !write.properties.writeWithoutResponse) throw new GuitarError("Guitar doesn't accept writes.");
  const listeners = [], dropListeners = [];
  notify.addEventListener("characteristicvaluechanged", (e) => {
    const v = new Uint8Array(e.target.value.buffer.slice(e.target.value.byteOffset, e.target.value.byteOffset + e.target.value.byteLength));
    listeners.forEach((l) => l(v));
  });
  device.addEventListener("gattserverdisconnected", () => dropListeners.forEach((l) => l()));
  await notify.startNotifications();
  return {
    name: device.name || "Cyber G",
    get connected() { return device.gatt.connected; },
    write: (chunk) => withResponse ? write.writeValueWithResponse(chunk) : write.writeValueWithoutResponse(chunk),
    onNotify: (l) => listeners.push(l),
    onDisconnect: (l) => dropListeners.push(l),
    disconnect: async () => { if (device.gatt.connected) device.gatt.disconnect(); },
  };
}
