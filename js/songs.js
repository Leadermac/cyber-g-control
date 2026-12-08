// Songs: a plain-text chord chart, tempo and guitar setup.
// Chart format, one line per phrase:
//   [Verse] G Em C D x4     section name in brackets (optional), xN repeats the line
//   G G                     each word is one bar
//   G/Em                    split a bar between chords
//   -                       repeat the previous bar's chord
import { normalizeChordName, parseChordName, PADS, SPOTS, CHORD_BLOCK_LEN, validateChordBlock } from "./protocol.js";

export const PAD_COLORS = ["#ff5c7a", "#ffb547", "#ffe45c", "#5cf08f", "#4fd8ff", "#7b8cff", "#d77bff"];

export const STRUM_PATTERNS = {
  "whole": { label: "One strum per bar", beats: [[0, "D"]] },
  "quarters": { label: "Down on every beat", beats: [[0, "D"], [1, "D"], [2, "D"], [3, "D"]] },
  "dduudu": { label: "D D U U D U (classic)", beats: [[0, "D"], [1, "D"], [1.5, "U"], [2.5, "U"], [3, "D"], [3.5, "U"]] },
  "eighths": { label: "Down-up eighths", beats: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5].map((b) => [b, b % 1 ? "U" : "D"]) },
};

export function parseChart(text) {
  const bars = []; // {chords:[name...], section}
  const errors = [];
  let section = "";
  text.split(/\r?\n/).forEach((rawLine, n) => {
    let line = rawLine.replace(/#.*$/, "").trim();
    if (!line) return;
    const sec = /^\[([^\]]*)\]\s*/.exec(line);
    if (sec) { section = sec[1].trim(); line = line.slice(sec[0].length); }
    let repeats = 1;
    const rep = /\s+x\s*(\d+)$/i.exec(line);
    if (rep) { repeats = Math.min(64, Math.max(1, +rep[1])); line = line.slice(0, rep.index); }
    const lineBars = [];
    for (const word of line.split(/\s+/).filter(Boolean)) {
      if (word === "-" || word === "%") {
        const prev = lineBars.at(-1) || bars.at(-1);
        if (!prev) { errors.push(`Line ${n + 1}: "-" needs a chord before it`); continue; }
        lineBars.push({ chords: [prev.chords.at(-1)], section });
        continue;
      }
      try {
        lineBars.push({ chords: word.split("/").filter(Boolean).map(normalizeChordName), section });
      } catch (e) { errors.push(`Line ${n + 1}: ${e.message}`); }
    }
    for (let r = 0; r < repeats; r++) lineBars.forEach((b, i) => bars.push({ ...b, firstOfLine: i === 0 && r === 0 }));
  });
  return { bars, errors };
}

export function uniqueChords(bars) {
  const seen = [];
  for (const b of bars) for (const c of b.chords) if (!seen.includes(c)) seen.push(c);
  return seen;
}

// Pad layout: chord name per pad (7). Default puts each chord on its own pad
// in order of first appearance, all three spots the same.
export function defaultPads(bars) {
  const u = uniqueChords(bars);
  if (u.length > PADS) throw new Error(`This song uses ${u.length} different chords, but the guitar has ${PADS} pads.`);
  return Array.from({ length: PADS }, (_, i) => u[i] || null);
}

// Turn a pad layout into the guitar's 42-byte block. Pads left empty keep
// whatever the guitar already has there.
export function padsToBlock(pads, current) {
  validateChordBlock(current);
  const block = current.slice();
  pads.forEach((chord, pad) => {
    if (!chord) return;
    const [root, type] = parseChordName(chord);
    for (let spot = 0; spot < SPOTS; spot++) {
      const o = (pad * SPOTS + spot) * 2;
      block[o] = root; block[o + 1] = type;
    }
  });
  if (block.length !== CHORD_BLOCK_LEN) throw new Error("bad block");
  return block;
}

export function padForChord(pads, chord) { const i = pads.indexOf(chord); return i < 0 ? null : i; }

// Timeline of strum events in seconds from the first bar.
export function buildTimeline(song) {
  const { bars } = parseChart(song.chart);
  const beat = 60 / song.bpm;
  const bpb = song.beatsPerBar || 4;
  const pattern = (STRUM_PATTERNS[song.strum] || STRUM_PATTERNS.quarters).beats;
  const events = [];
  bars.forEach((bar, bi) => {
    const share = bpb / bar.chords.length;
    for (const [b, dir] of pattern) {
      const which = Math.min(bar.chords.length - 1, Math.floor(b / share));
      events.push({ time: (bi * bpb + b) * beat, chord: bar.chords[which], dir, bar: bi });
    }
  });
  return { events, bars, barSeconds: bpb * beat, duration: bars.length * bpb * beat };
}

export function newSong() {
  return {
    id: "song-" + Date.now().toString(36),
    title: "New song", artist: "", bpm: 100, beatsPerBar: 4, strum: "quarters",
    chart: "[Verse] G C D G x2", pads: null, playMode: "assisted", instrument: "",
    preset: 0, audioOffset: 0, hasAudio: false,
  };
}

export const BUILT_IN = [
  {
    id: "builtin-last-kiss", builtIn: true,
    title: "Last Kiss", artist: "Pearl Jam", bpm: 112, beatsPerBar: 4, strum: "dduudu",
    chart: [
      "[Chorus 1] G Em C D x2", "G G",
      "[Verse 1] G Em C D x4", "G G",
      "[Chorus 2] G Em C D x2", "G G",
      "[Verse 2] G Em C D x5", "G G",
      "[Chorus 3] G Em C D x2", "G G",
      "[Outro] G Em C D x4", "G",
    ].join("\n"),
    pads: ["G", "Em", "C", "D", null, null, null], playMode: "assisted", instrument: "",
    preset: 0, audioOffset: 0, hasAudio: false,
  },
  {
    id: "builtin-four-chords", builtIn: true,
    title: "Four-chord practice", artist: "Warm-up", bpm: 80, beatsPerBar: 4, strum: "quarters",
    chart: "[Practice] G D Em C x4",
    pads: null, playMode: "assisted", instrument: "", preset: 0, audioOffset: 0, hasAudio: false,
  },
];
