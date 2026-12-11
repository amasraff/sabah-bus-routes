'use strict';

// Trip planner: finds the buses to take (and where to change) between two points.
// It only uses what the site already has: each bus's route line and its stops in order.
// Used by the site (script.js) and tested in Node (tests/planner_test.js).
(function (root) {
  const SAME_SPOT = 15;     // metres: stops this close to the closest one are the same stop (or its twin on the other side)
  const WALK_COST = 4;      // walking counts 4x riding (metres), so the stop nearest B wins over riding on to a farther one
  const BOARD_COST = 1200;  // each time a bus is boarded counts as this many metres (waiting)
  const FLAG_WAIT_COST = 5000;   // extra for a bus with no timetable (flag-down): can wait a long time, so it ranks below a timetabled bus unless it is clearly better
  const BUS_M_PER_MIN = 300;   // about 18 km/h, for the rough time estimate only
  const WALK_M_PER_MIN = 80;
  // Riding on past the end of a loop means the bus goes back to its terminal first and may wait there before it sets off again
  const LAYOVER_COST = 6000;   // counts as this many metres of riding, so such trips come last
  const LAYOVER_MIN = 10;      // minutes added to the rough time
  // Buses that stop anywhere along the road (no fixed stops): the route is cut into points this far apart, and the rider
  // is sent to the roadside there. They can only be joined or left at a stop of a stops-only bus (a "hub").
  const MIN_LEG = 1500;        // metres: when a trip changes buses, no ride in it is shorter than this (walk that bit instead)
  const MAX_CHANGES = 2;       // trips with more changes of bus than this are only shown when nothing simpler exists
  const FLAG_SPACING = 100;    // metres between roadside points
  const FLAG_TOL = 30;         // metres: roadside points this close to the closest one count as the same place (the road's other side)
  const CHANGE_WALK_MAX = 1200;   // metres: walking between two buses is searched along streets up to this far (keeps planning quick)
  const HUB_RADIUS = 60;       // metres: a roadside point this close to a bus stop is that stop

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
    let stops = orderStops(bus.lines, bus.stops || []);
    if (bus.flagDown) {
      // Roadside points along the whole route, with any named places (start, destination) among them
      const roadside = [];
      for (let d = 0; d <= total; d += FLAG_SPACING) {
        let k = 0;
        while (k < cum.length - 2 && cum[k + 1] < d) k++;
        const len = cum[k + 1] - cum[k];
        const t = len ? Math.max(0, Math.min(1, (d - cum[k]) / len)) : 0;
        roadside.push({ name: 'Roadside', virtual: true, along: d,
          lat: pts[k][0] + t * (pts[k + 1][0] - pts[k][0]), lon: pts[k][1] + t * (pts[k + 1][1] - pts[k][1]) });
      }
      stops = [...stops, ...roadside].sort((a, b) => a.along - b.along);
    }
    return {
      id: bus.id,
      label: bus.label,
      flag: !!bus.flagDown,
      pts, cum, total,
      loop: metres(first, last) < 60,       // a loop carries on from its end back to its start
      stops,
    };
  }

  // Where a flag-down bus can be joined or left: at the stops of stops-only buses. Worked out once per set of routes.
  const hubCache = new WeakMap();
  function hubsOf(routes) {
    if (hubCache.has(routes)) return hubCache.get(routes);
    const centres = [];                       // places where a stops-only bus stops
    routes.forEach(r => { if (!r.flag) r.stops.forEach(s => { if (!centres.some(c => metres(c, s) < 40)) centres.push({ lat: s.lat, lon: s.lon }); }); });
    const members = centres.map(() => []);    // hub -> [{ b, i }]
    const hubAt = routes.map(() => []);       // route -> stop -> hub (or -1)
    routes.forEach((r, b) => {
      r.stops.forEach((s, i) => {
        let best = -1, dist = r.flag ? HUB_RADIUS : 40;
        centres.forEach((c, h) => { const d = metres(c, s); if (d < dist) { dist = d; best = h; } });
        hubAt[b][i] = best;
        if (best >= 0) members[best].push({ b, i });
      });
    });
    const hubs = { hubAt, members };
    hubCache.set(routes, hubs);
    return hubs;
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
    const minLeg = opts.shortHops ? 0 : MIN_LEG;   // shortHops: allow rides under 1.5 km (e.g. for heavy bags)
    // Walking distances: along streets when a walker (js/walk.js) is given, else straight lines. Infinity = too far / no way.
    const walker = opts.walker || null;
    const wd = (p, q, limit) => {
      if (!walker) return metres(p, q);
      return metres(p, q) > limit ? Infinity : walker.walk(p, q, limit);
    };
    const direct = wd(to, from, walk);
    const nodes = new Map();           // key -> { cost, prev, info }
    const heap = [];                   // binary heap of [cost, key]
    const hubs = hubsOf(routes);
    const key = (b, i, f) => `${b}:${i}:${f}`;

    // used: the buses already taken on the way here, so a trip never gets back on a bus it left
    function relax(k, cost, prev, info, used, rideFrom) {
      const old = nodes.get(k);
      if (!old || cost < old.cost - 1e-9) { nodes.set(k, { cost, prev, info, used, rideFrom }); push(cost, k); }
    }
    function push(cost, k) {
      heap.push([cost, k]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    }
    function pop() {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top[1];
    }

    // The first and last walk go to a bus's closest stop to A or B (stops at the same spot count as one), never to a
    // farther stop to save riding. The walking limit is firm, except that this closest stop may be up to twice as far.
    const closest = (p) => routes.map(r => Math.min(...r.stops.map(s => wd(p, s, walk * 2))));
    const nearA = closest(from), nearB = closest(to);
    const canWalk = (d, near, b) => d <= near + (routes[b].flag ? FLAG_TOL : SAME_SPOT) && d <= walk * 2;

    // Start: walk from "from" to a stop and board
    routes.forEach((r, b) => r.stops.forEach((s, i) => {
      const d = wd(from, s, walk * 2);
      if (!ban.has(b) && canWalk(d, nearA[b], b)) relax(key(b, i, 1), WALK_COST * d + BOARD_COST + (r.flag ? FLAG_WAIT_COST : 0), null, { type: 'start', b, i, walk: d }, [b], i);
    }));

    let best = null;
    const done = new Set();
    while (heap.length) {
      const k = pop();
      if (done.has(k)) continue;
      done.add(k);
      const node = nodes.get(k);
      const [b, i, f] = k.split(':').map(Number);
      const r = routes[b];
      const n = r.stops.length;

      // Ride to the next stop
      const j = i + 1 < n ? i + 1 : (r.loop ? 0 : -1);
      if (j >= 0) relax(key(b, j, 0), node.cost + rideMetres(r, i, j) + (j < i ? LAYOVER_COST : 0), k, { type: 'ride', b, i, j }, node.used, node.rideFrom);

      if (f === 0) {
        // Get off here and walk to B
        const dEnd = wd(to, r.stops[i], walk * 2);
        const rideLen = rideMetres(r, node.rideFrom, i);
        const longEnough = rideLen >= minLeg;   // a short ride is only fine when it is the whole trip
        if (canWalk(dEnd, nearB[b], b) && (longEnough || node.used.length === 1)) {
          const total = node.cost + WALK_COST * dEnd;
          if (!best || total < best.cost) best = { cost: total, k, dEnd };
        }
        // Get off here and board another bus: stops-only buses change at a stop within walking distance;
        // a flag-down bus is joined or left only at a stop of a stops-only bus
        if (!noChange && longEnough) {
          if (!r.flag) {
            routes.forEach((r2, b2) => {
              if (b2 === b || ban.has(b2) || r2.flag || node.used.includes(b2)) return;
              r2.stops.forEach((s2, i2) => {
                const d = wd(r.stops[i], s2, Math.min(walk, CHANGE_WALK_MAX));
                if (d <= walk) relax(key(b2, i2, 1), node.cost + WALK_COST * d + BOARD_COST + (r2.flag ? FLAG_WAIT_COST : 0), k, { type: 'change', b, i, b2, i2, walk: d }, [...node.used, b2], i2);
              });
            });
          }
          const hub = hubs.hubAt[b][i];
          if (hub >= 0) {
            for (const m of hubs.members[hub]) {
              if (m.b === b || ban.has(m.b) || node.used.includes(m.b) || (!r.flag && !routes[m.b].flag)) continue;
              const d = metres(r.stops[i], routes[m.b].stops[m.i]);
              relax(key(m.b, m.i, 1), node.cost + WALK_COST * d + BOARD_COST + (routes[m.b].flag ? FLAG_WAIT_COST : 0), k, { type: 'change', b, i, b2: m.b, i2: m.i, walk: d }, [...node.used, m.b], m.i);
            }
          }
        }
      }
    }

    const walkCost = direct <= walk ? WALK_COST * direct : Infinity;
    if (!best && walkCost === Infinity) return null;
    if (walkCost <= (best ? best.cost : Infinity)) {
      const line = walker ? walker.path(from, to, walk + 10) : null;
      return { walkOnly: true, cost: walkCost, legs: [{ type: 'walk', from, to, metres: direct, ...(line ? { path: line } : {}) }], minutes: Math.round(direct / WALK_M_PER_MIN) };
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
        ride = { type: 'ride', bus: routes[info.b].id, label: routes[info.b].label, b: info.b, flag: routes[info.b].flag, from: info.i, to: info.i, metres: 0, stops: 0 };
      } else if (info.type === 'ride') {
        ride.to = info.j;
        ride.metres += rideMetres(routes[info.b], info.i, info.j);
        if (info.j < info.i) ride.passesTerminal = true;
        ride.stops += 1;
      } else {   // change
        flush();
        if (info.walk > 0) legs.push({ type: 'walk', from: routes[info.b].stops[info.i], to: routes[info.b2].stops[info.i2], metres: info.walk });
        ride = { type: 'ride', bus: routes[info.b2].id, label: routes[info.b2].label, b: info.b2, flag: routes[info.b2].flag, from: info.i2, to: info.i2, metres: 0, stops: 0 };
      }
    }
    flush();
    legs.push({ type: 'walk', from: routes[legs[legs.length - 1].b].stops[legs[legs.length - 1].to], to, metres: best.dEnd });

    if (walker) {
      // The real walking line of each walk, where the streets are known (the straight line is drawn otherwise)
      legs.forEach((leg, n) => {
        if (leg.type !== 'walk') return;
        const lim = Math.max(walk * 2, leg.metres) + 10;
        let line = null;
        if (n === legs.length - 1) { line = walker.path(to, leg.from, lim); if (line) line.reverse(); }
        else if (n === 0) line = walker.path(from, leg.to, lim);
        else line = walker.path(leg.from, leg.to, Math.max(Math.min(walk, CHANGE_WALK_MAX), leg.metres) + 10);
        if (line) leg.path = line;
      });
    }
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
    // More than 2 changes is only offered when there is nothing simpler
    let list = [...found.values()];
    if (list.some(t => t.changes <= MAX_CHANGES)) list = list.filter(t => t.changes <= MAX_CHANGES);
    return list.sort((a, b) => a.changes - b.changes || backRound(a) - backRound(b) || a.cost - b.cost).slice(0, max);
  }

  const api = { prepare, plan, planAlternatives, routeSlice, metres };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.tripPlanner = api;
})(typeof window !== 'undefined' ? window : globalThis);
