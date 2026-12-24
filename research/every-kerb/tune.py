"""DEV half only: how the limits of the rule trade coverage against wrong 'free'. Never point this at the test half."""
import json,sys,itertools,numpy as np
from scipy.stats import beta
R=json.load(open(sys.argv[1])); assert all(r['split']=='dev' for r in R)
def truth(r): return '>3' if (r['h_tag'] is not None and r['h_tag']>.031) or (r['h_tag'] is None and r['tag']=='raised') else 'low'
def cp(k,n): return (0 if k==0 else beta.ppf(.025,k,n-k+1), 1 if k==n else beta.ppf(.975,k+1,n-k))
F=[]
for r in R:
    f=dict(r=r,t=truth(r),g=r['grp'],ok=False); F.append(f)
    if 'rows' not in r: continue
    w=np.array([q for q in r['rows'] if abs(q[0]-r['at'])<=.51],float)
    if len(w)<2 or not np.isfinite(w[:,3]).all(): continue
    f.update(ok=True,med=np.median(w[:,3]),mx=w[:,3].max(),mn=w[:,3].min(),se=np.median(w[:,4]),semx=w[:,4].max(),d0=abs(w[:,5]).max(),rm=w[:,6].max(),n=w[:,7].min(),sp=np.nanmedian(w[:,10]) if np.isfinite(w[:,10]).any() else .02,guard=r.get('guard') if r.get('guard') is not None else 9)
if __name__=='__main__':
    from collections import Counter
    print('measured', Counter((f['g'],f['t'],f['ok']) for f in F))
    for g in('nat','extra'):
        for t in('flush','lowered','raised'):
            x=np.array([f['med'] for f in F if f['ok'] and f['g']==g and f['r']['tag']==t])*100
            if len(x): print(g,t,len(x),'median height cm, percentiles 5/25/50/75/95:',np.round(np.percentile(x,[5,25,50,75,95]),1),'<=3cm:',f'{(x<=3).mean():.0%}')
    print('med  max  n guard | free of low  | wrong/free nat  (95%)       | raised called free nat+extra')
    for lm,mx,n,gd in itertools.product((.02,.025,.03,.035),(.03,.04),(3,6),(.03,.05,9)):
        def free(f): return f['ok'] and f['med']<=lm and f['mx']<=mx and f['mn']>=-mx and f['n']>=n and f['rm']<=.03 and f['guard']<=gd
        N=[f for f in F if f['g']=='nat']; fr=[f for f in N if free(f)]; bad=sum(f['t']=='>3' for f in fr); low=[f for f in N if f['t']=='low']; hi=[f for f in F if f['t']=='>3']; b2=sum(map(free,hi)); c=cp(bad,max(1,len(fr)))
        print(f"{lm:.3f} {mx:.2f} {n} {gd:<4} | {sum(map(free,low))}/{len(low)} {sum(map(free,low))/len(low):.0%} | {bad}/{len(fr)} {bad/max(1,len(fr)):.1%} ({c[0]:.1%}-{c[1]:.1%}) | {b2}/{len(hi)} {b2/len(hi):.1%}")
