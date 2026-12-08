'use strict';

// Map background. Online: OpenStreetMap tiles. The offline map (see assets/maps/maps.json) is drawn on top;
// when the phone has no signal the online tiles are switched off.
// Which map: among the maps saved on this phone the biggest area wins (so Whole Sabah beats Kota Kinabalu);
// if none is saved, the small automatic one is read online.
(() => {
  const MAPS_JSON = 'assets/maps/maps.json';
  const FALLBACK = [
    { id: 'kota-kinabalu', file: 'assets/maps/regions/kota-kinabalu/kota-kinabalu.pmtiles', bbox: [115.80, 5.65, 116.35, 6.25], maxZoom: 15, auto: true },
    { id: 'sabah', file: 'assets/maps/sabah/sabah.pmtiles', bbox: [115.0, 4.0, 119.3, 7.4], maxZoom: 14 },
  ];
  const MAP_CACHE = new URL('./', location.href).pathname + 'map';   // same name sw.js uses
  const area = m => (m.bbox[2] - m.bbox[0]) * (m.bbox[3] - m.bbox[1]);

  async function chooseMap() {
    let maps = FALLBACK;
    try {
      const res = await fetch(MAPS_JSON);
      const j = res.ok ? await res.json() : null;
      if (j && Array.isArray(j.maps) && j.maps.length) maps = j.maps;
    } catch (err) { /* use the built-in list */ }
    try {
      if (await caches.has(MAP_CACHE)) {
        const cache = await caches.open(MAP_CACHE);
        const saved = [];
        for (const m of maps) if (await cache.match(m.file)) saved.push(m);
        if (saved.length) return saved.sort((a, b) => area(b) - area(a))[0];
      }
    } catch (err) { /* fall through */ }
    return maps.find(m => m.auto) || maps[0];
  }
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('could not load ' + src));
      document.head.appendChild(s);
    });
  }

  async function mapFileExists(file) {
    const ctrl = new AbortController();
    try {
      const res = await fetch(file, { headers: { Range: 'bytes=0-0' }, signal: ctrl.signal });
      return res.status === 200 || res.status === 206;
    } catch (err) {
      return false;
    } finally {
      ctrl.abort();   // never download the whole file just to check it is there
    }
  }

  window.addBasemap = async function addBasemap(map) {
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      errorTileUrl: BLANK,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);

    try {
      const choice = await chooseMap();
      if (!(await mapFileExists(choice.file))) return;
      if (!window.protomapsL) await loadScript('vendor/protomaps-leaflet.js');
      protomapsL.leafletLayer({
        url: choice.file,
        flavor: 'light',
        maxDataZoom: choice.maxZoom || 15,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://protomaps.com">Protomaps</a>',
      }).addTo(map);
      const sync = () => { if (navigator.onLine) { if (!map.hasLayer(osm)) osm.addTo(map); osm.setZIndex(0); } else map.removeLayer(osm); };
      window.addEventListener('online', sync);
      window.addEventListener('offline', sync);
      sync();
    } catch (err) {
      console.warn('[sabah-bus] offline map not used:', err);
    }
  };
})();
