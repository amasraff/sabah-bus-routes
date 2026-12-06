'use strict';

// Download all GPX files of a region as one zip, made in the browser when the
// button is pressed (so it always matches the current files). Plain "stored" zip, no libraries.

const GPX_PACK_NOTE = [
  'Prepared by amasraff - https://github.com/amasraff/sabah-bus-routes',
  '',
  'Free for non-commercial use (CC BY-NC 4.0) with credit: https://creativecommons.org/licenses/by-nc/4.0/',
  'Road data (c) OpenStreetMap contributors (ODbL): https://www.openstreetmap.org/copyright',
  '',
  'Routes and stops are community-made and may differ from the real route.',
  'Check the signs at the stop.',
  '',
  'Open the .gpx files in an app such as OsmAnd to see the route and named stops offline.',
  ''
].join('\r\n');

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function makeZip(files) {   // files: [{ name, data: Uint8Array }]
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = [];
  let offset = 0;

  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;

    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);  lh.setUint16(4, 20, true);  lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);           lh.setUint16(10, time, true); lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);        lh.setUint32(18, size, true); lh.setUint32(22, size, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);  ch.setUint16(4, 20, true);  ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);      ch.setUint16(10, 0, true);  ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);       ch.setUint32(16, crc, true); ch.setUint32(20, size, true);
    ch.setUint32(24, size, true);       ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);

    offset += 30 + name.length + size;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);      end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

async function downloadGpxPack(regionName, paths) {
  const enc = new TextEncoder();
  const files = [], used = new Set();
  for (const p of paths) {
    const res = await fetch(p);
    if (!res.ok) throw new Error(p + ' (' + res.status + ')');
    let name = p.split('/').pop();
    if (used.has(name)) name = p.replace(/^Data\/gpx\//, '').replace(/\//g, '_');
    used.add(name);
    files.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
  }
  files.push({ name: 'README.txt', data: enc.encode(GPX_PACK_NOTE) });

  const slug = String(regionName).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'routes';
  const blob = makeZip(files);
  const fileName = slug + '_gpx.zip';

  // Inside the Android app a blob link can't be downloaded; the app saves the file for us
  if (window.AndroidApp && typeof window.AndroidApp.saveFile === 'function') {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    window.AndroidApp.saveFile(fileName, 'application/zip', String(dataUrl).split(',')[1]);
    return;
  }

  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function buildPackButton(regionName, paths) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-btn pack-btn';
  const label = 'Download GPX pack (' + paths.length + ')';
  btn.textContent = label;
  btn.title = 'All GPX files of ' + regionName + ' in one zip';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Preparing…';
    try {
      await downloadGpxPack(regionName, paths);
      btn.textContent = label;
    } catch (err) {
      console.error('[sabah-bus] GPX pack failed:', err);
      btn.textContent = 'Download failed, try again';
    }
    setTimeout(() => { btn.disabled = false; btn.textContent = label; }, 2500);
  });
  return btn;
}
