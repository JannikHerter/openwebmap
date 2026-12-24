"""One class per whole road (junction to junction): how far off is its share in the sun? Classes and their table are fitted on the
west half, scored on the east half. The question behind it: can the routing engine take shade as one number per road?"""
import json, numpy as np
from collections import Counter
from pyproj import Transformer
from shade_photo import sun
S = np.load('ms-sky.npz'); P, way, along = S['P'], S['way'], S['along']; streets = json.load(open('osm/ms.json'))['streets']
T = Transformer.from_crs(4326, 25832, always_xy=True); node = Counter(tuple(p) for s in streets for p in s['g']); road = np.zeros(len(P), int); base = 0; size = []
o = np.argsort(way, kind='stable'); cut = np.flatnonzero(np.diff(way[o], prepend=-1)); cut = np.r_[cut, len(o)]
for a, b in zip(cut[:-1], cut[1:]):
    j = o[a:b]; g = streets[way[j[0]]]['g']; x, y = map(np.array, T.transform(*zip(*g))); d = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(y)))]
    c = [d[i] for i in range(1, len(g)-1) if node[tuple(g[i])] > 1]; road[j] = base+np.searchsorted(c, along[j]); base += len(c)+1; size += list(np.diff([0, *c, d[-1]]))
size = np.array(size); hs = S['solid'][:, ::3].astype(np.float32)*90/255; ht = np.where(S['under'][:, None], 45, S['top'][:, ::3].astype(np.float32)*90/255)
pos = [(az, el) for d in ('2026-12-21', '2027-02-05', '2027-03-20', '2027-05-05', '2027-06-21') for h in np.arange(4, 20.1, .5) for az, el in [sun(d, h, 51.96, 7.63)] if el > 2]
def at(H, az): f = az/22.5; i = int(f) % 16; w = f-int(f); return H[:, i]*(1-w)+H[:, (i+1) % 16]*w
# light: 1 in the sun, .5 behind a bare tree (half of those pixels are dark in the photos), 0 behind a house
light = np.stack([np.where(at(hs, a) >= e, 0, np.where(at(ht, a) >= e, .5, 1)) for a, e in pos], 1).astype(np.float32)
u, r = np.unique(road, return_inverse=True); n = np.bincount(r); R = np.stack([np.bincount(r, light[:, m]) for m in range(len(pos))], 1)/n[:, None]; L = size[u]; east = np.bincount(r, P[:, 0])/n >= 405500
print(f'{len(u)} roads, length median {np.median(L):.0f} m, {len(pos)} moments; spread of the light along a road (mean absolute, by metres): {np.average(np.abs(light-R[r]).mean(1)):.3f}')
W, E, wE = R[~east], R[east], L[east]; rng = np.random.default_rng(1)
def near(X, C): return ((C**2).sum(1)-2*X@C.T).argmin(1)
def score(G, name): e = np.abs(G-E).mean(1); s = [f'{np.average(e[m], weights=wE[m]):.3f}' for m in (wE > 0, wE < 50, (wE >= 50) & (wE < 150), wE >= 150)]; print(f'{name:22s} off by {s[0]} of the road (all) | <50 m {s[1]} | 50-150 m {s[2]} | >150 m {s[3]} | off by more than a quarter: {np.average((np.abs(G-E) > .25).mean(1), weights=wE):.3f}')
score(np.repeat(np.average(W, axis=0, weights=L[~east])[None], len(E), 0), 'one for all roads')
for k in (16, 64, 256, 1024):
    C = W[rng.choice(len(W), k, False)].copy()
    for _ in range(15):
        l = near(W, C); c = np.bincount(l, L[~east], k); s = np.stack([np.bincount(l, W[:, j]*L[~east], k) for j in range(len(pos))], 1); C[c > 0] = s[c > 0]/c[c > 0, None]
    score(C[near(E, C)], f'{k} classes')
