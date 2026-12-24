"""What the map draws (one of 1,024 kinds of sky per stretch, state/sky.json) against the aerial photo of 27 February 2026."""
import sys, numpy as np; sys.path.insert(0, 'state')
from shade_photo import sun
from tiles import unpack, tables_of, kinds_of, LEVELS
from sky import points, SIDE
K = tables_of('state/sky.json'); F = {'405_5757': 11.70, '404_5757': 11.90, '405_5758': 11.55, '406_5757': 11.75, '404_5758': 11.50, '406_5759': 11.45}
P, k, S, E = [], [], [], []; EXACT = 'exact' in sys.argv   # exact: the stored sky of each point instead of its kind
for b in ('80_1151', '81_1151'):
    d = dict(np.load(f'state/sky/{b}.npz')); corner = np.r_[np.unique(d['at']), len(d['line'])]; kn = d['known']; kind = np.full(len(kn), -1); X = unpack(d['sky']); kind[kn] = np.arange(len(X))+sum(len(c) for c in E); q, _, _ = kinds_of(X, K); E.append(np.interp(X if EXACT else np.c_[K['solid'][q['solid']], K['trees'][q['trees']]], np.arange(16), LEVELS)); k.append(kind)
    for i, a in enumerate(d['at']): L = d['line'][a:corner[np.searchsorted(corner, a)+1]]/100; P.append(points(L, d['side'][i]*SIDE.get(str(d['kind'][i]), 0), int(d['n'][i]))); S.append(np.full(d['n'][i], d['side'][i]))
P, k, S = np.concatenate(P), np.concatenate(k), np.concatenate(S); rows = []; C = np.concatenate(E)
for t, h in F.items():
    x, y = map(int, t.split('_')); d = np.load(f'nrw/res_{t}.npz'); az, el = sun('2026-02-27', h, 51.96, 7.63); f = az/22.5; i, w = int(f) % 16, f % 1; at = lambda H: H[:, i]*(1-w)+H[:, (i+1) % 16]*w
    state = np.where(at(C[:, :16]) >= el, 2, np.where(at(C[:, 16:]) >= el, 1, 0)); q = (P[:, 0]//1000 == x) & (P[:, 1]//1000 == y) & (k >= 0)
    c = (P[q, 0]-x*1000).astype(int); r = np.minimum(((y+1)*1000-P[q, 1]).astype(int), 999); ok = d['m'][r, c]; rows.append(np.c_[state[k[q]], d['lum'][r, c] < d['thr'], S[q] != 0][ok])
a = np.concatenate(rows).astype(int); s, dark, side = a.T
for n, m in (('all', side >= 0), ('middle', side == 0), ('pavements', side == 1)):
    z = [dark[m & (s == j)] for j in range(3)]; print(f'{n:9s} {m.sum():6d} points | drawn as sun: dark {z[0].mean():.3f} ({len(z[0])}) | under trees: dark {z[1].mean():.3f} ({len(z[1])}) | shade: dark {z[2].mean():.3f} ({len(z[2])}) | sun and shade right: {(np.r_[1-z[0], z[2]]).mean():.3f}')
