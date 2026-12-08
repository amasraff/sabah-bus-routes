'use strict';

// Offline resources page: every map and every network, with its size, whether it is saved on this phone,
// and a Download / Remove button with a progress bar. Uses window.offlineSaver.api from js/offline.js.
(() => {
  const saver = window.offlineSaver;
  const api = saver && saver.api;
  const mapsBox = document.getElementById('maps');
  const netBox = document.getElementById('networks');
  const walkBox = document.getElementById('walking');
  const banner = document.getElementById('banner');

  if (!saver || !saver.supported) {
    mapsBox.textContent = 'This browser cannot save files for offline use.';
    netBox.textContent = '';
    return;
  }

  function showBanner() {
    const off = window.AndroidApp && window.AndroidApp.offlineMode && window.AndroidApp.offlineMode();
    if (off) {
      banner.textContent = 'Offline mode is on, so nothing can be downloaded. Turn it off in the ⋮ menu first.';
      banner.style.display = 'block';
    } else if (!navigator.onLine) {
      banner.textContent = 'You are not connected. You can remove saved items, but downloading needs internet.';
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
    }
  }
  showBanner();
  window.addEventListener('online', showBanner);
  window.addEventListener('offline', showBanner);

  // One row. `ops` = { isSaved(), size(), download(onProgress), remove(), progressText(done, total) }
  function row(parent, name, ops) {
    const el = document.createElement('div');
    el.className = 'row';
    const nm = document.createElement('div');
    nm.className = 'name';
    nm.textContent = name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const btn = document.createElement('button');
    btn.type = 'button';
    const bar = document.createElement('progress');
    bar.max = 100;
    bar.value = 0;
    const msg = document.createElement('div');
    msg.className = 'msg';
    msg.setAttribute('role', 'status');
    el.append(nm, btn, meta, bar, msg);
    parent.appendChild(el);

    let busy = false;
    let sizeText = '';
    const note = t => { msg.textContent = t; msg.classList.toggle('show', !!t); };

    async function refresh() {
      if (busy) return;
      const saved = await ops.isSaved();
      meta.textContent = '';
      const status = document.createElement('span');
      if (saved) { status.className = 'saved'; status.textContent = 'Saved on this phone'; } else { status.textContent = 'Not saved'; }
      meta.appendChild(status);
      if (sizeText) meta.appendChild(document.createTextNode(' · ' + sizeText));
      btn.textContent = saved ? 'Remove' : 'Download';
      btn.className = saved ? '' : 'primary';
      btn.dataset.saved = saved ? '1' : '';
      btn.disabled = false;
    }

    btn.addEventListener('click', async () => {
      note('');
      if (btn.dataset.saved) { await ops.remove(); return refresh(); }
      if (!navigator.onLine) { note(api.needInternet()); return; }
      busy = true; btn.disabled = true; btn.textContent = 'Downloading…';
      el.classList.add('busy'); bar.value = 0;
      try {
        await ops.download((done, total) => {
          bar.value = total ? Math.round((done / total) * 100) : 100;
          meta.textContent = ops.progressText(done, total);
        });
      } catch (err) {
        console.error('[sabah-bus] download failed:', err);
        note('Could not download. Check your connection and try again.');
      }
      busy = false;
      el.classList.remove('busy');
      await refresh();
    });

    ops.size().then(s => { sizeText = s ? 'about ' + api.mb(s) : ''; refresh(); }).catch(() => {});
    refresh();
  }

  async function build() {
    try {
      const maps = await api.loadMaps();
      mapsBox.textContent = '';
      for (const m of maps) {
        row(mapsBox, m.name + ' map', {
          isSaved: () => api.mapSaved(m.file),
          size: () => api.headSize(m.file),
          download: cb => api.downloadMap(m, cb),
          remove: () => api.removeMap(m),
          progressText: (d, t) => (t ? `${api.mb(d)} of ${api.mb(t)}` : 'Downloading'),
        });
      }
    } catch (err) {
      mapsBox.textContent = 'Could not load the list of maps.';
    }

    try {
      const walks = await api.loadWalk();
      walkBox.textContent = '';
      for (const w of walks) {
        row(walkBox, w.name + ' walking streets', {
          isSaved: () => api.walkSaved(w.file),
          size: () => api.headSize(w.file),
          download: async cb => { cb(0, 1); await api.downloadWalk(w); cb(1, 1); },
          remove: () => api.removeWalk(w),
          progressText: () => 'Downloading',
        });
      }
    } catch (err) {
      walkBox.textContent = 'Could not load the list of walking streets.';
    }

    try {
      const city = await api.loadNetworks();
      netBox.textContent = '';
      for (const [town, nets] of Object.entries(city)) {
        const h = document.createElement('div');
        h.className = 'town';
        h.textContent = town;
        netBox.appendChild(h);
        for (const n of nets) {
          row(netBox, n.label, {
            isSaved: () => saver.isSaved(n.fileName),
            size: () => api.estimate([n.fileName]),
            download: cb => api.save([n.fileName], cb),
            remove: () => api.remove([n.fileName]),
            progressText: (d, t) => `${d} of ${t} files`,
          });
        }
      }
    } catch (err) {
      netBox.textContent = 'Could not load the list of routes. Open the site once with internet first.';
    }
  }
  build();
})();
