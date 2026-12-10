#!/usr/bin/env python3
"""Compares two walking-streets files (made by build_walk.py): size, total length, and how well the points line up.
  python3 tools/compare_walk.py A.json B.json"""
import sys, json, math, collections
S = 100000

def load(p):
    d = json.load(open(p)); f = d['nodes']; n = []; la = lo = 0
    for i in range(0, len(f), 2):
        la += f[i]; lo += f[i + 1]; n.append((la, lo))
    e = []; a = 0
    for i in range(0, len(d['edges']), 2):
        a += d['edges'][i]; e.append((a, a + d['edges'][i + 1]))
    return n, e

def dist(p, q):
    return math.hypot((p[1] - q[1]) / S * 111320 * math.cos(math.radians(p[0] / S)), (p[0] - q[0]) / S * 110574)

def length(n, e):
    return sum(dist(n[a], n[b]) for a, b in e)

def grid(n):
    g = collections.defaultdict(list)
    for p in n: g[(p[0] // 30, p[1] // 30)].append(p)      # 30 units = about 33 m
    return g

def nearest(g, p):
    best = 1e9; cx, cy = p[0] // 30, p[1] // 30
    for dx in (-2, -1, 0, 1, 2):
        for dy in (-2, -1, 0, 1, 2):
            for q in g.get((cx + dx, cy + dy), ()):
                d = dist(p, q)
                if d < best: best = d
    return best

def cover(an, bn, name):
    g = grid(bn); ds = [nearest(g, p) for p in an]
    t = len(ds)
    print(f'  {name}: within 3 m {100*sum(d<=3 for d in ds)/t:.1f}%, within 10 m {100*sum(d<=10 for d in ds)/t:.1f}%, '
          f'further than 50 m {sum(d>50 for d in ds)} of {t} points')

if __name__ == '__main__':
    an, ae = load(sys.argv[1]); bn, be = load(sys.argv[2])
    print(f'A: {len(an)} points, {len(ae)} pieces, {length(an, ae)/1000:.1f} km of street')
    print(f'B: {len(bn)} points, {len(be)} pieces, {length(bn, be)/1000:.1f} km of street')
    cover(an, bn, 'A points found in B')
    cover(bn, an, 'B points found in A')
