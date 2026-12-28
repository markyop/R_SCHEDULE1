// One job: the page's workers (the game's threads) share memory, which needs cross-origin isolation. A host that does not send COOP/COEP
// (sto1, behind Cloudflare) gets them from here, on every response of the page. The game's data (the pieces under data/) is not touched.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
const get = (r, left) => fetch(r).catch((e) => {
  if (!left) throw e;
  return new Promise((ok) => setTimeout(ok, 300)).then(() => get(r, left - 1));
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') return;
  if (r.url.includes('/data/')) return; // the pieces: same-origin or CORS already, nothing to rewrap
  e.respondWith(get(r, r.method === 'GET' ? 3 : 0).then((res) => {
    if (res.status === 0 || [101, 204, 205, 304].includes(res.status)) return res; // no body
    const h = new Headers(res.headers);
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Resource-Policy', 'cross-origin');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  }));
});
