'use strict';

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
  cities: {},
  activeCity: null,
  activeRegionFile: null,
  selectedDir: null,
  mapGpx: null,        // stops drawn on the map for the open route
  mapReady: Promise.resolve(),
  transferCards: [],   // bus cards of the open region, used to find other buses at a stop
  transferLayer: null, // other buses' routes drawn for the selected stop
  transferRequest: 0,
  sortBy: 'number',    // 'number' or 'uid'; resets on reload
};

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const cityNav       = document.getElementById('cityNav');
const regionNav     = document.getElementById('regionNav');
const routeList     = document.getElementById('routeList');
const mapPanel      = document.getElementById('mapPanel');
const mapLabel      = document.getElementById('mapLabel');
const mapMessage    = document.getElementById('mapMessage');
const mapActions    = document.getElementById('mapActions');
const mapGoogleLink = document.getElementById('mapGoogleLink');
const mapGpxLink    = document.getElementById('mapGpxLink');
const mapCloseBtn   = document.getElementById('mapCloseBtn');

mapCloseBtn.addEventListener('click', () => { deselect(); hideMap(); });

// ─── Colour map ───────────────────────────────────────────────────────────────
const COLOURS = {
  blue:   '#1b4f8a',
  red:    '#b91c1c',
  green:  '#15803d',
  yellow: '#a16207',
  orange: '#c2610a',
  purple: '#7c3aed',
  brown:  '#78350f',
  pink:   '#be185d',
  teal:   '#0f766e',
  grey:   '#4b5563',
  gray:   '#4b5563',
  white:  '#4b5563',
  black:  '#1f2937',
};

function resolveColour(val) {
  if (!val) return '#1b4f8a';
  return COLOURS[val.trim().toLowerCase()] || '#1b4f8a';
}

// ─── UI helpers ───────────────────────────────────────────────────────────────
function showSpinner(msg = 'Loading routes…') {
  routeList.innerHTML = `
    <div class="spinner-wrap">
      <div class="spinner"></div>
      ${msg}
    </div>`;
}

function showError(msg) {
  routeList.innerHTML = `<p class="error-msg">⚠️ ${msg}</p>`;
}

function showPlaceholder(msg) {
  routeList.innerHTML = `<p class="state-msg">${msg}</p>`;
}

// ─── Map helpers ──────────────────────────────────────────────────────────────
const KK_CENTRE = [5.975, 116.073];
const SABAH_BOUNDS = [[4.0, 115.0], [7.4, 119.3]];   // same box as the Whole Sabah map
const WHOLE = '*';                                   // the "Whole Sabah" choice in the region list
const TOWN_KEY = 'sabah-bus:town';                   // remembered choice (also read by the trip planner)
let map = null;
let routeLayer = null;
let mapRequest = 0;

function isDesktop() {
  return window.matchMedia('(min-width: 768px)').matches;
}

// Only accept web links for Google Maps and repo files for GPX
function googleUrl(url) {
  const t = (url || '').trim();
  return /^https:\/\//i.test(t) ? t : null;
}

function gpxPath(path) {
  const t = (path || '').trim();
  return /^Data\/gpx\/(?!.*\.\.).+\.gpx$/i.test(t) ? t : null;
}

// Create the map the first time it is shown, then keep reusing it
function ensureMap() {
  if (!window.L) return false;
  if (!map) {
    map = L.map('map').setView(KK_CENTRE, 12);
    window.addBasemap(map);
    map.on('click', () => clearTransfers());
    map.invalidateSize();
    homeView();
  }
  map.invalidateSize();
  return true;
}

function clearRoute() {
  if (routeLayer) {
    routeLayer.remove();
    routeLayer = null;
  }
  state.mapGpx = null;
  clearTransfers();
}

function showMessage(msg) {
  mapMessage.textContent = msg;
  mapMessage.hidden = !msg;
}

// Returns a list of lines, each a list of [lat, lon]
function parseGpx(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw new Error('Invalid GPX');

  const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const toPoint = el => [parseFloat(el.getAttribute('lat')), parseFloat(el.getAttribute('lon'))];
  const valid = line => line.filter(p => p.every(Number.isFinite));

  // Tracks: one line per segment
  const lines = all(xml, 'trkseg').map(seg => valid(all(seg, 'trkpt').map(toPoint)));

  // Routes: each point, followed by any Garmin in-between points (<gpxx:rpt>)
  for (const rte of all(xml, 'rte')) {
    lines.push(valid(all(rte, 'rtept').flatMap(pt => [pt, ...all(pt, 'rpt')]).map(toPoint)));
  }

  return lines.filter(line => line.length > 1);
}

// Named waypoints are the bus stops
function parseStops(text) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  return [...xml.getElementsByTagNameNS('*', 'wpt')].map(el => {
    const name = [...el.children].find(c => c.localName === 'name')?.textContent.trim();
    return { name, lat: parseFloat(el.getAttribute('lat')), lon: parseFloat(el.getAttribute('lon')) };
  }).filter(s => s.name && Number.isFinite(s.lat) && Number.isFinite(s.lon) && !(s.lat === 0 && s.lon === 0));
}

// Stops that sit on the same spot share one marker, so none is hidden behind another
function addStopMarkers(stops) {
  const seen = {};
  stops.forEach((s, i) => {
    s.number = i + 1;
    s.key = `${s.name}#${seen[s.name] = (seen[s.name] ?? -1) + 1}`;
  });
  const groups = [];
  for (const s of stops) {
    const group = groups.find(g => Math.abs(g.lat - s.lat) < 0.00004 && Math.abs(g.lon - s.lon) < 0.00004);
    if (group) group.stops.push(s);
    else groups.push({ lat: s.lat, lon: s.lon, stops: [s] });
  }
  for (const g of groups) {
    const first = g.stops[0].number;
    const icon = L.divIcon({
      className: 'stop-marker-wrap',
      html: `<span class="stop-marker">${first}${g.stops.length > 1 ? '+' : ''}</span>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
      popupAnchor: [0, -12],
    });
    const marker = L.marker([g.lat, g.lon], { icon, title: g.stops.map(s => `${s.number}. ${s.name}`).join(', ') });
    const popup = document.createElement('div');
    for (const s of g.stops) {
      const p = document.createElement('div');
      p.className = 'stop-popup-line';
      p.textContent = `${s.number}. ${s.name}`;
      popup.appendChild(p);
    }
    marker.bindPopup(popup);
    marker.on('click', () => { highlightStops(g.stops); showTransfers(g); });
    routeLayer.addLayer(marker);
    g.marker = marker;
  }
  return groups;
}

async function drawGpx(path, request) {
  showMessage('Loading route…');
  try {
    const res = await fetchWithTimeout(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const lines = parseGpx(text);
    if (request !== mapRequest) return;      // another route was tapped meanwhile
    if (!lines.length) throw new Error('No route points');

    routeLayer = L.featureGroup(lines.map(l => L.polyline(l, { color: '#2563a8', weight: 5 })));
    routeLayer.addTo(map);
    const stops = window.orderStops ? window.orderStops(lines, parseStops(text)) : [];
    state.mapGpx = { path, stops, groups: addStopMarkers(stops) };
    map.fitBounds(routeLayer.getBounds(), { padding: [20, 20] });
    showMessage('');
  } catch (err) {
    console.error('[sabah-bus] GPX failed:', err);
    if (request === mapRequest) showMessage('Could not load the route preview.');
  }
}

function openMap({ route, gpx, label }) {
  const request = ++mapRequest;
  mapPanel.hidden = false;
  mapLabel.textContent = label;

  mapGoogleLink.hidden = !route;
  if (route) mapGoogleLink.href = route;
  mapGpxLink.hidden = !gpx;
  if (gpx) mapGpxLink.href = gpx;
  mapActions.hidden = !route && !gpx;

  const hasMap = ensureMap();
  clearRoute();
  state.mapReady = Promise.resolve();
  if (!hasMap) {
    showMessage('The map could not be loaded.');
  } else if (gpx) {
    state.mapReady = drawGpx(gpx, request);
  } else {
    homeView();
    showMessage('Map preview not available yet.');
  }

  // On mobile, leave room so the bottom sheet doesn't hide the end of the page
  if (!isDesktop()) {
    map?.invalidateSize();
    routeList.style.paddingBottom = `${mapPanel.offsetHeight}px`;
    // Keep the tapped row visible above the bottom sheet
    const row = state.selectedDir?.row;
    if (row) {
      const hidden = row.getBoundingClientRect().bottom - mapPanel.getBoundingClientRect().top;
      if (hidden > 0) routeList.scrollTop += hidden + 8;
    }
  }
  return state.mapReady;
}

// The general view: all of Sabah, or Kota Kinabalu, depending on the region picked
function homeView() {
  if (!map) return;
  const v = (state.views || {})[state.activeCity];   // [west, south, east, north] from Data/city.json
  if (state.activeCity === WHOLE) map.fitBounds(SABAH_BOUNDS);
  else if (v) map.fitBounds([[v[1], v[0]], [v[3], v[2]]]);
  else map.setView(KK_CENTRE, 12);
}

// Desktop keeps a general view; mobile hides the panel
function hideMap() {
  mapRequest++;
  clearRoute();
  showMessage('');
  mapActions.hidden = true;
  mapLabel.textContent = state.activeCity === WHOLE ? 'Sabah' : (state.activeCity || 'Kota Kinabalu');
  routeList.style.paddingBottom = '';
  mapPanel.hidden = !isDesktop();
  if (isDesktop() && ensureMap()) homeView();
}

// ─── Status badge ─────────────────────────────────────────────────────────────
function statusInfo(notes) {
  if (!notes) return { cls: 'status-undef', label: 'Undef' };
  switch (notes.trim().toLowerCase()) {
    case 'complete':   return { cls: 'status-complete', label: 'Complete' };
    case 'partial':    return { cls: 'status-partial',  label: 'Partial'  };
    case 'incomplete': return { cls: 'status-partial',  label: 'Partial'  };
    default:           return { cls: 'status-undef',    label: 'Undef'    };
  }
}

// ─── Normalise JSON ───────────────────────────────────────────────────────────
function normaliseData(raw) {
  const arr = Array.isArray(raw) ? raw : [raw];
  if (!arr.length) return [];

  const first = arr[0];

  // Shape A: region-grouped
  if (first.buses || first.routes) {
    return arr.map(r => ({
      region:      r.region || r.label || 'Routes',
      description: r.description || r.desc || '',
      map:         r.map || null,
      buses:       r.buses || r.routes || [],
    }));
  }

  // Shape B: flat bus list
  if (first.busName !== undefined) {
    const map = new Map();
    for (const bus of arr) {
      const key = bus.region || 'Routes';
      if (!map.has(key)) map.set(key, { region: key, description: '', map: null, buses: [] });
      map.get(key).buses.push(bus);
    }
    return [...map.values()];
  }

  console.warn('[sabah-bus] unrecognised JSON shape:', first);
  return [];
}

// ─── Render ───────────────────────────────────────────────────────────────────
function renderRoutes(rawData) {
  const regions = normaliseData(rawData);
  if (!regions.length) { showPlaceholder('No route data found.'); return; }

  routeList.innerHTML = '';
  state.selectedDir = null;
  state.transferCards = [];
  hideMap();

  if (regions.some(r => r.buses.length)) routeList.appendChild(buildSortBar());
  let position = 0;   // place in the data file, used by search to find a card

  for (const region of regions) {
    const group = document.createElement('div');
    group.className = 'region-group';

    // Region header
    const header = document.createElement('div');
    header.className = 'region-header';
    header.innerHTML = `
      <div class="region-bar" aria-hidden="true"></div>
      <div class="region-meta">
        <div class="region-name">${escHtml(region.region)}</div>
        ${region.description ? `<div class="region-desc">${escHtml(region.description)}</div>` : ''}
      </div>
    `;
    const gpxFiles = [...new Set((region.buses || [])
      .flatMap(b => [b.gpx, ...(b.towards || []).map(t => t.gpx)])
      .map(gpxPath).filter(Boolean))];
    const actions = document.createElement('div');
    actions.className = 'region-actions';
    if (gpxFiles.length) actions.appendChild(buildPackButton(region.region, gpxFiles));
    if (window.offlineSaver?.supported && state.activeRegionFile) actions.appendChild(window.offlineSaver.button([state.activeRegionFile], region.region));
    if (actions.children.length) header.appendChild(actions);
    group.appendChild(header);

    // Bus cards
    const buses = region.buses || [];
    if (!buses.length) {
      const p = document.createElement('p');
      p.className = 'state-msg';
      p.textContent = 'No bus data yet.';
      group.appendChild(p);
    } else {
      const grid = document.createElement('div');
      grid.className = 'bus-grid';
      const cards = buses.map(bus => {
        const card = buildBusCard(bus);
        card.dataset.position = position++;
        state.transferCards.push(card);
        return { bus, card };
      });
      grid.sortCards = () => {
        for (const { card } of [...cards].sort((a, b) => compareBuses(a.bus, b.bus))) grid.appendChild(card);
      };
      grid.sortCards();
      group.appendChild(grid);
    }

    routeList.appendChild(group);
  }
}

// ─── Sorting ──────────────────────────────────────────────────────────────────
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function busNumber(bus) {
  const t = String(bus.busName || '').trim().replace(/^\[|\]$/g, '');
  return t.toLowerCase() === 'undef' ? '' : t;
}

// By bus number, buses without one go last; ties and UID sort use the UID
function compareBuses(a, b) {
  if (state.sortBy === 'number') {
    const x = busNumber(a), y = busNumber(b);
    if (Boolean(x) !== Boolean(y)) return x ? -1 : 1;
    const order = collator.compare(x, y);
    if (order) return order;
  }
  return collator.compare(a.uid || '', b.uid || '');
}

// "Plan a trip" sits next to the region picker
function tripLink() {
  const a = document.createElement('a');
  a.className = 'nav-btn trip-link';
  a.href = 'trip.html';
  a.textContent = 'Plan a trip';
  return a;
}

function buildSortBar() {
  const bar = document.createElement('div');
  bar.className = 'sort-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Sort buses by');
  bar.innerHTML = '<span class="nav-strip-label">Sort by</span>';
  for (const [value, text] of [['number', 'Bus number'], ['uid', 'UID']]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-btn';
    btn.dataset.sort = value;
    btn.textContent = text;
    btn.classList.toggle('active', state.sortBy === value);
    btn.setAttribute('aria-pressed', String(state.sortBy === value));
    btn.addEventListener('click', () => {
      state.sortBy = value;
      bar.querySelectorAll('.nav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sort === value);
        b.setAttribute('aria-pressed', String(b.dataset.sort === value));
      });
      // Cards are moved, not redrawn, so an open map or places list stays open
      routeList.querySelectorAll('.bus-grid').forEach(grid => grid.sortCards());
    });
    bar.appendChild(btn);
  }
  return bar;
}

function buildBusCard(bus) {
  const colour  = resolveColour(bus.colour || bus.color);
  const clean   = v => {
    const t = (v || '').trim().replace(/^\[|\]$/g, '');
    return t.toLowerCase() === 'undef' ? '' : t;
  };
  const busName  = clean(bus.busName);
  const operator = clean(bus.operator);
  const badge    = busName || operator;      // no badge when both are empty
  const remark  = bus.remark || '';
  const towards = Array.isArray(bus.towards) ? bus.towards : [];

  // Per-direction GPX files take priority over the bus-level (round trip) file
  const perDirection = towards.some(t => gpxPath(t.gpx));
  const linksFor = dir => ({
    route: googleUrl(dir.route),
    gpx:   gpxPath(perDirection ? dir.gpx : bus.gpx),
  });
  const hasAny  = towards.some(t => { const l = linksFor(t); return l.route || l.gpx; });
  const firstGpx = towards.map(t => linksFor(t).gpx).find(Boolean) || null;

  const card = document.createElement('div');
  card.className = 'bus-card' + (hasAny ? '' : ' no-route');
  card.busInfo = { badge, gpx: firstGpx, hasStops: Array.isArray(bus.stops) && bus.stops.length > 0, geo: null };

  // Badge + UID + remark
  const top = document.createElement('div');
  top.className = 'bus-card-top';
  top.innerHTML = `
    <div class="bus-badge-wrap">
      ${badge ? `<span class="bus-badge" style="background:${colour}">${escHtml(badge)}</span>` : ''}
      ${bus.uid ? `<span class="bus-uid">UID: ${escHtml(bus.uid)}</span>` : ''}
    </div>
    ${remark ? `<span class="bus-remark">${escHtml(remark)}</span>` : ''}
  `;
  card.appendChild(top);

  if (!towards.length) {
    const p = document.createElement('p');
    p.className = 'bus-no-dir';
    p.textContent = 'No direction data.';
    card.appendChild(p);
    return card;
  }

  // Direction rows (one per towards entry)
  const dirList = document.createElement('div');
  dirList.className = 'bus-dir-list';

  for (const dir of towards) {
    // destination is one name, or a list of places (loop: first entry is the start)
    const isList = Array.isArray(dir.destination);
    const destination = isList ? dir.destination.join(' → ') : dir.destination;
    const { route, gpx } = linksFor(dir);
    const hasRoute = Boolean(route || gpx);
    const { cls, label } = statusInfo(dir.notes);

    const row = document.createElement('div');
    row.className = 'bus-dir-row' + (hasRoute ? ' clickable' : '');
    if (hasRoute) {
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
    }
    row.innerHTML = `
      <span class="dir-arrow">→</span>
      <span class="dir-dest${isList ? ' dir-dest-list' : ''}">${escHtml(destination || 'Unknown')}</span>
      ${gpx ? '<span class="link-badge link-gpx">GPX</span>' : ''}
      ${route ? '<span class="link-badge link-gmap">GMAP</span>' : ''}
      <span class="bus-status ${cls}" title="Route status: ${label}">${label}</span>
    `;

    if (hasRoute) {
      const activate = () => {
        deselect();
        row.classList.add('selected');
        state.selectedDir = { card, row };
        return openMap({ route, gpx, label: `${badge ? `[${badge}] ` : ''}→ ${destination}` });
      };
      // Tapping a stop opens the map through the first direction that has a GPX file
      if (gpx && !card.openBusMap) card.openBusMap = activate;
      row.addEventListener('click', activate);
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
      });
    }

    dirList.appendChild(row);
  }

  card.appendChild(dirList);
  const stops = buildStops(bus.stops, card);
  if (stops) card.appendChild(stops);
  const places = buildPlaces(bus.tags);
  if (places) card.appendChild(places);
  return card;
}

// ─── Stops ────────────────────────────────────────────────────────────────────
let stopsCount = 0;

// A collapsed, numbered list of the bus's stops in route order; null when it has none.
// Numbers are counted here, they are not saved in the data.
function buildStops(list, card) {
  const names = (Array.isArray(list) ? list : []).map(s => String(s || '').trim()).filter(Boolean);
  if (!names.length) return null;

  const wrap = document.createElement('div');
  wrap.className = 'places stops';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'places-toggle';
  toggle.textContent = `Stops (${names.length})`;

  const panel = document.createElement('div');
  panel.className = 'places-panel';
  panel.id = `stops-${++stopsCount}`;
  panel.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', panel.id);

  const note = document.createElement('p');
  note.className = 'places-note';
  note.textContent = card.openBusMap
    ? 'In the order the bus goes. Tap a stop to see it on the map. Marked by the community; check the signs at the stop.'
    : 'In the order the bus goes. Marked by the community; check the signs at the stop.';
  panel.appendChild(note);

  const ol = document.createElement('ol');
  ol.className = 'stop-list';
  const seen = {};
  names.forEach((name, i) => {
    const key = `${name}#${seen[name] = (seen[name] ?? -1) + 1}`;
    const li = document.createElement('li');
    li.className = 'stop-item';
    li.dataset.key = key;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.innerHTML = '<span class="stop-num"></span><span class="stop-name"></span>';
    btn.querySelector('.stop-num').textContent = i + 1;
    btn.querySelector('.stop-name').textContent = name;
    if (card.openBusMap) btn.addEventListener('click', () => focusStop(card, key));
    else btn.disabled = true;
    li.appendChild(btn);
    ol.appendChild(li);
  });
  panel.appendChild(ol);

  const setOpen = open => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  wrap.openList = () => setOpen(true);

  wrap.append(toggle, panel);
  return wrap;
}

// Marks the stops in the open card's list (used when a marker is tapped)
function highlightStops(stops) {
  const card = state.selectedDir?.card;
  if (!card) return;
  const keys = new Set(stops.map(s => s.key));
  let first = null;
  card.querySelectorAll('.stop-item').forEach(li => {
    const on = keys.has(li.dataset.key);
    li.classList.toggle('stop-active', on);
    if (on && !first) first = li;
  });
  if (!first) return;
  card.querySelector('.stops')?.openList();
  const box = first.closest('.stop-list');
  if (box) box.scrollTop = first.offsetTop - box.offsetTop - 8;
}

// Tapping a stop in the list: show the route's map if needed, then move to the stop
async function focusStop(card, key) {
  const sameRoute = state.selectedDir?.card === card && state.mapGpx;
  if (!sameRoute) await card.openBusMap();
  else await state.mapReady;
  const group = state.mapGpx?.groups.find(g => g.stops.some(s => s.key === key));
  if (!group || !map) return;
  map.setView([group.lat, group.lon], Math.max(map.getZoom(), 16));
  group.marker.openPopup();
  highlightStops(group.stops.filter(s => s.key === key));
  showTransfers(group);
}

// ─── Other buses at a stop ────────────────────────────────────────────────────
const TRANSFER_COLOURS = ['#ea580c', '#16a34a', '#9333ea', '#db2777', '#0d9488', '#ca8a04', '#dc2626', '#0284c7'];
const SAME_PLACE = 50;        // metres: this close is the same stop, or the other side of the road
state.walkMetres = 300;       // how far the owner or rider is willing to walk (the slider)

const transferBox = document.createElement('div');
transferBox.id = 'transferBox';
transferBox.hidden = true;
mapPanel.insertBefore(transferBox, document.getElementById('map'));

function metresBetween(a, b) {
  const dy = (a.lat - b.lat) * 110574;
  const dx = (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

// Each bus's route is fetched once, the first time it is needed
function loadGeometry(info) {
  if (!info.geo) {
    info.geo = fetchWithTimeout(info.gpx)
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); })
      .then(text => ({ lines: parseGpx(text), stops: parseStops(text) }))
      .catch(err => { info.geo = null; throw err; });
  }
  return info.geo;
}

function resetTransfers() {
  if (state.transferLayer) { state.transferLayer.remove(); state.transferLayer = null; }
  state.transferItems = [];
  transferBox.hidden = true;
  transferBox.innerHTML = '';
}

function clearTransfers() {
  state.transferRequest++;
  resetTransfers();
}

function layoutAfterTransfers() {
  if (!map) return;
  map.invalidateSize();
  if (!isDesktop()) routeList.style.paddingBottom = `${mapPanel.offsetHeight}px`;
}

function setItemShown(item, on) {
  item.shown = on;
  if (!state.transferLayer) return;
  if (on) state.transferLayer.addLayer(item.layer);
  else state.transferLayer.removeLayer(item.layer);
}

function transferChip(item, here, extra) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'transfer-chip';
  chip.setAttribute('aria-pressed', String(item.shown));
  const dot = document.createElement('span');
  dot.className = 'transfer-dot';
  dot.style.background = item.colour;
  const name = document.createElement('span');
  name.textContent = item.card.busInfo.badge || 'Bus';
  chip.append(dot, name);
  const note = [];
  if (!here.includes(item.stop.name)) note.push(item.stop.name);
  if (extra) note.push(extra);
  if (note.length) {
    const n = document.createElement('span');
    n.className = 'transfer-note';
    n.textContent = note.join(' · ');
    chip.appendChild(n);
  }
  chip.title = `Show or hide the route of ${item.card.busInfo.badge || 'this bus'}`;
  chip.addEventListener('click', () => {
    setItemShown(item, !item.shown);
    chip.setAttribute('aria-pressed', String(item.shown));
  });
  return chip;
}

// Fills the two rows of chips; called again when the walking slider moves
function renderTransferRows(sameRow, nearRow) {
  const items = state.transferItems || [];
  const here = state.transferHere || [];
  const same = items.filter(i => i.dist <= SAME_PLACE);
  const near = items.filter(i => i.dist > SAME_PLACE && i.dist <= state.walkMetres).sort((a, b) => a.dist - b.dist);

  // Nearby routes that fall out of range leave the map
  for (const i of items) if (i.dist > SAME_PLACE && i.dist > state.walkMetres && i.shown) setItemShown(i, false);

  sameRow.replaceChildren();
  if (same.length) {
    const label = document.createElement('span');
    label.className = 'transfer-label';
    label.textContent = 'Also stops here:';
    sameRow.appendChild(label);
    same.forEach(i => sameRow.appendChild(transferChip(i, here)));
  } else {
    sameRow.textContent = 'No other bus stops here.';
  }

  nearRow.replaceChildren();
  nearRow.hidden = !near.length;
  if (near.length) {
    const label = document.createElement('span');
    label.className = 'transfer-label';
    label.textContent = 'Nearby stops:';
    nearRow.appendChild(label);
    near.forEach(i => nearRow.appendChild(transferChip(i, here, `${Math.round(i.dist)} m`)));
  }
}

// Shows the other buses that stop at the selected stop (and nearby ones), and draws their routes
async function showTransfers(group) {
  const request = ++state.transferRequest;
  resetTransfers();
  const current = state.selectedDir?.card;
  const others = state.transferCards.filter(c => c !== current && c.busInfo?.gpx && c.busInfo.hasStops);
  if (!others.length || !map) return;

  transferBox.textContent = 'Checking other buses…';
  transferBox.hidden = false;
  const loaded = await Promise.allSettled(others.map(c => loadGeometry(c.busInfo)));
  if (request !== state.transferRequest) return;

  state.transferLayer = L.featureGroup().addTo(map);
  state.transferHere = group.stops.map(s => s.name);
  state.transferItems = [];
  others.forEach((card, i) => {
    if (loaded[i].status !== 'fulfilled') return;
    const geo = loaded[i].value;
    let stop = null, dist = Infinity;
    for (const s of geo.stops) {
      const d = metresBetween(s, group);
      if (d < dist) { stop = s; dist = d; }
    }
    if (!stop || dist > 800) return;      // the slider never goes further than this
    const colour = TRANSFER_COLOURS[state.transferItems.length % TRANSFER_COLOURS.length];
    const layer = L.featureGroup(geo.lines.map(l =>
      L.polyline(l, { color: colour, weight: 4, opacity: 0.8, dashArray: '8 6', interactive: false })));
    const item = { card, geo, stop, dist, colour, layer, shown: false };
    state.transferItems.push(item);
    if (dist <= SAME_PLACE) setItemShown(item, true);
  });

  transferBox.replaceChildren();
  const sameRow = document.createElement('div');
  sameRow.className = 'transfer-row';
  const nearRow = document.createElement('div');
  nearRow.className = 'transfer-row';
  const walk = document.createElement('label');
  walk.className = 'transfer-walk';
  const walkText = document.createElement('span');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '50';
  slider.max = '800';
  slider.step = '50';
  slider.value = String(state.walkMetres);
  const showWalk = () => { walkText.textContent = `Walking distance: ${state.walkMetres} m`; };
  showWalk();
  slider.addEventListener('input', () => {
    state.walkMetres = Number(slider.value);
    showWalk();
    renderTransferRows(sameRow, nearRow);
    routeLayer?.eachLayer(l => l.bringToFront?.());
  });
  walk.append(walkText, slider);
  transferBox.append(sameRow, nearRow, walk);
  renderTransferRows(sameRow, nearRow);
  routeLayer?.eachLayer(l => l.bringToFront?.());
  layoutAfterTransfers();
}

// ─── Places of interest ───────────────────────────────────────────────────────
let placesCount = 0;

// A collapsed list of the bus's tags; null when it has none
function buildPlaces(tags) {
  const seen = new Set();
  const names = (Array.isArray(tags) ? tags : [])
    .map(t => String(t || '').trim())
    .filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  if (!names.length) return null;

  const wrap = document.createElement('div');
  wrap.className = 'places';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'places-toggle';
  toggle.textContent = `Places of interest (${names.length})`;

  const panel = document.createElement('div');
  panel.className = 'places-panel';
  panel.id = `places-${++placesCount}`;
  panel.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', panel.id);

  panel.innerHTML = '<p class="places-note">Places along or near the route; not confirmed bus stops.</p>';
  const chips = document.createElement('div');
  chips.className = 'places-chips';
  for (const name of names) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'place-chip';
    chip.textContent = name;
    chip.title = `Search for ${name}`;
    chip.addEventListener('click', () => window.searchFor?.(name));
    chips.appendChild(chip);
  }
  panel.appendChild(chips);

  toggle.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
  });

  wrap.append(toggle, panel);
  return wrap;
}

function deselect() {
  if (state.selectedDir) {
    state.selectedDir.row.classList.remove('selected');
    state.selectedDir = null;
  }
}

// ─── Fetch ────────────────────────────────────────────────────────────────────
async function fetchWithTimeout(url, ms = 8000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(t);
    return res;
  } catch (err) {
    clearTimeout(t);
    if (err.name === 'AbortError') throw new Error(`Timed out fetching ${url}`);
    throw err;
  }
}

async function loadRegion(fileName, label, btn) {
  regionNav.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');

  if (state.activeRegionFile === fileName) return;
  state.activeRegionFile = fileName;
  window.offlineSaver?.setViewing(() => (state.activeRegionFile ? [state.activeRegionFile] : []));

  showSpinner(`Loading ${label}…`);

  try {
    console.log('[sabah-bus] fetching:', fileName);
    const res = await fetchWithTimeout(fileName);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    console.log('[sabah-bus] loaded sample entry:', data[0] || data);
    renderRoutes(data);
  } catch (err) {
    console.error('[sabah-bus] loadRegion failed:', err);
    state.activeRegionFile = null;   // so tapping the same region again tries again
    showError(navigator.onLine === false
      ? `"${label}" is not saved on this phone, and there is no internet. Connect and tap "Save for offline" on this network while you have signal.`
      : `Could not load "${label}". ${err.message}`);
  }
}

function selectCity(cityName) {
  state.activeCity = cityName;
  state.activeRegionFile = null;

  const regions = state.cities[cityName] || [];
  const labelEl = regionNav.querySelector('.nav-strip-label');
  regionNav.innerHTML = '';
  if (labelEl) regionNav.appendChild(labelEl);

  if (!regions.length) {
    regionNav.hidden = true;
    hideMap();   // desktop: the map moves to this region
    const nice = cityName === WHOLE ? 'Sabah' : cityName;
    showPlaceholder(`No bus routes have been added for ${nice} yet.` +
      (isDesktop() ? '' : '<br><button type="button" class="map-action" id="viewRegionBtn" style="margin-top:12px">View on map</button>'));
    const vb = document.getElementById('viewRegionBtn');
    if (vb) vb.addEventListener('click', () => { mapPanel.hidden = false; if (ensureMap()) homeView(); });
    return;
  }

  regionNav.hidden = false;
  hideMap();   // back to the general view of this region
  regions.forEach((region, i) => {
    const btn = document.createElement('button');
    btn.className = 'nav-btn';
    btn.textContent = region.label;
    btn.addEventListener('click', () => loadRegion(region.fileName, region.label, btn));
    regionNav.appendChild(btn);
    if (i === 0) requestAnimationFrame(() => btn.click());
  });
}

async function init() {
  try {
    console.log('[sabah-bus] fetching Data/city.json');
    const res = await fetchWithTimeout('Data/city.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    console.log('[sabah-bus] city.json:', data);

    const towns = data.city || {};
    if (!Object.keys(towns).length) { showError('No cities found in Data/city.json.'); return; }

    // "Whole Sabah" (first, the default) shows every network of every town once
    const seen = new Set(), all = [];
    for (const list of Object.values(towns)) for (const n of list) if (!seen.has(n.fileName)) { seen.add(n.fileName); all.push(n); }
    state.views = Object.assign({}, data.views || {});

    // Towns that already have walking streets (assets/maps/maps.json) are listed too, even before their bus routes exist:
    // picking one just zooms the map there.
    let extra = [];
    try {
      const mr = await fetchWithTimeout('assets/maps/maps.json');
      if (mr.ok) extra = (await mr.json()).walk || [];
    } catch (e) { /* the dropdown still works from city.json */ }
    const townMap = {};
    Object.keys(towns).forEach(t => { townMap[t] = towns[t]; });
    extra.forEach(w => {
      if (!w.name || !Array.isArray(w.bbox)) return;
      if (!(w.name in townMap)) townMap[w.name] = [];
      if (!state.views[w.name]) state.views[w.name] = w.bbox;
    });
    const townNames = Object.keys(townMap).sort((a, b) => a.localeCompare(b));
    state.cities = { [WHOLE]: all };
    // networks marked "global" (Intercity) belong to every town
    const globals = all.filter(n => n.global);
    townNames.forEach(t => {
      const have = new Set(townMap[t].map(n => n.fileName));
      state.cities[t] = townMap[t].concat(globals.filter(n => !have.has(n.fileName)));
    });
    const label = name => (name === WHOLE ? (data.state || 'Whole Sabah') : name);
    const names = Object.keys(state.cities);

    let saved = null;
    try { saved = localStorage.getItem(TOWN_KEY); } catch (e) { /* ignore */ }
    const start = names.includes(saved) ? saved : WHOLE;

    if (names.length === 1) {
      cityNav.hidden = false;
      cityNav.appendChild(tripLink());
      selectCity(names[0]);
    } else {
      cityNav.hidden = false;
      const sel = document.createElement('select');
      sel.className = 'nav-select';
      sel.id = 'citySelect';
      sel.setAttribute('aria-label', 'Region');
      names.forEach(name => {
        const o = document.createElement('option');
        o.value = name; o.textContent = label(name);
        sel.appendChild(o);
      });
      sel.value = start;
      sel.addEventListener('change', () => {
        try { localStorage.setItem(TOWN_KEY, sel.value); } catch (e) { /* ignore */ }
        selectCity(sel.value);
      });
      cityNav.appendChild(sel);
      cityNav.appendChild(tripLink());
      selectCity(start);
    }
  } catch (err) {
    console.error('[sabah-bus] init failed:', err);
    showError(`Could not load city data. ${err.message}`);
  }
}

// ─── Utility ──────────────────────────────────────────────────────────────────
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
