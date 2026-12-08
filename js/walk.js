'use strict';

// Walking streets: finds how far a person really walks between two points along streets and paths (not in a straight line).
// Data: Data/walk/<town>.json, built from OpenStreetMap by tools/build_walk.py. (c) OpenStreetMap contributors, ODbL.
// Used by the trip planner (js/trip.js) and tested in Node (tests/walk_test.js).
(function (root) {
  const CELL = 0.0015;        // degrees (about 165 m): size of the squares used to find the street nearest a point
  const MAX_OFF = 150;        // metres: a point further than this from any street is not snapped (straight line is used instead)
  const KEEP = 60;            // searches kept for reuse

  function create(data) {
    const scale = data.scale;
    const n = data.nodes.length / 2;
    const lat = new Float64Array(n), lon = new Float64Array(n);
    let la = 0, lo = 0;
    for (let i = 0; i < n; i++) { la += data.nodes[2 * i]; lo += data.nodes[2 * i + 1]; lat[i] = la / scale; lon[i] = lo / scale; }
    const m = data.edges.length / 2;
    const ea = new Int32Array(m), eb = new Int32Array(m), el = new Float32Array(m);
    let a = 0;
    for (let i = 0; i < m; i++) { a += data.edges[2 * i]; ea[i] = a; eb[i] = a + data.edges[2 * i + 1]; }
    const kx = 111320 * Math.cos((lat[0] * Math.PI) / 180), ky = 110574;
    const dist = (i, j) => Math.hypot((lon[i] - lon[j]) * kx, (lat[i] - lat[j]) * ky);
    for (let i = 0; i < m; i++) el[i] = dist(ea[i], eb[i]);

    // neighbours of each node (compact lists)
    const deg = new Int32Array(n + 1);
    for (let i = 0; i < m; i++) { deg[ea[i] + 1]++; deg[eb[i] + 1]++; }
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    const adjTo = new Int32Array(2 * m), adjLen = new Float32Array(2 * m), fill = deg.slice(0, n);
    for (let i = 0; i < m; i++) {
      adjTo[fill[ea[i]]] = eb[i]; adjLen[fill[ea[i]]++] = el[i];
      adjTo[fill[eb[i]]] = ea[i]; adjLen[fill[eb[i]]++] = el[i];
    }

    // grid of streets
    const grid = new Map();
    const cellKey = (x, y) => x * 100003 + y;
    for (let i = 0; i < m; i++) {
      const x0 = Math.floor(Math.min(lon[ea[i]], lon[eb[i]]) / CELL), x1 = Math.floor(Math.max(lon[ea[i]], lon[eb[i]]) / CELL);
      const y0 = Math.floor(Math.min(lat[ea[i]], lat[eb[i]]) / CELL), y1 = Math.floor(Math.max(lat[ea[i]], lat[eb[i]]) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = cellKey(x, y);
        const list = grid.get(k);
        if (list) list.push(i); else grid.set(k, [i]);
      }
    }

    const snaps = new Map();
    const snapKey = p => p.lat.toFixed(6) + ',' + p.lon.toFixed(6);
    // The street point closest to p: { e, t, off, da, db, lat, lon }, or null when no street is within MAX_OFF
    function snap(p) {
      const key = snapKey(p);
      if (snaps.has(key)) return snaps.get(key);
      const cx = Math.floor(p.lon / CELL), cy = Math.floor(p.lat / CELL);
      let best = null;
      for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
        const list = grid.get(cellKey(x, y));
        if (!list) continue;
        for (const e of list) {
          const i = ea[e], j = eb[e];
          const ax = (lon[i] - p.lon) * kx, ay = (lat[i] - p.lat) * ky, bx = (lon[j] - p.lon) * kx, by = (lat[j] - p.lat) * ky;
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          const t = L === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
          const off = Math.hypot(ax + t * dx, ay + t * dy);
          if (!best || off < best.off) best = { e, t, off };
        }
      }
      if (best && best.off <= MAX_OFF) {
        const len = el[best.e];
        best.da = best.t * len; best.db = (1 - best.t) * len;
        best.lat = lat[ea[best.e]] + best.t * (lat[eb[best.e]] - lat[ea[best.e]]);
        best.lon = lon[ea[best.e]] + best.t * (lon[eb[best.e]] - lon[ea[best.e]]);
      } else best = null;
      snaps.set(key, best);
      return best;
    }

    // Shortest street distances from a snapped point to every node within `limit` metres
    const searches = new Map();
    function search(s, key, limit) {
      const old = searches.get(key);
      if (old && old.limit >= limit) return old;
      const d = new Map(), prev = new Map(), heap = [];
      const push = (c, v) => {
        heap.push([c, v]);
        let i = heap.length - 1;
        while (i > 0) { const q = (i - 1) >> 1; if (heap[q][0] <= heap[i][0]) break; [heap[q], heap[i]] = [heap[i], heap[q]]; i = q; }
      };
      const relax = (v, c, from) => { if (c <= limit && (!d.has(v) || c < d.get(v))) { d.set(v, c); prev.set(v, from); push(c, v); } };
      relax(ea[s.e], s.da, -1);
      relax(eb[s.e], s.db, -1);
      const done = new Set();
      while (heap.length) {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          let i = 0;
          for (;;) {
            const l = 2 * i + 1, r = l + 1;
            let mi = i;
            if (l < heap.length && heap[l][0] < heap[mi][0]) mi = l;
            if (r < heap.length && heap[r][0] < heap[mi][0]) mi = r;
            if (mi === i) break;
            [heap[mi], heap[i]] = [heap[i], heap[mi]];
            i = mi;
          }
        }
        const [c, v] = top;
        if (done.has(v)) continue;
        done.add(v);
        for (let k = deg[v]; k < deg[v + 1]; k++) relax(adjTo[k], c + adjLen[k], v);
      }
      const res = { limit, d, prev };
      searches.set(key, res);
      if (searches.size > KEEP) searches.delete(searches.keys().next().value);
      return res;
    }

    // Street distance (and the node to come from) between the search's start and a snapped target
    function reach(sf, st, res) {
      if (sf.e === st.e) return { m: Math.abs(sf.da - st.da), via: -1 };
      let best = null;
      const da = res.d.get(ea[st.e]), db = res.d.get(eb[st.e]);
      if (da !== undefined) best = { m: da + st.da, via: ea[st.e] };
      if (db !== undefined && (!best || db + st.db < best.m)) best = { m: db + st.db, via: eb[st.e] };
      return best;
    }

    // Walking distance in metres from p to q: along streets, or in a straight line when p or q is not near any street.
    // Infinity when there is no street route within `limit` metres.
    function walk(p, q, limit) {
      const sf = snap(p), st = snap(q);
      if (!sf || !st) { const s = straight(p, q); return s <= limit ? s : Infinity; }
      const r = reach(sf, st, search(sf, snapKey(p), limit));
      const total = r ? sf.off + r.m + st.off : Infinity;
      return total <= limit ? total : Infinity;
    }

    // The same walk as a list of [lat, lon] points (null when it is a straight line)
    function path(p, q, limit) {
      const sf = snap(p), st = snap(q);
      if (!sf || !st) return null;
      const res = search(sf, snapKey(p), limit);
      const r = reach(sf, st, res);
      if (!r) return null;
      const out = [];
      if (r.via >= 0) for (let v = r.via; v >= 0; v = res.prev.get(v)) out.push([lat[v], lon[v]]);
      out.reverse();
      return [[p.lat, p.lon], [sf.lat, sf.lon], ...out, [st.lat, st.lon], [q.lat, q.lon]];
    }

    function straight(p, q) {
      return Math.hypot((p.lon - q.lon) * kx, (p.lat - q.lat) * ky);
    }

    return { walk, path, snap, nodes: n, edges: m };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.walkStreets = api;
})(typeof window !== 'undefined' ? window : globalThis);
