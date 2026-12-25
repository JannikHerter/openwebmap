"""Bremen's and Bremerhaven's heights as GeoTIFFs, added to another state's index: bremen.py <index.json> <folder> <out.json>
Four zips of text (3.3 GB, Landesamt GeoInformation Bremen, CC BY 4.0, metaver 5FDCE552-… and 2351ABA6-…, read 2026-12-25), flown
2015 (Bremerhaven) and 2017 (Bremen). A kilometre on the border has both states' files: the index lists the other state's first.
Its server doesn't answer GitHub's runners (2026-12-25), so this runs on a machine of ours, and so do the blocks it names."""
import json, os, re, subprocess, sys, zipfile
from concurrent.futures import ProcessPoolExecutor
import numpy as np, rasterio

BASE = 'https://gdi2.geo.bremen.de/inspire/download'
ZIPS = [f'{BASE}/{k}/data/Gitternetz_{k}1_{y}_ASCII_XYZ.zip' for k in ('DOM', 'DGM') for y in ('2015_BHV', '2017_HB')]
CREDIT = 'Landesamt GeoInformation Bremen 2015/2017, changed (CC BY 4.0)'


def name_of(member):
    """dom1_32466_5924_1_hb.xyz, dgm1_32466__5924_1_hb.xyz -> kind, km east, km north"""
    m = re.search(r'(dom1|dgm1)_32(\d{3})_+(\d{4})_1_hb\.xyz$', member)
    return m and (m[1], int(m[2]), int(m[3]))


def grid(text, x, y):
    """The square kilometre from north to south. The points are a cell's corner (…000) or its middle (….5), in any order,
    their east with or without the zone (32…)."""
    p = np.array(text.split()[3:], np.float64).reshape(-1, 3)
    c, r = np.floor(p[:, 0] % 1e6 - x * 1000).astype(int), 999 - np.floor(p[:, 1] - y * 1000).astype(int)
    ok = (c >= 0) & (c < 1000) & (r >= 0) & (r < 1000)
    # (Bremerhaven's surface has the points on the far edges too, metre 1000, which are the next kilometre's)
    if min(c.min(), r.min()) < -1 or max(c.max(), r.max()) > 1000: raise ValueError(f'{x}_{y}: points lie outside')
    a = np.full((1000, 1000), -9999, np.float32)
    a[r[ok], c[ok]] = p[ok, 2]
    return a


def convert(args):
    path, member, year, folder = args
    kind, x, y = name_of(member)
    with zipfile.ZipFile(path) as z: a = grid(z.read(member), x, y)
    f = os.path.abspath(f'{folder}/{kind}_32_{x}_{y}_1_hb_{year}.tif')
    with rasterio.open(f, 'w', driver='GTiff', width=1000, height=1000, count=1, dtype='float32', nodata=-9999, compress='deflate', predictor=3,
                       crs='EPSG:25832', transform=rasterio.transform.from_origin(x * 1000, (y + 1) * 1000, 1, 1)) as o: o.write(a, 1)
    return kind, f'{x}_{y}', f'file://{f}', float((a > -9999).mean())


if __name__ == '__main__':
    index, folder, out = sys.argv[1:4]
    os.makedirs(folder, exist_ok=True)
    found = {'dom1': {}, 'dgm1': {}}
    for url in ZIPS:
        path, year = f'{folder}/{url.rsplit("/", 1)[1]}', re.search(r'_(20\d\d)_', url)[1]
        if not os.path.exists(path):  # (started again: what is there is kept)
            subprocess.run(['curl', '-sSfL', '--retry', '5', '-C', '-', '-o', f'{path}.part', url], check=True)
            os.rename(f'{path}.part', path)
        with zipfile.ZipFile(path) as z: members = [m for m in z.namelist() if name_of(m)]
        with ProcessPoolExecutor() as pool:
            for kind, k, f, full in pool.map(convert, [(path, m, year, folder) for m in members]):
                if full: found[kind][k] = f
        print(url.rsplit('/', 1)[1], len(members), 'km2', flush=True)
    with open(index) as f: d = json.load(f)
    both, shared = found['dom1'].keys() & found['dgm1'].keys(), 0
    for k in both:
        shared += k in d['files']
        d['files'][k] = d['files'].get(k, []) + [found['dom1'][k], found['dgm1'][k]]
    d['credit'] += f'; {CREDIT}'
    with open(out, 'w') as f: json.dump(d, f)
    # the blocks that see any of it, to compute again
    blocks = sorted({((x + i) // 5, (y + j) // 5) for x, y in (map(int, k.split('_')) for k in both) for i in (-1, 0, 1) for j in (-1, 0, 1)})
    with open(f'{folder}/blocks.txt', 'w') as f: f.writelines(f'{x}_{y}\n' for x, y in blocks)
    print(f'{len(both)} km2 with both, {shared} of them on the border, {len(blocks)} blocks')
