import * as P from "./protocol.js";
import { CyberG, connectWebBluetooth } from "./guitar.js";
import { createSimGuitar } from "./sim.js";
import * as S from "./songs.js";
import { songs, backups, audio as audioStore } from "./store.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  kids.flat().forEach((c) => c != null && e.append(c));
  return e;
};

let guitar = null;
let state = null;      // last readAll()
let pending = null;    // editable copy of the 42-byte chord block
let demo = false;

// ---------------- toast / log ----------------
let toastTimer;
function toast(text, err = false) {
  const t = $("#toast");
  t.textContent = text; t.className = "toast show" + (err ? " err" : "");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = "toast"), err ? 5000 : 2500);
}
function log(line) {
  const pre = $("#log");
  pre.textContent = `${new Date().toLocaleTimeString()} ${line}\n` + pre.textContent.slice(0, 20000);
}
async function act(fn, okText) {
  try { const r = await fn(); if (okText) toast(okText); return r; }
  catch (e) { toast(e.message || String(e), true); log("ERROR " + (e.message || e)); throw e; }
}

// ---------------- tabs ----------------
function showTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === (name === "song" ? "songs" : name)));
  window.scrollTo(0, 0);
}
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { showTab(b.dataset.tab); if (b.dataset.tab === "songs") renderSongList(); }));

// ---------------- connection ----------------
function setPill(kind, text) {
  const p = $("#conn-pill"); p.className = "pill " + kind; p.querySelector("span").textContent = text;
}
$("#conn-pill").addEventListener("click", () => showTab("guitar"));

async function attach(transport, isDemo) {
  demo = isDemo;
  guitar = new CyberG(transport, { store: backups });
  guitar.addEventListener("transmit", (e) => log("→ " + P.hex(e.detail)));
  guitar.addEventListener("frame", (e) => { log("← " + P.hex(e.detail.raw)); onUnsolicited(e.detail); });
  guitar.addEventListener("busy", () => setPill("busy", "Working…"));
  guitar.addEventListener("idle", () => setPill("on", transport.name));
  guitar.addEventListener("backup", () => renderBackups());
  guitar.addEventListener("disconnected", () => {
    guitar = null; state = null; pending = null;
    setPill("off", "Not connected");
    $("#connect-card").hidden = false; $("#guitar-panel").hidden = true;
    $("#connect-msg").textContent = "Guitar disconnected.";
    $("#connect-msg").className = "msg err";
  });
  setPill("on", transport.name);
  $("#connect-card").hidden = true; $("#guitar-panel").hidden = false;
  await refresh();
}

async function connect(showAll) {
  const msg = $("#connect-msg");
  msg.className = "msg"; msg.textContent = "Looking for your guitar…";
  try {
    const t = await connectWebBluetooth({ showAll });
    msg.textContent = "";
    await attach(t, false);
  } catch (e) {
    msg.className = "msg err";
    msg.textContent = e.name === "NotFoundError" ? "No guitar picked. Make sure it's on and the Enya app is closed, then try again."
      : (e.message || String(e));
  }
}
$("#btn-connect").addEventListener("click", () => connect(false));
$("#btn-connect-all").addEventListener("click", () => connect(true));
$("#btn-demo").addEventListener("click", () => attach(createSimGuitar({ latency: 60 }), true));
$("#btn-disconnect").addEventListener("click", () => guitar?.disconnect());
$("#btn-refresh").addEventListener("click", () => act(refresh, "Up to date"));

async function refresh() {
  state = await guitar.readAll();
  pending = state.chordsRaw.slice();
  renderGuitar();
}

// The guitar reports some changes on its own (e.g. mode switched on the body).
let refreshTimer;
function onUnsolicited(f) {
  if (!state || guitar?.busy || f.high !== 0x20) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => guitar && !guitar.busy && refresh().catch(() => {}), 300);
}

// ---------------- guitar panel ----------------
function stat(label, value) { return el("div", { class: "stat" }, el("span", {}, label), el("b", {}, value)); }

function renderGuitar() {
  if (!state) return;
  const s = state.settings;
  $("#stats").replaceChildren(
    stat("Preset", String(state.preset)),
    stat("Mode", P.PLAY_MODE_NAMES[state.playMode]),
    stat("Key", s.key ?? "?"),
    stat("Tempo", s.bpm ? `${s.bpm}` : "?"),
    stat("Sound", s.instrument),
    stat("Guitar", demo ? "Demo" : "Live"),
  );
  $("#seg-preset").replaceChildren(...[1, 2, 3].map((n) => el("button", {
    class: state.preset === n ? "on" : "", onclick: () => act(() => guitar.selectPreset(n), `Preset ${n}`).then(refresh),
  }, `Preset ${n}`)));
  $("#seg-mode").replaceChildren(...["simplified", "assisted"].map((m) => el("button", {
    class: state.playMode === P.PLAY_MODES[m] ? "on" : "",
    onclick: () => act(() => guitar.selectPlayMode(m), P.PLAY_MODE_NAMES[P.PLAY_MODES[m]]).then(refresh),
  }, P.PLAY_MODE_NAMES[P.PLAY_MODES[m]])));
  const assisted = state.playMode === 1;
  $("#chips-sound").replaceChildren(...Object.keys(P.INSTRUMENT_CHOICES).map((k) => el("button", {
    class: s.instrumentIndex === P.INSTRUMENT_CHOICES[k] ? "on" : "",
    disabled: !assisted || !state.instruments.includes(k),
    onclick: () => act(() => guitar.selectInstrument(k), P.INSTRUMENT_LABELS[k]).then(refresh),
  }, P.INSTRUMENT_LABELS[k])));
  $("#sound-hint").textContent = assisted ? "" : "Switch to Assisted to change the solo sound.";
  renderPads();
  renderBackups();
}

function padColor(i) { return S.PAD_COLORS[i]; }

function renderPads() {
  const pro = $("#pro-view").checked;
  const cur = P.decodeChords(state.chordsRaw), next = P.decodeChords(pending);
  $("#pads").replaceChildren(...Array.from({ length: 7 }, (_, pad) => {
    const spots = [0, 1, 2].map((s) => next[pad * 3 + s]);
    const changed = [0, 1, 2].some((s) => cur[pad * 3 + s] !== next[pad * 3 + s]);
    const same = spots.every((c) => c === spots[0]);
    return el("button", { class: "pad" + (changed ? " changed" : ""), style: `--c:${padColor(pad)}`,
      onclick: () => openPicker({ title: `Pad ${pad + 1}`, spots, pro, onPick: (spotIdx, chord) => {
        const targets = spotIdx === null ? [0, 1, 2] : [spotIdx];
        pending = P.applyChordChanges(pending, targets.map((spot) => ({ pad, spot, chord })));
        renderPads();
        return P.decodeChords(pending).slice(pad * 3, pad * 3 + 3);
      } }) },
      el("i", { class: "bar" }),
      pro ? el("div", { class: "spots" }, spots.map((c) => el("span", {}, c)))
          : [el("b", {}, same ? spots[0] : spots[0] + "*"), el("small", {}, `Pad ${pad + 1}`)]);
  }));
  $("#pad-actions").hidden = P.bytesEqual(state.chordsRaw, pending);
}
$("#pro-view").addEventListener("change", renderPads);
$("#btn-discard-pads").addEventListener("click", () => { pending = state.chordsRaw.slice(); renderPads(); });
$("#btn-send-pads").addEventListener("click", () =>
  act(() => guitar.writeChordBlock(pending, { label: "Pad edit" }), "Chord pads updated").then(refresh).catch(() => refresh().catch(() => {})));

function renderBackups() {
  const list = backups.list();
  $("#backup-list").replaceChildren(...(list.length ? list.map((b) => {
    const pads = P.decodeChords(P.fromHex(b.chords)).filter((_, i) => i % 3 === 0).join(" ");
    return el("div", { class: "backup" },
      el("div", {}, el("div", {}, `${new Date(b.createdAt).toLocaleString()} · before ${b.label}`), el("div", { class: "what mono" }, pads)),
      el("button", { class: "ghost", disabled: !guitar, onclick: () => {
        if (!confirm("Put these chords back on the guitar's pads?")) return;
        act(() => guitar.writeChordBlock(P.fromHex(b.chords), { label: "Restore" }), "Backup restored").then(refresh);
      } }, "Restore"));
  }) : [el("p", { class: "hint" }, "No backups yet. One is saved automatically before every chord change.")]));
}

// ---------------- chord picker ----------------
let pickerCtx = null;
function openPicker(ctx) {
  pickerCtx = { ...ctx, spot: ctx.pro ? 0 : null };
  $("#picker").hidden = false;
  $("#picker-title").textContent = ctx.title;
  $("#picker-clear").hidden = !ctx.allowClear;
  renderPicker();
}
function renderPicker() {
  const c = pickerCtx;
  const current = c.spot === null ? c.spots[0] : c.spots[c.spot];
  let root = null, type = 9;
  try { [root, type] = P.parseChordName(current || ""); } catch {}
  $("#picker-spots").hidden = !c.pro;
  $("#picker-spots").replaceChildren(...[null, 0, 1, 2].map((s) => el("button", { class: c.spot === s ? "on" : "",
    onclick: () => { c.spot = s; renderPicker(); } }, s === null ? "All spots" : `Spot ${s + 1}`)));
  const pick = (r, t) => { c.spots = c.onPick(c.spot, P.chordName(r, t)) || c.spots; renderPicker(); };
  $("#picker-roots").replaceChildren(...P.KEYS.map((k, r) => el("button", { class: r === root ? "on" : "", onclick: () => pick(r, type) }, k)));
  $("#picker-types").replaceChildren(...[[9, "Major"], [6, "Minor"], [2, "Dim"]].map(([t, label]) =>
    el("button", { class: t === type ? "on" : "", disabled: root === null, onclick: () => pick(root, t) }, label)));
}
$("#picker-close").addEventListener("click", () => { $("#picker").hidden = true; });
$("#picker").addEventListener("click", (e) => { if (e.target.id === "picker") $("#picker").hidden = true; });
$("#picker-clear").addEventListener("click", () => { pickerCtx.onClear?.(); $("#picker").hidden = true; });

// ---------------- songs ----------------
function renderSongList() {
  const list = songs.all();
  $("#song-list").replaceChildren(...list.map((s) => {
    const { bars } = S.parseChart(s.chart);
    const chords = S.uniqueChords(bars);
    return el("button", { class: "song", onclick: () => openSong(s.id) },
      el("div", { class: "t" }, el("b", {}, s.title), el("span", {}, [s.artist, `${s.bpm} BPM`, chords.join(" ")].filter(Boolean).join(" · "))),
      s.hasAudio ? el("span", { title: "Has recording" }, "♫") : null, "›");
  }));
}
$("#btn-new-song").addEventListener("click", () => { const s = S.newSong(); songs.save(s); openSong(s.id); });
$("#import-song").addEventListener("change", async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (typeof data.chart !== "string" || !data.title) throw new Error("That isn't a Cyber G Control song file.");
    const s = { ...S.newSong(), ...data, id: S.newSong().id, builtIn: false, hasAudio: false };
    songs.save(s); renderSongList(); toast(`Imported ${s.title}`);
  } catch (err) { toast(err.message, true); }
  e.target.value = "";
});

let song = null;
function openSong(id) {
  song = structuredClone(songs.get(id));
  showTab("song");
  $("#builtin-note").hidden = !song.builtIn;
  $("#btn-delete-song").textContent = song.builtIn ? "Reset" : "Delete";
  $("#f-title").value = song.title; $("#f-artist").value = song.artist;
  $("#f-bpm").value = song.bpm; $("#f-chart").value = song.chart;
  $("#f-strum").replaceChildren(...Object.entries(S.STRUM_PATTERNS).map(([k, v]) => el("option", { value: k, selected: song.strum === k }, v.label)));
  $("#f-preset").value = String(song.preset || 0);
  $("#f-mode").value = song.playMode || "assisted";
  $("#f-sound").replaceChildren(el("option", { value: "" }, "Keep current"),
    ...Object.entries(P.INSTRUMENT_LABELS).map(([k, v]) => el("option", { value: k, selected: song.instrument === k }, v)));
  $("#setup-msg").textContent = "";
  updateSongDerived(); renderAudioInfo();
}

function saveSong() { songs.save(song); }
function songPads() {
  if (song.pads) return song.pads;
  try { return S.defaultPads(S.parseChart(song.chart).bars); } catch { return Array(7).fill(null); }
}
function updateSongDerived() {
  const { bars, errors } = S.parseChart(song.chart);
  const info = $("#chart-info");
  const u = S.uniqueChords(bars);
  const secs = bars.length * (song.beatsPerBar || 4) * 60 / (song.bpm || 100);
  if (errors.length) { info.className = "msg err"; info.textContent = errors[0]; }
  else if (u.length > 7) { info.className = "msg err"; info.textContent = `${u.length} different chords. The guitar has 7 pads.`; }
  else { info.className = "msg ok"; info.textContent = `${bars.length} bars · ${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, "0")} · chords ${u.join(" ")}`; }
  const pads = songPads();
  const missing = u.filter((c) => !pads.includes(c));
  $("#song-pads").replaceChildren(...pads.map((c, i) => el("button", { class: "pad" + (c ? "" : " empty"), style: `--c:${padColor(i)}`,
    onclick: () => openPicker({ title: `Pad ${i + 1} for this song`, spots: [c, c, c], pro: false, allowClear: true,
      onPick: (_s, chord) => { song.pads = songPads().slice(); song.pads[i] = chord; saveSong(); updateSongDerived(); return [chord, chord, chord]; },
      onClear: () => { song.pads = songPads().slice(); song.pads[i] = null; saveSong(); updateSongDerived(); } }) },
    el("i", { class: "bar" }), el("b", {}, c || "—"), el("small", {}, `Pad ${i + 1}`))));
  if (missing.length && !errors.length) { info.className = "msg err"; info.textContent = `Not on any pad: ${missing.join(", ")}. Tap a pad to add it.`; }
}
for (const [id, key, conv] of [["#f-title", "title", String], ["#f-artist", "artist", String], ["#f-bpm", "bpm", Number], ["#f-chart", "chart", String],
  ["#f-strum", "strum", String], ["#f-preset", "preset", Number], ["#f-mode", "playMode", String], ["#f-sound", "instrument", String]]) {
  $(id).addEventListener("input", () => {
    let v = conv($(id).value);
    if (key === "bpm" && !(v >= 40 && v <= 240)) return;
    song[key] = v; saveSong(); if (key === "chart" || key === "bpm") updateSongDerived();
  });
}
$("#btn-auto-pads").addEventListener("click", () => { song.pads = null; saveSong(); updateSongDerived(); });
$("#btn-back-songs").addEventListener("click", () => { showTab("songs"); renderSongList(); });
$("#btn-delete-song").addEventListener("click", () => {
  if (!confirm(song.builtIn ? "Undo your changes to this built-in song?" : `Delete "${song.title}"?`)) return;
  songs.remove(song.id); showTab("songs"); renderSongList();
});
$("#btn-export-song").addEventListener("click", async () => {
  const { id, hasAudio, builtIn, audioOffset, ...rest } = song;
  const file = new File([JSON.stringify(rest, null, 2)], `${song.title.replace(/[^\w-]+/g, "-")}.cyberg.json`, { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: song.title }); } catch {} return; }
  const a = el("a", { href: URL.createObjectURL(file), download: file.name }); a.click();
});

$("#f-audio").addEventListener("change", async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try { await audioStore.put(song.id, file); song.hasAudio = true; song.audioName = file.name; saveSong(); renderAudioInfo(); toast("Recording added"); }
  catch (err) { toast("Couldn't save the recording: " + err.message, true); }
  e.target.value = "";
});
$("#btn-remove-audio").addEventListener("click", async () => {
  await audioStore.remove(song.id).catch(() => {}); song.hasAudio = false; song.audioOffset = 0; saveSong(); renderAudioInfo();
});
function renderAudioInfo() {
  $("#btn-remove-audio").hidden = !song.hasAudio;
  $("#audio-info").textContent = song.hasAudio ? `${song.audioName || "Recording"} · bar 1 starts at ${(+song.audioOffset || 0).toFixed(2)}s. Set it while playing.` : "No recording. A click track plays instead.";
}

// One tap: preset → Assisted → chord pads → solo sound → final Play Mode.
async function setupGuitarForSong() {
  const m = $("#setup-msg");
  if (!guitar) { m.className = "msg err"; m.textContent = "Connect the guitar first (Guitar tab)."; return false; }
  const { bars, errors } = S.parseChart(song.chart);
  if (errors.length) { m.className = "msg err"; m.textContent = "Fix the chord chart first."; return false; }
  const pads = songPads();
  const missing = S.uniqueChords(bars).filter((c) => !pads.includes(c));
  if (missing.length) { m.className = "msg err"; m.textContent = `Put ${missing.join(", ")} on a pad first.`; return false; }
  const step = (t) => { m.className = "msg"; m.textContent = t; };
  try {
    if (song.preset) { step(`Selecting preset ${song.preset}…`); await guitar.selectPreset(song.preset); }
    if (pads.some(Boolean)) {
      step("Switching to Assisted for chord setup…"); await guitar.selectPlayMode("assisted");
      step("Loading chords onto the pads…");
      const now = await guitar.readAll();
      await guitar.writeChordBlock(S.padsToBlock(pads, now.chordsRaw), { label: song.title });
    }
    if (song.instrument) { step("Choosing the solo sound…"); await guitar.selectPlayMode("assisted"); await guitar.selectInstrument(song.instrument); }
    step("Setting Play Mode…"); await guitar.selectPlayMode(song.playMode || "assisted");
    await refresh();
    m.className = "msg ok"; m.textContent = "Guitar is set up for this song.";
    return true;
  } catch (e) {
    m.className = "msg err"; m.textContent = e.message + " Check the Guitar tab to see what the guitar has now.";
    refresh().catch(() => {});
    return false;
  }
}
$("#btn-setup-song").addEventListener("click", setupGuitarForSong);
$("#btn-play-song").addEventListener("click", () => openPlayer(song));

// ---------------- player ----------------
const player = { song: null, tl: null, audioEl: null, ctx: null, playing: false, start: 0, base: 0, rate: 1, raf: 0, nextClick: 0, wake: null, loop: null };

async function openPlayer(s) {
  const { errors } = S.parseChart(s.chart);
  if (errors.length) { toast("Fix the chord chart first: " + errors[0], true); return; }
  player.song = s; player.tl = S.buildTimeline(s); player.pads = songPads();
  player.base = -player.tl.barSeconds; // count-in bar
  player.rate = 1; $("#p-speed").value = "1";
  $("#p-title").textContent = s.title;
  $("#p-click").checked = !s.hasAudio;
  $("#p-sync").hidden = !s.hasAudio;
  player.audioEl?.pause(); player.audioEl = null;
  if (s.hasAudio) {
    const blob = await audioStore.get(s.id).catch(() => null);
    if (blob) {
      player.audioEl = new Audio(URL.createObjectURL(blob));
      player.audioEl.preservesPitch = true;
      player.audioEl.addEventListener("ended", pause);
      player.base = Math.min(0, -(+s.audioOffset || 0));
    }
  }
  $("#play").hidden = false;
  document.body.style.overflow = "hidden";
  resizeLane(); drawFrame(true);
}
function closePlayer() { pause(); $("#play").hidden = true; document.body.style.overflow = ""; }
$("#btn-play-close").addEventListener("click", closePlayer);

function now() {
  if (!player.playing) return player.base;
  if (player.audioEl) return player.audioEl.currentTime - (+player.song.audioOffset || 0);
  return player.base + (player.ctx.currentTime - player.start) * player.rate;
}
async function play() {
  player.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
  await player.ctx.resume();
  if (player.base >= player.tl.duration) player.base = -player.tl.barSeconds;
  if (player.audioEl) {
    player.audioEl.playbackRate = player.rate;
    player.audioEl.currentTime = Math.max(0, player.base + (+player.song.audioOffset || 0));
    await player.audioEl.play();
  }
  player.start = player.ctx.currentTime; player.playing = true;
  player.nextClick = Math.ceil(player.base / (60 / player.song.bpm) - 1e-6);
  $("#p-toggle").textContent = "❚❚";
  try { player.wake = await navigator.wakeLock?.request("screen"); } catch {}
  loop();
}
function pause() {
  if (!player.playing) return;
  player.base = now(); player.playing = false;
  player.audioEl?.pause();
  cancelAnimationFrame(player.raf);
  $("#p-toggle").textContent = "▶";
  player.wake?.release?.().catch(() => {}); player.wake = null;
}
function seek(t) {
  const playing = player.playing; pause(); player.base = t;
  if (playing) play(); else drawFrame(true);
}
$("#p-toggle").addEventListener("click", () => (player.playing ? pause() : play()));
$("#p-restart").addEventListener("click", () => seek(player.audioEl ? -Math.min(+player.song.audioOffset || 0, 99) : -player.tl.barSeconds));
$("#p-back4").addEventListener("click", () => seek(Math.max(-player.tl.barSeconds, now() - 4 * player.tl.barSeconds)));
$("#p-seek").addEventListener("input", (e) => seek(player.tl.duration * e.target.value / 1000));
$("#p-speed").addEventListener("change", (e) => { const t = now(); pause(); player.rate = +e.target.value; seek(t); });
$("#p-loop").addEventListener("change", (e) => {
  if (!e.target.checked) { player.loop = null; return; }
  const bars = player.tl.bars; const bi = Math.max(0, Math.floor(now() / player.tl.barSeconds));
  const sec = bars[Math.min(bi, bars.length - 1)]?.section;
  let a = bi, b = bi; while (a > 0 && bars[a - 1].section === sec) a--; while (b < bars.length - 1 && bars[b + 1].section === sec) b++;
  player.loop = [a * player.tl.barSeconds, (b + 1) * player.tl.barSeconds];
  toast(`Looping ${sec || "this part"}`);
});
$("#p-mark").addEventListener("click", () => {
  if (!player.audioEl) return;
  player.song.audioOffset = +player.audioEl.currentTime.toFixed(2);
  if (song?.id === player.song.id) { song.audioOffset = player.song.audioOffset; saveSong(); renderAudioInfo(); } else songs.save(player.song);
  toast(`Bar 1 set to ${player.song.audioOffset}s`);
  if (player.playing) { const at = player.audioEl.currentTime; pause(); player.base = at - player.song.audioOffset; play(); }
});
for (const [id, d] of [["#p-nudge-m", -0.05], ["#p-nudge-p", 0.05]]) $(id).addEventListener("click", () => {
  player.song.audioOffset = +((+player.song.audioOffset || 0) + d).toFixed(2);
  if (song?.id === player.song.id) { song.audioOffset = player.song.audioOffset; saveSong(); renderAudioInfo(); } else songs.save(player.song);
  toast(`Bar 1 at ${player.song.audioOffset}s`);
});

function click(when, accent) {
  const c = player.ctx, o = c.createOscillator(), g = c.createGain();
  o.frequency.value = accent ? 1500 : 1000;
  g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(0.5, when + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  o.connect(g).connect(c.destination); o.start(when); o.stop(when + 0.06);
}

function loop() {
  if (!player.playing) return;
  const t = now();
  if (player.loop && t >= player.loop[1]) { seek(player.loop[0]); return; }
  if (t >= player.tl.duration + 1 && !player.audioEl) { pause(); player.base = player.tl.duration; }
  // metronome: schedule beats in the next 150ms
  const beat = 60 / player.song.bpm, bpb = player.song.beatsPerBar || 4;
  const countIn = t < 0;
  while (player.nextClick * beat < t + 0.15 * player.rate) {
    const bt = player.nextClick * beat;
    if (bt >= t - 0.02 && ($("#p-click").checked || (countIn && !player.audioEl)))
      click(player.ctx.currentTime + Math.max(0, (bt - t) / player.rate), ((player.nextClick % bpb) + bpb) % bpb === 0);
    player.nextClick++;
  }
  drawFrame();
  player.raf = requestAnimationFrame(loop);
}

function chordAt(t) {
  const ev = player.tl.events; let lo = 0, hi = ev.length - 1, idx = 0;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ev[mid].time <= t + 0.03) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
  return idx;
}

let lastNow = null;
function drawFrame(force) {
  const t = now(), tl = player.tl, ev = tl.events;
  const idx = chordAt(Math.max(0, t));
  const cur = t < 0 ? ev[0] : ev[idx];
  let nextChord = null;
  for (let i = idx + 1; i < ev.length; i++) if (ev[i].chord !== cur.chord) { nextChord = ev[i]; break; }
  const pad = player.pads.indexOf(cur.chord);
  const key = cur.chord + pad + (t < 0);
  if (force || key !== lastNow) {
    lastNow = key;
    const box = $("#p-now");
    box.style.setProperty("--c", pad >= 0 ? padColor(pad) : "#2a344b");
    box.querySelector("b").textContent = cur.chord;
    box.querySelector(".pad-no").textContent = t < 0 ? "Get ready" : pad >= 0 ? `Pad ${pad + 1}` : "Not on a pad";
    $("#p-next").textContent = nextChord ? nextChord.chord : "—";
    $("#p-pads").replaceChildren(...player.pads.map((c, i) => el("div", { class: "pad" + (i === pad && t >= 0 ? " lit" : "") + (c ? "" : " empty"), style: `--c:${padColor(i)}` },
      el("i", { class: "bar" }), el("b", {}, c || "—"), el("small", {}, String(i + 1)))));
  }
  const bpb = player.song.beatsPerBar || 4, beat = 60 / player.song.bpm;
  const b = Math.floor((t + 1e-6) / beat);
  $("#p-beats").replaceChildren(...Array.from({ length: bpb }, (_, i) => el("i", { class: ((b % bpb) + bpb) % bpb === i ? "on" : "" })));
  const bar = Math.floor(t / tl.barSeconds);
  $("#p-section").textContent = t < 0 ? "Count-in" : (tl.bars[Math.min(bar, tl.bars.length - 1)]?.section || "");
  const fmt = (x) => `${Math.floor(Math.max(0, x) / 60)}:${String(Math.floor(Math.max(0, x) % 60)).padStart(2, "0")}`;
  $("#p-time").textContent = `${fmt(t)} / ${fmt(tl.duration)}`;
  if (document.activeElement !== $("#p-seek")) $("#p-seek").value = Math.round(1000 * Math.max(0, t) / tl.duration);
  drawLane(t);
}

function resizeLane() {
  const c = $("#p-lane"), r = c.getBoundingClientRect(), d = devicePixelRatio || 1;
  c.width = r.width * d; c.height = r.height * d;
}
addEventListener("resize", () => { if (!$("#play").hidden) { resizeLane(); drawFrame(true); } });

function drawLane(t) {
  const c = $("#p-lane"), g = c.getContext("2d"), W = c.width, H = c.height, d = devicePixelRatio || 1;
  g.clearRect(0, 0, W, H);
  const hitX = W * 0.18, span = 4 * (60 / player.song.bpm) * 1.6; // seconds visible ahead
  const px = (time) => hitX + (time - t) / span * (W - hitX);
  // bar lines
  const bs = player.tl.barSeconds;
  g.strokeStyle = "rgba(255,255,255,.12)"; g.lineWidth = 1 * d;
  for (let k = Math.floor((t - 1) / bs); k * bs < t + span; k++) { const x = px(k * bs); g.beginPath(); g.moveTo(x, 6 * d); g.lineTo(x, H - 6 * d); g.stroke(); }
  g.strokeStyle = "rgba(255,255,255,.7)"; g.lineWidth = 2 * d;
  g.beginPath(); g.moveTo(hitX, 4 * d); g.lineTo(hitX, H - 4 * d); g.stroke();
  g.textAlign = "center"; g.textBaseline = "middle";
  let prevChord = null;
  for (const e of player.tl.events) {
    const showLabel = e.chord !== prevChord; prevChord = e.chord;
    if (e.time < t - 0.6) continue; if (e.time > t + span) break;
    const x = px(e.time), pad = player.pads.indexOf(e.chord);
    const col = pad >= 0 ? padColor(pad) : "#888";
    const r = (e.dir === "D" ? 15 : 11) * d, y = H / 2;
    g.globalAlpha = e.time < t ? 0.35 : 1;
    g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#0b0f1a"; g.font = `700 ${12 * d}px system-ui`;
    g.fillText(e.dir === "D" ? "↓" : "↑", x, y + 1 * d);
    if (showLabel) { g.fillStyle = "#eef3ff"; g.font = `700 ${13 * d}px system-ui`; g.fillText(e.chord, x, y - r - 10 * d); }
  }
  g.globalAlpha = 1;
}

// ---------------- boot ----------------
renderSongList();
if (!navigator.bluetooth) {
  $("#connect-msg").className = "msg err";
  $("#connect-msg").textContent = "This browser can't use Bluetooth. On Android, open this page in Chrome. You can still try the demo guitar and set up songs.";
}
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
window.__app = { songs, S, P }; // handy for debugging in the console
