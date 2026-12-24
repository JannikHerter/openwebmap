"""The stored sky (10 m apart, few directions, few levels) against the photo: sun or shade at each street point."""
import numpy as np, sys
from shade_photo import sun
S = np.load('ms-sky.npz'); P, solid, top, under = S['P'], S['solid'].astype(np.float32)*90/255, S['top'].astype(np.float32)*90/255, S['under']
F = {'405_5757': 11.70, '404_5757': 11.90, '405_5758': 11.55, '406_5757': 11.75, '404_5758': 11.50, '406_5759': 11.45}
def at(h, az, n, lev):
    k = 48//n; h = h[:, ::k] if k > 1 else h
    if lev: h = np.round(h/lev)*lev
    f = az/360*n; i = int(f) % n; w = f-int(f); return h[:, i]*(1-w) + h[:, (i+1) % n]*w
def run(n, lev, show=False):
    tot = []
    for t, h0 in F.items():
        x, y = map(int, t.split('_')); d = np.load(f'nrw/res_{t}.npz'); az, el = sun('2026-02-27', h0, 51.96, 7.63)
        k = (P[:, 0]//1000 == x) & (P[:, 1]//1000 == y) & ~under; c = (P[k, 0]-x*1000).astype(int); r = ((y+1)*1000-P[k, 1]).astype(int); r = np.minimum(r, 999)
        ok = d['m'][r, c]; lum = d['lum'][r, c]
        tot.append(np.c_[at(solid[k], az, n, lev)[ok] > el, at(top[k], az, n, lev)[ok] > el, (lum < d['thr'])[ok]])
    a = np.concatenate(tot).astype(bool); s, t, dark = a.T; tr = t & ~s
    print(f'{n:2d} directions, {lev or .35} deg: n {len(a)} | nothing: dark {dark[~t].mean():.3f} ({(~t).sum()}) | solid: dark {dark[s].mean():.3f} ({s.sum()}) | tree only: dark {dark[tr].mean():.3f} ({tr.sum()}) | leaving trees out, right {(dark==s)[~tr].mean():.3f}')
for n in (48, 24, 16):
    for lev in (0, 3, 6): run(n, lev)
