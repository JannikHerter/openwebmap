"""Streets and houses of an OSM extract, sorted into blocks of 5 x 5 km (UTM).
streets.py <in.osm.pbf> <out folder> <32|33: map zone>   -> <x>_<y>.pkl: pickled lists of ('h', [rings]), ('s', way id, kind, flags, line)
and ('t', single trees)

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
src, out = sys.argv[1:3]
T = Transformer.from_crs(4326, 25800 + int(sys.argv[3]), always_xy=True)
os.makedirs(out, exist_ok=True)


def flush(batch):
    """Transforms all coordinates at once (one call per object would take hours)."""
    lines = [g for o in batch for g in o[-1]]
    n = np.array([len(g) for g in lines])
    lon, lat = np.concatenate([np.array(g) for g in lines]).T
    xy = np.c_[T.transform(lon, lat)].astype(np.float64)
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


def add(kind, o):
    global batch
    batch.append(o)
    count[kind] += 1
    if len(batch) >= BATCH:
        flush(batch)
        batch = []
        print(dict(count), f'{time.time() - t0:.0f} s', flush=True)


# Two passes. In one, areas and ways together, pyosmium left out 60 % of the streets without a word.
WAY, AREA, Only, Key = osmium.osm.WAY, osmium.osm.AREA, osmium.filter.EntityFilter, osmium.filter.KeyFilter
for o in osmium.FileProcessor(src).with_locations('flex_mem').with_filter(Only(WAY)).with_filter(Key('highway')):
    count['highways'] += 1
    t = o.tags
    if t['highway'] in NO or t.get('area') == 'yes': continue
    g = ring(o.nodes)
    if len(g) > 1:
        roofed = any(t.get(k, 'no') != 'no' for k in ('tunnel', 'covered', 'indoor'))
        add('streets', ('s', o.id, t['highway'], ROOFED * roofed | BRIDGE * (t.get('bridge', 'no') != 'no'), [g]))
for o in osmium.FileProcessor(src).with_areas(Key('building')).with_filter(Only(AREA)).with_filter(Key('building')):
    if o.tags['building'] == 'no': continue
    for outer in o.outer_rings():
        g = [r for r in (ring(outer), *(ring(i) for i in o.inner_rings(outer))) if len(r) > 3]
        if g: add('houses', ('h', g))
if batch: flush(batch)
trees = np.array([(o.lon, o.lat) for o in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(osmium.filter.TagFilter(('natural', 'tree')))]).reshape(-1, 2)
count['trees'] = len(trees)
if len(trees):
    xy = np.c_[T.transform(*trees.T)]
    at = (xy // BLOCK).astype(int)
    order = np.lexsort(at.T)
    xy, at = xy[order], at[order]
    for v, b in zip(np.split(xy, cut := np.flatnonzero(np.diff(at, axis=0).any(1)) + 1), at[np.r_[0, cut]]):
        with open(f'{out}/{b[0]}_{b[1]}.pkl', 'ab') as f: pickle.dump([('t', v)], f, 5)
# the same file read in the plainest way: did every street and every house arrive?
plain = defaultdict(int)
for o in osmium.FileProcessor(src, WAY).with_filter(Key('highway', 'building')):
    plain['highways' if 'highway' in o.tags else 'houses'] += 1
print(dict(count), 'plain', dict(plain), len(os.listdir(out)), 'blocks', f'{time.time() - t0:.0f} s')
if count['highways'] < plain['highways'] or count['houses'] < .97 * plain['houses']: sys.exit('streets or houses were lost')
