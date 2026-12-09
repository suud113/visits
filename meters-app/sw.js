/* كشف العدادات — works offline; every update shows on the next open */
const CACHE = "mapp-v1";
const SHELL = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png",
               "plex-400.woff2", "plex-600.woff2", "plex-700.woff2",
               "meter-reader.js", "meter-worker.js", "model-paper.json", "zxing-reader.js", "zxing_reader.wasm"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
// only this app's old copies are removed (another app on the same site keeps its own)
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("mapp-v") && k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  // WhatsApp: a list file (Excel / PDF) shared to «كشف العدادات»
  if (e.request.method === "POST" && u.origin === location.origin && u.pathname.endsWith("/share-target")){
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData(), f = fd.getAll("files").find(x => x && x.size);
        if (f){ const c = await caches.open("mapp-share"); await c.put("shared", new Response(f, {headers: {"x-name": encodeURIComponent(f.name || "list"), "content-type": f.type || ""}})); }
      } catch(err){}
      return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
    })());
    return;
  }
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  const isPage = e.request.mode === "navigate" || u.pathname.endsWith("/") || u.pathname.endsWith("/index.html");
  const key = isPage ? "./" : u.origin + u.pathname;
  const net = fetch(u.origin + u.pathname, {cache: "no-cache", credentials: "same-origin"});
  e.respondWith(net.then(r => { if (r.ok){ const cp = r.clone(); caches.open(CACHE).then(c => c.put(key, cp)); } return r; })
    .catch(() => caches.match(key, {ignoreSearch: true}).then(r => r || (isPage ? caches.match("./").then(p => p || Response.error()) : Response.error()))));
});
