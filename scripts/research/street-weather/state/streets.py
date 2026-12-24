"""Streets and houses of an OSM extract, sorted into blocks of 5 x 5 km (UTM32), one pass.
streets.py <in.osm.pbf> <out folder>   -> <x>_<y>.pkl: pickled lists of ('h', [rings]) and ('s', way id, kind, flags, line)

Houses are areas, not only closed ways: a big building with a courtyard is a multipolygon, and without it its roof would
count as a tree. A house goes into every block it is within 500 m of (its shadow reaches there)."""
import os, pickle, sys, time
from collections import defaultdict
import numpy as np, osmium
from pyproj import Transformer

BLOCK, REACH, BATCH = 5000, 500, 200_000
# no walking and no cycling there, or no street at all
NO = {'motorway', 'motorway_link', 'trunk', 'trunk_link', 'construction', 'proposed', 'corridor', 'platform', 'elevator', 'razed', 'abandoned'}
ROOFED, BRIDGE = 1, 2
T = Transformer.from_crs(4326, 25832, always_xy=True)
src, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)


def flush(batch):
    """Transforms all coordinates at once (one call per object would take hours)."""
    lines = [g for o in batch for g in o[-1]]
    n = np.array([len(g) for g in lines])
    lon, lat = np.concatenate([np.array(g) for g in lines]).T
    xy = np.c_[T.transform(lon, lat)].astype(np.float32 if False else np.float64)
    parts, i, blocks = np.split(xy, np.cumsum(n)[:-1]), 0, defaultdict(list)
    for o in batch:
        g = parts[i:i + len(o[-1])]
        i += len(o[-1])
        pad = REACH if o[0] == 'h' else 0
        (x0, y0), (x1, y1) = g[0].min(0) - pad, g[0].max(0) + pad
        for x in range(int(x0 // BLOCK), int(x1 // BLOCK) + 1):
            for y in range(int(y0 // BLOCK), int(y1 // BLOCK) + 1):
                blocks[x, y].append((*o[:-1], g))
    for (x, y), v in blocks.items():
        with open(f'{out}/{x}_{y}.pkl', 'ab') as f:
            pickle.dump(v, f, 5)


def ring(nodes):
    return [(n.lon, n.lat) for n in nodes if n.location.valid()]


t0, batch, count = time.time(), [], defaultdict(int)
houses, highway = osmium.filter.KeyFilter('building'), osmium.filter.KeyFilter('highway', 'building')
for o in osmium.FileProcessor(src).with_areas(houses).with_filter(osmium.filter.EntityFilter(osmium.osm.WAY | osmium.osm.AREA)).with_filter(highway):
    if o.is_area():
        if o.tags.get('building', 'no') != 'no':
            for outer in o.outer_rings():
                g = [ring(outer), *(ring(i) for i in o.inner_rings(outer))]
                if len(g[0]) > 3:
                    batch.append(('h', [r for r in g if len(r) > 3]))
                    count['houses'] += 1
    elif o.tags.get('highway') and o.tags['highway'] not in NO and o.tags.get('area') != 'yes':
        g, t = ring(o.nodes), o.tags
        if len(g) > 1:
            roofed = t.get('tunnel', 'no') != 'no' or t.get('covered', 'no') != 'no' or t.get('indoor', 'no') != 'no'
            batch.append(('s', o.id, t['highway'], ROOFED * roofed | BRIDGE * (t.get('bridge', 'no') != 'no'), [g]))
            count['streets'] += 1
    if len(batch) >= BATCH:
        flush(batch)
        batch = []
        print(dict(count), f'{time.time() - t0:.0f} s', flush=True)
if batch:
    flush(batch)
print(dict(count), len(os.listdir(out)), 'blocks', f'{time.time() - t0:.0f} s')
