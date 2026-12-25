"""Points the image-based surface calls sunny on a summer noon (180°, 57° high) but that lie under green in the summer photo of 2024: missed crowns."""
import sys, numpy as np, rasterio
sys.path.insert(0, 'state')
from sky import points, SIDE
from tiles import unpack, LEVELS
d = dict(np.load('hh/sky/113_1186.npz')); x, y = 565, 5932; corner = np.r_[np.unique(d['at']), len(d['line'])]
p = np.concatenate([points(d['line'][s:corner[np.searchsorted(corner, s) + 1]] / 100, d['side'][i] * SIDE.get(str(d['kind'][i]), 0), int(d['n'][i])) for i, s in enumerate(d['at'])])[d['known']]
kind = np.repeat(d['kind'].astype(str), d['n'])[d['known']]
m = (p[:, 0] // 1000 >= x) & (p[:, 0] // 1000 < x + 2) & (p[:, 1] // 1000 >= y) & (p[:, 1] // 1000 < y + 2); P = p[m]; H = np.interp(unpack(d['sky'][m] if len(d['sky']) == len(p) else d['sky'])[..., :], np.arange(16), LEVELS)
with rasterio.open('hh/photo_leaf2024.jpg') as t: a = t.read(out_shape=(3, 2000, 2000), resampling=rasterio.enums.Resampling.average).astype(np.float32)
g = (2 * a[1] - a[0] - a[2]) / (a.sum(0) + 1)
c, r = np.minimum((P[:, 0] - x * 1000).astype(int), 1999), np.minimum(((y + 2) * 1000 - P[:, 1]).astype(int), 1999); green = g[r, c] >= .06
s = np.where(H[:, 8] >= 57, 2, np.where(H[:, 24] >= 57, 1, 0)); road = np.isin(kind[m], list(SIDE))
for name, k in (('all', slice(None)), ('streets with cars', road), ('paths', ~road)):
    print(f'{name:18s} {len(s[k])} points, green in summer {green[k].mean():.2f}; drawn sun {(s[k] == 0).mean():.2f}, of those green {green[k][s[k] == 0].mean():.2f}; of the green points drawn behind trees {(s[k][green[k]] == 1).mean():.2f}, sun {(s[k][green[k]] == 0).mean():.2f}')
