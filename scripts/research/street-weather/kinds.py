"""How to store a sky in a few bits: one table of kinds, or one for solid things and one for trees. Scored on street points of
other tiles, all year, and against the photo.  kinds.py <kinds> <one|two>"""
import sys, time, numpy as np; sys.path.insert(0, 'state')
from tiles import unpack, light, state, nearest, LEVELS
from shade_photo import sun
K, how = int(sys.argv[1]), sys.argv[2]; rng = np.random.default_rng(1); t0 = time.time()
D = [unpack(np.load(f'state/sky/{b}.npz')['sky']) for b in ('80_1151', '81_1151')]; train = D[1][rng.permutation(len(D[1]))[:30000]]; test = D[0][rng.permutation(len(D[0]))[:15000]]
def fit(X, cols):
    A = light(X)[:, cols]; C = A[rng.choice(len(A), K, False)].copy()
    for i in range(12):
        l = nearest(A, C); n = np.bincount(l, minlength=K); ok = n > 0; C[ok] = np.stack([np.bincount(l, A[:, j], K) for j in range(len(cols))], 1)[ok]/n[ok, None]; C[~ok] = A[rng.choice(len(A), (~ok).sum())]
    l = nearest(A, C); n = np.bincount(l, minlength=K); ok = n > 0; R = np.zeros((K, len(cols)), np.float32); R[ok] = np.round(np.stack([np.bincount(l, X[:, c], K) for c in cols], 1)[ok]/n[ok, None]); return R
parts = [np.arange(32)] if how == 'one' else [np.arange(16), np.arange(16, 32)]; T = [fit(train, c) for c in parts]
def coded(X):
    o = np.empty_like(X); A = light(X)
    for c, R in zip(parts, T):
        full = np.zeros((K, 32), np.float32); full[:, c] = R; o[:, c] = R[nearest(A[:, c], light(full)[:, c])]
    return o
a, b = state(test), state(coded(test)); print(f'{how} table(s) of {K}: all year, tiles not learned from: sun or not {((a == 0) == (b == 0)).mean():.3f}, same of three {(a == b).mean():.3f} ({time.time()-t0:.0f} s)', flush=True)
