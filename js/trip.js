'use strict';

// Trip planner screen: pick a start (A) and an end (B), and see which buses to take and where to change.
// The route finding is in planner.js; this file is the screen. It uses the map and helpers from script.js.

const trip = {
  open: false,
  cards: null,        // the bus cards the routes were built from
  routes: null,       // promise of prepared routes
  from: null,
  to: null,
  picking: 'from',    // which point the next tap on the map sets
  layer: null,
  pins: {},
  box: null,
  inputs: {},
  result: null,
  hint: null,
  button: null,
  request: 0,         // newest planning request; older ones are ignored when they finish
  change: true,       // may the trip change from one bus to another
  trips: [],          // the best trip and the alternatives
  choice: 0,
  walk: 300,          // own walking distance, so a long walk here doesn't change the nearby-stops row
};

function tripCards() {
  return state.transferCards.filter(c => c.busInfo?.gpx && c.busInfo.hasStops);
}

// The routes of every bus with stops in the open region, fetched once
function tripRoutes() {
  const cards = tripCards();
  if (trip.routes && trip.cards === state.transferCards) return trip.routes;
  trip.cards = state.transferCards;
  trip.routes = Promise.allSettled(cards.map(c => loadGeometry(c.busInfo))).then(loaded => {
    const routes = [];
    loaded.forEach((r, i) => {
      if (r.status !== 'fulfilled' || !r.value.lines.length || !r.value.stops.length) return;
      routes.push(window.tripPlanner.prepare({
        id: i,
        label: cards[i].busInfo.badge || 'Bus',
        lines: r.value.lines,
        stops: r.value.stops,
      }));
    });
    return routes;
  });
  return trip.routes;
}

function tripEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function buildTripBox() {
  const box = tripEl('div', '');
  box.id = 'plannerBox';
  box.hidden = true;

  const head = tripEl('div', 'trip-head');
  const close = tripEl('button', 'trip-close', 'Close');
  close.type = 'button';
  close.addEventListener('click', () => { closeTrip(); hideMap(); });
  head.appendChild(close);

  trip.hint = tripEl('p', 'trip-hint', 'Tap the map to set the start (A), then the end (B). You can also type a stop name, or drag a pin.');

  const datalist = document.createElement('datalist');
  datalist.id = 'tripStops';
  box.datalist = datalist;

  const field = (which, letter, placeholder) => {
    const row = tripEl('div', 'trip-field');
    row.appendChild(tripEl('span', `trip-pin-label ${which}`, letter));
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'trip-input';
    input.placeholder = placeholder;
    input.setAttribute('list', 'tripStops');
    input.setAttribute('aria-label', placeholder);
    input.autocomplete = 'off';
    input.addEventListener('change', () => tripFromName(which, input.value));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tripFromName(which, input.value); } });
    trip.inputs[which] = input;
    row.appendChild(input);
    const pick = tripEl('button', 'trip-btn', 'Map');
    pick.type = 'button';
    pick.title = `Tap the map to set ${letter}`;
    pick.addEventListener('click', () => { trip.picking = which; tripHint(`Tap the map to set ${letter}.`); });
    row.appendChild(pick);
    if (which === 'from') {
      const here = tripEl('button', 'trip-btn', 'Here');
      here.type = 'button';
      here.title = 'Use my location as the start';
      here.addEventListener('click', tripLocate);
      row.appendChild(here);
    }
    return row;
  };

  const swap = tripEl('button', 'trip-btn trip-swap', 'Swap A and B');
  swap.type = 'button';
  swap.addEventListener('click', () => {
    [trip.from, trip.to] = [trip.to, trip.from];
    tripPlacePin('from');
    tripPlacePin('to');
    tripShowNames();
    tripReplan();
  });

  const walk = tripEl('label', 'transfer-walk');
  const walkText = tripEl('span', '');
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '50';
  slider.max = '3000';
  slider.step = '50';
  const showWalk = () => { walkText.textContent = `Walking distance: ${trip.walk} m`; };
  slider.addEventListener('input', () => { trip.walk = Number(slider.value); showWalk(); tripReplan(); });
  box.syncWalk = () => { trip.slider = slider; slider.value = String(trip.walk); showWalk(); };
  walk.append(walkText, slider);

  const changeBox = tripEl('label', 'trip-check');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = true;
  check.addEventListener('change', () => { trip.change = check.checked; tripReplan(); });
  box.syncChange = () => { check.checked = trip.change; };
  changeBox.append(check, tripEl('span', '', ' Allow changing buses (untick for direct trips only)'));

  trip.result = tripEl('div', 'trip-result');
  trip.result.setAttribute('aria-live', 'polite');

  box.append(head, trip.hint, field('from', 'A', 'From: stop name'), field('to', 'B', 'To: stop name'), swap, walk, changeBox, trip.result, datalist);
  mapPanel.insertBefore(box, document.getElementById('map'));
  trip.box = box;
  return box;
}

function tripHint(text) { if (trip.hint) trip.hint.textContent = text; }

function tripShowNames() {
  for (const which of ['from', 'to']) {
    const p = trip[which];
    trip.inputs[which].value = p ? (p.name || 'Point on the map') : '';
  }
}

function tripPlacePin(which) {
  const p = trip[which];
  if (trip.pins[which]) { trip.pins[which].remove(); trip.pins[which] = null; }
  if (!p || !map) return;
  const icon = L.divIcon({
    className: 'trip-pin-wrap',
    html: `<span class="trip-pin-marker ${which}">${which === 'from' ? 'A' : 'B'}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
  const marker = L.marker([p.lat, p.lon], { icon, draggable: true, zIndexOffset: 1000 }).addTo(map);
  marker.on('dragend', () => {
    const ll = marker.getLatLng();
    trip[which] = { lat: ll.lat, lon: ll.lng, name: null };
    tripShowNames();
    tripReplan();
  });
  trip.pins[which] = marker;
}

function tripSetPoint(which, point) {
  trip[which] = point;
  tripPlacePin(which);
  tripShowNames();
  if (which === 'from' && !trip.to) { trip.picking = 'to'; tripHint('Now tap the map to set the end (B).'); }
  else if (which === 'to' && !trip.from) { trip.picking = 'from'; tripHint('Now tap the map to set the start (A).'); }
  else { trip.picking = null; tripHint('Drag the pins, or press Map to set a point again.'); }
  tripReplan();
}

async function tripFromName(which, text) {
  const name = text.trim().toLowerCase();
  if (trip[which]?.name && trip[which].name.toLowerCase() === name) return;   // already set (the browser repeats 'change' on blur)
  if (!name) { trip[which] = null; tripPlacePin(which); tripReplan(); return; }
  const routes = await tripRoutes();
  let found = null;
  for (const r of routes) {
    found = r.stops.find(s => s.name.toLowerCase() === name);
    if (found) break;
  }
  if (!found) {
    for (const r of routes) {
      found = r.stops.find(s => s.name.toLowerCase().includes(name));
      if (found) break;
    }
  }
  if (!found) { tripMessage('No stop with that name. Pick one from the list, or tap the map.'); return; }
  tripSetPoint(which, { lat: found.lat, lon: found.lon, name: found.name });
  map.panTo([found.lat, found.lon]);
}

function tripLocate() {
  if (!navigator.geolocation) { tripMessage('Your browser cannot share its location.'); return; }
  tripMessage('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      tripSetPoint('from', { lat: pos.coords.latitude, lon: pos.coords.longitude, name: 'My location' });
      map.panTo([pos.coords.latitude, pos.coords.longitude]);
    },
    () => tripMessage('Could not get your location. Tap the map instead.'),
    { enableHighAccuracy: true, timeout: 10000 },
  );
}

function tripMessage(text) {
  trip.result.replaceChildren(tripEl('p', 'trip-note', text));
  layoutAfterTransfers();
  trip.result.scrollIntoView({ block: 'nearest' });
}

function tripDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`;
}

// The closest few stops to a point (one per spot, so same-place stops don't fill the list)
function tripNearest(p, routes, count) {
  const all = routes.flatMap(r => r.stops).map(s => ({ name: s.name, lat: s.lat, lon: s.lon, metres: window.tripPlanner.metres(p, s) }));
  all.sort((a, b) => a.metres - b.metres);
  const picked = [];
  for (const s of all) {
    if (picked.some(q => q.name === s.name || window.tripPlanner.metres(q, s) < 40)) continue;
    picked.push(s);
    if (picked.length === count) break;
  }
  return picked;
}

async function tripReplan() {
  const request = ++trip.request;
  if (trip.layer) { trip.layer.remove(); trip.layer = null; }
  if (!trip.from || !trip.to) { trip.result.replaceChildren(); layoutAfterTransfers(); return; }
  tripMessage('Finding the best way…');
  const routes = await tripRoutes();
  if (!trip.open || request !== trip.request) return;
  if (!routes.length) { tripMessage('No routes with stops are available here yet.'); return; }
  const trips = window.tripPlanner.planAlternatives(routes, trip.from, trip.to, trip.walk, { noChange: !trip.change });
  const result = trips[0] || null;
  if (!result) {
    // A pin is too far from every stop: offer the closest stops, whatever the walking distance
    const far = [['A', 'from'], ['B', 'to']].map(([n, w]) => [n, w, tripNearest(trip[w], routes, 4)]).filter(([, , list]) => list[0].metres > trip.walk);
    if (far.length) {
      trip.result.replaceChildren();
      trip.layer = L.featureGroup().addTo(map);
      for (const [n, which, list] of far) {
        trip.result.appendChild(tripEl('p', 'trip-note', `${n} is ${tripDistance(list[0].metres)} from the nearest stop (walking distance is ${trip.walk} m). Closest stops, tap one to use it:`));
        const row = tripEl('div', 'trip-choices');
        for (const stop of list) {
          const btn = tripEl('button', 'trip-btn', `${stop.name} · ${tripDistance(stop.metres)}`);
          btn.type = 'button';
          btn.addEventListener('click', () => { tripSetPoint(which, { lat: stop.lat, lon: stop.lon, name: stop.name }); });
          row.appendChild(btn);
          trip.layer.addLayer(L.circleMarker([stop.lat, stop.lon], { radius: 7, color: '#1d4ed8', weight: 3, fillColor: '#fff', fillOpacity: 1 })
            .bindTooltip(`${stop.name} · ${tripDistance(stop.metres)}`)
            .on('click', () => tripSetPoint(which, { lat: stop.lat, lon: stop.lon, name: stop.name })));
        }
        trip.result.appendChild(row);
      }
      const need = Math.min(3000, Math.ceil(Math.max(...far.map(([, , l]) => l[0].metres)) / 50) * 50);
      if (need < 3000 || far.every(([, , l]) => l[0].metres <= 3000)) {
        const more = tripEl('button', 'trip-btn', `Or allow walking up to ${tripDistance(need)}`);
        more.type = 'button';
        more.addEventListener('click', () => { trip.walk = need; trip.slider.value = String(need); trip.slider.dispatchEvent(new Event('input')); });
        trip.result.appendChild(more);
      }
      layoutAfterTransfers();
      trip.result.scrollIntoView({ block: 'nearest' });
      return;
    }
  }
  if (!result && !trip.change && window.tripPlanner.plan(routes, trip.from, trip.to, trip.walk)) {
    tripMessage('No direct bus between A and B. Tick "Allow changing buses" to see trips with a change.');
    return;
  }
  trip.trips = trips;
  tripShowChoice(0);
}

// Show one of the trips, with a row of buttons to switch between the best and the alternatives
function tripShowChoice(index) {
  trip.choice = index;
  if (trip.layer) { trip.layer.remove(); trip.layer = null; }
  trip.result.replaceChildren();
  if (!trip.trips.length) { tripShow(null, trip.result, true); return; }
  trip.layer = L.featureGroup().addTo(map);
  trip.trips.forEach((t, i) => {
    const selected = i === index;
    const section = tripEl('section', 'trip-option' + (selected ? ' selected' : ''));
    if (trip.trips.length > 1 && !t.walkOnly) {
      const buses = t.legs.filter(l => l.type === 'ride').map(l => l.label).join(' + ');
      section.appendChild(tripEl('h3', 'trip-option-title', `${i === 0 ? 'Best' : `Option ${i + 1}`}: ${buses}${selected ? '' : ' (tap to show on map)'}`));
    }
    tripShow(t, section, selected);
    if (!selected) section.addEventListener('click', () => tripShowChoice(i));
    trip.result.appendChild(section);
  });
  layoutAfterTransfers();
}

// Draw one trip's steps into box; only the selected trip is drawn on the map
function tripShow(result, box, selected) {
  if (!result) {
    box.appendChild(tripEl('p', 'trip-note',
      'No bus trip found. Try a longer walking distance, or move A and B closer to a route. Only buses with marked stops are included.'));
    layoutAfterTransfers();
    return;
  }

  const summary = tripEl('p', 'trip-summary');
  if (result.walkOnly) summary.textContent = `Just walk: about ${Math.max(1, result.minutes)} min (${tripDistance(result.legs[0].metres)}).`;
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
      const target = i === last ? (trip.to?.name ? `B (${trip.to.name})` : 'B') : leg.to.name;
      li.textContent = `Walk ${tripDistance(leg.metres)} to ${target}`;
      path = [[leg.from.lat, leg.from.lon], [leg.to.lat, leg.to.lon]];
      if (selected) trip.layer.addLayer(L.polyline(path, { color: '#4b5563', weight: 4, dashArray: '2 8', interactive: false }));
    } else {
      const colour = TRANSFER_COLOURS[leg.b % TRANSFER_COLOURS.length];
      const badge = tripEl('span', 'trip-bus', leg.label);
      badge.style.background = colour;
      const prev = result.legs[i - 1];
      if (prev && prev.type === 'ride') li.appendChild(tripEl('div', 'trip-change', `Change buses at ${leg.fromStop.name}`));
      const text = tripEl('span', '', ` from ${leg.fromStop.name} to ${leg.toStop.name} · ${leg.stops} ${leg.stops === 1 ? 'stop' : 'stops'} · ${tripDistance(leg.metres)}`);
      li.append(tripEl('span', '', 'Take '), badge, text);
      path = leg.path;
      if (selected) trip.layer.addLayer(L.polyline(path, { color: colour, weight: 6, opacity: 0.9, interactive: false }));
      for (const s of selected ? [leg.fromStop, leg.toStop] : []) {
        trip.layer.addLayer(L.circleMarker([s.lat, s.lon], { radius: 6, color: colour, weight: 3, fillColor: '#fff', fillOpacity: 1 })
          .bindTooltip(s.name));
      }
    }
    li.tabIndex = 0;
    li.addEventListener('click', e => { if (selected) { e.stopPropagation(); map.fitBounds(L.latLngBounds(path), { padding: [30, 30], maxZoom: 17 }); } });
    list.appendChild(li);
  });
  box.appendChild(list);

  if (selected) {
    const all = L.latLngBounds(result.legs.flatMap(l => l.type === 'ride' ? l.path : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]]));
    map.fitBounds(all, { padding: [30, 30] });
  }
}

async function openTrip() {
  if (!ensureMap()) return;
  deselect();
  mapRequest++;
  clearRoute();
  if (!trip.box) buildTripBox();
  closeTripState();

  trip.open = true;
  trip.picking = 'from';
  trip.walk = state.walkMetres;
  mapPanel.hidden = false;
  mapLabel.textContent = 'Trip planner';
  mapActions.hidden = true;
  trip.box.hidden = false;
  trip.box.syncWalk();
  trip.box.syncChange();
  trip.result.replaceChildren();
  tripShowNames();
  tripHint('Tap the map to set the start (A), then the end (B). You can also type a stop name, or drag a pin.');
  showMessage('Loading routes…');
  layoutAfterTransfers();

  const routes = await tripRoutes();
  if (!trip.open) return;
  showMessage(routes.length ? '' : 'No routes with stops are available here yet.');
  trip.box.datalist.replaceChildren(...[...new Set(routes.flatMap(r => r.stops.map(s => s.name)))].sort().map(n => {
    const o = document.createElement('option');
    o.value = n;
    return o;
  }));
  if (routes.length) {
    map.fitBounds(L.latLngBounds(routes.flatMap(r => r.pts)), { padding: [20, 20] });
  }
}

function closeTripState() {
  if (trip.layer) { trip.layer.remove(); trip.layer = null; }
  for (const which of ['from', 'to']) {
    if (trip.pins[which]) { trip.pins[which].remove(); trip.pins[which] = null; }
    trip[which] = null;
  }
  trip.picking = 'from';
  if (trip.inputs.from) { trip.inputs.from.value = ''; trip.inputs.to.value = ''; }
}

// Called by script.js whenever a bus map opens or the map closes
function closeTrip() {
  if (!trip.open) return;
  trip.open = false;
  closeTripState();
  if (trip.box) trip.box.hidden = true;
  showMessage('');
}

// Called by script.js when the map is tapped; true means the tap was used
window.tripMapClick = e => {
  if (!trip.open) return false;
  if (trip.picking) tripSetPoint(trip.picking, { lat: e.latlng.lat, lon: e.latlng.lng, name: null });
  return true;
};

// The button is made with the sort bar, before the cards exist, so it starts hidden
window.buildTripButton = () => {
  if (!window.tripPlanner) return null;
  const btn = tripEl('button', 'nav-btn trip-open', 'Plan a trip');
  btn.type = 'button';
  btn.hidden = true;
  btn.addEventListener('click', openTrip);
  trip.button = btn;
  return btn;
};
// Called once the cards are drawn: show the button only if some bus has stops
window.refreshTripButton = () => { if (trip.button) trip.button.hidden = !tripCards().length; };
window.closeTrip = closeTrip;
