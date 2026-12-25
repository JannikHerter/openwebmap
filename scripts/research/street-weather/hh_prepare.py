"""Hamburg's image-based surface (bDOM 2026, flown 19 March 2026 there) with the laser-scanned ground of 2021: does it do for sun and shade?"""
import sys, os, json, glob, re, numpy as np, rasterio, subprocess
sys.path.insert(0, 'state')
files = {}
for f in sorted(glob.glob('hh/tif/dgm1_32_*_1_hh.xyz')):
    x, y = map(int, re.search(r'32_(\d+)_(\d+)_1', f).groups()); o = f[:-4] + '.tif'
    if not 5929 <= y <= 5935 or not 564 <= x <= 570: continue
    if not os.path.exists(o):
        p = np.array(open(f).read().split(), np.float64).reshape(-1, 3)
        c, r = np.floor(p[:, 0] - x * 1000).astype(int), 999 - np.floor(p[:, 1] - y * 1000).astype(int); a = np.full((1000, 1000), -9999, np.float32); a[r, c] = p[:, 2]
        with rasterio.open(o, 'w', driver='GTiff', width=1000, height=1000, count=1, dtype='float32', nodata=-9999, crs='EPSG:25832', transform=rasterio.transform.from_origin(x * 1000, (y + 1) * 1000, 1, 1)) as t: t.write(a, 1)
    s = f'hh/tif/dom1_32_{x}_{y}_1_hh_2026.tif'
    if os.path.exists(s): files[f'{x}_{y}'] = [f'file://{os.path.abspath(k)}' for k in (s, o)]
json.dump({'credit': 'test', 'files': files}, open('hh/index.json', 'w')); print(len(files), 'km2')
with rasterio.open('hh/tif/dom1_32_565_5933_1_hh_2026.tif') as t: d = t.read(1); print(t.profile['width'], t.crs, t.transform, t.nodata, d.min(), np.median(d), d.max())
with rasterio.open('hh/tif/dgm1_32_565_5933_1_hh.tif') as t: g = t.read(1); z = (d - g)[(g > -99) & (d > -99)]; print('above ground: median %.2f, 5%% %.2f, share within 0.3 m %.2f, over 2.5 m %.2f' % (np.median(z), np.percentile(z, 5), (abs(z) < .3).mean(), (z > 2.5).mean()))
