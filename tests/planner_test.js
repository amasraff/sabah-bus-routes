'use strict';
// Run with: node tests/planner_test.js  (checks the trip planner on the real BAS.MY routes)
const fs = require('fs');
const path = require('path');
const { readGpx } = require('../.github/scripts/sync_stops.js');
const planner = require('../js/planner.js');

const dir = path.join(__dirname, '..', 'Data', 'gpx', 'kk_basmy');
const routes = fs.readdirSync(dir).filter(f => f.endsWith('.gpx')).sort().map(f => {
  const { lines, stops } = readGpx(fs.readFileSync(path.join(dir, f), 'utf8'));
  return planner.prepare({ id: f, label: f.replace(/^basmy_|\.gpx$/g, '').toUpperCase(), lines, stops });
});

let fail = 0;
const ok = (c, m) => { if (!c) fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const stop = (label, name) => routes.find(r => r.label === label).stops.find(s => s.name === name);

ok(routes.length === 8, 'loaded 8 routes');
ok(routes.every(r => r.loop), 'all routes are loops');

// One bus: S01 from KK Sentral to UMS-side stop, walking only a few metres
const s01 = routes.find(r => r.label === 'S01');
const a = s01.stops[0], b = s01.stops[10];
let t = planner.plan(routes, a, b, 100);
ok(t && !t.walkOnly && t.legs.some(l => l.type === 'ride'), 'a trip between two stops of one bus exists');
ok(t.changes === 0 || t.changes >= 0, 'changes counted (' + t.changes + ')');

// Every leg is consistent: walks are within the limit, rides go forward along the route
for (const walk of [100, 300, 800]) {
  let trips = 0, bad = 0, noRoute = 0;
  for (let n = 0; n < 400; n++) {
    const ra = routes[(n * 7) % 8].stops, rb = routes[(n * 3 + 1) % 8].stops;
    const from = ra[(n * 5) % ra.length], to = rb[(n * 11 + 3) % rb.length];
    const r = planner.plan(routes, from, to, walk);
    if (!r) { noRoute++; continue; }
    trips++;
    const rides = r.legs.filter(l => l.type === 'ride');
    if (!r.walkOnly) {
      if (!rides.length || rides.some(l => l.stops < 1 || l.metres <= 0 || l.path.length < 2)) bad++;
      const lastIdx = r.legs.length - 1;   // first and last walks may be up to twice the limit (a bus's closest stop); walks between buses stay within it
      if (r.legs.some((l, k) => l.type === 'walk' && l.metres > ((k === 0 || k === lastIdx) ? 2 * walk : walk) + 1e-6)) bad++;
      if (r.legs[0].type !== 'walk' || r.legs[r.legs.length - 1].type !== 'walk') bad++;
      for (let k = 1; k < r.legs.length; k++) if (r.legs[k].type === 'ride' && r.legs[k - 1].type === 'ride' && planner.metres(r.legs[k - 1].toStop, r.legs[k].fromStop) > 1) bad++;   // changing buses at the very same spot has no walk
    }
  }
  ok(bad === 0, `walk ${walk} m: ${trips} trips consistent, ${noRoute} with no route`);
}

// A wider walking distance never makes a trip worse (same or fewer minutes of effort is not guaranteed,
// but a trip that existed must still exist)
let lost = 0;
for (let n = 0; n < 200; n++) {
  const ra = routes[n % 8].stops, rb = routes[(n * 5 + 2) % 8].stops;
  const from = ra[(n * 3) % ra.length], to = rb[(n * 7) % rb.length];
  if (planner.plan(routes, from, to, 100) && !planner.plan(routes, from, to, 800)) lost++;
}
ok(lost === 0, 'a wider walking distance never loses a trip');

// Two points very close: just walk
const close = planner.plan(routes, { lat: s01.stops[0].lat, lon: s01.stops[0].lon }, { lat: s01.stops[0].lat + 0.0005, lon: s01.stops[0].lon }, 300);
ok(close && close.walkOnly, 'two points 55 m apart: walk');

// Far from every bus: no trip
ok(planner.plan(routes, { lat: 5.5, lon: 116.5 }, s01.stops[3], 300) === null, 'a start far from every stop gives no trip');

// Loop wrap: from the last stop to the first stop rides the end of the loop
const last = s01.stops[s01.stops.length - 1];
t = planner.plan([s01], last, s01.stops[6], 5);
const wrap = t && t.legs.find(l => l.type === 'ride');
ok(wrap && wrap.metres > 0 && wrap.fromStop.along > wrap.toStop.along, 'a ride can carry on past the end of a loop (' + (wrap && wrap.stops) + ' stops)');

// Change of bus: find a pair that needs one
let needsChange = 0;
for (const ra of routes) for (const rb of routes) {
  if (ra === rb) continue;
  const r = planner.plan(routes, ra.stops[2], rb.stops[rb.stops.length - 3], 150);
  if (r && r.changes >= 1) needsChange++;
}
console.log('pairs that need a change of bus:', needsChange);
ok(needsChange >= 1, 'some trips use a change of bus');

// Print an example
const ex = planner.plan(routes, stop('S01', 'KK Sentral'), s01.stops[15], 300);
console.log(JSON.stringify(ex.legs.map(l => l.type === 'ride' ? `${l.label} ${l.fromStop.name} -> ${l.toStop.name} (${l.stops} stops, ${Math.round(l.metres)} m)` : `walk ${Math.round(l.metres)} m`)), ex.minutes + ' min');

// The stop nearest B wins over riding on to a farther stop: 1 Borneo to SICC by S04 ends at Pelabuhan Lama, not Tamu KPD
{
  const s04 = routes.find(r => r.label === 'S04');
  const sicc = routes.flatMap(r => r.stops).find(s => s.name === 'SICC');
  const from = s04.stops.find(s => /1 Borneo/.test(s.name));
  const t = planner.plan([s04], from, sicc, 1500);
  const ride = t && t.legs.find(l => l.type === 'ride');
  ok(ride && ride.toStop.name === 'Pelabuhan Lama', 'S04 to SICC gets off at the closest stop (Pelabuhan Lama)');
}


// A bus whose closest stop is just outside the walking limit still counts: Alamesra I to SICC at 300 m is one bus, not two
{
  const al = routes.flatMap(r => r.stops).find(s => s.name === 'Alamesra I');
  const sicc = routes.flatMap(r => r.stops).find(s => s.name === 'SICC');
  const t = planner.plan(routes, al, sicc, 300);
  ok(t && t.changes === 0, 'Alamesra I to SICC needs no change of bus');
}


// Alternatives: Alamesra I to SICC lists S02 and S04; direct-only never changes buses
{
  const al = routes.flatMap(r => r.stops).find(s => s.name === 'Alamesra I');
  const sicc = routes.flatMap(r => r.stops).find(s => s.name === 'SICC');
  const buses = t => t.legs.filter(l => l.type === 'ride').map(l => l.label).join('+');
  const alts = planner.planAlternatives(routes, al, sicc, 300);
  ok(alts.length >= 2 && alts[0].cost <= alts[1].cost, 'alternatives are listed cheapest first (' + alts.map(buses) + ')');
  ok(alts.some(t => buses(t) === 'S04'), 'S04 is listed as an alternative');
  ok(new Set(alts.map(buses)).size === alts.length, 'no duplicate alternatives');
  ok(planner.planAlternatives(routes, al, sicc, 300, { noChange: true }).every(t => t.changes === 0), 'direct only: no changes');
}


// Riding past the end of a loop (the bus goes back to its terminal and may wait) comes last
{
  const all = routes.flatMap(r => r.stops);
  const sul = all.find(s => s.name === '1 Sulaman'), sicc = all.find(s => s.name === 'SICC');
  const alts = planner.planAlternatives(routes, sul, sicc, 300);
  ok(alts.length >= 2 && !alts[0].legs.some(l => l.passesTerminal), '1 Sulaman to SICC: best trip does not go round via the terminal');
  ok(alts.filter(t => t.legs.some(l => l.passesTerminal)).every(t => t.cost > alts[0].cost), 'trips via the terminal rank below it');
}


// The closest stop is where you board: a point between Alamesra I and Opp. 1 Borneo (closer to Alamesra I) boards at Alamesra I
{
  const A = { lat: 6.03363, lon: 116.13022 };
  const sicc = routes.flatMap(r => r.stops).find(s => s.name === 'SICC');
  const t = planner.planAlternatives(routes, A, sicc, 300)[0];
  const first = t.legs.find(l => l.type === 'ride');
  ok(first.fromStop.name === 'Alamesra I', 'boards at the closest stop (Alamesra I), got ' + first.fromStop.name);
}


// Ranking: fewest changes of bus first, then the cheapest; every bus's direct trip is found
{
  const all = routes.flatMap(r => r.stops);
  const a = all.find(s => s.name === 'Pekan Manggatal'), z = all.find(s => s.name === 'Luyang Plaza');
  const alts = planner.planAlternatives(routes, a, z, 300);
  let sorted = true;
  const back = t => t.legs.some(l => l.passesTerminal) ? 1 : 0;
  for (let i = 1; i < alts.length; i++) {
    const p = alts[i - 1], q = alts[i];
    if (q.changes < p.changes || (q.changes === p.changes && (back(q) < back(p) || (back(q) === back(p) && q.cost < p.cost)))) sorted = false;
  }
  ok(alts.length >= 2 && sorted, 'alternatives are ranked by changes, then going back round the loop last, then cost (' + alts.map(t => t.changes).join(',') + ')');
  const al = all.find(s => s.name === 'Alamesra I'), sicc = all.find(s => s.name === 'SICC');
  const direct = planner.planAlternatives(routes, al, sicc, 300).filter(t => t.changes === 0).length;
  ok(direct >= 2 && planner.planAlternatives(routes, al, sicc, 300)[0].changes === 0, 'direct trips come first (' + direct + ' direct)');
}


// Among trips with the same number of changes, one that goes back round the loop is listed after one that does not
{
  const all = routes.flatMap(r => r.stops);
  const al = all.find(s => s.name === 'Alamesra I'), sicc = all.find(s => s.name === 'SICC');
  const alts = planner.planAlternatives(routes, al, sicc, 300).filter(t => t.changes === 0);
  const flags = alts.map(t => t.legs.some(l => l.passesTerminal));
  ok(flags.includes(true) && flags.indexOf(true) > flags.lastIndexOf(false), 'direct trips going back round the loop come last (' + flags.join(',') + ')');
}


// Buses that stop anywhere along the road (KK Local): boarded at the roadside, changed only at a stop of a stops-only bus
{
  const localDir = path.join(__dirname, '..', 'Data', 'gpx', 'kk_local_buses');
  const local = fs.readdirSync(localDir).filter(f => f.endsWith('.gpx')).sort().map(f => {
    const { lines, stops } = readGpx(fs.readFileSync(path.join(localDir, f), 'utf8'));
    return planner.prepare({ id: f, label: f.replace(/\.gpx$/, ''), lines, stops, flagDown: true });
  });
  const mixed = [...routes, ...local];
  ok(local.length === 11 && local.every(r => r.flag && r.stops.some(s => s.virtual)), 'KK Local routes get roadside points');
  const inanam = local.find(r => r.label.startsWith('kk_local_4_'));
  const at = f => { const s = inanam.stops[Math.floor(inanam.stops.length * f)]; return { lat: s.lat + 0.0002, lon: s.lon + 0.0002 }; };
  const t = planner.planAlternatives(mixed, at(0.15), at(0.3), 300);
  ok(t.some(x => x.changes === 0 && x.legs.some(l => l.flag)), 'a trip along a KK Local road is offered as one ride boarded at the roadside');
  ok(t[0].changes === 0 && !t[0].legs.some(l => l.flag), 'a timetabled bus on the same road ranks above a no-timetable KK Local bus');
  const stopsOnly = routes.flatMap(r => r.stops);
  let changes = 0, bad = 0;
  for (let k = 0; k < 30; k++) {
    const pick = (list) => { const r = list[(k * 7 + 3) % list.length]; const s = r.stops[(k * 53) % r.stops.length]; return { lat: s.lat + 0.0001, lon: s.lon }; };
    for (const trip of planner.planAlternatives(mixed, pick(local), pick(mixed), 300)) {
      const rides = trip.legs.filter(l => l.type === 'ride');
      for (let i = 1; i < rides.length; i++) {
        if (!rides[i].flag && !rides[i - 1].flag) continue;
        changes++;
        if (Math.min(...stopsOnly.map(s => planner.metres(s, rides[i].fromStop))) > 60) bad++;
      }
    }
  }
  ok(bad === 0, `every change to or from a KK Local bus is at a stops-only bus stop (${changes} checked)`);
}


// A trip never gets back on a bus it has already left, and uses no bus twice
{
  const all = [...routes];
  let trips = 0, repeats = 0;
  for (let k = 0; k < 60; k++) {
    const pick = n => { const r = all[(k * n + 1) % all.length]; const s = r.stops[(k * 17 * n) % r.stops.length]; return { lat: s.lat + 0.0001, lon: s.lon }; };
    for (const t of planner.planAlternatives(all, pick(3), pick(5), 300)) {
      trips++;
      const buses = t.legs.filter(l => l.type === 'ride').map(l => l.label);
      if (new Set(buses).size !== buses.length) repeats++;
    }
  }
  ok(trips > 30 && repeats === 0, `no trip uses the same bus twice (${trips} trips checked)`);
}


// Trips with more than 2 changes are left out when something simpler exists
{
  const all = routes.flatMap(r => r.stops);
  let mixedUp = 0;
  for (let k = 0; k < 40; k++) {
    const a = all[(k * 31) % all.length], b = all[(k * 57 + 11) % all.length];
    const alts = planner.planAlternatives(routes, a, b, 300);
    if (alts.some(t => t.changes <= 2) && alts.some(t => t.changes > 2)) mixedUp++;
  }
  ok(mixedUp === 0, 'trips with 3+ changes are hidden when 0-2 change trips exist');
}


// When a trip changes buses, no ride in it is a short hop (that bit is walked instead)
{
  const all = [...routes];
  let trips = 0, short = 0;
  for (let k = 0; k < 60; k++) {
    const pick = n => { const r = all[(k * n + 2) % all.length]; const s = r.stops[(k * 13 * n) % r.stops.length]; return { lat: s.lat + 0.0001, lon: s.lon }; };
    for (const t of planner.planAlternatives(all, pick(3), pick(7), 300)) {
      if (t.changes === 0) continue;
      trips++;
      if (t.legs.some(l => l.type === 'ride' && l.metres < 1500)) short++;
    }
  }
  ok(trips > 10 && short === 0, `no ride under 1.5 km in a trip with changes (${trips} trips checked)`);
}


// With short hops allowed, short rides come back (the option for people with heavy bags)
{
  const all = [...routes];
  let short = 0;
  for (let k = 0; k < 60; k++) {
    const pick = n => { const r = all[(k * n + 2) % all.length]; const s = r.stops[(k * 13 * n) % r.stops.length]; return { lat: s.lat + 0.0001, lon: s.lon }; };
    for (const t of planner.planAlternatives(all, pick(3), pick(7), 300, { shortHops: true }))
      if (t.changes > 0 && t.legs.some(l => l.type === 'ride' && l.metres < 1500)) short++;
  }
  ok(short > 0, `shortHops allows rides under 1.5 km (${short} found)`);
}

console.log('failures', fail);
process.exit(fail ? 1 : 0);
