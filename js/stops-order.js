'use strict';

// Puts bus stops in the order the bus reaches them along its route.
// Used by the site (script.js) and by the Action that fills in "stops" (.github/scripts/sync_stops.js),
// so the numbers on the map always match the list on the card.
(function (root) {
  // lines: list of lists of [lat, lon]; stops: list of { name, lat, lon }
  // Returns the stops sorted by distance along the route, each with "along" in metres.
  // A stop goes to the closest part of the route; a stop at the start of a loop comes first.
  // A name used twice (one stop on each pass of the same road) takes the first pass, then the next.
  // A name used once, at a place the route passes twice, takes the first pass that comes after the
  // stop listed just before it in the GPX file (so list it after the stops that come before it).
  function orderStops(lines, stops) {
    const pts = lines.flat();
    if (pts.length < 2) return stops.map((s, i) => ({ ...s, along: i }));

    const kx = 111320 * Math.cos((pts[0][0] * Math.PI) / 180);
    const ky = 110574;
    const proj = (lat, lon) => [lon * kx, lat * ky];
    const P = pts.map(p => proj(p[0], p[1]));
    const cum = [0];
    for (let i = 1; i < P.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    }

    // On a loop the start and the end are the same place: a stop there comes first
    const total = cum[cum.length - 1];
    const isLoop = Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 25;

    const seen = {};   // how many stops with this name came before (a name used twice means two passes)
    const uses = {};   // how many stops have each name
    for (const s of stops) uses[s.name] = (uses[s.name] || 0) + 1;
    let prev = -1;     // where the stop listed before this one is along the route
    const placed = stops.map((s, order) => {
      const q = proj(s.lat, s.lon);
      const near = [];
      let best = Infinity;
      for (let k = 0; k < P.length - 1; k++) {
        const dx = P[k + 1][0] - P[k][0];
        const dy = P[k + 1][1] - P[k][1];
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, ((q[0] - P[k][0]) * dx + (q[1] - P[k][1]) * dy) / len2)) : 0;
        const d = Math.hypot(q[0] - (P[k][0] + t * dx), q[1] - (P[k][1] + t * dy));
        near.push({ d, along: cum[k] + t * Math.sqrt(len2) });
        if (d < best) best = d;
      }
      // Each time the route passes the stop (within 2 m of the closest point) is one "pass"
      const close = near.filter(n => n.d <= best + 2).sort((a, b) => a.along - b.along);
      const passes = [];
      for (const n of close) {
        const last = passes[passes.length - 1];
        if (last && n.along - last.along < 100) { if (n.d < last.d - 1e-9) passes[passes.length - 1] = n; }
        else passes.push(n);
      }
      const occurrence = seen[s.name] = (seen[s.name] === undefined ? 0 : seen[s.name] + 1);
      let pass = passes[Math.min(occurrence, passes.length - 1)];
      if (uses[s.name] === 1 && passes.length > 1) pass = passes.find(n => n.along >= prev - 1) || pass;
      let along = pass.along;
      if (isLoop && total - along < 30) along = 0;
      prev = along;
      return { ...s, along, order };
    });
    return placed.sort((a, b) => a.along - b.along || a.order - b.order);
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { orderStops };
  else root.orderStops = orderStops;
})(typeof window !== 'undefined' ? window : globalThis);
