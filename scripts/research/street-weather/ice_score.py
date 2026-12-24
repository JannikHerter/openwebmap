"""Ice on the road: the road model against "air below 0 and wet", both from the forecast of the day before.
Thresholds are chosen on half the stations in Dec + Jan and scored on the OTHER stations in Feb + March."""
import csv, json, sys, numpy as np
M = np.load('ice-model.npz'); t0 = np.datetime64(json.load(open('iem/ia-fc.json'))[M.files[0]]['time'][0], 'h'); rng = np.random.default_rng(1)
STRICT = {'Ice Warning', 'Frost', 'Snow Warning'}; LOOSE = STRICT | {'Ice Watch', 'Snow Watch'}; NO = {'', 'NA', 'Other', 'Error', 'No Report'}
R = [r for r in csv.DictReader(open('iem/ia-obs.csv')) if r['station'] in M.files and r['state'] not in NO]
st = np.array([r['station'] for r in R]); hr = np.array([(np.datetime64(r['hour'].replace(' ', 'T'), 'h')-t0).astype(int) for r in R]); state = np.array([r['state'] for r in R]); road = np.array([(float(r['tfs0'])-32)/1.8 for r in R])
n = M[M.files[0]].shape[1]; k = (hr >= 24*30) & (hr < n); st, hr, state, road = st[k], hr[k], state[k], road[k]
names, si = np.unique(st, return_inverse=True); print(len(names), 'stations', len(st), 'hours;', dict(zip(*np.unique(state, return_counts=True))))
A = np.stack([M[s] for s in names]); v = lambda a: a[si, hr]; Ts, wat, ice, snow, dep, ice2, T, Td, P, SN = (A[:, i] for i in range(10))
roll = lambda w: np.stack([np.convolve(p, np.ones(w))[:n] for p in P])
C = {}
for w in (3, 6, 12, 24, 48):
    for lim in (.1, .5): C[f'air<0 and {lim} mm in {w} h'] = lambda x, w=w, lim=lim: v((T < x) & (roll(w) >= lim))
frost = Td > Ts
for lim in (.02, .05, .1, .2, .5): C[f'model: ice+snow+frost > {lim} mm'] = lambda x, lim=lim: v((ice+ice2+snow+dep > lim) & (Ts < x))
for w in (12, 24, 48): C[f'model road<0 and .1 mm in {w} h'] = lambda x, w=w: v((Ts < x) & (roll(w) >= .1))
C['always when air<0'] = lambda x: v(T < x)
X = (-3, -2, -1, 0, 1, 2); half = si % 2 == 0; tr = half & (hr < 24*92); te = ~half & (hr >= 24*92)
def sc(p, y):
    h, f, m = (p & y).sum(), (p & ~y).sum(), (~p & y).sum(); return h/(h+f+m), h/max(h+m, 1), f/max(h+f, 1)
okm = np.isfinite(v(Ts)); print('road temperature error, model: rmse', np.sqrt(np.mean((v(Ts)-road)[okm]**2)).round(2), 'bias', (v(Ts)-road)[okm].mean().round(2), '| air temperature as road:', np.sqrt(np.mean((v(T)-road)**2)).round(2))
for name, S in (('strict: ice warning, frost', STRICT), ('loose: ice watch too', LOOSE)):
    y = np.isin(state, list(S)); print(f'\n== {name}: {y[tr].mean():.3f} of the hours in training, {y[te].mean():.3f} in the hidden part ({te.sum()} h, {len(set(si[te]))} stations)')
    res = []
    for c, f in C.items():
        b = max(X, key=lambda x: sc(f(x) & okm, y)[0] if not tr.sum() else sc((f(x))[tr], y[tr])[0]); p = f(b); a = sc(p[te], y[te]); ids = np.unique(si[te]); q = np.array([[(p & y & te & (si == i)).sum(), ((p ^ y) & te & (si == i)).sum()] for i in ids]); res.append((sc(p[tr], y[tr])[0], c, b, a, q))
    res.sort(key=lambda r: -r[0]); best = {}
    for r in res:
        print(f'{r[1]:38s} below {r[2]:2d}: train score {r[0]:.3f} | hidden: score {r[3][0]:.3f} found {r[3][1]:.2f} false {r[3][2]:.2f}'); best.setdefault(r[1].startswith('model'), r)
    a, b = best[True], best[False]; d = []
    for _ in range(2000):
        i = rng.integers(0, len(a[4]), len(a[4])); g = lambda q: q[i, 0].sum()/max(q[i].sum(), 1); d.append(g(a[4])-g(b[4]))
    print(f'  best model "{a[1]}" minus best rule "{b[1]}": {a[3][0]-b[3][0]:+.3f} [{np.percentile(d, 2.5):+.3f} {np.percentile(d, 97.5):+.3f}]')
