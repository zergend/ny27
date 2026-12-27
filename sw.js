/* Service Worker: оболочка, манифест, библиотеки, шрифты и офлайн-пакет тайлов. */
const V = 'mw-21';
const APP = V + '-app', TILE = V + '-tiles', META = V + '-meta';
const SHELL = ['./', './index.html', './manifest.webmanifest'];
const CDN = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'
];
const TILES = [
  'tile.openstreetmap.org','a.tile.openstreetmap.org','b.tile.openstreetmap.org','c.tile.openstreetmap.org',
  'tile.openstreetmap.de','server.arcgisonline.com','services.arcgisonline.com',
  'core-renderer-tiles.maps.yandex.net','vec01.maps.yandex.net','vec02.maps.yandex.net','vec03.maps.yandex.net','vec04.maps.yandex.net'
];
const FONTS = ['fonts.googleapis.com','fonts.gstatic.com'];
const CDNS = ['unpkg.com','cdn.jsdelivr.net'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(APP);
    await Promise.allSettled(SHELL.map(u => c.add(new Request(u, { cache: 'reload' }))));
    await Promise.allSettled(CDN.map(async u => {
      try { const r = await fetch(u, { mode: 'cors', credentials: 'omit' }); if (r && (r.ok || r.type === 'opaque')) await c.put(u, r.clone()); } catch (_) {}
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !k.startsWith(V)).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const host = (u, list) => list.some(h => u.hostname === h || u.hostname.endsWith('.' + h));

async function first(req, name, opaque) {
  const c = await caches.open(name);
  const hit = await c.match(req, { ignoreVary: true });
  if (hit) return hit;
  try {
    const r = await fetch(req);
    if (r && (r.ok || (opaque && r.type === 'opaque'))) { try { await c.put(req, r.clone()); } catch (_) {} }
    return r;
  } catch (_) {
    const back = await c.match(req, { ignoreVary: true });
    return back || new Response('', { status: 504, statusText: 'Offline' });
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let u; try { u = new URL(req.url); } catch (_) { return; }
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const c = await caches.open(APP);
      try { const r = await fetch(req); if (r && r.ok) { try { await c.put('./index.html', r.clone()); } catch (_) {} } return r; }
      catch (_) {
        return (await c.match('./index.html')) || (await c.match('./')) ||
          new Response('<h1>Офлайн</h1><p>Откройте страницу хотя бы один раз с сетью.</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }
  if (host(u, TILES)) { e.respondWith(first(req, TILE, true)); return; }
  if (host(u, FONTS) || host(u, CDNS)) { e.respondWith(first(req, APP, true)); return; }
  if (u.origin === self.location.origin) e.respondWith(first(req, APP, false));
});

function xy(lat, lng, z) {
  const n = Math.pow(2, z), r = lat * Math.PI / 180;
  return {
    x: Math.max(0, Math.min(n - 1, Math.floor((lng + 180) / 360 * n))),
    y: Math.max(0, Math.min(n - 1, Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)))
  };
}
function urls(b, zs) {
  const out = [];
  for (const z of zs) {
    const a = xy(b.b, b.c, z), d = xy(b.a, b.d, z);
    for (let x = a.x; x <= d.x; x++) for (let y = a.y; y <= d.y; y++) out.push(`https://${'abc'[(x + y) % 3]}.tile.openstreetmap.org/${z}/${x}/${y}.png`);
  }
  return out;
}
async function say(m) { (await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })).forEach(c => c.postMessage(m)); }

let stop = false;
async function pack(kind, b, zs) {
  stop = false;
  const list = urls(b, zs), c = await caches.open(TILE), total = list.length;
  let done = 0, failed = 0, stored = 0, cur = 0;
  async function worker() {
    while (cur < list.length && !stop) {
      const u = list[cur++];
      try {
        if (await c.match(u, { ignoreVary: true })) stored++;
        else {
          const r = await fetch(u, { mode: 'cors', credentials: 'omit' });
          if (r && (r.ok || r.type === 'opaque')) { try { await c.put(u, r.clone()); stored++; } catch (_) { failed++; } } else failed++;
        }
      } catch (_) { failed++; }
      done++;
      if (done % 8 === 0 || done === total) await say({ type: 'PROGRESS', done, total, failed, kind });
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const m = await caches.open(META);
  await m.put('info', new Response(JSON.stringify({ count: stored, kind, total, failed, date: new Date().toISOString() }), { headers: { 'Content-Type': 'application/json' } }));
  await say({ type: 'PROGRESS', done: total, total, failed, kind });
  await say({ type: 'DONE', count: stored, kind, failed, total });
}
async function verify(b, zs) {
  const list = urls(b, zs), c = await caches.open(TILE);
  let have = 0;
  for (const u of list) if (await c.match(u, { ignoreVary: true })) have++;
  await say({ type: 'VERIFY', have, total: list.length, missing: list.length - have });
}
async function info() {
  const m = await caches.open(META), r = await m.match('info');
  if (r) { try { const j = await r.json(); await say({ type: 'PACK_INFO', count: j.count, kind: j.kind }); return; } catch (_) {} }
  const t = await caches.open(TILE);
  await say({ type: 'PACK_INFO', count: (await t.keys()).length, kind: 'full' });
}

self.addEventListener('message', e => {
  const d = e.data || {};
  if (d.type === 'CACHE_PACK') e.waitUntil(pack(d.kind || 'full', d.bbox, d.zooms).catch(async x => say({ type: 'ERROR', message: String(x && x.message || x) })));
  else if (d.type === 'VERIFY_PACK') e.waitUntil(verify(d.bbox, d.zooms).catch(async x => say({ type: 'ERROR', message: String(x && x.message || x) })));
  else if (d.type === 'DELETE_PACK') e.waitUntil((async () => { stop = true; await caches.delete(TILE); await caches.delete(META); await say({ type: 'DELETED' }); })());
  else if (d.type === 'PACK_INFO') e.waitUntil(info());
  else if (d.type === 'CANCEL') stop = true;
});
