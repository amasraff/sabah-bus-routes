#!/usr/bin/env python3
"""Keeps each town's area (map view + walking-streets box) in step with its GPX files.

  python3 tools/update_regions.py

For every town in Data/city.json it takes all GPX files of the town's own networks (networks marked "global",
like Intercity, are skipped because they span many towns), finds the area they cover, adds a margin, and
  - widens the town's walking box in assets/maps/maps.json (a town with GPX but no entry gets one),
  - sets the town's view in Data/city.json ("views").
A box only ever grows, so hand-made boxes are kept. Run it twice and nothing changes the second time."""
import json, math, os, re, sys

MARGIN = 0.03      # degrees (about 3 km) around the outermost route point
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PT = re.compile(r'<(?:trkpt|rtept|wpt)\b[^>]*?>', re.S)

def read(p):
    return open(os.path.join(ROOT, p), encoding='utf-8', newline='').read()

def slug(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')

def gpx_paths(network_json):
    out = set()
    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == 'gpx' and isinstance(v, str) and v.endswith('.gpx'): out.add(v)
                else: walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(network_json)
    return out

def extent(paths):
    la, lo = [], []
    for p in paths:
        fp = os.path.join(ROOT, p)
        if not os.path.exists(fp): continue
        for tag in PT.findall(open(fp, encoding='utf-8', errors='ignore').read()):
            a = re.search(r'\blat="([-\d.]+)"', tag); b = re.search(r'\blon="([-\d.]+)"', tag)
            if a and b: la.append(float(a.group(1))); lo.append(float(b.group(1)))
    return (min(lo), min(la), max(lo), max(la)) if la else None

def grow(old, new):
    if not old: return list(new)
    return [min(old[0], new[0]), min(old[1], new[1]), max(old[2], new[2]), max(old[3], new[3])]

def r2(box):   # round outwards to 0.01
    return [math.floor(box[0] * 100) / 100, math.floor(box[1] * 100) / 100, math.ceil(box[2] * 100) / 100, math.ceil(box[3] * 100) / 100]

def fmt(b): return '[' + ', '.join('%.2f' % x for x in b) + ']'

def main():
    city_txt = read('Data/city.json'); maps_txt = read('assets/maps/maps.json')
    city = json.loads(city_txt); mp = json.loads(maps_txt)
    crlf = '\r\n' in city_txt
    walk = {w['id']: w for w in mp.get('walk', [])}
    views = dict(city.get('views', {}))
    for town, nets in city.get('city', {}).items():
        paths = set()
        for n in nets:
            if n.get('global'): continue
            try: paths |= gpx_paths(json.loads(read(n['fileName'])))
            except (OSError, ValueError): pass
        e = extent(paths)
        tid = slug(town)
        if not e:
            continue
        m = MARGIN
        want = r2([e[0] - m, e[1] - m, e[2] + m, e[3] + m])
        old = walk[tid]['bbox'] if tid in walk else None
        box = r2(grow(old, want))
        if tid not in walk:
            walk[tid] = {'id': tid, 'name': town, 'file': f'Data/walk/{tid}.json', 'bbox': box}
        else:
            walk[tid]['bbox'] = box
        views[town] = r2(grow(views.get(town), want)) if town in views else box
        views[town] = r2(grow(views[town], box))
    # write maps.json: keep the maps block as written, regenerate the walk list
    head = maps_txt[:maps_txt.index('"walk"')]
    rows = ',\n'.join('    {"id": "%s", "name": "%s", "file": "%s", "bbox": %s}' % (w['id'], w['name'], w['file'], fmt(w['bbox'])) for w in walk.values())
    new_maps = head + '"walk": [\n' + rows + '\n  ]\n}\n'
    # write city.json: networks as they are, views one line per town
    nl = '\r\n' if crlf else '\n'
    city['views'] = views
    body = json.dumps({k: v for k, v in city.items() if k != 'views'}, indent=4, ensure_ascii=False)
    body = body[:body.rindex('}')].rstrip() + ',\n    "views": {\n' + ',\n'.join('        %s: %s' % (json.dumps(t), fmt(b)) for t, b in views.items()) + '\n    }\n}\n'
    new_city = body.replace('\n', nl)
    changed = []
    if new_maps != maps_txt.replace('\r\n', '\n'):
        open(os.path.join(ROOT, 'assets/maps/maps.json'), 'w', encoding='utf-8', newline='').write(new_maps); changed.append('assets/maps/maps.json')
    if new_city != city_txt:
        open(os.path.join(ROOT, 'Data/city.json'), 'w', encoding='utf-8', newline='').write(new_city); changed.append('Data/city.json')
    print('changed:', ', '.join(changed) if changed else 'nothing')

main()
