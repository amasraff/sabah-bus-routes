'use strict';
// Run with: node tests/walk_test.js  (checks the walking-streets finder and its use in the trip planner)
const fs = require('fs');
const path = require('path');
const walkStreets = require('../js/walk.js');
const planner = require('../js/planner.js');

let fail = 0;
const ok = (c, m) => { if (!c) fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };

// Tiny made-up town: a street going east along lat 6.0 (lon 116.000 to 116.010) and a street going north from its east end.
// There is no street between the two ends of the "U" so a straight-line shortcut is not walkable.
const S = 100000;
const pts = [[600000, 11600000], [600000, 11600500], [600000, 11601000], [600500, 11601000], [601000, 11601000], [601000, 11600000]];
const nodes = []; let pa = 0, po = 0;
pts.forEach(([la, lo]) => { nodes.push(la - pa, lo - po); pa = la; po = lo; });
const edges = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1];   // 0-1, 1-2, 2-3, 3-4, 4-5 (delta coded: a minus the last a, then b minus a)
const g = walkStreets.create({ v: 1, scale: S, nodes, edges });
const P = (la, lo) => ({ lat: la, lon: lo });
const straight = (a, b) => planner.metres(a, b);

const start = P(6.0, 116.0), end = P(6.01, 116.0);   // 1.1 km apart in a straight line, but the road goes round the U
const d = g.walk(start, end, 5000);
ok(Math.abs(straight(start, end) - 1105) < 20, 'straight line is about 1.1 km');
ok(d > 3000 && d < 3400, 'street walk goes round the U: ' + Math.round(d) + ' m');
ok(g.walk(start, end, 1500) === Infinity, 'no street route within the limit gives Infinity');
const line = g.path(start, end, 5000);
ok(line && line.length >= 6 && line[0][0] === 6.0 && line[line.length - 1][0] === 6.01, 'path runs from A to B along the corners');
ok(g.walk(P(6.0, 116.0), P(6.0, 116.005), 1000) > 540 && g.walk(P(6.0, 116.0), P(6.0, 116.005), 1000) < 570, 'along one street: about 555 m');
const far = P(6.05, 116.05);
ok(Math.abs(g.walk(start, far, 20000) - straight(start, far)) < 1, 'a point far from any street is walked in a straight line');
ok(g.walk(P(6.0, 116.0), P(6.0004, 116.0), 1000) < 60, 'a point next to the start (not on the street) is close');

// The planner: stop X is 110 m away in a straight line but about 3.3 km on foot; stop Y is 280 m along the street.
const bus = (id, label, lines, stops) => planner.prepare({ id, label, lines, stops });
const lineA = [[6.0, 116.0], [6.0, 116.01], [6.01, 116.01], [6.01, 116.0]];
const route = bus(0, 'T1', [lineA], [
  { name: 'Y', lat: 6.0, lon: 116.0025 }, { name: 'M', lat: 6.0, lon: 116.01 }, { name: 'X', lat: 6.01, lon: 116.0 }]);
const from = P(6.0, 116.0), to = P(6.0, 116.0095);
const flat = planner.plan([route], from, to, 300);
const real = planner.plan([route], from, to, 300, { walker: g });
ok(flat && !flat.walkOnly, 'without streets a trip is found');
ok(real && !real.walkOnly && real.legs[0].path && real.legs[0].path.length >= 2, 'with streets a trip is found and the walk has a drawn path');
ok(Math.abs(real.legs[0].metres - 278) < 25, 'first walk follows the street: ' + Math.round(real.legs[0].metres) + ' m');
// A stop that is 1.1 km away by air but 3.3 km on foot is not reachable with a 1.5 km walking limit
const far2 = bus(0, 'T2', [lineA], [{ name: 'X', lat: 6.01, lon: 116.0 }, { name: 'M', lat: 6.0, lon: 116.01 }]);
ok(planner.plan([far2], from, P(6.0, 116.0095), 1500) !== null, 'straight lines: that stop looks reachable');
const noX = planner.plan([far2], from, P(6.0, 116.0095), 1500, { walker: g });
ok(!noX || noX.legs[0].metres < 1500, 'along streets: that stop is not used as a short walk');

// Real data: the Kota Kinabalu file loads and finds sensible walks
const file = path.join(__dirname, '..', 'Data', 'walk', 'kota-kinabalu.json');
if (fs.existsSync(file)) {
  const kk = walkStreets.create(JSON.parse(fs.readFileSync(file, 'utf8')));
  const A = P(5.9804, 116.0735), B = P(5.9850, 116.0780);
  const w = kk.walk(A, B, 3000);
  ok(w >= straight(A, B) && w < straight(A, B) * 2.5, 'real streets: ' + Math.round(w) + ' m on foot vs ' + Math.round(straight(A, B)) + ' m straight');
  ok(kk.walk(A, B, 3000) === w && kk.path(A, B, 3000).length > 3, 'real path has several points');
}
console.log(fail ? 'failures ' + fail : 'all good');
process.exit(fail ? 1 : 0);
