"""The sky over every ~10 m of street: how high solid things and trees reach in 48 directions.
sky.py <osm.json> <km x0> <y0> <x1> <y1> <out.npz> [m to the right]   tiles x0..x1 (exclusive) in UTM32 km; needs 1 km more around"""
import sys, json, glob, math, time
import numpy as np, rasterio
from rasterio.features import rasterize
from pyproj import Transformer
AZ = 48; REACH = 400; EYE = .3; STEP = 10
src, x0, y0, x1, y1, out = sys.argv[1], *map(int, sys.argv[2:6]), sys.argv[6]
SIDE = float(sys.argv[7]) if len(sys.argv) > 7 else 0; t0 = time.time(); T = Transformer.from_crs(4326, 25832, always_xy=True)
W, H = (x1-x0+2)*1000, (y1-y0+2)*1000; ox, oy = (x0-1)*1000, (y1+1)*1000
def load(kind):
    a = np.full((H, W), np.nan, np.float32)
    for x in range(x0-1, x1+1):
        for y in range(y0-1, y1+1):
            for f in glob.glob(f'nrw/{kind}/{kind}_32_{x}_{y}_1_*.tif'):
                r = (y1-y)*1000; c = (x-x0+1)*1000; a[r:r+1000, c:c+1000] = rasterio.open(f).read(1)
    return a
dom, dgm = load('dom1'), load('dgm1'); osm = json.load(open(src)); shapes = []
for g in osm['houses']:
    if len(g) > 3:
        a, b = T.transform(*zip(*g)); shapes.append({'type': 'Polygon', 'coordinates': [list(zip(a, b))]})
house = rasterize(shapes, out_shape=(H, W), transform=rasterio.transform.from_origin(ox, oy, 1, 1), all_touched=True, dtype='uint8').astype(bool)
# Not a house and well above the ground: a plant (or a mast, a crane, a new house OSM doesn't know).
tree = (dom - dgm > 2) & ~house; solid = np.where(tree, dgm, dom); del tree
print('surface', round(time.time()-t0), 's', flush=True)
P, way, along = [], [], []; N = []
for i, s in enumerate(osm['streets']):
    if s['tunnel']: continue
    a, b = map(np.array, T.transform(*zip(*s['g']))); d = np.r_[0, np.cumsum(np.hypot(np.diff(a), np.diff(b)))]
    if d[-1] < 1: continue
    q = np.linspace(0, d[-1], max(1, round(d[-1]/STEP))+1); q = (q[1:]+q[:-1])/2
    j = np.searchsorted(d, q).clip(1, len(d)-1); L = np.maximum(d[j]-d[j-1], 1e-6); right = np.c_[(b[j]-b[j-1])/L, -(a[j]-a[j-1])/L]; N.append(right)
    P.append(np.c_[np.interp(q, d, a), np.interp(q, d, b)]); way += [i]*len(q); along += list(q)
P = np.concatenate(P); N = np.concatenate(N); way = np.array(way); along = np.array(along)
k = (P[:, 0] >= x0*1000) & (P[:, 0] < x1*1000) & (P[:, 1] >= y0*1000) & (P[:, 1] < y1*1000); P, way, along = P[k]+SIDE*N[k], way[k], along[k]  # cut by the middle line, so both sides have the same points
C = (P[:, 0]-ox).astype(np.int32); R = (oy-P[:, 1]).astype(np.int32)
idx = R*W + C; z = (dgm.ravel()[idx] + EYE).astype(np.float32); t1 = time.time()
import ctypes
from numpy.ctypeslib import ndpointer
lib = ctypes.CDLL('./horizon.so'); F = ndpointer(np.float32, flags='C'); lib.horizon.argtypes = [F, F, ctypes.c_int, ctypes.c_int, F, F, F, ctypes.c_long, ctypes.c_int, ctypes.c_int, F, F]
hs = np.zeros((len(P), AZ), np.float32); ht = np.zeros_like(hs)
lib.horizon(dom, solid, W, H, (P[:, 0]-ox).astype(np.float32), (oy-P[:, 1]).astype(np.float32), z, len(P), AZ, REACH, hs, ht)
print(f'horizons {time.time()-t1:.1f} s', flush=True)
hs = np.degrees(np.arctan(hs)); ht = np.maximum(hs, np.degrees(np.arctan(ht)))
under = (dom.ravel()[idx]-dgm.ravel()[idx] > 2)
svf = lambda h: (np.cos(np.radians(h))**2).mean(1)
q = lambda h: np.clip(np.round(h/90*255), 0, 255).astype(np.uint8)
np.savez_compressed(out, P=P.astype(np.float32), way=way, along=along.astype(np.float32), solid=q(hs), top=q(ht), under=under, inside=house.ravel()[idx])
v, vt = svf(hs), svf(ht)
print(f'\n{len(P)} points, {time.time()-t0:.0f} s; sky view with solid things only {np.percentile(v,[5,25,50,75,95]).round(2)}, trees too {np.percentile(vt,[5,25,50,75,95]).round(2)}, under a tree {under.mean():.2f}')
print('share below 0.72 (the Finnish stations\' lowest):', (v < .72).mean().round(2), (vt < .72).mean().round(2))
import zlib
b = q(hs); print('bytes per point: raw', 2*AZ, 'delta+zlib', round((len(zlib.compress(np.diff(b.astype(np.int16), axis=0, prepend=b[:1]).astype(np.uint8).tobytes(), 9))+len(zlib.compress(np.diff(q(ht).astype(np.int16), axis=0, prepend=q(ht)[:1]).astype(np.uint8).tobytes(), 9)))/len(P), 1))
