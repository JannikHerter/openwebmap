import sys, numpy as np
from pathlib import Path
F=Path(sys.argv[1]); rng=np.random.default_rng(1)
A=[];LW=[]
for k,w in enumerate(('2018_2019','2019_2020','2020_2021')):
    a=np.load(F/f'rows-{w}.npy'); m=np.load(F/f'lw-{w}.npy')
    key=lambda s,r,l:(s.astype(np.int64)*10000+(r+100).astype(np.int64))*100+l.astype(np.int64)
    mk=key(m[:,0],m[:,1],m[:,2]); o=np.argsort(mk); mk=mk[o]; v=m[o,4]
    # road runs start 3 h after the MEPS run they use: take the newest run at least 1 h older
    best=np.full(len(a),np.nan,np.float32); rs=a[:,6]-a[:,4]
    for back in (9,8,7,6,5,4,3,2,1):
        q=key(a[:,0],rs-back,a[:,4]+back); i=np.clip(np.searchsorted(mk,q),0,len(mk)-1)
        hit=mk[i]==q; best[hit]=v[i][hit]
    A.append(a); LW.append(best)
a=np.concatenate(A); lw=np.concatenate(LW)
good=np.isfinite(a).all(1); print('dropped without a value:',(~good).sum(),'of',len(a)); a=a[good]; lw=lw[good]
st,lane,sen,sky,lead,rh,vi,t,r,o=a.T; vh=(rh+lead)%24; d=vi/24
print('stations',len(set(st)),'long wave known',np.isfinite(lw).mean().round(3))
rm=lambda e:np.sqrt(np.mean(e**2))
def line(n,m):
    ids=np.unique(st[m])
    if m.sum()<500: return
    et,er=t[m]-o[m],r[m]-o[m]; s=st[m]
    a2=np.array([((et[s==i]**2).sum(),(er[s==i]**2).sum()) for i in ids])
    g=[]
    for _ in range(1000):
        x=a2[rng.integers(0,len(ids),len(ids))].sum(0); g.append(100*(1-np.sqrt(x[0]/x[1])))
    f=o[m]<0; ht=t[m]<0; hr=r[m]<0
    c=lambda h:f"{100*(h&f).sum()/max(f.sum(),1):.0f}/{100*(h&~f).sum()/max(h.sum(),1):.0f}"
    print(f"{n:30s} st {len(ids):2d} n {m.sum():7d} | none {rm(er):.2f} ({er.mean():+.2f}) sky {rm(et):.2f} ({et.mean():+.2f}) | gain {100*(1-rm(et)/rm(er)):+5.1f} % [{np.percentile(g,2.5):+.1f} {np.percentile(g,97.5):+.1f}] sd-gain {100*(1-et.std()/er.std()):+5.1f} % | <0: {c(hr)} -> {c(ht)}")
ok=lead>=3; day=(vh>=8)&(vh<=14); night=(vh>=18)|(vh<=4); clear=lw<-50; cloudy=lw>-20
for n,m in (('all',ok),('day',ok&day),('night',ok&night),('clear night',ok&night&clear),('cloudy night',ok&night&cloudy),('clear night, road -3..3',ok&night&clear&(np.abs(o)<3)),('all, road -3..3',ok&(np.abs(o)<3))): line(n,m)
for lo,hi in ((0,.78),(.78,.82),(.82,.86),(.86,.91),(.91,1.01)):
    m=ok&(sky>=lo)&(sky<hi); print('-- sky view',lo,hi)
    line(' day',m&day); line(' night',m&night); line(' clear night',m&night&clear)
