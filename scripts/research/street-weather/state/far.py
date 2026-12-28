"""The bare terrain far around a state, for the sun behind mountains: far.py <planet or extract .pmtiles> <out.npy> <32|33> <index.json.gz>
Mapterhorn's zoom 10 (512 px, 45-50 m; code BSD-3, data by the states' and countries' survey offices, credits in docs/data-sources/terrain.md) on the
index's map grid with cells of 50 m, 41 km wider than its kilometres on every side. First: pmtiles extract … --minzoom=10 --maxzoom=10."""
import gzip, io, json, math, sys
import numpy as np
from PIL import Image
from pmtiles.reader import MmapSource, Reader
from pyproj import Transformer

CELL, WIDER, Z, PX = 50, 41_000, 10, 512
src, out, zone, index = sys.argv[1:5]
with gzip.open(index, 'rt') as f: km = np.array([list(map(int, k.split('_'))) for k in json.load(f)['files']])
(x0, y0), (x1, y1) = km.min(0) * 1000 - WIDER, (km.max(0) + 1) * 1000 + WIDER
T = Transformer.from_crs(25800 + int(zone), 3857, always_xy=True)
w, h = int((x1 - x0) // CELL), int((y1 - y0) // CELL)
world = 2 * math.pi * 6378137
height = np.zeros((h, w), np.float32)
with open(src, 'rb') as f:
    r, kept, missing = Reader(MmapSource(f)), {}, set()

    def tile(x, y):
        if (x, y) not in kept:
            d = r.get(Z, x, y)
            if d is None: missing.add((x, y))
            a = np.asarray(Image.open(io.BytesIO(d)).convert('RGB'), np.float32) if d else None
            kept[x, y] = np.zeros((PX, PX), np.float32) if a is None else a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        return kept[x, y]

    for top in range(0, h, 400):  # in strips: the tiles north of it aren't needed again
        n = min(400, h - top)
        X, Y = np.meshgrid(x0 + (np.arange(w) + .5) * CELL, y1 - (top + np.arange(n) + .5) * CELL)
        mx, my = T.transform(X.ravel(), Y.ravel())
        px, py = (np.array(mx) / world + .5) * 2**Z * PX, (.5 - np.array(my) / world) * 2**Z * PX
        c, l = px.astype(np.int64), py.astype(np.int64)
        v, key = np.zeros(len(c), np.float32), (l // PX) * 2**Z + c // PX
        for k in np.unique(key):
            m = key == k
            v[m] = tile(int(k % 2**Z), int(k // 2**Z))[l[m] % PX, c[m] % PX]
        height[top:top + n] = v.reshape(n, w)
        for k in [k for k in kept if k[1] < l.min() // PX]: del kept[k]
np.save(out, height)
with open(f'{out}.json', 'w') as f: json.dump({'cell': CELL, 'origin': [int(x0), int(y1)]}, f)
print(f'{w} x {h} cells of {CELL} m, {height.min():.0f} to {height.max():.0f} m, {len(missing)} tiles missing (sea, or outside of the extract)')
