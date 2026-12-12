#!/usr/bin/env python3
"""Builds the walking-streets file for one town from its OpenStreetMap extract (.pbf).

  python3 tools/build_walk.py sabah.pbf Data/walk/kota-kinabalu.json 115.80,5.65,116.35,6.25

The optional last argument is the town's box (west,south,east,north): only street parts inside it are kept, so one big
extract can feed many small town files.

Keeps only ways a person can walk, thins out the shape points, and writes a compact JSON:
  { "v":1, "scale":100000, "nodes":[lat,lon,lat,lon,...] (rounded, delta-coded), "edges":[a,b,a,b,...] }
Data (c) OpenStreetMap contributors, ODbL.
"""
import sys, json, math, os
import osmium

WALK = {'footway','path','pedestrian','steps','residential','service','unclassified','tertiary','secondary','primary',
        'trunk','living_street','track','cycleway','road','tertiary_link','secondary_link','primary_link','trunk_link','bridleway'}
SCALE = 100000          # 1e-5 degree = about 1.1 m
TOL = 2.5               # metres: shape points closer than this to a straight line are dropped
MIN_PART = 300          # metres: street pieces cut off from everything else and shorter than this are dropped

# Areas left out on purpose (tools/walk_exclude.json): walks inside them are straight lines
def area_box(a):
    """[west, south, east, north] of an area: given as lat, lon and size_m (the square reaches that many metres each way from the centre)."""
    lat, lon, size = float(a['lat']), float(a['lon']), float(a['size_m'])
    dlat = size / 110574
    dlon = size / (111320 * math.cos(math.radians(lat)))
    return [lon - dlon, lat - dlat, lon + dlon, lat + dlat]

try:
    EXCLUDE = [area_box(a) for a in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'walk_exclude.json')))['areas']]
except FileNotFoundError:
    EXCLUDE = []

def excluded(lat, lon):
    return any(w <= lon <= e and s <= lat <= n for w, s, e, n in EXCLUDE)

def walkable(t):
    hw = t.get('highway')
    if hw not in WALK: return False
    if t.get('area') == 'yes': return False
    if t.get('foot') in ('no',): return False
    if t.get('access') in ('no', 'private') and t.get('foot') not in ('yes', 'designated', 'permissive'): return False
    return True

class H(osmium.SimpleHandler):
    def __init__(s, box=None):
        super().__init__(); s.ways = []; s.loc = {}; s.box = box
    def way(s, w):
        t = {k: v for k, v in w.tags}
        if not walkable(t): return
        pts = []
        runs = []
        for n in w.nodes:
            if n.location.valid():
                if excluded(n.lat, n.lon):
                    if len(pts) > 1: runs.append(pts)
                    pts = []
                    continue
                pts.append((n.ref, round(n.lat * SCALE), round(n.lon * SCALE)))
        if len(pts) > 1 or not runs: runs.append(pts)
        for pts in runs: s.add(pts)
    def add(s, pts):
        if s.box:
            w0, s0, e0, n0 = s.box
            run = []
            for p in pts:
                if s0 * SCALE <= p[1] <= n0 * SCALE and w0 * SCALE <= p[2] <= e0 * SCALE: run.append(p)
                else:
                    if len(run) > 1: s.ways.append(run)
                    run = []
            if len(run) > 1: s.ways.append(run)
        elif len(pts) > 1: s.ways.append(pts)

def m(a, b):
    return math.hypot((a[1] - b[1]) / SCALE * 111320 * math.cos(math.radians(a[0] / SCALE)), (a[0] - b[0]) / SCALE * 110574)

def thin(pts, keep):
    """Douglas-Peucker; keeps junction nodes (ids in keep)."""
    out = [pts[0]]
    def rec(lo, hi):
        a, b = pts[lo], pts[hi]
        dmax, idx = 0, -1
        for i in range(lo + 1, hi):
            p = pts[i]
            if p[0] in keep: d = 1e9
            else:
                # distance from p to segment a-b in metres
                kx = 111320 * math.cos(math.radians(p[1] / SCALE)); ky = 110574
                ax, ay = (a[2] - p[2]) / SCALE * kx, (a[1] - p[1]) / SCALE * ky
                bx, by = (b[2] - p[2]) / SCALE * kx, (b[1] - p[1]) / SCALE * ky
                dx, dy = bx - ax, by - ay
                L = dx * dx + dy * dy
                t = 0 if L == 0 else max(0, min(1, -(ax * dx + ay * dy) / L))
                d = math.hypot(ax + t * dx, ay + t * dy)
            if d > dmax: dmax, idx = d, i
        if idx >= 0 and dmax > TOL:
            rec(lo, idx); out.append(pts[idx]); rec(idx, hi)
    rec(0, len(pts) - 1)
    out.append(pts[-1])
    return out

def main(src, dst, box=None):
    h = H(box); h.apply_file(src, locations=True)
    count = {}
    for w in h.ways:
        for p in w: count[p[0]] = count.get(p[0], 0) + 1
    keep = {k for k, c in count.items() if c > 1}
    index, nodes, edges = {}, [], set()
    for w in h.ways:
        for a, b in zip(*(lambda t: (t[:-1], t[1:]))(thin(w, keep))):
            if a[0] == b[0]: continue
            ids = []
            for p in (a, b):
                if p[0] not in index: index[p[0]] = len(nodes); nodes.append((p[1], p[2]))
                ids.append(index[p[0]])
            edges.add((min(ids), max(ids)))
    # drop small cut-off pieces
    par = list(range(len(nodes)))
    def f(x):
        while par[x] != x: par[x] = par[par[x]]; x = par[x]
        return x
    for a, b in edges: par[f(a)] = f(b)
    size = {}
    for a, b in edges:
        r = f(a); size[r] = size.get(r, 0) + m((0,) + nodes[a], (0,) + nodes[b])
    edges = sorted(e for e in edges if size[f(e[0])] >= MIN_PART)
    used = sorted({x for e in edges for x in e})
    remap = {o: i for i, o in enumerate(used)}
    nodes = [nodes[o] for o in used]
    # delta coding
    flat, pla, plo = [], 0, 0
    for la, lo in nodes:
        flat += [la - pla, lo - plo]; pla, plo = la, lo
    ed, pa = [], 0
    for a, b in edges:
        a, b = remap[a], remap[b]
        ed += [a - pa, b - a]; pa = a
    json.dump({'v': 1, 'scale': SCALE, 'nodes': flat, 'edges': ed,
               'credit': '(c) OpenStreetMap contributors, ODbL'}, open(dst, 'w'), separators=(',', ':'))
    print(len(nodes), 'points', len(edges), 'pieces')

main(sys.argv[1], sys.argv[2], [float(x) for x in sys.argv[3].split(',')] if len(sys.argv) > 3 else None)
