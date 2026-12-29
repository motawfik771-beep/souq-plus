/* سوق بلس - service worker: إشعارات الطلبات + تخزين الصفحة للأسرع/الأوفلاين */
const CACHE = 'souq-2026-12-29-r3';
const SHELL = '/';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => e.waitUntil((async () => {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
  } catch (err) {}
  try { await self.clients.claim(); } catch (err) {}
})()));

/* الشبكة الأول (عشان التحديثات توصل)، ولو الشبكة بطّلت أو وقعت بنرجّع النسخة المخزنة */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const net = fetch(req).then(r => {
        if (r && r.ok && r.type === 'basic') { try { cache.put(SHELL, r.clone()); } catch (err) {} }
        return r;
      }).catch(() => null);
      const timer = new Promise(res => setTimeout(() => res('slow'), 2500));
      const first = await Promise.race([net, timer]);
      if (first && first !== 'slow') return first;
      const cached = await cache.match(SHELL);
      if (cached) return cached;
      const late = await net;
      return late || new Response('مفيش اتصال بالإنترنت', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    })());
    return;
  }

  if (/^\/(assets|icon-|manifest\.webmanifest)/.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r && r.ok) { try { cache.put(req, r.clone()); } catch (err) {} }
        return r;
      } catch (err) {
        return new Response('', { status: 504 });
      }
    })());
  }
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'طلب جديد على سوق بلس';
  const opts = {
    body: d.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: d.tag || 'souq-order',
    renotify: true,
    vibrate: [120, 60, 120],
    data: { url: d.url || '/?orders=1' }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/?orders=1';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      try { c.postMessage({ type: 'open-orders' }); } catch (err) {}
      if ('focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});
