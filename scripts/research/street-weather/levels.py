"""16 height steps for the stored horizon: 3 degrees each (ends at 45), or finer low and coarser high?  Sun or shade against the fine horizon."""
import numpy as np
from shade_photo import sun
S = np.load('ms-sky.npz'); rng = np.random.default_rng(1); k = rng.permutation(len(S['P']))[:20000]; f = S['solid'][k].astype(np.float32)*90/255
def at(H, az): n = H.shape[1]; g = az/360*n; i = int(g) % n; w = g-int(g); return H[:, i]*(1-w)+H[:, (i+1) % n]*w
near = lambda L: (lambda L: L[np.abs(f[:, ::3, None]-L).argmin(2)])(np.array(L, np.float32))
near2 = lambda L, agg: (lambda L: L[np.abs(agg[:, :, None]-L).argmin(2)])(np.array(L, np.float32)); mean3 = (np.roll(f, 1, 1)+f+np.roll(f, -1, 1))[:, ::3]/3
sets = {'3 deg each': (near, np.arange(16)*3), 'finer low': (near, [0, 2, 4, 6.5, 9, 12, 15, 18.5, 22, 26, 30, 35, 41, 48, 57, 72]), '4 deg to 60': (near, np.arange(16)*4)}
G = {n: g(l) for n, (g, l) in sets.items()}; G['finer low, mean of 3'] = near2(sets['finer low'][1], mean3); G['16 directions, exact height'] = f[:, ::3]
for d in ('2026-12-21', '2027-03-20', '2027-06-21'):
    r = {n: [] for n in G}
    for h in np.arange(3, 21, .5):
        az, el = sun(d, h, 51.96, 7.63)
        if el > 2:
            t = at(f, az) >= el
            for n in G: r[n].append(((at(G[n], az) >= el) == t).mean())
    print(d, ' | '.join(f'{n} {np.mean(v):.3f}' for n, v in r.items()))
