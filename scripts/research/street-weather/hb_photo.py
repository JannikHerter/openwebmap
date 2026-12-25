"""Bremen and Bremerhaven, the map's kinds of sky against the aerial photos of 2023 (WMS, RGB, no date given): the sun's direction and
height and the darkness threshold are fitted on the west half of 2 x 2 km around each town hall, by houses alone; scored on the east half.
hb_photo.py <sky.json> <folder of skies>"""
import sys, os, numpy as np, rasterio, urllib.request
sys.path.insert(0, 'state')
from sky import points, SIDE
from tiles import unpack, tables_of, kinds_of, LEVELS
K = tables_of(sys.argv[1]); every = []
for town, layer, (x, y) in (('Bremen', 'DOP20_2023_HB', (486, 5880)), ('Bremerhaven', 'DOP20_2023_BHV', (471, 5932))):
    if not os.path.exists(c := f'ni/photo_{town}.npy'):
        u = f'https://geodienste.bremen.de/wms_dop20_2023?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS={layer}&STYLES=&CRS=EPSG:25832&BBOX={x*1000},{y*1000},{(x+2)*1000},{(y+2)*1000}&WIDTH=4000&HEIGHT=4000&FORMAT=image/jpeg'
        open('ni/hb.jpg', 'wb').write(urllib.request.urlopen(u, timeout=90).read())
        with rasterio.open('ni/hb.jpg') as t: np.save(c, t.read(out_shape=(3, 2000, 2000), resampling=rasterio.enums.Resampling.average))
    a = np.load(c).astype(np.float32); P, H = [], []
    for bx in sorted({x // 5, (x + 1) // 5}):
        for by in sorted({y // 5, (y + 1) // 5}):
            d = dict(np.load(f'{sys.argv[2]}/{bx}_{by}.npz')); corner = np.r_[np.unique(d['at']), len(d['line'])]; X = unpack(d['sky'])
            p = np.concatenate([points(d['line'][s:corner[np.searchsorted(corner, s) + 1]] / 100, d['side'][i] * SIDE.get(str(d['kind'][i]), 0), int(d['n'][i])) for i, s in enumerate(d['at'])])[d['known']]
            m = (p[:, 0] // 1000 >= x) & (p[:, 0] // 1000 < x + 2) & (p[:, 1] // 1000 >= y) & (p[:, 1] // 1000 < y + 2); q, _, _ = kinds_of(X[m], K); P.append(p[m])
            H.append(np.interp(np.c_[K['solid'][q['solid']], K['trees'][q['trees']]], np.arange(16), LEVELS))
    P, H = np.concatenate(P), np.concatenate(H); c, r = np.minimum((P[:, 0] - x * 1000).astype(int), 1999), np.minimum(((y + 2) * 1000 - P[:, 1]).astype(int), 1999); v = a[:, r, c]
    green = (2 * v[1] - v[0] - v[2]) / (v.sum(0) + 1); ok = (green < .06) & ~(H[:, 16:] >= LEVELS[-1]).all(1); H, lum, west = H[ok], v.mean(0)[ok], c[ok] < 1000
    def states(az, el):
        f = az / 22.5; i, w = int(f) % 16, f % 1; at = lambda A: A[:, i] * (1 - w) + A[:, (i + 1) % 16] * w
        return np.where(at(H[:, :16]) >= el, 2, np.where(at(H[:, 16:]) >= el, 1, 0))
    fits = []
    for az in range(90, 271, 5):
        for el in range(12, 61, 3):
            s = states(az, el); m = west & (s != 1)
            if min((s[m] == 2).sum(), (s[m] == 0).sum()) > 30: fits.append((np.corrcoef(s[m] == 2, -lum[m])[0, 1], az, el))
    r0, az, el = max(fits); far = max(f[0] for f in fits if abs(f[1] - az) >= 30); s = states(az, el)
    b = lum[west & (s != 1)]; hi, ed = np.histogram(b, 128); cw = np.cumsum(hi) / len(b); mu = np.cumsum(hi * ed[:-1]) / len(b)
    with np.errstate(all='ignore'): thr = ed[1 + np.nanargmax(((mu[-1] * cw - mu) ** 2 / (cw * (1 - cw) + 1e-9))[:-1])]
    z = [lum[~west & (s == j)] < thr for j in range(3)]; every.append(z); g = [k.mean() for k in z]
    print(f'{town:12s} sun from {az}°, {el}° high, fit {r0:.2f} (30° or more beside it {far:.2f}) | dark: sun {g[0]:.2f}, trees {g[1]:.2f}, shade {g[2]:.2f} | sun+shade right {np.r_[~z[0], z[2]].mean():.3f} | {[len(k) for k in z]}', flush=True)
z = [np.concatenate([t[j] for t in every]) for j in range(3)]; print('both', [round(float(k.mean()), 3) for k in z], 'right', round(float(np.r_[~z[0], z[2]].mean()), 3), len(z[0]) + len(z[2]))
