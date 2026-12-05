/*
 * Church OS service worker: lets the collection capture screen open without a
 * connection once it has been visited online. Pages are network-first (fresh
 * data and permissions when online); the last copy of the capture page and
 * the app's static files are used only when the network is unavailable.
 * Batches themselves are kept by the page on the device, not by this file.
 */
const CACHE = "churchos-capture-v1";
const PAGES = ["/finance/collections"];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/_next/static/")) {
    e.respondWith(caches.open(CACHE).then(async (c) => (await c.match(req)) || fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; })));
    return;
  }
  if (req.mode === "navigate" && PAGES.includes(url.pathname)) {
    e.respondWith(fetch(req).then((r) => {
      if (r.ok && !r.redirected) caches.open(CACHE).then((c) => c.put(url.pathname, r.clone()));
      return r;
    }).catch(() => caches.match(url.pathname).then((r) => r || new Response("Offline: open the capture page once while online.", { status: 503, headers: { "Content-Type": "text/plain" } }))));
  }
});
