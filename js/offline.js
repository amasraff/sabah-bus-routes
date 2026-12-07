'use strict';

// Save regions for offline use. The pages and code are saved by sw.js on the first visit;
// this saves a region's data (its JSON and GPX files) and the offline map file when the person taps the button.
(() => {
  const MAP_FILE = 'assets/kk.pmtiles';           // small map of the KK area, saved with the first region
  const SABAH_FILE = 'assets/sabah.pmtiles';       // whole state, saved only when the person asks
  const NS = new URL('./', location.href).pathname;     // same value sw.js uses
  const REGION = NS + 'region:';
  const MAP = NS + 'map';
  const supported = 'serviceWorker' in navigator && 'caches' in window;

  // Inside the Android app: no 'Get the Android app' link, and a small menu button in the header (reload, Stable/Beta, reset)
  if (/SabahBusRoutesApp/.test(navigator.userAgent)) {
    document.getElementById('androidLink')?.remove();
    const header = document.querySelector('.site-header');
    if (header && window.AndroidApp?.showMenu) {
      const style = document.createElement('style');
      style.textContent = '.app-menu-btn{flex:none;margin-left:auto;background:none;border:0;color:#fff;font-size:26px;line-height:1;padding:4px 8px;cursor:pointer}'
        + '.site-header .qr-btn + .app-menu-btn{margin-left:0}';
      document.head.appendChild(style);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'app-menu-btn';
      btn.textContent = '\u22EE';
      btn.setAttribute('aria-label', 'App menu');
      btn.addEventListener('click', () => window.AndroidApp.showMenu());
      const qr = document.getElementById('qrBtn');
      let anchor = qr;
      // Offline mode switch: an icon next to the QR button that shows the current mode and flips it when tapped
      if (window.AndroidApp.setOfflineMode && window.AndroidApp.offlineMode) {
        const off = !!window.AndroidApp.offlineMode();
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'app-offline-btn' + (off ? ' is-offline' : '');
        sw.setAttribute('aria-pressed', off ? 'true' : 'false');
        sw.setAttribute('aria-label', off ? 'Offline mode is on. Tap to go online' : 'Online. Tap to turn on Offline mode');
        sw.title = off ? 'Offline mode: only saved routes and maps are used. Tap to go online.' : 'Online. Tap for Offline mode (no internet used).';
        const stroke = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
        sw.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" ' + stroke + '>'
          + '<path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M5 12.2a10 10 0 0 1 14 0"/><path d="M8.5 15.6a5 5 0 0 1 7 0"/>'
          + '<circle cx="12" cy="19" r="1" fill="currentColor"/>' + (off ? '<path d="M3 3l18 18"/>' : '') + '</svg>';
        sw.addEventListener('click', () => window.AndroidApp.setOfflineMode(!off));
        style.textContent += '.app-offline-btn{flex:none;width:38px;height:38px;display:flex;align-items:center;justify-content:center;'
          + 'border:1.5px solid rgba(255,255,255,.45);border-radius:8px;background:transparent;color:#fff;cursor:pointer;margin-left:8px;padding:0}'
          + '.app-offline-btn.is-offline{background:#f59e0b;border-color:#f59e0b;color:#1f2937}'
          + '.site-header .app-offline-btn + .app-menu-btn{margin-left:0}';
        if (qr && qr.parentNode === header) qr.after(sw); else header.appendChild(sw);
        if (qr) sw.style.order = getComputedStyle(qr).order;
        anchor = sw;
      }
      if (anchor && anchor.parentNode === header) anchor.after(btn); else header.appendChild(btn);
      if (qr) btn.style.order = getComputedStyle(qr).order;
    }
  }

  if (supported) navigator.serviceWorker.register('sw.js').catch(err => console.warn('[sabah-bus] service worker failed:', err));

  const gpxPath = p => { const t = (p || '').trim(); return /^Data\/gpx\/(?!.*\.\.).+\.gpx$/i.test(t) ? t : null; };
  const mb = bytes => (bytes / 1048576 >= 10 ? Math.round(bytes / 1048576) : (bytes / 1048576).toFixed(1)) + ' MB';

  // In the Android app, Offline mode makes navigator.onLine false: say so, so the person knows what to switch off
  function needInternet() {
    return window.AndroidApp?.offlineMode?.() ? 'Offline mode is on. Turn it off in the \u22EE menu to download.' : 'You need internet to save';
  }

  async function mapSaved(file = MAP_FILE) {
    if (!(await caches.has(MAP))) return false;
    return !!(await (await caches.open(MAP)).match(file));
  }

  async function isSaved(file) { return supported && caches.has(REGION + file); }

  async function mapAvailable(file = MAP_FILE) {
    const ctrl = new AbortController();
    try {
      const res = await fetch(file, { headers: { Range: 'bytes=0-0' }, signal: ctrl.signal });
      return res.status === 200 || res.status === 206;
    } catch (err) { return false; } finally { ctrl.abort(); }
  }

  async function headSize(url) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      return res.ok ? Number(res.headers.get('content-length')) || 0 : 0;
    } catch (err) { return 0; }
  }

  async function filesOf(file) {
    const res = await fetch(file, { cache: 'reload' });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + file);
    const json = await res.clone().json();
    const regions = Array.isArray(json) ? json : (json.city ? Object.values(json.city).flat() : [json]);
    const paths = new Set();
    for (const r of regions) for (const b of (r.buses || [])) {
      [b.gpx, ...(b.towards || []).map(t => t.gpx)].map(gpxPath).filter(Boolean).forEach(p => paths.add(p));
    }
    return { jsonResponse: res, paths: [...paths] };
  }

  // Approximate download size, shown before saving
  async function estimate(files) {
    let total = 0;
    for (const file of files) {
      const { paths } = await filesOf(file);
      const sizes = await Promise.all([headSize(file), ...paths.map(headSize)]);
      total += sizes.reduce((a, b) => a + b, 0);
    }
    if (!(await mapSaved()) && await mapAvailable()) total += await headSize(MAP_FILE);
    return total;
  }

  async function save(files, onProgress) {
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});   // ask the phone not to clear it when space is low
    const jobs = [];
    const done = [];
    try {
      for (const file of files) {
        const cache = await caches.open(REGION + file);
        done.push(file);
        const { jsonResponse, paths } = await filesOf(file);
        await cache.put(file, jsonResponse);
        for (const p of paths) jobs.push({ cache, p });
      }
      let n = 0;
      const total = jobs.length;
      onProgress?.(0, total);
      const queue = [...jobs];
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (queue.length) {
          const { cache, p } = queue.shift();
          const res = await fetch(p, { cache: 'reload' });
          if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + p);
          await cache.put(p, res);
          onProgress?.(++n, total);
        }
      }));
      if (!(await mapSaved()) && await mapAvailable()) {
        onProgress?.(total, total, 'map');
        const res = await fetch(MAP_FILE, { cache: 'reload' });
        if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status + ' for the map');
        await (await caches.open(MAP)).put(MAP_FILE, res);
      }
    } catch (err) {
      for (const f of done) await caches.delete(REGION + f);   // never leave half a region saved
      throw err;
    }
  }

  async function remove(files) {
    for (const f of files) await caches.delete(REGION + f);
    const left = (await caches.keys()).some(k => k.startsWith(REGION));
    if (!left && await caches.has(MAP)) await (await caches.open(MAP)).delete(MAP_FILE);   // the KK map goes with the last region (the Sabah map has its own button)
  }

  // A button for one or more region files. `getFiles` may be a function so the choice can change.
  function button(getFiles, name) {
    const wrap = document.createElement('span');
    wrap.className = 'offline-wrap';
    if (!supported) { wrap.hidden = true; return wrap; }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-btn offline-btn';
    const note = document.createElement('span');
    note.className = 'offline-note';
    note.setAttribute('aria-live', 'polite');
    wrap.append(btn, note);
    const files = () => (typeof getFiles === 'function' ? getFiles() : getFiles);
    let busy = false;

    async function refresh() {
      const list = files();
      wrap.hidden = !list.length;
      if (busy || !list.length) return;
      const saved = (await Promise.all(list.map(isSaved))).every(Boolean);
      btn.disabled = false;
      btn.textContent = saved ? 'Remove offline copy' : 'Save for offline';
      btn.dataset.saved = saved ? '1' : '';
      btn.title = saved ? `${name} is saved on this phone` : `Save ${name} on this phone so it works without internet`;
      note.textContent = saved ? 'Saved on this phone' : '';
      if (!saved && navigator.onLine) {
        estimate(list).then(size => { if (!busy && !btn.dataset.saved && size) note.textContent = 'about ' + mb(size); }).catch(() => {});
      }
    }

    btn.addEventListener('click', async () => {
      const list = files();
      if (btn.dataset.saved) {
        await remove(list);
        return refresh();
      }
      if (!navigator.onLine) { note.textContent = needInternet(); return; }
      busy = true; btn.disabled = true; btn.textContent = 'Saving…';
      try {
        await save(list, (n, total, what) => { note.textContent = what === 'map' ? 'Saving the map…' : `${n} of ${total} files`; });
        busy = false;
        await refresh();
      } catch (err) {
        console.error('[sabah-bus] save for offline failed:', err);
        busy = false;
        await refresh();
        note.textContent = 'Could not save, try again';
      }
    });
    wrap.refresh = refresh;
    refresh();
    return wrap;
  }

  // A button for one optional map file (for example the whole-Sabah map)
  function mapButton(file, name) {
    const wrap = document.createElement('span');
    wrap.className = 'offline-wrap';
    wrap.hidden = true;
    if (!supported) return wrap;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-btn offline-btn';
    const note = document.createElement('span');
    note.className = 'offline-note';
    note.setAttribute('aria-live', 'polite');
    wrap.append(btn, note);
    let busy = false;

    async function refresh() {
      if (busy) return;
      const saved = await mapSaved(file);
      if (!saved && !(navigator.onLine && await mapAvailable(file))) { wrap.hidden = true; return; }
      wrap.hidden = false;
      btn.disabled = false;
      btn.dataset.saved = saved ? '1' : '';
      btn.textContent = saved ? `Remove ${name}` : `Save ${name}`;
      btn.title = `The ${name} for use without internet. Optional; the Kota Kinabalu map is saved with each region already.`;
      note.textContent = saved ? 'Saved on this phone' : '';
      if (!saved) headSize(file).then(size => { if (!busy && !btn.dataset.saved && size) note.textContent = 'about ' + mb(size); });
    }

    btn.addEventListener('click', async () => {
      if (btn.dataset.saved) {
        if (await caches.has(MAP)) await (await caches.open(MAP)).delete(file);
        return refresh();
      }
      if (!navigator.onLine) { note.textContent = needInternet(); return; }
      busy = true; btn.disabled = true; btn.textContent = 'Saving…'; note.textContent = 'this can take a minute';
      try {
        if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
        const res = await fetch(file, { cache: 'reload' });
        if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status + ' for ' + file);
        await (await caches.open(MAP)).put(file, res);
        busy = false;
        await refresh();
        note.textContent = 'Saved on this phone. Reload the page to use it.';
      } catch (err) {
        console.error('[sabah-bus] saving the map failed:', err);
        try { if (await caches.has(MAP)) await (await caches.open(MAP)).delete(file); } catch (e) { /* ignore */ }
        busy = false;
        await refresh();
        note.textContent = 'Could not save, try again';
      }
    });
    refresh();
    return wrap;
  }

  window.offlineSaver = { supported, isSaved, button, mapButton, SABAH_FILE };
})();
