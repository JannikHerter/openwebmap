"""False shadows by what casts them: a building (OSM outline) or something else (mostly trees)."""
import sys, json, glob, math, numpy as np, rasterio
from rasterio.features import rasterize
from pyproj import Transformer
from shade_photo import sun, mosaic
tile, h0 = sys.argv[1], float(sys.argv[2]); x, y = map(int, tile.split('_')); T = Transformer.from_crs(4326, 25832, always_xy=True)
d = np.load(f'nrw/res_{tile}.npz'); m, lum, thr = d['m'], d['lum'], d['thr']; at = np.nonzero(m); dark = lum[m] < thr
shapes = []
for e in json.load(open('nrw/ms-buildings.json'))['elements']:
    for g in ([e['geometry']] if 'geometry' in e else [k['geometry'] for k in e.get('members', []) if k.get('role') == 'outer' and 'geometry' in k]):
        if len(g) > 3:
            xx, yy = T.transform([q['lon'] for q in g], [q['lat'] for q in g]); shapes.append({'type': 'Polygon', 'coordinates': [list(zip(xx, yy))]})
B = rasterize(shapes, out_shape=(3000, 3000), transform=rasterio.transform.from_origin((x-1)*1000, (y+2)*1000, 1, 1), all_touched=True).astype(bool)
dom, dgm = mosaic('dom1', x, y), mosaic('dgm1', x, y); lon, lat = T.transform(x*1000+500, y*1000+500, direction='INVERSE'); az, el = sun('2026-02-27', h0, lat, lon)
dx, dy, t = math.sin(math.radians(az)), -math.cos(math.radians(az)), math.tan(math.radians(el)); R, C = at; R = R+1000; C = C+1000; z = dgm[R, C]
house = np.zeros(len(R), bool); other = np.zeros(len(R), bool); depth = np.zeros(len(R))
for i in np.arange(1.5, 200):
    r, c = R+round(i*dy), C+round(i*dx); hi = dom[r, c] > z+i*t+.3; b = B[r, c]; house |= hi & b; other |= hi & ~b; depth += hi & ~b
for n, k in (('nothing', ~house & ~other), ('building', house), ('only other', other & ~house), ('  other, 1-3 m of it', other & ~house & (depth <= 3)), ('  other, 4-10 m', other & ~house & (depth > 3) & (depth <= 10)), ('  other, >10 m', other & ~house & (depth > 10))):
    print(f'{tile} {n:22s} {k.sum():6d} px, dark in the photo {dark[k].mean():.2f}')
