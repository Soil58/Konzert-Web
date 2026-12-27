// Offline-Fähigkeit der Browser-Version: immer zuerst das Netz, ohne Netz der zuletzt gesehene Stand.
const CACHE = "konzerte-v4";
const FILES = ["./", "index.html", "style.css", "app.js", "config.js", "data/konzerte.json", "manifest.webmanifest",
  "fonts/anton-400.ttf", "fonts/inter-400.ttf", "fonts/inter-600.ttf", "fonts/inter-700.ttf"];
self.addEventListener("install", ev => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
});
self.addEventListener("activate", ev => ev.waitUntil(self.clients.claim()));
self.addEventListener("fetch", ev => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== "GET" || url.origin !== location.origin) return;
  ev.respondWith(fetch(ev.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(ev.request, copy)) }
    return r;
  }).catch(() => caches.match(ev.request, { ignoreSearch: true })));
});
