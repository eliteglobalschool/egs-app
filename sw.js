// Elite Global School app – service worker
// Online: always the newest files from the server (and they are kept for later).
// Offline: the app still opens from the saved copy, and shows a short message instead of failing.
const CACHE = 'egs-v4';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'logo-mark.png', 'logo-full.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;            // Firebase, Cashfree, Apps Script: never cached
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return (await caches.match('index.html')) || new Response('You are offline. Please connect to the internet and try again.', { headers: { 'Content-Type': 'text/plain' } });
      return new Response('', { status: 504 });
    })
  );
});

// ---------- App notifications (sent by the school's Apps Script through Firebase Cloud Messaging) ----------
self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (x) { p = { data: { body: e.data && e.data.text() } }; }
  const d = p.data || p.notification || {};
  const title = d.title || 'Elite Global School';
  e.waitUntil((async () => {
    await self.registration.showNotification(title, { body: d.body || '', icon: 'icon-192.png', badge: 'icon-maskable-192.png', tag: d.tag || undefined, data: { url: d.url || './', tag: d.tag || '' } });
    try { if (self.navigator.setAppBadge) { const n = (await self.registration.getNotifications()).length; await self.navigator.setAppBadge(n); } } catch (x) {}
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    // open the page the notification points to (for example ?tab=conc), in the app window if it is already open
    const n = e.notification, msg = { type: 'egs-open', url, tag: (n.data && n.data.tag) || n.tag || '', title: n.title, body: n.body };
    // app already open: bring it to the front and let it open the right page (keeps the sign-in, no reload)
    for (const c of all) { if (c.url.startsWith(self.registration.scope)) { await c.focus(); c.postMessage(msg); return; } }
    // app closed: open it straight at the page (?tab=…&ntag=… lets it find the page even without a tab)
    const u = new URL(url); if (msg.tag && !u.searchParams.get('tab')) u.searchParams.set('ntag', msg.tag);
    await clients.openWindow(u.href);
  })());
});
