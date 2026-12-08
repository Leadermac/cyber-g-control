// Everything is kept on the phone: songs and backups in localStorage,
// song recordings in IndexedDB.
import { BUILT_IN } from "./songs.js";

const KEY_SONGS = "cyberg.songs.v1";
const KEY_BACKUPS = "cyberg.backups.v1";

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v));

export const songs = {
  all() { return [...BUILT_IN.map((s) => ({ ...s, ...(read(KEY_SONGS, {})[s.id] || {}) })), ...Object.values(read(KEY_SONGS, {})).filter((s) => !s.builtIn)]; },
  get(id) { return this.all().find((s) => s.id === id); },
  save(song) { const all = read(KEY_SONGS, {}); all[song.id] = song; write(KEY_SONGS, all); },
  remove(id) { const all = read(KEY_SONGS, {}); delete all[id]; write(KEY_SONGS, all); audio.remove(id).catch(() => {}); },
};

export const backups = {
  async saveBackup(b) {
    const list = read(KEY_BACKUPS, []);
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    list.unshift({ id, ...b });
    write(KEY_BACKUPS, list.slice(0, 30));
    return id;
  },
  async loadBackup(id) { return read(KEY_BACKUPS, []).find((b) => b.id === id) || null; },
  list() { return read(KEY_BACKUPS, []); },
  remove(id) { write(KEY_BACKUPS, read(KEY_BACKUPS, []).filter((b) => b.id !== id)); },
};

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("cyberg", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("audio");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction("audio", mode);
    const req = fn(t.objectStore("audio"));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}
export const audio = {
  put: (id, blob) => tx("readwrite", (s) => s.put(blob, id)),
  get: (id) => tx("readonly", (s) => s.get(id)),
  remove: (id) => tx("readwrite", (s) => s.delete(id)),
};
