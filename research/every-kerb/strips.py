"""Measuring noise: the same kerb from two flight strips of the same scan, dev half (no truth is looked at)."""
import os; os.environ['OPENBLAS_NUM_THREADS']='1'
import sys; sys.argv=['x','','','gh/nodes']
from evalnodes import *
def med(P,l,gg,at):
    if len(P)<60: return None
    rr=edge(cKDTree(P[:,:2]),P,l,gg,around=at,reach=4)
    w=np.array([q for q in rr if abs(q[0]-at)<=.51],float) if len(rr) else np.zeros((0,11))
    if len(w)<2 or not np.isfinite(w[:,3]).all() or w[:,7].min()<3 or w[:,6].max()>.03: return None
    return float(np.median(w[:,3])),int(w[:,7].min()),float(np.median(w[:,4]))
def two(e):
    f=pathlib.Path('gh/nodes')/f"{e['id']}.npz"
    if not f.exists(): return None
    d=np.load(f); x,y=e['xy']; p=shapely.Point(x,y); g=d['c']==2
    P=np.c_[d['x'],d['y'],d['z'].astype(float),d['s'],d['i']][g]; P[:,0]+=x; P[:,1]+=y
    ids,c=np.unique(P[:,3],return_counts=True)
    if len(ids)<2 or np.sort(c)[-2]<150: return None
    ways=[(shape(q['geometry']),q['properties']) for q in json.loads(str(d['ways'])) if q['properties'].get('relatieve_hoogteligging') in(0,None)]
    E=edges(ways,(x-7,y-7,x+7,y+7))
    if not E: return None
    l,gg,_,_=min(E,key=lambda a:a[0].distance(p)); 
    if l.distance(p)>1: return None
    at=l.project(p); a,b=ids[np.argsort(c)[-2:]]; A=med(P[P[:,3]==a],l,gg,at); B=med(P[P[:,3]==b],l,gg,at); C=med(P,l,gg,at)
    return dict(id=e['id'],cls=e['cls'],a=A,b=B,c=C) if A and B and C else None
if __name__=='__main__':
    S=json.load(open('s2_dev.json'))
    with ProcessPoolExecutor(2) as ex: R=[r for r in ex.map(two,S,chunksize=10) if r]
    json.dump(R,open('strips_dev.json','w')); D=np.array([r['a'][0]-r['b'][0] for r in R])*100; m=np.array([r['c'][0] for r in R])*100
    mad=lambda x:1.4826*np.median(abs(x-np.median(x)))
    print(len(R),'pairs; difference median',round(np.median(D),2),'MAD sd',round(mad(D),2),'sd',round(D.std(),2),'beyond 3 cm',f'{(abs(D)>3).mean():.0%}')
    for lo,hi in((-3,3),(3,6),(6,20)): k=(m>=lo)&(m<hi); print('height',lo,hi,'n',k.sum(),'one strip: noise',round(mad(D[k])/2**.5,2),'cm; differences beyond 3 cm',f'{(abs(D[k])>3).mean():.0%}')
