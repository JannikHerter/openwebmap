"""Berlin, two tiles used for tuning: does 'something stands there' (points 0.2-3.5 m above ground near the kerb) remove the wrong ones?"""
import json,numpy as np
A=[]
for n in('391_5819','389_5822'):
    R=json.load(open(f'berlin4_{n}.json')); z=np.load(f'above_{n}.npz'); r=np.hypot(*z['x'][:,:2].T)
    for k,q in enumerate(R): q['above']=np.sort(r[(z['i']==k)&(z['x'][:,2]<2.6)]); q['tile']=n
    A+=R
for q,bad in(('free',(1,)),('step',(2,3))):
    print(q,'radius/points allowed: said, wrong per tile')
    for rad in(0,1.0,1.5,2.0,2.5):
        for mx in(0,2,5):
            k=[r for r in A if r[q] and (r['above']<rad).sum()<=mx]; t=[(sum(r['tile']==n for r in k),sum(r['tile']==n and r['bor'] in bad for r in k)) for n in('391_5819','389_5822')]
            w=sum(b for _,b in t); print(f'  {rad} {mx}: {t} -> {w}/{len(k)} {w/max(1,len(k)):.1%}')
            if rad==0: break
print('left over free wrong:'); 
for r in A:
    if r['free'] and r['bor']==1 and (r['above']<2.0).sum()==0: print(r['tile'],np.round(r['xy'],1),'len',round(r['len'],1),[round(v[3]*100) for v in r['rows'] if v[3]==v[3]],'above<2.5:',len(r['above']))
