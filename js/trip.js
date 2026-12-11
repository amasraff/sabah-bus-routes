'use strict';

// Trip planner page (trip.html): pick a start (A) and an end (B), see which buses to take and where to change.
// The route finding is in planner.js; this file is the screen.

const KK_CENTRE = [5.975, 116.073];
const MIN_STOPS = 3;
const TRIP_COLOURS = ['#ea580c', '#16a34a', '#9333ea', '#db2777', '#0d9488', '#ca8a04', '#dc2626', '#0284c7'];

const $ = id => document.getElementById(id);
const ui = {
  region: $('region'), network: $('network'), hint: $('hint'), result: $('result'), stops: $('tripStops'),
  inputs: { from: $('fromInput'), to: $('toInput') },
  walk: $('walk'), walkText: $('walkText'), change: $('change'), shortHops: $('shortHops'), showStops: $('showStops'),
};

const trip = {
  networks: [],       // [{ label, buses: [{ badge, gpx }] }] with stops only
  region: '*',        // '*' = Whole Sabah, otherwise a town name (same remembered choice as the route list)
  regions: {},        // town name -> { files: Set of network files, view: [w, s, e, n] or null }
  active: 'all',      // 'all' or an index into networks
  routeCache: {},     // network key -> promise of prepared routes
  geoCache: {},       // gpx path -> promise of { lines, stops }
  walkers: {},        // walking-streets file -> promise of a walker (or null when it can't be loaded)
  from: null,
  to: null,
  picking: 'from',    // which point the next tap on the map sets
  layer: null,
  pins: {},
  trips: [],
  choice: 0,
  request: 0,         // newest planning request; older ones are ignored when they finish
  walk: 300,
  shortHops: false,   // allow rides under 1.5 km when changing buses
  change: true,       // may the trip change from one bus to another
  routes: [],         // the prepared routes the trips were planned on
  stopLayer: null,    // small dots for every stop of the buses in the chosen trip
  fitNext: false,     // zoom to the whole trip once, when A and B are first set (not when a pin is dragged or a setting changes)
};

let map = null;

// ─── Data ─────────────────────────────────────────────────────────────────────
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

function gpxPath(path) {
  const t = (path || '').trim();
  return /^Data\/gpx\/(?!.*\.\.).+\.gpx$/i.test(t) ? t : null;
}

// Same wording as the route cards: complete, partial or undef (nothing checked yet)
function statusOf(notes) {
  switch ((notes || '').trim().toLowerCase()) {
    case 'complete': return 'complete';
    case 'partial':
    case 'incomplete': return 'partial';
    default: return 'undef';
  }
}
const STATUS_ORDER = ['undef', 'partial', 'complete'];   // worst first

function cleanText(v) {
  const t = String(v || '').trim();
  return t.toLowerCase() === 'undef' ? '' : t;
}

function busesOf(raw, network) {
  const arr = Array.isArray(raw) ? raw : [raw];
  const buses = arr.flatMap(r => (r.buses || r.routes || []).map(bus => ({ bus, flag: r.stops_anywhere === true, about: cleanText(r.note) || cleanText(r.description) })));
  const found = buses.map(({ bus, flag, about }) => {
    const gpx = [bus.gpx, ...(bus.towards || []).map(t => t.gpx)].map(gpxPath).find(Boolean) || null;
    const name = String(bus.busName || '').trim().replace(/^\[|\]$/g, '');
    return {
      badge: (name && name.toLowerCase() !== 'undef' ? name : '') || bus.operator || 'Bus',
      gpx,
      info: { network, lines: [cleanText(bus.remark), about].filter(Boolean) },   // shown in the "i" popup
      flag,   // stops anywhere along its road, not only at bus stops
      status: (bus.towards || []).map(t => statusOf(t.notes)).sort((a, b) => STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b))[0] || 'undef',
      hasStops: Array.isArray(bus.stops) && bus.stops.length >= MIN_STOPS,   // a start and an end alone is not enough to plan with
    };
  });
  // Buses that share one GPX file (4A and 4B, say) are one route for planning
  const byFile = new Map();
  for (const b of found) {
    if (!b.gpx) continue;
    const seen = byFile.get(b.gpx);
    if (!seen) byFile.set(b.gpx, { ...b });
    else {
      if (!seen.info.lines.length) seen.info = b.info;
      if (!seen.badge.split(' / ').includes(b.badge)) seen.badge += ` / ${b.badge}`;
      if (STATUS_ORDER.indexOf(b.status) < STATUS_ORDER.indexOf(seen.status)) seen.status = b.status;   // the weakest one counts
    }
  }
  return [...byFile.values()];
}

const SABAH_BOX = [[4.0, 115.0], [7.4, 119.3]];
const TOWN_KEY = 'sabah-bus:trip-region';   // the planner remembers its own region, separate from the route list

async function loadNetworks() {
  const city = await fetchJson('Data/city.json');
  const towns = city.city || {};
  const files = [...new Map(Object.values(towns).flat().map(f => [f.fileName, f])).values()];
  // regions: every town of city.json plus every town with a walking-streets area, like the route list
  const globals = files.filter(f => f.global).map(f => f.fileName);
  let walk = [];
  try { walk = (await fetchJson('assets/maps/maps.json')).walk || []; } catch (e) { /* the list still works from city.json */ }
  trip.regions = {};
  Object.entries(towns).forEach(([name, list]) => { trip.regions[name] = { files: new Set(list.map(f => f.fileName).concat(globals)), view: (city.views || {})[name] || null }; });
  walk.forEach(w => {
    if (!w.name || !Array.isArray(w.bbox)) return;
    if (!trip.regions[w.name]) trip.regions[w.name] = { files: new Set(globals), view: null };
    if (!trip.regions[w.name].view) trip.regions[w.name].view = w.bbox;
  });
  let saved = null;
  try { saved = localStorage.getItem(TOWN_KEY); } catch (e) { /* ignore */ }
  trip.region = saved && trip.regions[saved] ? saved : '*';
  const loaded = await Promise.allSettled(files.map(f => fetchJson(f.fileName)));
  trip.networks = files.map((f, i) => {
    const buses = loaded[i].status === 'fulfilled' ? busesOf(loaded[i].value, f.label) : [];
    return { label: f.label, file: f.fileName, failed: loaded[i].status !== 'fulfilled', buses: buses.filter(b => b.flag || b.hasStops) };
  });
}

// The networks of the chosen region, as [index, network]
function regionNetworks() {
  const all = trip.networks.map((n, i) => [i, n]);
  if (trip.region === '*') return all;
  const files = trip.regions[trip.region]?.files;
  return files ? all.filter(([, n]) => files.has(n.file)) : [];
}

function fillRegionList() {
  ui.region.replaceChildren();
  const add = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; ui.region.appendChild(o); };
  add('*', 'Whole Sabah');
  Object.keys(trip.regions).sort((a, b) => a.localeCompare(b)).forEach(n => add(n, n));
  ui.region.value = trip.region;
}

function fillNetworkList() {
  ui.network.replaceChildren();
  const add = (value, text, disabled) => {
    const o = document.createElement('option');
    o.value = value; o.textContent = text; o.disabled = !!disabled;
    ui.network.appendChild(o);
  };
  const mine = regionNetworks();
  const count = mine.reduce((s, [, n]) => s + n.buses.length, 0);
  add('all', `All networks with stops (${count} routes)`, !count);
  mine.forEach(([i, n]) => add(String(i), n.buses.length ? `${n.label} (${n.buses.length} routes)` : n.failed ? `${n.label} (not saved for offline use)` : `${n.label} (no stops marked yet)`, !n.buses.length));
  ui.network.value = 'all';
}

function networkBuses() {
  const pick = trip.active === 'all' ? regionNetworks().map(([, n]) => n) : [trip.networks[Number(trip.active)]];
  return pick.flatMap(n => n.buses);
}

function loadGeometry(bus) {
  if (!trip.geoCache[bus.gpx]) {
    trip.geoCache[bus.gpx] = fetch(bus.gpx)
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); })
      .then(text => ({ lines: parseGpx(text), stops: parseStops(text) }))
      .catch(err => { delete trip.geoCache[bus.gpx]; throw err; });
  }
  return trip.geoCache[bus.gpx];
}

function parseGpx(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw new Error('Invalid GPX');
  const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const toPoint = el => [parseFloat(el.getAttribute('lat')), parseFloat(el.getAttribute('lon'))];
  const valid = line => line.filter(p => p.every(Number.isFinite));
  const lines = all(xml, 'trkseg').map(seg => valid(all(seg, 'trkpt').map(toPoint)));
  for (const rte of all(xml, 'rte')) {
    lines.push(valid(all(rte, 'rtept').flatMap(pt => [pt, ...all(pt, 'rpt')]).map(toPoint)));
  }
  return lines.filter(line => line.length > 1);
}

function parseStops(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  return [...xml.getElementsByTagNameNS('*', 'wpt')].map(e => {
    const name = [...e.children].find(c => c.localName === 'name')?.textContent.trim();
    return { name, lat: parseFloat(e.getAttribute('lat')), lon: parseFloat(e.getAttribute('lon')) };
  }).filter(s => s.name && Number.isFinite(s.lat) && Number.isFinite(s.lon) && !(s.lat === 0 && s.lon === 0));
}

// The prepared routes of the chosen network, fetched once
function tripRoutes() {
  const key = trip.region + '|' + trip.active;
  if (!trip.routeCache[key]) {
    const buses = networkBuses();
    trip.routeCache[key] = Promise.allSettled(buses.map(loadGeometry)).then(loaded => {
      const routes = [];
      loaded.forEach((r, i) => {
        if (r.status !== 'fulfilled' || !r.value.lines.length || (!r.value.stops.length && !buses[i].flag)) return;
        const route = window.tripPlanner.prepare({ id: routes.length, label: buses[i].badge, lines: r.value.lines, stops: r.value.stops, flagDown: buses[i].flag });
        route.status = buses[i].status;
        route.info = buses[i].info;
        routes.push(route);
      });
      return routes;
    });
  }
  return trip.routeCache[key];
}

// ─── Small helpers ────────────────────────────────────────────────────────────
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function distanceText(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`;
}

// A name for a stop. Buses that stop anywhere have roadside points instead of stops: name those after the closest real stop
const placeNames = new WeakMap();
function placeName(stop) {
  if (!stop.virtual) return stop.name;
  if (!placeNames.has(stop)) {
    let best = null, dist = 500;
    for (const r of trip.routes) {
      for (const q of r.stops) {
        if (q.virtual) continue;
        const d = window.tripPlanner.metres(stop, q);
        if (d < dist) { dist = d; best = q; }
      }
    }
    placeNames.set(stop, best ? `the roadside near ${best.name}` : 'the roadside');
  }
  return placeNames.get(stop);
}

// A small badge for routes that are not complete yet (complete routes get none)
function statusPill(route) {
  if (!route || route.status === 'complete') return null;
  const pill = el('span', `trip-status ${route.status}`, route.status === 'partial' ? 'Partial' : 'Undef');
  pill.title = route.status === 'partial' ? 'Route status: Partial. Observed at least twice, not fully confirmed.' : 'Route status: Undef. Single observation only.';
  return pill;
}

// A small glowing "i" next to a bus: opens a popup with that bus's notes (timetable, fare, waiting)
function infoButton(route, label) {
  if (!route || !route.info || !route.info.lines.length) return null;
  const b = el('button', 'trip-info', 'i');
  b.type = 'button';
  b.title = 'About this bus';
  b.setAttribute('aria-label', `About bus ${label}`);
  b.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); showInfo(label, route.info); });
  return b;
}

function showInfo(label, info) {
  document.getElementById('infoPop')?.remove();
  const back = el('div', 'info-pop');
  back.id = 'infoPop';
  const box = el('div', 'info-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', `About bus ${label}`);
  box.append(el('h3', '', label), el('p', 'info-net', info.network || ''));
  info.lines.forEach(t => box.appendChild(el('p', '', t)));
  const close = el('button', 'trip-btn', 'Close');
  close.type = 'button';
  const done = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') done(); };
  close.addEventListener('click', done);
  back.addEventListener('click', e => { if (e.target === back) done(); });
  document.addEventListener('keydown', onKey);
  box.appendChild(close);
  back.appendChild(box);
  document.body.appendChild(back);
  close.focus();
}

function setHint(text) { ui.hint.textContent = text; }

function message(text) {
  ui.result.replaceChildren(el('p', 'trip-note', text));
}

function showNames() {
  for (const which of ['from', 'to']) {
    const p = trip[which];
    ui.inputs[which].value = p ? (p.name || 'Point on the map') : '';
  }
}

// ─── Pins ─────────────────────────────────────────────────────────────────────
function placePin(which) {
  const p = trip[which];
  if (trip.pins[which]) { trip.pins[which].remove(); trip.pins[which] = null; }
  if (!p) return;
  const icon = L.divIcon({
    className: 'trip-pin-wrap',
    html: `<span class="trip-pin-marker ${which}">${which === 'from' ? 'A' : 'B'}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
  const marker = L.marker([p.lat, p.lon], { icon, draggable: true, zIndexOffset: 1000 }).addTo(map);
  marker.on('dragend', () => {
    const ll = marker.getLatLng();
    trip[which] = { lat: ll.lat, lon: ll.lng, name: null };
    showNames();
    replan();
  });
  trip.pins[which] = marker;
}

function setPoint(which, point) {
  trip.fitNext = true;
  trip[which] = point;
  placePin(which);
  showNames();
  if (which === 'from' && !trip.to) { trip.picking = 'to'; setHint('Now tap the map to set the end (B).'); }
  else if (which === 'to' && !trip.from) { trip.picking = 'from'; setHint('Now tap the map to set the start (A).'); }
  else { trip.picking = null; setHint('Drag the pins, or press Map to set a point again.'); }
  replan();
}

function clearPoints() {
  for (const which of ['from', 'to']) {
    if (trip.pins[which]) { trip.pins[which].remove(); trip.pins[which] = null; }
    trip[which] = null;
  }
  clearLayers();
  trip.request++;
  trip.picking = 'from';
  showNames();
  ui.result.replaceChildren();
  setHint('Tap the map to set the start (A), then the end (B). You can also type a stop name, or drag a pin.');
}

async function setFromName(which, text) {
  const name = text.trim().toLowerCase();
  if (trip[which]?.name && trip[which].name.toLowerCase() === name) return;   // already set (the browser repeats 'change' on blur)
  if (!name) { trip[which] = null; placePin(which); replan(); return; }
  const routes = await tripRoutes();
  const stops = routes.flatMap(r => r.stops).filter(s => !s.virtual);
  const found = stops.find(s => s.name.toLowerCase() === name) || stops.find(s => s.name.toLowerCase().includes(name));
  if (!found) { message('No stop with that name. Pick one from the list, or tap the map.'); return; }
  setPoint(which, { lat: found.lat, lon: found.lon, name: found.name });
  map.panTo([found.lat, found.lon]);
}

function locate() {
  if (!navigator.geolocation) { message('Your browser cannot share its location.'); return; }
  message('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      setPoint('from', { lat: pos.coords.latitude, lon: pos.coords.longitude, name: 'My location' });
      map.panTo([pos.coords.latitude, pos.coords.longitude]);
    },
    () => message('Could not get your location. Tap the map instead.'),
    { enableHighAccuracy: true, timeout: 10000 },
  );
}

// ─── Phone layout: the planner is a card over a full-screen map ────────────────
// Three heights: peek (one line), half, full. Drag the handle or tap the arrow. Not used on wide screens.
const sheet = (() => {
  const mq = window.matchMedia('(max-width: 767px)');
  const side = $('side'), handle = $('sheetHandle'), label = $('sheetLabel'), arrow = $('sheetArrow'), main = document.querySelector('main');
  const PEEK = 60;
  let state = 'half', height = 0;
  const heights = () => { const H = main.clientHeight; return { peek: PEEK, half: Math.round(H * 0.5), full: Math.round(H * 0.9) }; };

  function apply(px, animate) {
    height = px;
    side.style.transition = animate ? 'height .22s ease' : 'none';
    side.style.height = px + 'px';
    main.style.setProperty('--sheet-px', px + 'px');
  }
  function mark() {
    arrow.innerHTML = state === 'peek' ? '&#9652;' : '&#9662;';
    const text = state === 'peek' ? 'Pull up the trip planner' : 'Lower the trip planner';
    arrow.setAttribute('aria-label', text);
    arrow.title = text;
  }
  function set(s, animate = true) {
    if (!mq.matches) return;
    state = s;
    apply(heights()[s], animate);
    mark();
  }
  function layout() {
    if (mq.matches) set(state, false);
    else { side.style.height = ''; side.style.transition = ''; main.style.removeProperty('--sheet-px'); }
    if (typeof map !== 'undefined' && map) map.invalidateSize();
  }
  mq.addEventListener('change', layout);
  window.addEventListener('resize', () => { if (mq.matches) set(state, false); });

  arrow.addEventListener('click', () => set(state === 'peek' ? 'half' : 'peek'));
  let drag = null;
  handle.addEventListener('pointerdown', e => {
    if (!mq.matches || e.target.closest('button')) return;
    drag = { y: e.clientY, h: height, moved: 0 };
    handle.setPointerCapture(e.pointerId);
    side.style.transition = 'none';
  });
  handle.addEventListener('pointermove', e => {
    if (!drag) return;
    drag.moved = Math.max(drag.moved, Math.abs(e.clientY - drag.y));
    const h = heights();
    apply(Math.max(h.peek, Math.min(h.full, drag.h + drag.y - e.clientY)), false);
  });
  const end = () => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.moved < 6) { set(state === 'peek' ? 'half' : 'peek'); return; }   // a tap on the bar
    const h = heights();
    const dir = Math.sign(height - d.h);   // a short push one way counts: lean towards the next height
    const pick = Object.entries(h).map(([k, v]) => [k, Math.abs(v - (height + dir * 40))]).sort((a, b) => a[1] - b[1])[0][0];
    set(pick);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);

  // The bar shows the result (or the hint) when the card is down
  const update = () => {
    const found = ui.result.querySelector('.trip-option.selected .trip-summary, .trip-summary') || ui.result.querySelector('.trip-note');
    label.textContent = ((found && found.textContent) || ui.hint.textContent || '').trim() || 'Trip planner';
  };
  const watch = { childList: true, subtree: true, characterData: true };
  new MutationObserver(update).observe(ui.result, watch);
  new MutationObserver(update).observe(ui.hint, watch);

  mark();
  layout();
  if (mq.matches) set('half', false);
  return { set, get state() { return state; }, px: () => (mq.matches ? height : 0) };
})();
// Room for the card when the map is moved to show something
function mapPad(p, extra = {}) {
  return { paddingTopLeft: [p, p], paddingBottomRight: [p, p + sheet.px()], ...extra };
}

// ─── Walking streets ──────────────────────────────────────────────────────────
// The streets and paths of a town (Data/walk/<town>.json, listed in assets/maps/maps.json). Without them (not loaded, or the pins
// are outside every listed town) the planner uses straight lines, as before.
const FALLBACK_WALK = [{ id: 'kota-kinabalu', file: 'Data/walk/kota-kinabalu.json', bbox: [115.80, 5.65, 116.35, 6.25] }];
async function getWalker(from, to) {
  try {
    if (!trip.walkList) {
      trip.walkList = fetch('assets/maps/maps.json').then(r => (r.ok ? r.json() : {})).then(j => (Array.isArray(j.walk) ? j.walk : FALLBACK_WALK)).catch(() => FALLBACK_WALK);
    }
    const inside = (e, p) => p.lon >= e.bbox[0] && p.lat >= e.bbox[1] && p.lon <= e.bbox[2] && p.lat <= e.bbox[3];
    const entry = (await trip.walkList).find(e => inside(e, from) && inside(e, to));
    if (!entry || !window.walkStreets) return null;
    if (!trip.walkers[entry.file]) {
      trip.walkers[entry.file] = fetch(entry.file)
        .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then(data => window.walkStreets.create(data))
        .catch(err => { console.warn('[sabah-bus] walking streets not loaded:', err); delete trip.walkers[entry.file]; return null; });
    }
    return await trip.walkers[entry.file];
  } catch (err) { return null; }
}

// ─── Planning ─────────────────────────────────────────────────────────────────
// The closest few stops to a point (one per spot, so same-place stops don't fill the list)
function nearestStops(p, routes, count) {
  trip.routes = routes;
  const all = routes.flatMap(r => r.stops).map(s => ({ name: placeName(s), lat: s.lat, lon: s.lon, metres: window.tripPlanner.metres(p, s) }));
  all.sort((a, b) => a.metres - b.metres);
  const picked = [];
  for (const s of all) {
    if (picked.some(q => q.name === s.name || window.tripPlanner.metres(q, s) < 40)) continue;
    picked.push(s);
    if (picked.length === count) break;
  }
  return picked;
}

async function replan() {
  const request = ++trip.request;
  clearLayers();
  if (!trip.from || !trip.to) { trip.shown = false; ui.result.replaceChildren(); return; }
  message('Finding the best way…');
  const routes = await tripRoutes();
  if (request !== trip.request) return;
  if (!routes.length) { message('No routes with stops are available in this choice yet.'); return; }

  trip.routes = routes;
  const walker = await getWalker(trip.from, trip.to);
  if (request !== trip.request) return;
  const trips = window.tripPlanner.planAlternatives(routes, trip.from, trip.to, trip.walk, { noChange: !trip.change, shortHops: trip.shortHops, walker });
  if (!trips.length) {
    trip.shown = false;
    // A pin is too far from every stop: offer the closest stops, whatever the walking distance
    const far = [['A', 'from'], ['B', 'to']].map(([n, w]) => [n, w, nearestStops(trip[w], routes, 4)]).filter(([, , list]) => list[0].metres > trip.walk);
    if (far.length) { showFar(far); return; }
    if (!trip.change && window.tripPlanner.plan(routes, trip.from, trip.to, trip.walk, { walker })) {
      message('No direct bus between A and B. Tick "Allow changing buses" to see trips with a change.');
      return;
    }
    message('No bus trip found. Try a longer walking distance, or move A and B closer to a route. Only buses with marked stops are included.');
    return;
  }
  trip.trips = trips;
  trip.routes = routes;
  showChoice(0);
  if (!trip.shown) { trip.shown = true; sheet.set('half'); const body = $('sheetBody'); body.scrollTop = Math.max(0, ui.result.offsetTop - 8); }   // the first result pulls the card up; later ones leave it where it is
}

function showFar(far) {
  ui.result.replaceChildren();
  trip.layer = L.featureGroup().addTo(map);
  for (const [n, which, list] of far) {
    ui.result.appendChild(el('p', 'trip-note', `${n} is ${distanceText(list[0].metres)} from the nearest stop (walking distance is ${trip.walk} m). Closest stops, tap one to use it:`));
    const row = el('div', 'trip-choices');
    for (const stop of list) {
      const use = () => setPoint(which, { lat: stop.lat, lon: stop.lon, name: stop.name });
      const btn = el('button', 'trip-btn', `${stop.name} · ${distanceText(stop.metres)}`);
      btn.type = 'button';
      btn.addEventListener('click', use);
      row.appendChild(btn);
      trip.layer.addLayer(L.circleMarker([stop.lat, stop.lon], { radius: 7, color: '#1d4ed8', weight: 3, fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`${stop.name} · ${distanceText(stop.metres)}`).on('click', use));
    }
    ui.result.appendChild(row);
  }
  const need = Math.ceil(Math.max(...far.map(([, , l]) => l[0].metres)) / 50) * 50;
  if (need <= 3000) {
    const more = el('button', 'trip-btn', `Or allow walking up to ${distanceText(need)}`);
    more.type = 'button';
    more.addEventListener('click', () => setWalk(need));
    ui.result.appendChild(more);
  }
  if (trip.fitNext) {
    trip.fitNext = false;
    map.fitBounds(L.latLngBounds([[trip.from.lat, trip.from.lon], [trip.to.lat, trip.to.lon]]), mapPad(40));
  }
}

function clearLayers() {
  if (trip.layer) { trip.layer.remove(); trip.layer = null; }
  if (trip.stopLayer) { trip.stopLayer.remove(); trip.stopLayer = null; }
}

// Every stop and the whole route of the buses in the chosen trip: dots on top of the trip, a faded line underneath
function drawStops() {
  if (trip.stopLayer) { trip.stopLayer.remove(); trip.stopLayer = null; }
  const chosen = trip.trips[trip.choice];
  if (!ui.showStops.checked || !chosen || chosen.walkOnly) return;
  trip.stopLayer = L.featureGroup().addTo(map);
  const buses = new Set(chosen.legs.filter(l => l.type === 'ride').map(l => l.b));
  const seen = new Set();
  for (const b of buses) {
    const colour = TRIP_COLOURS[b % TRIP_COLOURS.length];
    // The whole route of the bus, faded and underneath: where it comes from and where it carries on
    const faded = L.polyline(trip.routes[b].pts, { color: colour, weight: 3, opacity: 0.35, interactive: false });
    trip.stopLayer.addLayer(faded);
    faded.bringToBack();   // only works once it is on the map
    for (const s of trip.routes[b].stops) {
      if (s.virtual) continue;
      const key = `${s.name}|${s.lat.toFixed(5)}|${s.lon.toFixed(5)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      trip.stopLayer.addLayer(L.circleMarker([s.lat, s.lon], { radius: 4, color: colour, weight: 2, fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`${s.name} (${trip.routes[b].label})`));
    }
  }
}

function setWalk(m) {
  trip.walk = m;
  ui.walk.value = String(m);
  ui.walkText.textContent = `Walking distance: ${m} m`;
  replan();
}

// All the options are listed with their steps; the chosen one is drawn on the map
function showChoice(index) {
  trip.choice = index;
  clearLayers();
  ui.result.replaceChildren();
  trip.layer = L.featureGroup().addTo(map);
  trip.trips.forEach((t, i) => {
    const selected = i === index;
    const section = el('section', 'trip-option' + (selected ? ' selected' : ''));
    if (trip.trips.length > 1 && !t.walkOnly) {
      const title = el('h3', 'trip-option-title', `${i === 0 ? 'Best' : `Option ${i + 1}`}: `);
      t.legs.filter(l => l.type === 'ride').forEach((l, n) => {
        if (n) title.append(' + ');
        title.append(l.label);
        const pill = statusPill(trip.routes[l.b]);
        if (pill) title.append(' ', pill);
        const ib = infoButton(trip.routes[l.b], l.label);
        if (ib) title.append(' ', ib);
      });
      if (!selected) title.append(' (tap to show on map)');
      section.appendChild(title);
    }
    renderTrip(t, section, selected);
    if (!selected) section.addEventListener('click', () => showChoice(i));
    ui.result.appendChild(section);
  });
  if (ui.result.querySelector('.trip-status')) {
    ui.result.appendChild(el('p', 'trip-note', 'Route status: Partial = observed at least twice, not fully confirmed. Undef = single observation only. Check with the driver.'));
  }
  drawStops();   // after the route, so the dots sit on top of its line
}

// Small arrows along a ride, pointing the way the bus goes (shown from zoom 13 up, so they don't crowd a wide view)
const ARROW_EVERY = 350;   // metres between arrows
function arrowsAlong(path, colour) {
  const out = [];
  let since = ARROW_EVERY / 2;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const d = window.tripPlanner.metres({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    since += d;
    if (since < ARROW_EVERY || d < 1) continue;
    since = 0;
    const dy = (b[0] - a[0]) * 110574, dx = (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
    const bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    const icon = L.divIcon({
      className: 'trip-arrow-wrap',
      html: `<svg width="16" height="16" viewBox="0 0 14 14" style="transform:rotate(${bearing.toFixed(0)}deg)" aria-hidden="true"><path d="M7 1 L12 12 L7 9 L2 12 Z" fill="#fff" stroke="${colour}" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
    out.push(L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], { icon, interactive: false, keyboard: false }));
  }
  return out;
}

function renderTrip(result, box, selected) {
  const summary = el('p', 'trip-summary');
  if (result.walkOnly) summary.textContent = `Just walk: about ${Math.max(1, result.minutes)} min (${distanceText(result.legs[0].metres)}).`;
  else summary.textContent = `About ${result.minutes} min on the move · ${result.changes === 0 ? 'no change of bus' : result.changes === 1 ? '1 change of bus' : `${result.changes} changes of bus`}. Waiting time is not included.`;
  box.appendChild(summary);

  const list = document.createElement('ol');
  list.className = 'trip-steps';
  const last = result.legs.length - 1;
  result.legs.forEach((leg, i) => {
    if (leg.type === 'walk' && leg.metres < 15 && !result.walkOnly) return;   // standing at the stop already
    const li = document.createElement('li');
    let path;
    if (leg.type === 'walk') {
      const target = i === last ? (trip.to?.name ? `B (${trip.to.name})` : 'B') : placeName(leg.to);
      li.textContent = `Walk ${distanceText(leg.metres)} to ${target}`;
      path = leg.path || [[leg.from.lat, leg.from.lon], [leg.to.lat, leg.to.lon]];   // along the streets when they are known
      if (selected) trip.layer.addLayer(L.polyline(path, { color: '#4b5563', weight: 4, dashArray: '2 8', interactive: false }));
    } else {
      const colour = TRIP_COLOURS[leg.b % TRIP_COLOURS.length];
      const badge = el('span', 'trip-bus', leg.label);
      badge.style.background = colour;
      const prev = result.legs[i - 1];
      if (prev && prev.type === 'ride') li.appendChild(el('div', 'trip-change', `Change buses at ${placeName(leg.fromStop)}`));
      const howFar = leg.flag ? distanceText(leg.metres) : `${leg.stops} ${leg.stops === 1 ? 'stop' : 'stops'} · ${distanceText(leg.metres)}`;
      const pill = statusPill(trip.routes[leg.b]);
      const ib = infoButton(trip.routes[leg.b], leg.label);
      li.append(el('span', '', 'Take '), badge, ...(ib ? [' ', ib] : []), ...(pill ? [' ', pill] : []),
        el('span', '', ` from ${placeName(leg.fromStop)} to ${placeName(leg.toStop)} · ${howFar}`));
      if (leg.fromStop.virtual) li.appendChild(el('div', 'trip-change', 'No bus stop here: wait at the roadside, where it is safe, and flag the bus down.'));
      if (leg.toStop.virtual) li.appendChild(el('div', 'trip-change', 'Tell the driver where to let you off.'));
      if (leg.passesTerminal) li.appendChild(el('div', 'trip-change', 'This ride goes past the end of the loop: the bus returns to its terminal and may wait there before setting off again.'));
      path = leg.path;
      if (selected) {
        trip.layer.addLayer(L.polyline(path, { color: colour, weight: 6, opacity: 0.9, interactive: false }));
        for (const m of arrowsAlong(path, colour)) trip.layer.addLayer(m);
        for (const s of [leg.fromStop, leg.toStop]) {
          trip.layer.addLayer(L.circleMarker([s.lat, s.lon], { radius: 6, color: colour, weight: 3, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(placeName(s)));
        }
      }
    }
    li.tabIndex = 0;
    li.addEventListener('click', e => { if (selected) { e.stopPropagation(); map.fitBounds(L.latLngBounds(path), mapPad(30, { maxZoom: 17 })); } });
    list.appendChild(li);
  });
  box.appendChild(list);

  if (selected && trip.fitNext) {
    trip.fitNext = false;
    const all = L.latLngBounds(result.legs.flatMap(l => l.type === 'ride' ? l.path : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]]));
    map.fitBounds(all, mapPad(30));
  }
}

// ─── Start-up ─────────────────────────────────────────────────────────────────
async function showNetwork() {
  const key = trip.active;
  ui.stops.replaceChildren();
  const routes = await tripRoutes();
  if (key !== trip.active) return;
  const names = [...new Set(routes.flatMap(r => r.stops.filter(s => !s.virtual).map(s => s.name)))].sort();
  ui.stops.replaceChildren(...names.map(n => { const o = document.createElement('option'); o.value = n; return o; }));
  // Whole Sabah: all of Sabah. A town (or one network): the area its routes cover; with no routes yet, the town's own area
  const view = trip.regions[trip.region]?.view;
  if (key === 'all' && trip.region === '*') map.fitBounds(SABAH_BOX, mapPad(0));
  else if (routes.length) map.fitBounds(L.latLngBounds(routes.flatMap(r => r.pts)), mapPad(20));
  else if (view) map.fitBounds([[view[1], view[0]], [view[3], view[2]]], mapPad(0));
  if (!routes.length) message(`No bus routes with marked stops in ${trip.region === '*' ? 'Sabah' : trip.region} yet.`);
}

// The planner remembers its own region choice (not shared with the route list)
function applyRegion(value) {
  trip.region = value;
  try { localStorage.setItem(TOWN_KEY, value); } catch (e) { /* ignore */ }
  fillNetworkList();
  trip.active = 'all';
  offlineBtn?.refresh();
  clearPoints();
  showNetwork();
}

function initMap() {
  map = L.map('map').setView(KK_CENTRE, 12);
  window.addBasemap(map);
  map.getContainer().classList.toggle('few-arrows', map.getZoom() < 13);
  map.on('zoomend', () => map.getContainer().classList.toggle('few-arrows', map.getZoom() < 13));
  map.on('click', e => {
    if (trip.picking) setPoint(trip.picking, { lat: e.latlng.lat, lon: e.latlng.lng, name: null });
  });
  window.addEventListener('resize', () => map.invalidateSize());
}

function wireControls() {
  for (const which of ['from', 'to']) {
    const input = ui.inputs[which];
    input.addEventListener('change', () => setFromName(which, input.value));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setFromName(which, input.value); } });
    $(`${which}Map`).addEventListener('click', () => { trip.picking = which; sheet.set('peek'); setHint(`Tap the map to set ${which === 'from' ? 'A' : 'B'}.`); });
  }
  $('fromHere').addEventListener('click', locate);
  $('swap').addEventListener('click', () => {
    [trip.from, trip.to] = [trip.to, trip.from];
    trip.fitNext = true;
    placePin('from'); placePin('to'); showNames(); replan();
  });
  ui.walk.addEventListener('input', () => setWalk(Number(ui.walk.value)));
  ui.showStops.addEventListener('change', drawStops);
  ui.change.addEventListener('change', () => { trip.change = ui.change.checked; replan(); });
  ui.shortHops.addEventListener('change', () => { trip.shortHops = ui.shortHops.checked; replan(); });
  ui.region.addEventListener('change', () => applyRegion(ui.region.value));
  ui.network.addEventListener('change', () => {
    trip.active = ui.network.value;
    offlineBtn?.refresh();
    clearPoints();
    showNetwork();
  });
}

// "Save for offline" for the networks currently chosen
let offlineBtn = null;
function offlineFiles() {
  const pick = ui.network.value === 'all' ? regionNetworks().map(([, n]) => n) : [trip.networks[Number(ui.network.value)]];
  return pick.filter(n => n && !n.failed && n.buses.length).map(n => n.file);
}
function setupOffline() {
  if (!window.offlineSaver?.supported) return;
  offlineBtn = window.offlineSaver.button(offlineFiles, 'these routes');
  document.getElementById('offlineBox').replaceChildren(offlineBtn);
  window.offlineSaver.setViewing(offlineFiles);
}

async function start() {
  if (!window.L || !window.tripPlanner) { message('The map could not be loaded.'); return; }
  initMap();
  wireControls();
  try {
    await loadNetworks();
  } catch (err) {
    message(`Could not load the routes. ${err.message}`);
    return;
  }
  fillRegionList();
  fillNetworkList();
  setupOffline();
  await showNetwork();
}

// Scripts are deferred, so Leaflet and the planner are ready by now
start();
