"""Hamburg from the image-based surface against the leafless aerial photos of 2026 (same flight as the surface) and 2022. As hb_photo.py: the sun is
fitted on the west half by houses alone, scored on the east half. hh_photo.py <sky.json> <npz>"""
import sys, numpy as np, rasterio
sys.path.insert(0, 'state')
from sky import points, SIDE
from tiles import unpack, tables_of, kinds_of, LEVELS
from shade_photo import sun
K = tables_of(sys.argv[1]); d = dict(np.load(sys.argv[2])); x, y = 565, 5932
corner = np.r_[np.unique(d['at']), len(d['line'])]; X = unpack(d['sky'])
p = np.concatenate([points(d['line'][s:corner[np.searchsorted(corner, s) + 1]] / 100, d['side'][i] * SIDE.get(str(d['kind'][i]), 0), int(d['n'][i])) for i, s in enumerate(d['at'])])[d['known']]
m = (p[:, 0] // 1000 >= x) & (p[:, 0] // 1000 < x + 2) & (p[:, 1] // 1000 >= y) & (p[:, 1] // 1000 < y + 2); P = p[m]; q, _, _ = kinds_of(X[m], K)
HK = np.interp(np.c_[K['solid'][q['solid']], K['trees'][q['trees']]], np.arange(16), LEVELS); HO = np.interp(X[m], np.arange(16), LEVELS)
for year in (2026, 2022):
    with rasterio.open(f'hh/photo_{year}.jpg') as t: a = t.read(out_shape=(3, 2000, 2000), resampling=rasterio.enums.Resampling.average).astype(np.float32)
    c, r = np.minimum((P[:, 0] - x * 1000).astype(int), 1999), np.minimum(((y + 2) * 1000 - P[:, 1]).astype(int), 1999); v = a[:, r, c]
    for name, H in (('kinds', HK), ('own sky', HO)):
        green = (2 * v[1] - v[0] - v[2]) / (v.sum(0) + 1); ok = (green < .06) & ~(H[:, 16:] >= LEVELS[-1]).all(1); h, lum, west = H[ok], v.mean(0)[ok], c[ok] < 1000
        def states(az, el):
            f = az / 22.5; i, w = int(f) % 16, f % 1; at = lambda A: A[:, i] * (1 - w) + A[:, (i + 1) % 16] * w
            return np.where(at(h[:, :16]) >= el, 2, np.where(at(h[:, 16:]) >= el, 1, 0))
        fits = []
        for az in range(90, 271, 5):
            for el in range(12, 61, 3):
                s = states(az, el); k = west & (s != 1)
                if min((s[k] == 2).sum(), (s[k] == 0).sum()) > 30: fits.append((np.corrcoef(s[k] == 2, -lum[k])[0, 1], az, el))
        r0, az, el = max(fits); far = max(f[0] for f in fits if abs(f[1] - az) >= 30); s = states(az, el)
        b = lum[west & (s != 1)]; hi, ed = np.histogram(b, 128); cw = np.cumsum(hi) / len(b); mu = np.cumsum(hi * ed[:-1]) / len(b)
        with np.errstate(all='ignore'): thr = ed[1 + np.nanargmax(((mu[-1] * cw - mu) ** 2 / (cw * (1 - cw) + 1e-9))[:-1])]
        z = [lum[~west & (s == j)] < thr for j in range(3)]
        print(f'{year} {name:8s} sun {az}° {el}° high, fit {r0:.2f} (30° beside {far:.2f}) | dark: sun {z[0].mean():.2f} trees {z[1].mean():.2f} shade {z[2].mean():.2f} | right {np.r_[~z[0], z[2]].mean():.3f} {[len(k) for k in z]}', flush=True)
for h in range(8, 15): az, el = sun('2026-03-19', h, 53.55, 9.99); print(f'{h}h UTC: {az:.0f}° {el:.0f}°', end='; ')
