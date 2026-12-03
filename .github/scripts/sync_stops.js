'use strict';

// Fills in each bus's "stops" from the waypoints in its GPX file, in the order the bus reaches them.
// "stops" is replaced every time, so renamed or deleted waypoints update by themselves.
// Only buses with a bus-level "gpx" are handled. A bus with no waypoints in its file is left alone,
// except that an old "stops" list is emptied.
const fs = require('fs');
const path = require('path');
const { orderStops } = require('../../js/stops-order.js');

const ROOT = path.join(__dirname, '..', '..');

const decode = s => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

const attr = (tag, name) => parseFloat((new RegExp(`\\b${name}="([^"]+)"`).exec(tag) || [])[1]);

// Same rules as the map: tracks, then routes (with Garmin in-between points)
function readGpx(text) {
  const lines = [];
  for (const seg of text.matchAll(/<trkseg\b[^>]*>([\s\S]*?)<\/trkseg>/g)) {
    lines.push([...seg[1].matchAll(/<trkpt\b[^>]*>/g)].map(m => [attr(m[0], 'lat'), attr(m[0], 'lon')]));
  }
  for (const rte of text.matchAll(/<rte\b[^>]*>([\s\S]*?)<\/rte>/g)) {
    const line = [];
    for (const pt of rte[1].matchAll(/<rtept\b[^>]*?(?:\/>|>([\s\S]*?)<\/rtept>)/g)) {
      line.push([attr(pt[0], 'lat'), attr(pt[0], 'lon')]);
      for (const r of (pt[1] || '').matchAll(/<gpxx:rpt\b[^>]*>/g)) line.push([attr(r[0], 'lat'), attr(r[0], 'lon')]);
    }
    lines.push(line);
  }
  const clean = lines.map(l => l.filter(p => p.every(Number.isFinite))).filter(l => l.length > 1);

  const stops = [];
  for (const w of text.matchAll(/<wpt\b[^>]*>([\s\S]*?)<\/wpt>/g)) {
    const name = /<name>([\s\S]*?)<\/name>/.exec(w[1]);
    const lat = attr(w[0], 'lat');
    const lon = attr(w[0], 'lon');
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const text2 = decode(name[1]).trim();
    if (text2) stops.push({ name: text2, lat, lon });
  }
  return { lines: clean, stops };
}

function stopNames(gpxPath) {
  const file = path.join(ROOT, gpxPath);
  if (!/^Data\/gpx\/(?!.*\.\.).+\.gpx$/i.test(gpxPath) || !fs.existsSync(file)) return null;
  const { lines, stops } = readGpx(fs.readFileSync(file, 'utf8'));
  return orderStops(lines, stops).map(s => s.name);
}

// Writes "stops" right after "tags" (or after "towards" when there are no tags)
function withStops(bus, names) {
  const out = {};
  const put = () => { if (names.length) out.stops = names; };
  let done = false;
  for (const [key, value] of Object.entries(bus)) {
    if (key === 'stops') continue;
    out[key] = value;
    if (key === 'tags') { put(); done = true; }
  }
  if (!done) {
    const rebuilt = {};
    for (const [key, value] of Object.entries(out)) {
      rebuilt[key] = value;
      if (key === 'towards') { if (names.length) rebuilt.stops = names; }
    }
    return rebuilt;
  }
  return out;
}

function syncFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const crlf = raw.includes('\r\n');
  const data = JSON.parse(raw);
  const region = Array.isArray(data) ? data : [data];
  const changes = [];
  for (const r of region) {
    const buses = r.buses || r.routes;
    if (!Array.isArray(buses)) continue;
    buses.forEach((bus, i) => {
      if (!bus.gpx) return;
      const names = stopNames(bus.gpx);
      if (names === null) { changes.push(`${path.basename(file)} ${bus.busName || bus.uid}: GPX file not found (${bus.gpx})`); return; }
      const before = JSON.stringify(bus.stops || []);
      if (before === JSON.stringify(names)) return;
      if (!names.length && !bus.stops) return;       // nothing to add or clear
      buses[i] = withStops(bus, names);
      changes.push(`${path.basename(file)} ${bus.busName || bus.uid}: ${names.length} stops`);
    });
  }
  if (changes.some(c => !c.includes('not found'))) {
    let text = JSON.stringify(data, null, 4);
    if (crlf) text = text.replace(/\n/g, '\r\n');
    fs.writeFileSync(file, text + raw.slice(raw.trimEnd().length));
  }
  return changes;
}

function run() {
  const dir = path.join(ROOT, 'Data');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('_') && f !== 'city.json').map(f => path.join(dir, f));
  const changes = files.flatMap(syncFile);
  console.log(changes.length ? changes.join('\n') : 'Stops already match the GPX files.');
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changes.some(c => !c.includes('not found'))}\n`);
  }
}

if (require.main === module) run();
module.exports = { readGpx, stopNames, syncFile, withStops };
