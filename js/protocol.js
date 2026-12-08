// Cyber G Bluetooth protocol.
// Ported from Neon Fret's tools/cyberg_ble.py (packet layout reverse-engineered
// from the Enya APK and verified on Tyler's guitar). Pure functions only:
// no Bluetooth access here, so everything in this file can be tested offline.

export const SERVICE = "0000ab11-0000-1000-8000-00805f9b34fb";
export const WRITE_CHAR = "0000ab12-0000-1000-8000-00805f9b34fb";
export const NOTIFY_CHAR = "0000ab13-0000-1000-8000-00805f9b34fb";

export const TIMBRES = [
  "Piano", "Electric Piano", "Electric Guitar", "Guzheng", "Melodica", "Flute",
  "Organ", "Strings", "Nylon Guitar", "Qudi", "Pipa", "Erhu", "Suona",
  "Dongxiao", "Sanxian", "Trumpet", "Bell", "Zhuyin", "Bass",
  "Square", "Mubas", "Synth Bass", "Acoustic Guitar", "Electric Guitar (muted)",
];
export const KEYS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

// Chord type codes seen in the guitar's 42-byte assignment block.
// Only these three have been confirmed; other codes are shown but never written.
export const CHORD_TYPES = { 9: "", 6: "m", 2: "dim" };
export const CHORD_TYPE_CODES = { major: 9, minor: 6, dim: 2 };

export const PLAY_MODES = { simplified: 0, assisted: 1 };
export const PLAY_MODE_NAMES = ["Simplified", "Assisted"];

// Solo instruments the Neon Fret helper was allowed to choose (enum ordinals).
export const INSTRUMENT_CHOICES = {
  piano: 0, "electric-piano": 1, "electric-guitar": 2, "nylon-guitar": 8, "acoustic-guitar": 22,
};
// Which enum ordinals each sound-library type contains (from the APK).
export const LIBRARY_INSTRUMENTS = {
  1: range(20), 2: range(4), 3: range(8), 4: range(20), 5: range(24),
};
function range(n) { return new Set(Array.from({ length: n }, (_, i) => i)); }

export const PADS = 7;
export const SPOTS = 3;
export const CHORD_BLOCK_LEN = 42; // 7 pads x 3 spots x (root, type)
export const SETTINGS_LEN = 11;
export const BASS_LEN = 21;

// Feature codes. Queries are sent as 10/xx, replies come back as 20/xx,
// writes are 00/xx.
export const F = { LIBRARY: 0x04, PRESET: 0x10, SETTINGS: 0x11, CHORDS: 0x12, BASS: 0x15, PLAY_MODE: 0xa3 };
const QUERYABLE = new Set(Object.values(F));

// AA 55 | len(2, big endian) | high | low | payload | checksum
// checksum = 255 - (sum of len..payload) % 256
export function frame(high, low, payload = new Uint8Array()) {
  const bodyLen = 2 + payload.length;
  if (bodyLen > 65535) throw new Error("Frame too long");
  const checked = new Uint8Array(4 + payload.length);
  checked[0] = bodyLen >> 8; checked[1] = bodyLen & 0xff;
  checked[2] = high; checked[3] = low;
  checked.set(payload, 4);
  const sum = checked.reduce((a, b) => a + b, 0);
  const out = new Uint8Array(checked.length + 3);
  out[0] = 0xaa; out[1] = 0x55;
  out.set(checked, 2);
  out[out.length - 1] = 255 - (sum % 256);
  return out;
}

export function queryFrame(feature) {
  if (!QUERYABLE.has(feature)) throw new Error("Not an allowed state query");
  return frame(0x10, feature);
}

export function presetFrame(slot /* 1..3 */) {
  if (![1, 2, 3].includes(slot)) throw new Error("Preset must be 1, 2 or 3");
  return frame(0x00, 0x10, Uint8Array.of(slot - 1));
}

export function playModeFrame(mode) {
  if (!(mode in PLAY_MODES)) throw new Error("Play Mode must be simplified or assisted");
  return frame(0x00, 0xa3, Uint8Array.of(PLAY_MODES[mode]));
}

export function validateSettings(settings) {
  if (!(settings instanceof Uint8Array) || settings.length !== SETTINGS_LEN)
    throw new Error("Unexpected settings block; refusing to change it");
  if (settings[2] >= 12 || settings[3] > 1 || settings[4] >= TIMBRES.length)
    throw new Error("Unknown key, guitar mode or instrument in settings; refusing to change it");
  const legacy = (settings[0] << 8) | settings[1];
  const bpm = (settings[7] << 8) | settings[8];
  if (legacy > 180) throw new Error("Unknown legacy tempo field; refusing to change it");
  if (bpm < 40 || bpm > 240) throw new Error("Unknown tempo field; refusing to change it");
}

// Mirror the Enya app: send back the freshly read settings, changing only
// the solo instrument byte.
export function instrumentFrame(settings, instrument) {
  if (!(instrument in INSTRUMENT_CHOICES)) throw new Error("Unsupported instrument");
  validateSettings(settings);
  const payload = settings.slice();
  payload[4] = INSTRUMENT_CHOICES[instrument];
  return frame(0x00, 0x11, payload);
}

export function validateChordBlock(block) {
  if (!(block instanceof Uint8Array) || block.length !== CHORD_BLOCK_LEN)
    throw new Error("Unexpected chord block; refusing to change it");
  for (let i = 0; i < CHORD_BLOCK_LEN; i += 2)
    if (block[i] >= 12 || block[i + 1] >= 14)
      throw new Error("Unknown chord encoding on the guitar; refusing to rewrite assignments");
}

export function chordFrame(block) {
  validateChordBlock(block);
  return frame(0x00, 0x12, block);
}

export function spotOffset(pad, spot) { return (pad * SPOTS + spot) * 2; }

export function chordName(root, type) {
  if (root < 12 && type in CHORD_TYPES) return KEYS[root] + CHORD_TYPES[type];
  return `?${root}/${type}`;
}

export function parseChordName(name) {
  const m = /^([A-G]#?)(m|dim)?$/.exec(name.trim());
  if (!m) throw new Error(`Unsupported chord "${name}". Use a root like C, F# or Bb with m or dim.`);
  const root = KEYS.indexOf(m[1]);
  const type = m[2] === "m" ? 6 : m[2] === "dim" ? 2 : 9;
  return [root, type];
}

export function normalizeChordName(name) {
  const flats = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#" };
  const t = name.trim().replace(/^([A-G]b)/, (f) => flats[f] || f);
  const [root, type] = parseChordName(t);
  return chordName(root, type);
}

export function decodeChords(block) {
  const spots = [];
  for (let i = 0; i < block.length; i += 2) spots.push(chordName(block[i], block[i + 1]));
  return spots; // 21 names, pad-major
}

// Build a new 42-byte block from the current one, replacing only given spots.
// changes: array of {pad, spot, chord}
export function applyChordChanges(current, changes) {
  validateChordBlock(current);
  const next = current.slice();
  for (const { pad, spot, chord } of changes) {
    if (!(pad >= 0 && pad < PADS && spot >= 0 && spot < SPOTS)) throw new Error("Bad pad/spot");
    const [root, type] = parseChordName(chord);
    const o = spotOffset(pad, spot);
    next[o] = root; next[o + 1] = type;
  }
  return next;
}

export class FrameParser {
  constructor() { this.buffer = []; this.rejected = 0; }
  feed(data) {
    for (const b of data) this.buffer.push(b);
    const out = [];
    for (;;) {
      let start = -1;
      for (let i = 0; i + 1 < this.buffer.length; i++)
        if (this.buffer[i] === 0xaa && this.buffer[i + 1] === 0x55) { start = i; break; }
      if (start < 0) {
        this.buffer = this.buffer.length && this.buffer[this.buffer.length - 1] === 0xaa ? [0xaa] : [];
        break;
      }
      if (start) this.buffer.splice(0, start);
      if (this.buffer.length < 4) break;
      const length = (this.buffer[2] << 8) | this.buffer[3];
      if (length < 2 || length > 1024) { this.rejected++; this.buffer.shift(); continue; }
      const total = length + 5;
      if (this.buffer.length < total) break;
      const raw = Uint8Array.from(this.buffer.slice(0, total));
      let sum = 0; for (let i = 2; i < total; i++) sum += raw[i];
      if (sum % 256 !== 255) { this.rejected++; this.buffer.shift(); continue; }
      this.buffer.splice(0, total);
      out.push({ high: raw[4], low: raw[5], data: raw.slice(6, -1), raw });
    }
    return out;
  }
}

export function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
}

export function decodeSettings(d) {
  const s = {
    legacyBpm: ((d[0] << 8) | d[1]) + 60,
    key: d[2] < 12 ? KEYS[d[2]] : null, keyIndex: d[2],
    guitarMode: d[3], // Auto/Standard guitar mode (not Play Mode)
    instrumentIndex: d[4],
    instrument: TIMBRES[d[4]] ?? `Unknown (${d[4]})`,
  };
  if (d.length >= 9) s.bpm = (d[7] << 8) | d[8];
  return s;
}

export function availableInstruments(libraryType) {
  const set = LIBRARY_INSTRUMENTS[libraryType];
  if (!set) return [];
  return Object.entries(INSTRUMENT_CHOICES).filter(([, i]) => set.has(i)).map(([k]) => k);
}

export const INSTRUMENT_LABELS = {
  piano: "Piano", "electric-piano": "Electric Piano", "electric-guitar": "Electric Guitar",
  "nylon-guitar": "Nylon Guitar", "acoustic-guitar": "Acoustic Guitar",
};

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function toHex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""); }
export function fromHex(s) {
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error("Bad hex");
  return Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
}
