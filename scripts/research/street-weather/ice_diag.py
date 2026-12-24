"""Training part only (even stations, Dec + Jan): where is the road model's temperature wrong?"""
import csv, json, numpy as np
M = np.load('ice-model.npz'); fc = json.load(open('iem/ia-fc.json')); t0 = np.datetime64(fc[M.files[0]]['time'][0], 'h'); names = sorted(M.files)
R = [r for r in csv.DictReader(open('iem/ia-obs.csv')) if r['station'] in names[::2]]; g = {}
O = {s: np.full((3, M[s].shape[1]), np.nan) for s in names[::2]}
for r in R:
    h = (np.datetime64(r['hour'].replace(' ', 'T'), 'h')-t0).astype(int)
    if 720 <= h < 24*92:
        for i, k in enumerate(('tfs0', 'tmpf', 'dwpf')):
            if r[k]: O[r['station']][i, h] = (float(r[k])-32)/1.8
m = np.stack([M[s] for s in names[::2]]); o = np.stack([O[s] for s in names[::2]]); o[abs(o) > 45] = np.nan
C = np.stack([[np.nan if v is None else v for v in fc[s]['cloud_cover']] for s in names[::2]]); hr = np.arange(m.shape[2]) % 24
dT, dA = m[:, 0]-o[:, 0], m[:, 6]-o[:, 1]
rm = lambda e: f'{np.sqrt(np.nanmean(e**2)):.2f} ({np.nanmean(e):+.2f})'
print('road', rm(dT), 'air forecast', rm(dA), 'dew point', rm(m[:, 7]-o[:, 2]), '| road minus air: observed', np.nanmean(o[:, 0]-o[:, 1]).round(2), 'model', np.nanmean((m[:, 0]-m[:, 6])[np.isfinite(dT)]).round(2))
for n, k in (('night 3-12 UTC', (hr >= 3) & (hr <= 12)), ('day 16-22 UTC', (hr >= 16) & (hr <= 22))):
    k = np.broadcast_to(k, dT.shape)
    for q, l in (('clear', C < 25), ('cloudy', C > 75)): print(n, q, 'road', rm(dT[k & l]), 'air', rm(dA[k & l]), 'snow in the model', (m[:, 3][k & l] > .2).mean().round(2))
print('per station road bias', np.nanmean(dT, 1).round(1))
