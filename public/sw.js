// Service worker mínimo: deixa o app ser instalado no celular e abrir mesmo offline (casca básica).
const CACHE = "qt-v1";
const SHELL = ["/", "/admin", "/admin.html", "/index.html", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest", "/admin.webmanifest"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {}))); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request; if (r.method !== "GET") return;
  const u = new URL(r.url);
  // dados (Supabase) e outros domínios: sempre rede, nunca cache
  if (u.origin !== location.origin) return;
  // páginas: rede primeiro, cai no cache se offline
  if (r.mode === "navigate") { e.respondWith(fetch(r).then(res => { caches.open(CACHE).then(c => c.put(r, res.clone())); return res; }).catch(() => caches.match(r).then(m => m || caches.match("/admin.html")))); return; }
  e.respondWith(caches.match(r).then(m => m || fetch(r)));
});
