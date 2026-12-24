"""Does the road model know more about ice than the forecast it was fed with? Two equal learners (additive logistic, 12 steps per
feature), trained on Iowa, thresholds from Iowa, judged on states nobody looked at.   ice_learn.py CO MN"""
import csv, json, sys, numpy as np
NO = {'', 'NA', 'Other', 'Error', 'No Report'}; icy = lambda s: any(w in s.lower() for w in ('ice', 'frost', 'snow'))
def load(S):
    M = np.load(f'ice-model-{S}.npz'); t0 = np.datetime64(json.load(open(f'iem/{S.lower()}-fc.json'))[M.files[0]]['time'][0], 'h'); n = M[M.files[0]].shape[1]; X, y, g = [], [], []
    A = {}
    for s in M.files:
        Ts, wat, ice, snow, dep, ice2, T, Td, P, SN = M[s]; roll = lambda a, w: np.convolve(a, np.ones(w))[:n]; cold = np.convolve(T, np.ones(12)/12)[:n]; mn = np.array([T[max(0, i-24):i+1].min() for i in range(n)]); lead = np.r_[T[3:], T[-3:]]
        A[s] = np.stack([T, T-Td, cold, mn, lead, roll(P, 3), roll(P, 12), roll(P, 24), roll(P, 72), roll(SN, 6), roll(SN, 24), roll(SN, 72), np.arange(n) % 24, Ts, ice+ice2, snow, dep, wat, Ts-T, roll(ice+ice2+snow+dep, 24)/24], 1)
    for r in csv.DictReader(open(f'iem/{S.lower()}-obs.csv')):
        if r['station'] in A and r['state'] not in NO:
            h = (np.datetime64(r['hour'].replace(' ', 'T'), 'h')-t0).astype(int)
            if 720 <= h < n: X.append(A[r['station']][h]); y.append(icy(r['state'])); g.append(r['station'])
    return np.array(X, np.float32), np.array(y), np.array(g)
B = 13
class L:
    def __init__(s, cols): s.c = cols
    def f(s, X):
        o = np.zeros((len(X), len(s.c)*B), np.float32)
        for i, c in enumerate(s.c): o[np.arange(len(X)), i*B+np.searchsorted(s.e[i], X[:, c])] = 1
        return o
    def fit(s, X, y):
        s.e = [np.unique(np.quantile(X[:, c], np.linspace(0, 1, 14)[1:-1])) if c != 12 else np.arange(1.5, 24, 2) for c in s.c]; F = s.f(X); s.b = np.log(y.mean()/(1-y.mean())); s.w = np.zeros(F.shape[1])
        H = F.T@F*.12/len(y)+np.eye(F.shape[1])*1e-3; H = np.linalg.inv(H)
        for _ in range(60): p = 1/(1+np.exp(-(F@s.w.astype(np.float32)+s.b))); s.w -= H@(F.T@(p-y).astype(np.float32)/len(y)+1e-3*s.w); s.b -= (p-y).mean()*6
        return s
    def p(s, X): return 1/(1+np.exp(-(s.f(X)@s.w+s.b)))
csi = lambda p, y: (p & y).sum()/max((p | y).sum(), 1); X, y, g = load('IA'); plain, full = list(range(13)), list(range(20)); fit = {n: L(c).fit(X, y) for n, c in (('forecast only', plain), ('with road model', full))}
def auc(p, y): o = np.argsort(p); r = np.empty(len(p)); r[o] = np.arange(len(p)); return (r[y].mean()-(y.sum()-1)/2)/(~y).sum()
own = {n: m.p(X) for n, m in fit.items()}; thr = {n: max(np.linspace(.05, .7, 40), key=lambda q: csi(p > q, y)) for n, p in own.items()}; rng = np.random.default_rng(1)
print(f'Iowa {len(y)} h, icy {y.mean():.3f};', {n: (round(float(csi(own[n] > thr[n], y)), 3), round(float(thr[n]), 2)) for n in own}, '(on what they learned from)', flush=True)
for S in sys.argv[1:]:
    Z, w, h = load(S); st = np.unique(h); P = {n: m.p(Z) for n, m in fit.items()}; P['rule: air<0, .1 mm in 24 h'] = None; print(f'\n{S}: {len(st)} stations, {len(w)} h, icy {w.mean():.3f}'); K = {}
    for n, p in P.items():
        a = (p > thr[n]) if p is not None else (Z[:, 0] < 0) & (Z[:, 7]+0 >= .1); K[n] = a
        print(f'  {n:28s} score {csi(a, w):.3f} found {(a & w).sum()/max(w.sum(),1):.2f} false {(a & ~w).sum()/max(a.sum(), 1):.2f}' + (f' | ranks right {auc(p, w):.3f}, error (Brier) {np.mean((p-w)**2):.4f}' if p is not None else ''))
    a = Z[:, 0] < 0; print(f'  {"always when air<0":28s} score {csi(a, w):.3f} found {(a & w).sum()/max(w.sum(),1):.2f} false {(a & ~w).sum()/max(a.sum(), 1):.2f}')
    q = np.array([[(K[n] & w & (h == s)).sum() for n in list(P)[:2]]+[((K[n] | w) & (h == s)).sum() for n in list(P)[:2]] for s in st]); d = [q[i].sum(0) for i in rng.integers(0, len(st), (2000, len(st)))]; d = [b[1]/max(b[3], 1)-b[0]/max(b[2], 1) for b in d]
    print(f'  road model adds {np.mean(d):+.3f} [{np.percentile(d, 2.5):+.3f} {np.percentile(d, 97.5):+.3f}]')
