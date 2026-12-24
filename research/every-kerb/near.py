"""How often is a kerb said to be 'at most 3 cm' really higher? Natural mix (dev), heights freed of the noise (EM), noise from strips.py."""
from tune import *
m=np.array([f['med'] for f in F if f['ok'] and f['g']=='nat' and f['r']['dist']<=1 and f['n']>=6 and f['rm']<=.03])*100
g=np.arange(-6,20,.1)
print(len(m),'kerbs')
for sd in(.7,1.0,1.4):
    # a tenth of the measurements with three times the noise: the tails seen between the strips
    N=lambda x:.9*np.exp(-x**2/2/sd**2)/sd+.1*np.exp(-x**2/18/sd**2)/sd/3
    K=N(m[:,None]-g[None]); w=np.ones(len(g))/len(g)
    for _ in range(300): q=K*w; q/=q.sum(1,keepdims=True); w=q.mean(0)
    rng=np.random.default_rng(1); t=rng.choice(g,400000,p=w); o=t+np.where(rng.random(t.size)<.1,3,1)*sd*rng.standard_normal(t.size)
    for lim in(1.0,1.5,2.0,2.5,3.0):
        k=(o<=lim)&(o>=-3); print(f'noise {sd} said free if measured <= {lim}: {k.mean():.0%} of kerbs; really over 3 cm {(t[k]>3).mean():.1%}, over 4 cm {(t[k]>4).mean():.1%}, over 5 cm {(t[k]>5).mean():.1%}, over 6 cm {(t[k]>6).mean():.1%}')
