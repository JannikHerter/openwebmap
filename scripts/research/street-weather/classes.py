"""How many kinds of sky are enough? Classes fitted on the west half, sun or shade compared with the full sky on the east half."""
import numpy as np, time
from shade_photo import sun
S = np.load('ms-sky.npz'); q = lambda a: np.round(a.astype(np.float32)*90/255/3).clip(0, 15)[:, ::3]; A = np.c_[q(S['solid']), np.where(S['under'][:, None], 15, q(S['top']))].astype(np.float32)
west = S['P'][:, 0] < 405500; rng = np.random.default_rng(1); W, E = A[west], A[~west]; W = W[rng.permutation(len(W))[:16000]]; E = E[rng.permutation(len(E))[:8000]]
# the sun low matters as much as the sun high: weigh by how long the sun stands in each direction
pos = [(az, el) for d in ('2026-12-21', '2027-02-05', '2027-03-20', '2027-05-05', '2027-06-21') for h in np.arange(4, 20.1, .5) for az, el in [sun(d, h, 51.96, 7.63)] if el > 2]
def at(H, az): f = az/22.5; i = int(f) % 16; w = f-int(f); return H[:, i]*3*(1-w)+H[:, (i+1) % 16]*3*w
def state(X): return np.stack([np.where(at(X[:, :16], a) >= e, 2, np.where(at(X[:, 16:], a) >= e, 1, 0)) for a, e in pos], 1)
T = state(E); print(len(pos), 'moments; full sky: sun', (T == 0).mean().round(2), 'tree', (T == 1).mean().round(2), 'shade', (T == 2).mean().round(2))
def near(X, C):
    o = np.empty(len(X), int); c2 = (C**2).sum(1)
    for i in range(0, len(X), 2000): o[i:i+2000] = (c2-2*X[i:i+2000]@C.T).argmin(1)
    return o
for k in (16, 64, 256, 1024, 4096):
    t = time.time(); C = W[rng.choice(len(W), k, False)].copy()
    for _ in range(12):
        l = near(W, C); n = np.bincount(l, minlength=k); s = np.stack([np.bincount(l, W[:, j], k) for j in range(32)], 1); C[n > 0] = (s[n > 0]/n[n > 0, None])
    G = state(C[near(E, C)]); solid = ((G == 2) == (T == 2)).mean(); print(f'{k:5d} classes: same answer {(G == T).mean():.3f}, sun or not {((G == 0) == (T == 0)).mean():.3f}, solid shade or not {solid:.3f}  ({time.time()-t:.0f} s)', flush=True)
