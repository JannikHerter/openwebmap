"""Where are the unknown points? Per block (zoom-11 tile named x_y or so): unknown share, and its neighbours in the lidar index."""
import glob, os, numpy as np
rows=[]
for f in glob.glob('ni/sky/*.npz'):
    with np.load(f) as d: k=d['known']; n=len(k); l=d['line']; rows.append((n-int(k.sum()),n,os.path.basename(f)[:-4],l[:,0].mean()/1e5,l[:,1].mean()/1e5))
rows.sort(reverse=True); u=sum(r[0] for r in rows); n=sum(r[1] for r in rows)
print('blocks',len(rows),'points',n,'unknown',u,f'{u/n:.3f}')
for r in rows[:22]: print(r[2],r[0],f'{r[0]/r[1]:.2f} km {r[3]:.0f},{r[4]:.0f}')
print('blocks with more than 20 % unknown:',sum(r[0]>.2*r[1] for r in rows),'holding',sum(r[0] for r in rows if r[0]>.2*r[1])/u)
