'use strict';

// Map background. Online: OpenStreetMap tiles. If assets/kk.pmtiles exists, that offline map is drawn
// on top, and when the phone has no signal the online tiles are switched off.
(() => {
  const MAP_FILE = 'assets/kk.pmtiles';
  const MAP_MAX_ZOOM = 15;   // the highest zoom the file was made with (pmtiles extract --maxzoom=15)
  const SABAH_FILE = 'assets/sabah.pmtiles';   // optional whole-state map, used when the person saved it
  const SABAH_MAX_ZOOM = 14;
  const MAP_CACHE = new URL('./', location.href).pathname + 'map';   // same name sw.js uses

  // The whole-state map is used only when it is saved on this phone; otherwise the small KK map
  async function chooseMap() {
    try {
      if (await caches.has(MAP_CACHE) && await (await caches.open(MAP_CACHE)).match(SABAH_FILE)) {
        return { file: SABAH_FILE, maxZoom: SABAH_MAX_ZOOM };
      }
    } catch (err) { /* fall through */ }
    return { file: MAP_FILE, maxZoom: MAP_MAX_ZOOM };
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
        maxDataZoom: choice.maxZoom,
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
