"""The parked-car condition on the Dutch kerbs already used (both halves are tuning data now)."""
import json,numpy as np,os
from final import free,high,cp
from concurrent.futures import ProcessPoolExecutor
def ab(r):
    d=np.load(f"gh/nodes/{r['id']}.npz"); w=[q for q in r['rows'] if abs(q[0]-r['at'])<=.6]
    if not w: return 0,0,0
    c=np.mean([[q[1]-r['xy'][0],q[2]-r['xy'][1]] for q in w],0); D=np.hypot(d['x']-c[0],d['y']-c[1]); g=(d['c']==2)&(D<1.2)
    if g.sum()<3: return 99,99,99
    h=d['z']-np.median(d['z'][g]); k=(d['c']!=2)&(h>.2)&(h<2.6); return tuple(int((k&(D<a)).sum()) for a in(1.5,2.0,2.5))
if __name__=='__main__':
    R=[r for f in('e2_dev.json','e2_test.json') for r in json.load(open(f))]; F=[r for r in R if 'rows' in r and free(r)]
    print('classes in a file',np.unique(np.load(f"gh/nodes/{F[0]['id']}.npz")['c'],return_counts=True))
    with ProcessPoolExecutor(2) as e: A=list(e.map(ab,F,chunksize=20))
    hi=[r for r in R if high(r)]; nat=[r for r in R if r['grp']=='nat']; low=[r for r in nat if not high(r)]; s=1-len(low)/len(nat)
    for j,rad in enumerate((None,1.5,2.0,2.5)):
        for mx in((0,) if rad is None else(0,2)):
            k=[r for r,a in zip(F,A) if rad is None or a[j-1]<=mx]; b=sum(map(high,k)); q=sum(not high(r) and r['grp']=='nat' for r in k)/len(low); c=cp(b,len(hi)); W=[s*p/(s*p+(1-s)*q) for p in(b/len(hi),*c)]
            print(f'radius {rad} allowed {mx}: free {q:.0%} of low, wrong {b}/{len(hi)}; per kerb {W[0]:.2%} (-{W[2]:.2%}); per crossing {1-(1-W[0])**2:.2%} (-{1-(1-W[2])**2:.2%})')
    used={r['id'] for r in json.load(open('sample2.json'))}|{r['id'] for r in json.load(open('sample.json'))}
    K=json.load(open('osm/nl_kerbs.json')); K=K if isinstance(K,list) else K['elements']; import collections
    left=[k for k in K if k['id'] not in used]; print(len(K),len(left),collections.Counter((k['tags'].get('kerb'),(k.get('timestamp') or '')[:4]>='2025') for k in left).most_common(12)); print(left[0])
