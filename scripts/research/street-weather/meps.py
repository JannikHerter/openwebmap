"""MEPS net long wave per station, run and lead -> lw-<winter>.npy : station, run hour index, lead, t2m, lwnet, sw"""
import sys, calendar
from pathlib import Path
import numpy as np
F, W = Path(sys.argv[1]), sys.argv[2]; y=int(W[:4])
hour=lambda s: calendar.timegm((int(s[:4]),int(s[4:6]),int(s[6:8]),int(s[-2:]),0,0))//3600
T0=hour(f'{y}100100'); out=[]; bad=0
for f in sorted(F.glob('meps_forecasts_*.txt')):
    ym=f.stem.split('_')[2]; 
    if not (f'{y}10'<=ym<=f'{y+1}03'): continue
    st=run=None
    for l in open(f):
        if l[0] in '*-': continue
        p=l.split()
        if '*' in l: bad+=1; print('cut line',f.name,l[:90].strip()); continue
        if len(p)==1:
            if len(p[0])==10: run=hour(p[0])
            else: st=int(p[0].split('_')[0])
            continue
        t=hour(p[0][:8]+p[0][8:10]) if len(p[0])==10 else hour(p[0][:8]+p[0][9:11])
        new=run>=hour('2021011900')
        out.append((st,run-T0,t-run,float(p[1]),float(p[5] if new else p[7]),float(p[8] if new else p[10])))
a=np.array(out,np.float32); np.save(F.parent/f'lw-{W}.npy',a); print(W,a.shape,a[5],np.nanpercentile(a[:,4],[1,50,99]))
