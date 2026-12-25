"""ni_photo.py <sky.json> <folder of skies>: the finished map of Lower Saxony (one of 1,024 kinds of sky per stretch) against the newest aerial photo of six town centres, 1 x 1 or 2 x 2 km each.
The photo's hour and the darkness threshold (Otsu) are fitted on its west half, by houses alone; scored on the east half."""
import json, os, sys, numpy as np, rasterio
from rasterio.enums import Resampling
sys.path.insert(0, 'state')
from shade_photo import sun
from sky import points, SIDE
from tiles import unpack, tables_of, kinds_of, LEVELS
K = tables_of(sys.argv[1]); lidar = json.load(open('ni/ni.json'))['files']; every = []
for town, (x, y, lat, lon, items) in json.load(open('ni/towns.json')).items():
    name, day, assets = max(items, key=lambda i: i[1]); x, y, w0 = (int(v) for v in name.split('_')[2:5]); day = day[:10]
    if not os.path.exists(c := f'ni/photo_{town}.npy'):
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR'), rasterio.open('/vsicurl/' + assets['dop20_rgbi']) as t: np.save(c, t.read(out_shape=(4, w0 * 1000, w0 * 1000), resampling=Resampling.average))
    a = np.load(c).astype(np.float32); P, H, S = [], [], []
    for bx in sorted({x // 5, (x + w0 - 1) // 5}):
        for by in sorted({y // 5, (y + w0 - 1) // 5}):
            d = dict(np.load(f'{sys.argv[2]}/{bx}_{by}.npz')); corner = np.r_[np.unique(d['at']), len(d['line'])]; X = unpack(d['sky'])
            p = np.concatenate([points(d['line'][s:corner[np.searchsorted(corner, s) + 1]] / 100, d['side'][i] * SIDE.get(str(d['kind'][i]), 0), int(d['n'][i])) for i, s in enumerate(d['at'])])[d['known']]
            m = (p[:, 0] // 1000 // w0 == x // w0) & (p[:, 1] // 1000 // w0 == y // w0); q, _, _ = kinds_of(X[m], K); P.append(p[m]); S.append(np.repeat(d['side'], d['n'])[d['known']][m] != 0)
            H.append(np.interp(np.c_[K['solid'][q['solid']], K['trees'][q['trees']]], np.arange(16), LEVELS))
    P, H, S = np.concatenate(P), np.concatenate(H), np.concatenate(S)
    c, r = np.minimum((P[:, 0] - x * 1000).astype(int), w0 * 1000 - 1), np.minimum(((y + w0) * 1000 - P[:, 1]).astype(int), w0 * 1000 - 1); v = a[:, r, c]
    ok = ((v[3] - v[0]) / (v[3] + v[0] + 1) < .12) & ~(H[:, 16:] >= LEVELS[-1]).all(1); H, lum, west, S = H[ok], v[:3].mean(0)[ok], c[ok] < w0 * 500, S[ok]
    def states(h):
        az, el = sun(day, h, lat, lon); f = az / 22.5; i, w = int(f) % 16, f % 1; at = lambda A: A[:, i] * (1 - w) + A[:, (i + 1) % 16] * w
        return np.where(at(H[:, :16]) >= el, 2, np.where(at(H[:, 16:]) >= el, 1, 0)), el
    fits = []
    for h in np.arange(6, 16.1, .1):
        s, el = states(h); m = west & (s != 1)
        if el > 8 and min((s[m] == 2).sum(), (s[m] == 0).sum()) > 30: fits.append((np.corrcoef(s[m] == 2, -lum[m])[0, 1], h))
    r0, h = max(fits); s, el = states(h); far = max((g for g in fits if abs(g[1] - h) > 2), default=(np.nan, 0))[0]
    b = lum[west & (s != 1)]; hi, ed = np.histogram(b, 128); cw = np.cumsum(hi) / len(b); mu = np.cumsum(hi * ed[:-1]) / len(b)
    with np.errstate(all='ignore'): thr = ed[1 + np.nanargmax(((mu[-1] * cw - mu) ** 2 / (cw * (1 - cw) + 1e-9))[:-1])]
    e = ~west; z = [lum[e & (s == j)] < thr for j in range(3)]; every.append(z); g = [k.mean() for k in z]; yr = lidar[f'{x}_{y}'][0][-8:-4]
    print(f'{town:12s} photo {day} {int(h)}:{int(h % 1 * 60):02d} UTC sun {el:.0f}°, lidar {yr}, fit {r0:.2f} (over 2 h off {far:.2f}) | dark: sun {g[0]:.2f}, trees {g[1]:.2f}, shade {g[2]:.2f} | sun+shade right {np.r_[~z[0], z[2]].mean():.3f} | {[len(k) for k in z]}', flush=True)
z = [np.concatenate([t[j] for t in every]) for j in range(3)]
print('all', [round(float(k.mean()), 3) for k in z], 'sun and shade right', round(float(np.r_[~z[0], z[2]].mean()), 3), [len(k) for k in z])
