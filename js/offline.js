'use strict';

// Save regions for offline use. The pages and code are saved by sw.js on the first visit;
// this saves a region's data (its JSON and GPX files) and the offline map file when the person taps the button.
(() => {
  // Map files are listed in assets/maps/maps.json (name, file, area, max zoom). This copy is used if that list can't be read.
  const MAPS_JSON = 'assets/maps/maps.json';
  const FALLBACK_MAPS = [
    { id: 'kota-kinabalu', name: 'Kota Kinabalu', file: 'assets/maps/regions/kota-kinabalu/kota-kinabalu.pmtiles', bbox: [115.80, 5.65, 116.35, 6.25], maxZoom: 15, auto: true },
    { id: 'sabah', name: 'Whole Sabah', file: 'assets/maps/sabah/sabah.pmtiles', bbox: [115.0, 4.0, 119.3, 7.4], maxZoom: 14 },
  ];
  const FALLBACK_WALK = [{ id: 'kota-kinabalu', name: 'Kota Kinabalu', file: 'Data/walk/kota-kinabalu.json' }];
  let listPromise = null;
  const loadList = () => {
    if (!listPromise) listPromise = fetch(MAPS_JSON).then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))).catch(() => ({}));
    return listPromise;
  };
  const loadMaps = () => loadList().then(j => (Array.isArray(j.maps) && j.maps.length ? j.maps : FALLBACK_MAPS));
  // Walking-street files (Data/walk/<town>.json): the planner follows real streets with them
  const loadWalk = () => loadList().then(j => (Array.isArray(j.walk) ? j.walk : FALLBACK_WALK));
  const autoMap = async () => { const list = await loadMaps(); return list.find(m => m.auto) || list[0]; };
  const NS = new URL('./', location.href).pathname;     // same value sw.js uses
  const REGION = NS + 'region:';
  const MAP = NS + 'map';
  const WALK = NS + 'walk';
  const supported = 'serviceWorker' in navigator && 'caches' in window;

  // Map files moved into assets/maps/ on 7 Dec: forget copies saved under the old names
  if (supported) caches.has(MAP).then(async has => {
    if (!has) return;
    const c = await caches.open(MAP);
    await c.delete('assets/kk.pmtiles');
    await c.delete('assets/sabah.pmtiles');
  }).catch(() => {});

  // Inside the Android app: no 'Get the Android app' link, and a small menu button in the header (reload, Stable/Beta, reset)
  if (/SabahBusRoutesApp/.test(navigator.userAgent)) {
    document.getElementById('androidLink')?.remove();
    const header = document.querySelector('.site-header');
    if (header && window.AndroidApp?.showMenu) {
      const style = document.createElement('style');
      style.textContent = '.app-menu-btn{flex:none;margin-left:auto;background:none;border:0;color:#fff;font-size:26px;line-height:1;padding:4px 8px;cursor:pointer}'
        + '.site-header .qr-btn + .app-menu-btn{margin-left:0}'
        + '.app-menu-btn{position:relative}.app-menu-btn.has-update::after{content:"";position:absolute;top:3px;right:4px;width:10px;height:10px;'
        + 'border-radius:50%;background:#ef4444;border:2px solid #1d4ed8}';
      document.head.appendChild(style);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'app-menu-btn';
      btn.textContent = '\u22EE';
      btn.setAttribute('aria-label', 'App menu');
      btn.addEventListener('click', () => window.AndroidApp.showMenu());
      // Small red dot when a newer app version exists (the app calls setUpdateDot after its daily check)
      const dot = on => { btn.classList.toggle('has-update', !!on); btn.setAttribute('aria-label', on ? 'App menu (app update available)' : 'App menu'); };
      window.__setUpdateDot = dot;
      try { if (window.AndroidApp.updateAvailable) dot(window.AndroidApp.updateAvailable()); } catch (e) {}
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
        sw.addEventListener('click', () => { if (off) window.AndroidApp.setOfflineMode(false); else window.offlineSaver.requestOffline(); });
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

  // Refresh button in the header: loads the page, layout and code again. Downloaded maps and routes are kept.
  (function () {
    const header = document.querySelector('.site-header');
    if (!header) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'refresh-btn';
    btn.setAttribute('aria-label', 'Refresh the page');
    btn.title = 'Refresh the page (your downloads are kept)';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
    const st = document.createElement('style');
    st.textContent = '.refresh-btn{flex:none;margin-left:auto;width:38px;height:38px;display:flex;align-items:center;justify-content:center;'
      + 'border:1.5px solid rgba(255,255,255,.45);border-radius:8px;background:transparent;cursor:pointer;padding:0}'
      + '.refresh-btn:hover{background:rgba(255,255,255,.15)}.refresh-btn + .qr-btn,.refresh-btn + .back-link{margin-left:8px}';
    // Narrow phones: smaller buttons and no logo, so the title is not squeezed by the icons
    st.textContent += '@media (max-width:480px){.site-header{gap:8px}.site-header>svg{display:none}.site-header h1{white-space:nowrap}'
      + '.site-header .refresh-btn,.site-header .qr-btn,.site-header .app-offline-btn{width:34px;height:34px}'
      + '.site-header .app-menu-btn{width:34px;font-size:24px}}';
    document.head.appendChild(st);
    btn.addEventListener('click', () => {
      const offlineNow = !navigator.onLine || (window.AndroidApp && window.AndroidApp.offlineMode && window.AndroidApp.offlineMode());
      // Without internet (or in Offline mode) only the screen is redrawn: the saved pages must stay
      if (!supported || offlineNow) { location.reload(); return; }
      location.href = location.pathname + '?refresh-app=1';
    });
    const qr = document.getElementById('qrBtn');
    const back = header.querySelector('.back-link');
    if (qr && qr.parentNode === header) { qr.before(btn); btn.style.order = getComputedStyle(qr).order; }
    else if (back) back.before(btn);
    else header.appendChild(btn);
  })();

  if (supported) navigator.serviceWorker.register('sw.js').catch(err => console.warn('[sabah-bus] service worker failed:', err));

  const gpxPath = p => { const t = (p || '').trim(); return /^Data\/gpx\/(?!.*\.\.).+\.gpx$/i.test(t) ? t : null; };
  const mb = bytes => (bytes < 102400 ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
    : (bytes / 1048576 >= 10 ? Math.round(bytes / 1048576) : (bytes / 1048576).toFixed(1)) + ' MB');

  // In the Android app, Offline mode makes navigator.onLine false: say so, so the person knows what to switch off
  function needInternet() {
    return window.AndroidApp?.offlineMode?.() ? 'Offline mode is on. Turn it off in the \u22EE menu to download.' : 'You need internet to save';
  }

  async function mapSaved(file) {
    if (!(await caches.has(MAP))) return false;
    return !!(await (await caches.open(MAP)).match(file));
  }

  async function walkSaved(file) {
    if (!(await caches.has(WALK))) return false;
    return !!(await (await caches.open(WALK)).match(file));
  }
  async function downloadWalk(w) {
    const res = await fetch(w.file, { cache: 'reload' });
    if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status + ' for ' + w.file);
    await (await caches.open(WALK)).put(w.file, res);
  }
  async function removeWalk(w) {
    if (await caches.has(WALK)) await (await caches.open(WALK)).delete(w.file);
  }

  async function isSaved(file) { return supported && caches.has(REGION + file); }

  async function mapAvailable(file) {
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
  async function estimate(files, { withMap = true } = {}) {
    let total = 0;
    for (const file of files) {
      const { paths } = await filesOf(file);
      const sizes = await Promise.all([headSize(file), ...paths.map(headSize)]);
      total += sizes.reduce((a, b) => a + b, 0);
    }
    if (withMap) {
      const am = await autoMap();
      if (!(await mapSaved(am.file)) && await mapAvailable(am.file)) total += await headSize(am.file);
    }
    return total;
  }

  async function save(files, onProgress, { withMap = true } = {}) {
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
      const am = withMap ? await autoMap() : null;
      if (am && !(await mapSaved(am.file)) && await mapAvailable(am.file)) {
        onProgress?.(total, total, 'map');
        const res = await fetch(am.file, { cache: 'reload' });
        if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status + ' for the map');
        await (await caches.open(MAP)).put(am.file, res);
      }
    } catch (err) {
      for (const f of done) await caches.delete(REGION + f);   // never leave half a region saved
      throw err;
    }
  }

  async function remove(files) {
    for (const f of files) await caches.delete(REGION + f);   // maps are removed on the Offline resources page
  }

  // One map file, with real progress (bytes received)
  async function downloadMap(map, onProgress) {
    const res = await fetch(map.file, { cache: 'reload' });
    if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status + ' for ' + map.file);
    const total = Number(res.headers.get('content-length')) || 0;
    let blob;
    if (res.body && res.body.getReader && total) {
      const reader = res.body.getReader();
      const parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        onProgress?.(Math.min(got, total), total);
      }
      blob = new Blob(parts, { type: 'application/octet-stream' });
    } else {
      blob = await res.blob();
    }
    onProgress?.(1, 1);
    await (await caches.open(MAP)).put(map.file, new Response(blob, {
      status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(blob.size) },
    }));
  }

  async function removeMap(map) {
    if (await caches.has(MAP)) await (await caches.open(MAP)).delete(map.file);
  }

  async function loadNetworks() {
    const res = await fetch('Data/city.json');
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for Data/city.json');
    return (await res.json()).city || {};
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

  // ---- Offline mode: look at what is saved before switching it on (Android app) ----
  const ACK_KEY = 'sabah-bus:offline-ack';
  let viewing = () => [];
  const readAck = () => { try { return JSON.parse(localStorage.getItem(ACK_KEY)) || []; } catch (e) { return []; } };
  const writeAck = keys => { try { localStorage.setItem(ACK_KEY, JSON.stringify([...new Set([...readAck(), ...keys])])); } catch (e) { /* ignore */ } };

  async function missingNow() {
    const out = [];
    const maps = await loadMaps();
    let anyMap = false;
    for (const m of maps) if (await mapSaved(m.file)) anyMap = true;
    if (!anyMap) { const am = await autoMap(); out.push({ key: 'map:' + am.id, label: am.name + ' map' }); }
    const files = viewing();
    if (files.length) {
      for (const w of await loadWalk()) if (!(await walkSaved(w.file))) out.push({ key: 'walk:' + w.id, label: w.name + ' walking streets' });
      const names = {};
      try { Object.values(await loadNetworks()).flat().forEach(n => { names[n.fileName] = n.label; }); } catch (e) { /* use file names */ }
      for (const f of files) if (!(await isSaved(f))) out.push({ key: 'net:' + f, label: (names[f] || f) + ' routes' });
    }
    return out;
  }

  function showMissing(missing) {
    const dlg = document.createElement('dialog');
    dlg.className = 'offline-check';
    const style = '.offline-check{border:0;border-radius:12px;padding:20px;max-width:min(92vw,380px);box-shadow:0 8px 30px rgba(0,0,0,.3)}'
      + '.offline-check::backdrop{background:rgba(0,0,0,.45)}.offline-check h2{font-size:1.05rem;margin-bottom:8px}'
      + '.offline-check p{font-size:.92rem;line-height:1.45;margin-bottom:8px}.offline-check ul{margin:0 0 10px 18px;font-size:.92rem}'
      + '.offline-check .oc-btns{display:flex;gap:10px;margin-top:12px}.offline-check button{flex:1;padding:10px;border-radius:8px;border:1.5px solid #1b4f8a;'
      + 'background:#fff;color:#1b4f8a;font-weight:600;font-size:.92rem;cursor:pointer}.offline-check button.primary{background:#1b4f8a;color:#fff}';
    const h = document.createElement('h2');
    h.textContent = 'Not saved on this phone yet';
    const p = document.createElement('p');
    p.textContent = 'These are not available offline yet, so those parts will not work in Offline mode:';
    const ul = document.createElement('ul');
    missing.forEach(m => { const li = document.createElement('li'); li.textContent = m.label; ul.appendChild(li); });
    const note = document.createElement('p');
    note.textContent = navigator.onLine ? 'You can download them now.' : 'You are not connected, so they cannot be downloaded right now.';
    const btns = document.createElement('div');
    btns.className = 'oc-btns';
    const cont = document.createElement('button');
    cont.type = 'button';
    cont.textContent = 'Continue anyway';
    const dl = document.createElement('button');
    dl.type = 'button';
    dl.className = 'primary';
    dl.textContent = 'Download';
    btns.append(cont, dl);
    const st = document.createElement('style');
    st.textContent = style;
    dlg.append(st, h, p, ul, note, btns);
    document.body.appendChild(dlg);
    const close = () => { dlg.close(); dlg.remove(); };
    cont.addEventListener('click', () => { writeAck(missing.map(m => m.key)); close(); window.AndroidApp.setOfflineMode(true); });
    dl.addEventListener('click', () => { close(); location.href = 'offline.html'; });
    dlg.addEventListener('cancel', e => { e.preventDefault(); close(); });
    dlg.showModal();
  }

  // Called when the person turns Offline mode on. Nothing missing (or already waved through) = switch on without a question.
  async function requestOffline() {
    if (!window.AndroidApp?.setOfflineMode) return;
    let missing = [];
    try { if (supported) missing = await missingNow(); } catch (err) { console.warn('[sabah-bus] offline check failed:', err); }
    const acked = readAck();
    if (!missing.some(m => !acked.includes(m.key))) { window.AndroidApp.setOfflineMode(true); return; }
    showMissing(missing);
  }

  // Used by the app's own Menu screen: it shows the question itself, so the person never leaves the menu.
  async function checkForApp() {
    if (!window.AndroidApp?.offlineCheckResult) return;
    let list = [];
    try {
      if (supported) {
        const acked = readAck();
        list = (await missingNow()).filter(m => !acked.includes(m.key));
      }
    } catch (err) { console.warn('[sabah-bus] offline check failed:', err); }
    window.AndroidApp.offlineCheckResult(JSON.stringify(list));
  }

  window.offlineSaver = {
    supported, isSaved, button, requestOffline, checkForApp,
    ackKeys(keys) { writeAck(keys); },
    setViewing(fn) { viewing = fn; },
    setUpdateDot(on) { window.__setUpdateDot?.(on); },
    api: { loadWalk, walkSaved, downloadWalk, removeWalk, loadMaps, mapSaved, mapAvailable, headSize, downloadMap, removeMap, loadNetworks, estimate: f => estimate(f, { withMap: false }),
      save: (f, cb) => save(f, cb, { withMap: false }), remove, mb, needInternet },
  };
})();
