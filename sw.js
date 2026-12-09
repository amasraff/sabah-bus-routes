'use strict';

// Makes the site work without internet.
//  - Pages, code and the region list are saved automatically on the first visit ("shell").
//  - Each region's data (its JSON and GPX files) and the offline map file are saved only when the
//    person taps "Save for offline" (see js/offline.js). Saved files are refreshed whenever there is signal.
//  - OpenStreetMap tiles are never saved here.

const NS = new URL(self.registration.scope).pathname;   // keeps /beta/ and the main site apart
const SHELL = NS + 'shell';
const REGION = NS + 'region:';
const MAP = NS + 'map';
const WALK = NS + 'walk';   // walking-streets files saved from the Offline resources page
const WAIT_MS = 3000;   // on a weak connection, use the saved copy after this long

const SHELL_FILES = [
  './', 'index.html', 'trip.html', 'offline.html', 'about.html', 'appearance.html', 'troubleshoot.html', 'support.html', 'js/app-back.js', 'js/theme.js', 'assets/theme.css', 'manifest.webmanifest', 'Data/city.json', 'assets/maps/maps.json',
  'js/basemap.js', 'js/offline.js', 'js/gpx-pack.js', 'js/stops-order.js', 'js/script.js', 'js/search.js',
  'js/qr.js', 'js/install.js', 'js/planner.js', 'js/walk.js', 'js/trip.js', 'js/offline-page.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/protomaps-leaflet.js',
  'vendor/leaflet/images/layers.png', 'vendor/leaflet/images/layers-2x.png',
  'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-icon-2x.png', 'vendor/leaflet/images/marker-shadow.png',
  'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png', 'assets/site-qr.svg', 'assets/donate-qr.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // one missing file must not stop the rest from being saved
    await Promise.allSettled(SHELL_FILES.map(f => cache.add(new Request(f, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // drop caches of an older layout of this same site (none yet), then take over open pages
    await self.clients.claim();
  })());
});

// Region file for a data path: Data/gpx/<name>/x.gpx and Data/<name>.json both belong to Data/<name>.json
function regionOf(pathname) {
  const rel = pathname.slice(NS.length);
  let m = /^Data\/gpx\/([^/]+)\//.exec(rel);
  if (m) return 'Data/' + m[1] + '.json';
  m = /^Data\/([^/]+)\.json$/.exec(rel);
  return m && m[1] !== 'city' && m[1] !== '_template' ? rel : null;
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), ms))]);
}

// Network first, saved copy when there is no signal (or it is very slow)
async function networkFirst(request, cacheName, { updateIfSaved } = {}) {
  const net = fetch(request);
  net.catch(() => {});   // stops a late failure being reported when the saved copy was used
  try {
    const res = await withTimeout(net, WAIT_MS);
    if (res.ok && res.status === 200) {
      const cache = await caches.open(cacheName);
      if (!updateIfSaved || await cache.match(request, { ignoreSearch: true }) || updateIfSaved === 'always') {
        cache.put(request, res.clone());
      }
    }
    return res;
  } catch (err) {
    const saved = await (await caches.open(cacheName)).match(request, { ignoreSearch: true });
    if (saved) return saved;
    if (err.message === 'slow') return net;   // nothing saved: keep waiting for the network
    throw err;
  }
}

// The map file is read in pieces (HTTP Range); the cache can't do that itself
async function rangeFromSaved(request, saved) {
  const m = /bytes=(\d+)-(\d*)/.exec(request.headers.get('range') || '');
  if (!m) return saved;
  const blob = await saved.blob();
  const start = Number(m[1]);
  const end = m[2] === '' ? blob.size - 1 : Math.min(Number(m[2]), blob.size - 1);
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${blob.size}`,
      'Content-Length': String(end - start + 1),
    },
  });
}

async function mapRequest(request) {
  if (await caches.has(MAP)) {   // (caches.open would create an empty one, so check first)
    const saved = await (await caches.open(MAP)).match(request.url);
    if (saved) return rangeFromSaved(request, saved);
  }
  return fetch(request);
}

// Walking streets: used from the saved copy when there is no signal; a saved copy is refreshed whenever there is signal
async function walkRequest(request) {
  if (!(await caches.has(WALK))) return fetch(request);   // nothing saved: normal behaviour
  return networkFirst(request, WALK, { updateIfSaved: true });
}

async function dataRequest(request, regionFile) {
  const cacheName = REGION + regionFile;
  if (!(await caches.has(cacheName))) return fetch(request);   // region not saved: normal behaviour
  return networkFirst(request, cacheName, { updateIfSaved: 'always' });
}

// Refresh: forget the saved pages and code and fetch them again. Downloaded maps, walking streets and routes are kept.
async function refreshApp(url) {
  self.registration.update().catch(() => {});   // look for a newer worker too
  await caches.delete(SHELL);
  const cache = await caches.open(SHELL);
  await Promise.allSettled(SHELL_FILES.map(f => cache.add(new Request(f, { cache: 'reload' }))));
  const clean = new URL(url);
  clean.searchParams.delete('refresh-app');
  return Response.redirect(clean.href, 302);
}

// Escape hatch: open the site with ?reset-offline to wipe every saved copy and this service worker.
async function reset(url) {
  const keys = await caches.keys();
  await Promise.all(keys.filter(k => k.startsWith(NS)).map(k => caches.delete(k)));
  await self.registration.unregister();
  const clean = new URL(url);
  clean.searchParams.delete('reset-offline');
  return fetch(new Request(clean.href, { cache: 'reload' }));
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(NS)) return;

  // Whatever goes wrong in here, fall back to a plain network request: the site must never be worse off than without this file
  const safe = promise => promise.catch(() => fetch(request));

  if (url.searchParams.has('refresh-app')) { event.respondWith(refreshApp(url.href).catch(() => fetch(request))); return; }
  if (url.searchParams.has('reset-offline')) { event.respondWith(reset(url.href).catch(() => fetch(request))); return; }
  if (url.pathname.endsWith('.pmtiles')) { event.respondWith(safe(mapRequest(request))); return; }
  if (url.pathname.startsWith(NS + 'Data/walk/')) { event.respondWith(safe(walkRequest(request))); return; }
  const region = regionOf(url.pathname);
  if (region) { event.respondWith(safe(dataRequest(request, region))); return; }
  event.respondWith(safe(networkFirst(request, SHELL, { updateIfSaved: 'always' })));
});
