"""The sun along real walking routes (openwebmap.org's router, 30 pairs in the two blocks of Münster, up to 3 alternatives):
the share from the stored kinds against that from every point's own sky. along.py fetch | along.py"""
import json, os, sys, time, urllib.request
import numpy as np
from datetime import datetime, timezone
from pyproj import Transformer
F = 'routes-ms.json'
if sys.argv[1:] == ['fetch'] and not os.path.exists(F):
    rng, inv, out = np.random.default_rng(3), Transformer.from_crs(25832, 4326, always_xy=True), []
    while len(out) < 30:
        a = rng.uniform((401500, 5755500), (408500, 5759500)); b = a + rng.normal(0, 1100, 2)
        if not (401000 < b[0] < 409000 and 5755300 < b[1] < 5759700) or np.hypot(*(a - b)) < 500: continue
        body = {'costing': 'pedestrian', 'alternates': 2, 'locations': [dict(zip(('lon', 'lat'), inv.transform(*p))) for p in (a, b)]}
        r = urllib.request.Request('https://openwebmap.org/api/route/route', json.dumps(body).encode(), {'Content-Type': 'application/json'})
        try: d = json.load(urllib.request.urlopen(r, timeout=20))
        except OSError as e: print(e); d = None
        if d: out.append([[leg['shape'] for leg in t['trip']['legs']] for t in [d, *d.get('alternates', [])]])
        time.sleep(1)
    json.dump(out, open(F, 'w')); print(len(out), 'pairs,', sum(map(len, out)), 'routes'); sys.exit()
sys.path.insert(0, 'state'); import tiles, sky as S
from times import un, sun
from scipy.spatial import cKDTree
def decode(s):
    out, i, v = [], 0, [0, 0]
    while i < len(s):
        for k in (0, 1):
            shift = r = 0
            while True:
                b = ord(s[i]) - 63; i += 1; r |= (b & 31) << shift; shift += 5
                if b < 32: break
            v[k] += ~(r >> 1) if r & 1 else r >> 1
        out.append((v[1] / 1e6, v[0] / 1e6))
    return np.array(out)
P, X = [], []
for b in ('80_1151', '81_1151'):
    d = dict(np.load(f'state/sky/{b}.npz')); line, n, at = d['line'] / 100, d['n'], d['at']; p = 0; order = np.cumsum(d['known']) - 1
    nxt = {a: e for a, e in zip(np.unique(at), np.r_[np.unique(at)[1:], len(line)])}
    p = 0
    for i, m in enumerate(n):
        if d['side'][i] == 0:
            k = d['known'][p:p + m]
            if k.any(): P.append(S.points(line[at[i]:nxt[at[i]]].astype(float), 0, m)[k]); X.append(d['sky'][order[p:p + m][k]])
        p += m
P, X = np.concatenate(P), np.concatenate(X); print(len(P), 'points in the middle of streets')
k = tiles.kinds_of(tiles.unpack(X), tiles.tables_of('state/sky.json'))[0]; T = tiles.tables_of('state/sky.json')
L = np.array(tiles.LEVELS, np.float32)
exact, kinds = (un(X[:, :8]), un(X[:, 8:])), (L[T['solid'][k['solid']]], L[T['trees'][k['trees']]])
tree, to = cKDTree(P), Transformer.from_crs(4326, 25832, always_xy=True)
R, cover = [], []
for pair in json.load(open(F)):
    g = []
    for legs in pair:
        xy = np.c_[to.transform(*np.concatenate([decode(l) for l in legs]).T)]; c = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
        q = np.arange(5, c[-1], 10); d, i = tree.query(np.c_[np.interp(q, c, xy[:, 0]), np.interp(q, c, xy[:, 1])]); ok = d < 8
        cover.append(ok.mean()); g.append(i[ok] if ok.mean() > .8 else None)
    R.append([x for x in g if x is not None])
print(f'known on {np.mean(cover):.2f} of the way on average, {np.mean(np.array(cover) > .8):.2f} of the routes on more than 80 %')
def share(s, i, t):
    az, h = sun(np.array([t]), 7.63, 51.96); a = az[0] / 22.5; f = int(a); w = a - f
    up = [(z[i, f % 16] * (1 - w) + z[i, (f + 1) % 16] * w) >= h[0] for z in s]
    return np.array([(~up[0] & ~up[1]).mean(), (~up[0] & up[1]).mean()])
APP = json.load(open('routes-app.json')) if os.path.exists('routes-app.json') else None  # what the app's own code says (sunOf in along.ts)
q = 0
E, right, wrong = [], 0, 0
for day in ('2027-03-20', '2027-06-21', '2027-12-21'):
    for hour in (9, 11, 13, 15):
        t = datetime.fromisoformat(f'{day}T{hour:02}:00+00:00').timestamp()
        for j, g in enumerate(R):
            v = np.array([[share(exact, i, t), share(kinds, i, t)] for i in g])
            if APP:
                assert len(APP[q]) == len(g), (APP[q], len(g))
                v = np.array([[a[0], b] for a, b in zip(v, APP[q]) if b])
                q += 1
            if len(v): E += (v[:, 0] - v[:, 1]).tolist()
            for a in range(len(v)):
                for b in range(a):
                    if abs(v[a, 1, 0] - v[b, 1, 0]) >= .1:
                        ok = (v[a, 0, 0] > v[b, 0, 0]) == (v[a, 1, 0] > v[b, 1, 0]); right += ok; wrong += not ok
E = np.abs(E); print(f'{len(E)} routes x hours: share in the sun off by median {np.median(E[:, 0]):.3f}, 90 % below {np.quantile(E[:, 0], .9):.3f}; behind trees {np.median(E[:, 1]):.3f}, {np.quantile(E[:, 1], .9):.3f}')
print(f'where the kinds call one alternative at least 10 points sunnier: right {right} of {right + wrong}')
