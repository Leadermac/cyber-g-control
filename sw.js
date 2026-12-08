// Offline cache so the app opens without signal. Network first, cache fallback.
const CACHE = "cyberg-v1";
const FILES = ["./", "index.html", "style.css", "manifest.webmanifest", "icon.svg",
  "js/app.js", "js/protocol.js", "js/guitar.js", "js/songs.js", "js/store.js", "js/sim.js"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
