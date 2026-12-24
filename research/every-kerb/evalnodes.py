import os
os.environ['OPENBLAS_NUM_THREADS']='1'
import sys,warnings,json,pathlib; warnings.filterwarnings('ignore')
import kerb2; from kerb2 import *
from concurrent.futures import ProcessPoolExecutor
kerb2.BLUR=0.11; kerb2.SIG=0.018
SIDE=("begroeid",)
def guard(T,P,line,walk,at):
    """The largest step anywhere within 1.5 m across the line, over the metre of opening: against a kerb that isn't where the map says."""
    p=line.interpolate(at); a=line.interpolate(max(0,at-.5)); b=line.interpolate(min(line.length,at+.5)); t=np.array([b.x-a.x,b.y-a.y]); L=np.hypot(*t)
    if L<.2: return None
    t/=L; n=np.array([-t[1],t[0]]); q=P[T.query_ball_point([p.x,p.y],2.8)]; v=q[:,:2]-[p.x,p.y]; s=v@t; d=v@n; m=(abs(s)<.75)&(abs(d)<2.5); d,s,z=d[m],s[m],q[m,2]; best=0.0; scan=[]
    for d0 in np.arange(-1.5,1.51,.15):
        e=d-d0; k=abs(e)<.8; H=ndtr(e[k]/kerb2.BLUR)
        if (e[k]>.1).sum()<5 or (e[k]<-.1).sum()<5: continue
        A=np.c_[np.ones(k.sum()),H,e[k],s[k]]; R=np.diag([1e-4,1e-4,kerb2.SIG/.05,kerb2.SIG/.08]); zz=z[k]-np.median(z[k]); w=np.ones(len(zz))
        for _ in range(3):
            N=(A*w[:,None]).T@A+R@R; x=np.linalg.solve(N,(A*w[:,None]).T@zz); r=abs(zz-A@x); w=np.minimum(1,.036/np.maximum(r,1e-6))*(r<.09)
        se=kerb2.SIG*np.sqrt(np.linalg.inv(N)[1,1]); best=max(best,abs(x[1])-1.0*se); scan.append((round(float(d0),2),round(float(x[1]),4),round(float(se),4)))
    return round(float(best),4),scan
def one(e):
    f=pathlib.Path(sys.argv[3])/f"{e['id']}.npz"
    if not f.exists(): return None
    try: d=np.load(f)
    except Exception: return None
    x,y=e['xy']; p=shapely.Point(x,y); g=d['c']==2
    P=np.c_[d['x'],d['y'],d['z'].astype(float),d['s'],d['i']][g]; P[:,0]+=x; P[:,1]+=y; o=dict(id=e['id'],grp=e.get('grp'),cls=e['cls'],tag=e['tags'].get('kerb'),h_tag=e['h'],split=e['split'],ts=e['ts'],n=len(P),xy=e['xy'])
    if len(P)<50: return o
    ways=[]
    for q in json.loads(str(d['ways'])):
        if q['properties'].get('relatieve_hoogteligging') in(0,None): ways.append((shape(q['geometry']),q['properties']))
    E=edges(ways,(x-7,y-7,x+7,y+7))
    if not E: return o
    l,gg,wq,rq=min(E,key=lambda a:a[0].distance(p)); o['dist']=l.distance(p); o['road']=rq['functie']
    if o['dist']>3: return o
    at=l.project(p); rr=edge(cKDTree(P[:,:2]),P,l,gg,around=at,reach=4)
    if len(rr): gd=guard(cKDTree(P[:,:2]),P,l,gg,at); o['guard'],o['scan']=gd if gd else (None,None)
    if len(rr): o['at']=at; o['rows']=np.round(rr,4).tolist()
    return o
if __name__=='__main__':
    S=json.load(open(sys.argv[1])); 
    with ProcessPoolExecutor(2) as ex: R=[r for r in ex.map(one,S,chunksize=10) if r]
    json.dump(R,open(sys.argv[2],'w')); print(len(R),'with rows',sum('rows' in r for r in R))
