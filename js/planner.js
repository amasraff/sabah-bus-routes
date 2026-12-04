'use strict';

// Trip planner: finds the buses to take (and where to change) between two points.
// It only uses what the site already has: each bus's route line and its stops in order.
// Used by the site (script.js) and tested in Node (tests/planner_test.js).
(function (root) {
  const SAME_SPOT = 15;     // metres: stops this close to the closest one are the same stop (or its twin on the other side)
  const WALK_COST = 4;      // walking counts 4x riding (metres), so the stop nearest B wins over riding on to a farther one
  const BOARD_COST = 1200;  // each time a bus is boarded counts as this many metres (waiting)
  const BUS_M_PER_MIN = 300;   // about 18 km/h, for the rough time estimate only
  const WALK_M_PER_MIN = 80;
  // Riding on past the end of a loop means the bus goes back to its terminal first and may wait there before it sets off again
  const LAYOVER_COST = 6000;   // counts as this many metres of riding, so such trips come last
  const LAYOVER_MIN = 10;      // minutes added to the rough time

  const orderStops = root.orderStops || (typeof require === 'function' ? require('./stops-order.js').orderStops : null);

  function metres(a, b) {
    const dy = (a.lat - b.lat) * 110574;
    const dx = (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
    return Math.hypot(dx, dy);
  }

  // bus: { id, label, lines: [[lat, lon]...], stops: [{ name, lat, lon }...] }
  // Returns the route with its stops in the order the bus reaches them.
  function prepare(bus) {
    const pts = bus.lines.flat();
    const kx = 111320 * Math.cos((pts[0][0] * Math.PI) / 180);
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot((pts[i][1] - pts[i - 1][1]) * kx, (pts[i][0] - pts[i - 1][0]) * 110574));
    }
    const total = cum[cum.length - 1];
    const first = { lat: pts[0][0], lon: pts[0][1] };
    const last = { lat: pts[pts.length - 1][0], lon: pts[pts.length - 1][1] };
    return {
      id: bus.id,
      label: bus.label,
      pts, cum, total,
      loop: metres(first, last) < 60,       // a loop carries on from its end back to its start
      stops: orderStops(bus.lines, bus.stops),
    };
  }

  // Distance the bus travels from stop i to stop j (j is later on the route, or earlier on a loop)
  function rideMetres(r, i, j) {
    const d = r.stops[j].along - r.stops[i].along;
    return d >= 0 ? d : d + r.total;
  }

  // The part of the route between two distances along it, as [lat, lon] points
  function routeSlice(r, from, to) {
    const at = d => {
      let k = 0;
      while (k < r.cum.length - 2 && r.cum[k + 1] < d) k++;
      const len = r.cum[k + 1] - r.cum[k];
      const t = len ? Math.max(0, Math.min(1, (d - r.cum[k]) / len)) : 0;
      return [r.pts[k][0] + t * (r.pts[k + 1][0] - r.pts[k][0]), r.pts[k][1] + t * (r.pts[k + 1][1] - r.pts[k][1])];
    };
    const part = (a, b) => {
      const mid = [];
      for (let k = 0; k < r.cum.length; k++) if (r.cum[k] > a && r.cum[k] < b) mid.push(r.pts[k]);
      return [at(a), ...mid, at(b)];
    };
    if (to >= from) return part(from, to);
    return [...part(from, r.total), ...part(0, to)];     // carries on past the end of a loop
  }

  // routes: from prepare(); from / to: { lat, lon }; walk: the most the rider will walk at once (metres)
  // Returns { legs, minutes, walkOnly } or null when no way was found.
  function plan(routes, from, to, walk, opts = {}) {
    const ban = opts.ban || new Set();   // route numbers that may not be used
    const noChange = !!opts.noChange;     // true: direct trips only
    const direct = metres(from, to);
    const nodes = new Map();           // key -> { cost, prev, info }
    const queue = [];                  // simple binary-free queue; the graph is small
    const key = (b, i, f) => `${b}:${i}:${f}`;

    function relax(k, cost, prev, info) {
      const old = nodes.get(k);
      if (!old || cost < old.cost - 1e-9) { nodes.set(k, { cost, prev, info }); queue.push(k); }
    }

    // The first and last walk go to a bus's closest stop to A or B (stops at the same spot count as one), never to a
    // farther stop to save riding. The walking limit is firm, except that this closest stop may be up to twice as far.
    const closest = (p) => routes.map(r => Math.min(...r.stops.map(s => metres(p, s))));
    const nearA = closest(from), nearB = closest(to);
    const canWalk = (d, near) => d <= near + SAME_SPOT && d <= walk * 2;

    // Start: walk from "from" to a stop and board
    routes.forEach((r, b) => r.stops.forEach((s, i) => {
      const d = metres(from, s);
      if (!ban.has(b) && canWalk(d, nearA[b])) relax(key(b, i, 1), WALK_COST * d + BOARD_COST, null, { type: 'start', b, i, walk: d });
    }));

    let best = null;
    // Dijkstra with a plain array queue (a few hundred nodes at most)
    const done = new Set();
    while (queue.length) {
      let qi = 0;
      for (let k = 1; k < queue.length; k++) if (nodes.get(queue[k]).cost < nodes.get(queue[qi]).cost) qi = k;
      const k = queue.splice(qi, 1)[0];
      if (done.has(k)) continue;
      done.add(k);
      const node = nodes.get(k);
      const [b, i, f] = k.split(':').map(Number);
      const r = routes[b];
      const n = r.stops.length;

      // Ride to the next stop
      const j = i + 1 < n ? i + 1 : (r.loop ? 0 : -1);
      if (j >= 0) relax(key(b, j, 0), node.cost + rideMetres(r, i, j) + (j < i ? LAYOVER_COST : 0), k, { type: 'ride', b, i, j });

      if (f === 0) {
        // Get off here and walk to B
        const dEnd = metres(r.stops[i], to);
        if (canWalk(dEnd, nearB[b])) {
          const total = node.cost + WALK_COST * dEnd;
          if (!best || total < best.cost) best = { cost: total, k, dEnd };
        }
        // Get off here and board another bus at a stop within walking distance
        routes.forEach((r2, b2) => {
          if (b2 === b || ban.has(b2) || noChange) return;
          r2.stops.forEach((s2, i2) => {
            const d = metres(r.stops[i], s2);
            if (d <= walk) relax(key(b2, i2, 1), node.cost + WALK_COST * d + BOARD_COST, k, { type: 'change', b, i, b2, i2, walk: d });
          });
        });
      }
    }

    const walkCost = direct <= walk ? WALK_COST * direct : Infinity;
    if (!best && walkCost === Infinity) return null;
    if (walkCost <= (best ? best.cost : Infinity)) {
      return { walkOnly: true, cost: walkCost, legs: [{ type: 'walk', from, to, metres: direct }], minutes: Math.round(direct / WALK_M_PER_MIN) };
    }

    // Rebuild the trip from the end back to the start
    const chain = [];
    for (let k = best.k; k; k = nodes.get(k).prev) chain.unshift(nodes.get(k));
    const legs = [];
    let ride = null;
    const flush = () => { if (ride) { legs.push(ride); ride = null; } };
    for (const step of chain) {
      const info = step.info;
      if (info.type === 'start') {
        legs.push({ type: 'walk', from, to: routes[info.b].stops[info.i], metres: info.walk });
        ride = { type: 'ride', bus: routes[info.b].id, label: routes[info.b].label, b: info.b, from: info.i, to: info.i, metres: 0, stops: 0 };
      } else if (info.type === 'ride') {
        ride.to = info.j;
        ride.metres += rideMetres(routes[info.b], info.i, info.j);
        if (info.j < info.i) ride.passesTerminal = true;
        ride.stops += 1;
      } else {   // change
        flush();
        if (info.walk > 0) legs.push({ type: 'walk', from: routes[info.b].stops[info.i], to: routes[info.b2].stops[info.i2], metres: info.walk });
        ride = { type: 'ride', bus: routes[info.b2].id, label: routes[info.b2].label, b: info.b2, from: info.i2, to: info.i2, metres: 0, stops: 0 };
      }
    }
    flush();
    legs.push({ type: 'walk', from: routes[legs[legs.length - 1].b].stops[legs[legs.length - 1].to], to, metres: best.dEnd });

    for (const leg of legs) {
      if (leg.type !== 'ride') continue;
      const r = routes[leg.b];
      leg.fromStop = r.stops[leg.from];
      leg.toStop = r.stops[leg.to];
      leg.path = routeSlice(r, leg.fromStop.along, leg.toStop.along);
    }
    const rideM = legs.filter(l => l.type === 'ride').reduce((s, l) => s + l.metres, 0);
    const walkM = legs.filter(l => l.type === 'walk').reduce((s, l) => s + l.metres, 0);
    return {
      walkOnly: false,
      cost: best.cost,
      legs,
      changes: legs.filter(l => l.type === 'ride').length - 1,
      minutes: Math.round(rideM / BUS_M_PER_MIN + walkM / WALK_M_PER_MIN) + (legs.some(l => l.passesTerminal) ? LAYOVER_MIN : 0),
    };
  }

  // The best trip first, then other trips that use different buses (best of each, cheapest first)
  function planAlternatives(routes, from, to, walk, opts = {}, max = 5) {
    const found = new Map();            // buses used -> trip
    const tried = new Set();
    const queue = [new Set()];
    // Every single bus on its own, so the direct trips are all found
    routes.forEach((r, b) => queue.push(new Set(routes.map((_, k) => k).filter(k => k !== b))));
    let guard = 0;
    while (queue.length && guard++ < 60) {
      const ban = queue.shift();
      const id = [...ban].sort().join(',');
      if (tried.has(id)) continue;
      tried.add(id);
      const t = plan(routes, from, to, walk, { ...opts, ban });
      if (!t) continue;
      if (t.walkOnly) { if (!ban.size) return [t]; continue; }
      const sig = t.legs.filter(l => l.type === 'ride').map(l => l.label).join(' > ');
      if (!found.has(sig) || t.cost < found.get(sig).cost) found.set(sig, t);
      if (ban.size < 2) for (const l of t.legs) if (l.type === 'ride') queue.push(new Set([...ban, l.b]));
    }
    // Fewest changes of bus first; among those, trips that stay on the way come before trips that go back round the loop
    // (past its end); then the cheapest
    const backRound = t => t.legs.some(l => l.passesTerminal) ? 1 : 0;
    return [...found.values()].sort((a, b) => a.changes - b.changes || backRound(a) - backRound(b) || a.cost - b.cost).slice(0, max);
  }

  const api = { prepare, plan, planAlternatives, routeSlice, metres };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.tripPlanner = api;
})(typeof window !== 'undefined' ? window : globalThis);
