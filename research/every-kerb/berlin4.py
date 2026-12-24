"""Clean second test: tile 389_5822 of Berlin, never looked at before this file was pushed. Truth: the city's kerb classes of 2014
(bor 1: over 3 cm, 2: 3 cm, 3: 0 cm). Same settings as in Utrecht. Kerbs rebuilt since 2014 count as errors.
free: final.py, unchanged. step: median >= 6 cm and nowhere under 4 cm over the metre, >= 6 points a side, fit error <= 3 cm.
Wrong step = class 0 cm or 3 cm."""
import os; os.environ['OPENBLAS_NUM_THREADS']='1'
import sys; X0,Y0=int(sys.argv[1]),int(sys.argv[2]); sys.argv=['x','','','']
import json,laspy; from evalnodes import *; from final import free,cp; from berlin_get import wfs
O=np.array([X0*1000.,Y0*1000.]); name=f'{X0}_{Y0}'; f=f'pts/berlin_{name}.npy'
if not os.path.exists(f):
    X=[]
    with laspy.open(f'berlin/{name}.las') as r:
        for c in r.chunk_iterator(1_500_000): m=np.asarray(c.classification)==2; X.append(np.c_[np.asarray(c.x)[m]-O[0],np.asarray(c.y)[m]-O[1],np.asarray(c.z)[m],np.asarray(c.point_source_id)[m],np.zeros(m.sum())])
    np.save(f,np.vstack(X)); del X
L={}
for l in('bd_bordstein','cl_gehweg','by_gehwegueberfahrt'):
    g=f'berlin/{l}_{name}.json'
    if not os.path.exists(g): wfs(l,(*O,*(O+1000)),g)
    L[l]=json.load(open(g))
P=np.load(f); T=cKDTree(P[:,:2]); mv=lambda g: shapely.transform(g,lambda a:a-O)
W=[mv(shape(x['geometry'])) for l in('cl_gehweg','by_gehwegueberfahrt') for x in L[l]]; t=STRtree(W); R=[]
def step(r):
    w=np.array([q for q in r['rows'] if abs(q[0]-r['at'])<=.51],float)
    return len(w)>=2 and bool(np.isfinite(w[:,3]).all()) and np.median(w[:,3])>=.06 and w[:,3].min()>=.04 and w[:,7].min()>=6 and w[:,6].max()<=.03
for x in L['bd_bordstein']:
    l=shapely.line_merge(mv(shape(x['geometry'])))
    if l.geom_type!='LineString' or l.length<1: continue
    at=l.length/2; p=l.interpolate(at)
    if not(0<=p.x<1000 and 0<=p.y<1000): continue
    i=t.query(p.buffer(.4)); w=shapely.union_all([W[j] for j in i]).buffer(.05) if len(i) else None
    if w is None or w.is_empty: continue
    o=dict(bor=x['properties']['bor'],xy=[p.x+O[0],p.y+O[1]],dist=0,at=at,len=l.length); rr=edge(T,P,l,w,around=at,reach=4)
    if len(rr): g=guard(T,P,l,w,at); o['guard']=g[0] if g else None; o['rows']=np.round(rr,4).tolist()
    o['free']=bool(free(o)); o['step']=bool('rows' in o and step(o)); R.append(o)
json.dump(R,open(f'berlin4_{name}.json','w')); print(name,len(P),'ground points')
for b,n in((3,'0 cm'),(2,'3 cm'),(1,'over 3 cm')):
    k=[r for r in R if r['bor']==b]; h=[np.median([q[3] for q in r['rows'] if abs(q[0]-r['at'])<=.51])*100 for r in k if 'rows' in r]; h=[v for v in h if v==v]
    print(f"{n}: {len(k)} kerbs, free {sum(r['free'] for r in k)}, step {sum(r['step'] for r in k)}; measured {len(h)}, height 5/50/95 % {np.round(np.percentile(h,[5,50,95]),1) if h else ''}")
for q,bad in(('free',(1,)),('step',(2,3))):
    n=[r for r in R if r[q]]; b=[r for r in n if r['bor'] in bad]; c=cp(len(b),max(1,len(n))); print(f"said {q}: {len(n)}, wrong {len(b)} = {len(b)/max(1,len(n)):.1%} (95 %: {c[0]:.1%} to {c[1]:.1%})")
