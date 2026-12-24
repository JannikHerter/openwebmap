"""FMI's own model runs scored again from the raw files: road temperature with the lidar sky (test) and without
(ref) next to what the station measured.   sky_gain.py <folder> <winter, 2018_2019>  -> rows-<winter>.npy
columns: station, lane, sensor, sky view, lead h, run hour, valid hour index, test, ref, observed"""
import sys, calendar, time
from pathlib import Path
import numpy as np
F, W = Path(sys.argv[1]), sys.argv[2]
y = int(W[:4])
hour = lambda s: calendar.timegm((int(s[:4]), int(s[4:6]), int(s[6:8]), int(s[-2:]), 0, 0)) // 3600
svf = {}
for l in open(F/'local_horizons.txt'):
    p = l.split(); svf[p[0]] = float(np.mean(np.cos(np.radians(np.array(p[-360:], float)))**2))
T0 = hour(f'{y}100100'); N = 183*24 + 48
O = {}; cur = None
for l in open(F/f'rws_data_{W}.txt'):
    if l[0] in '*-': continue
    if len(l) < 12: cur = O.setdefault(l.strip(), np.full((N, 2), np.nan)); continue
    if l[11:15] == '0000':
        p = l.split(); i = hour(l[:8] + l[9:11]) - T0
        if 0 <= i < N: cur[i] = float(p[2]), float(p[3])
out = []
for m in [(y,10),(y,11),(y,12),(y+1,1),(y+1,2),(y+1,3)]:
    run = 0; block = None
    for l in open(F/f'tsurf_model_{m[0]}{m[1]:02d}.txt'):
        c = l[0]
        if c in '*-': continue
        p = l.split()
        if len(p) == 1:
            if '_' in l:
                s, lane, sensor = p[0].split('_')
                obs = O[s][:, int(sensor)-1] if s in O and int(sensor) < 3 else None
                sky = svf.get(s+lane, np.nan)
            else: run = hour(p[0]) - T0; rh = int(p[0][-2:])
            continue
        if obs is None or p[0] == '00': continue
        i = run + int(p[0])
        if i < N and -45 < obs[i] < 60:
            out.append((int(s), int(lane), int(sensor), sky, int(p[0]), rh, i, float(p[1]), float(p[2]), obs[i]))
np.save(F.parent/f'rows-{W}.npy', np.array(out, np.float32)); print(W, len(out))
