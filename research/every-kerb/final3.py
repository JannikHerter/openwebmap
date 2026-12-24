"""Second deciding test, on sample3 (fresh). Fixed before its data were fetched, run ONCE.
Rule = final.py's, plus: nothing 0.2 to 2.6 m above the ground within 1.5 m of the opening (a parked car hides the kerb).
Raised kerbs' share in the mix: 19.1 % (all tagged Dutch kerbs with a scan of 2025/26). A crossing has two kerbs.
PASS: per crossing <= 2 %. PASS FOR SURE: also the upper end of the 95 % interval, from resampling whole square kilometres, <= 2 %
(Clopper-Pearson if no wrong one is found or it gives the larger value)."""
import json,sys,numpy as np
from concurrent.futures import ProcessPoolExecutor
from final import free,high,cp
from above_nl import ab
S=.191
if __name__=='__main__':
    R=json.load(open(sys.argv[1])); F=[r for r in R if free(r)]
    with ProcessPoolExecutor(2) as e: A=list(e.map(ab,F,chunksize=20))
    say={r['id'] for r,a in zip(F,A) if a[0]==0}; hi=[r for r in R if high(r)]; low=[r for r in R if not high(r)]; k=sum(r['id'] in say for r in hi); q=sum(r['id'] in say for r in low)
    W=lambda p,q:S*p/(S*p+(1-S)*q) if p+q else 0; X=lambda w:1-(1-w)**2; c=cp(k,len(hi)); w=W(k/len(hi),q/len(low))
    T={}; [T.setdefault((int(r['xy'][0]//1000),int(r['xy'][1]//1000)),[]).append((high(r),r['id'] in say)) for r in R]; M=np.array([[sum(h for h,_ in v),sum(h and s for h,s in v),sum(not h for h,_ in v),sum(s and not h for h,s in v)] for v in T.values()]); rng=np.random.default_rng(3)
    B=[W(m[1]/m[0],m[3]/m[2]) for m in(M[rng.integers(0,len(M),len(M))].sum(0) for _ in range(4000))]
    up=max(np.percentile(B,97.5),W(c[1],q/len(low)))
    print(f'{len(R)} kerbs in {len(T)} km2; free said for {q}/{len(low)} low = {q/len(low):.1%}, {k}/{len(hi)} over 3 cm = {k/len(hi):.2%} (without the new condition {sum(map(high,F))})')
    print(f'WRONG PER KERB {w:.2%} (upper {up:.2%}); PER CROSSING {X(w):.2%} (upper {X(up):.2%})')
    for r in hi:
        if r['id'] in say: print('  wrong:',r['id'],r['h_tag'],r['ts'],r['road'],round(r['dist'],2),[round(v[3]*100,1) for v in r['rows'] if abs(v[0]-r['at'])<3],r['xy'])
