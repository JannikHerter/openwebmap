"""How dark is it behind trees, with and without leaves? The same streets of Dortmund and Essen in aerial photos of both seasons.
Points in the middle of streets (leaf/sky, by state/sky.py). The photo's hour is fitted on the west half of a tile, by houses alone,
the darkness threshold (Otsu) there too; scored on the east half."""
import glob, sys, numpy as np, rasterio
from rasterio.enums import Resampling
sys.path.insert(0, 'state')
from shade_photo import sun
from sky import points
from tiles import unpack, LEVELS
TOWNS = {'Dortmund': ('78_1141', (392, 393), (5707, 5708), 51.51, 7.45, {'bare': ('dop10', '2025-03-07', 2025), 'leaf': ('idop20', '2024-09-01', 2024)}),
         'Essen': ('72_1140', (361, 362), (5702, 5703), 51.46, 7.01, {'bare': ('idop20', '2025-04-07', 2025), 'leaf': ('dop10', '2024-06-25', 2024)})}
total = {}
for town, (block, xs, ys, lat, lon, photos) in TOWNS.items():
    d = dict(np.load(f'leaf/sky/{block}.npz')); starts = np.unique(d['at']); ends = dict(zip(starts, np.r_[starts[1:], len(d['line'])]))
    order, P, S, p = np.cumsum(d['known']) - 1, [], [], 0
    H = np.interp(unpack(d['sky']), np.arange(16), LEVELS)
    for i, n in enumerate(d['n']):
        k = d['known'][p:p + n]
        if d['side'][i] == 0 and k.any():
            P.append(points(d['line'][d['at'][i]:ends[d['at'][i]]] / 100, 0, int(n))[k]); S.append(order[p:p + n][k])
        p += n
    P, H = np.concatenate(P), H[np.concatenate(S)]
    crown = (H[:, 16:] >= LEVELS[-1]).all(1)  # below a tree: the photo shows the tree
    def states(day, h):
        az, el = sun(day, h, lat, lon); f = az / 22.5; i, w = int(f) % 16, f % 1
        at = lambda a: a[:, i] * (1 - w) + a[:, (i + 1) % 16] * w
        return np.where(at(H[:, :16]) >= el, 2, np.where(at(H[:, 16:]) >= el, 1, 0)), el
    for season, (kind, day, year) in photos.items():
        for x in xs:
            for y in ys:
                f = glob.glob(f'leaf/photo/{kind}rgbi_32_{x}_{y}_1_nw_{year}.jp2')
                if not f: print('no photo', kind, x, y); continue
                with rasterio.open(f[0]) as t: a = t.read(out_shape=(4, 1000, 1000), resampling=Resampling.average).astype(np.float32)
                q = np.flatnonzero((P[:, 0] // 1000 == x) & (P[:, 1] // 1000 == y) & ~crown)
                c, r = (P[q, 0] - x * 1000).astype(int), np.minimum(((y + 1) * 1000 - P[q, 1]).astype(int), 999)
                v = a[:, r, c]; lum, ndvi = v[:3].mean(0), (v[3] - v[0]) / (v[3] + v[0] + 1)
                ok = ndvi < .12; q, lum, west = q[ok], lum[ok], c[ok] < 500
                fits = []
                for h in np.arange(6, 16.1, .1):
                    s, el = states(day, h); s = s[q]; m = west & (s != 1)
                    if el > 8 and min((s[m] == 2).sum(), (s[m] == 0).sum()) > 30: fits.append((np.corrcoef(s[m] == 2, -lum[m])[0, 1], h))
                r0, h = max(fits); s, el = states(day, h); s = s[q]
                far = max((g for g in fits if abs(g[1] - h) > 2), default=(np.nan, 0))[0]
                b = lum[west & (s != 1)]; hi, ed = np.histogram(b, 128); cw = np.cumsum(hi) / len(b); mu = np.cumsum(hi * ed[:-1]) / len(b)
                thr = ed[1 + np.nanargmax(((mu[-1] * cw - mu) ** 2 / (cw * (1 - cw) + 1e-9))[:-1])]
                e = ~west; z = [(lum[e & (s == j)] < thr) for j in range(3)]
                total.setdefault((town, season), []).append(z)
                print(f'{town} {season} {x}_{y} {day} {int(h)}:{int(h % 1 * 60):02d} UTC, sun {el:.0f}°, fit {r0:.2f} (over 2 h off: {far:.2f}) | dark: sun {z[0].mean():.2f}, trees {z[1].mean():.2f}, shade {z[2].mean():.2f} | points {[len(k) for k in z]}', flush=True)
print()
for (town, season), z in total.items():
    n = [np.concatenate([t[j] for t in z]) for j in range(3)]; g = [k.mean() for k in n]
    print(f'{town:9s} {season}: dark in the sun {g[0]:.2f}, behind trees {g[1]:.2f}, in the shade {g[2]:.2f} -> behind trees as good as shade: {(g[1] - g[0]) / (g[2] - g[0]):.2f} ({[len(k) for k in n]} points)')
