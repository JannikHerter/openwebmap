"""The deciding test. Rule and pass mark fixed on the dev half (2026-12-24), then run ONCE on the test half.
free  = over the metre of opening: median height <= 1.5 cm, nowhere over 3 cm or under -3 cm, at least 6 laser points within
        half a metre on each side (row n), fit error <= 3 cm, no step over 3 cm elsewhere within 1.5 m (guard), and the mapped
        kerb at most 1 m from the pavement edge measured (otherwise it may be another kerb).
Truth = OSM: kerb=raised or kerb:height over 3 cm means 'over 3 cm'.
Main number: of the kerbs called free in the natural mix, how many are over 3 cm (share of raised kerbs from 'nat', the rate at
        which they are called free from nat+extra). A crossing has two kerbs: 1-(1-w)^2.
PASS: per crossing <= 2 %. PASS FOR SURE: also the upper end of its 95 % interval <= 2 %.
Not seen by this test: kerbs of 3 to 6 cm called free (raised ones are around 10 cm). near.py estimates those from the noise."""
import json,sys,collections,numpy as np
from scipy.stats import beta
def free(r):
    if 'rows' not in r or r['dist']>1 or r.get('guard') is None or r['guard']>.03: return False
    w=np.array([q for q in r['rows'] if abs(q[0]-r['at'])<=.51],float)
    return len(w)>=2 and bool(np.isfinite(w[:,3]).all()) and np.median(w[:,3])<=.015 and abs(w[:,3]).max()<=.03 and w[:,7].min()>=6 and w[:,6].max()<=.03
def high(r): return r['h_tag']>.031 if r['h_tag'] is not None else r['tag']=='raised'
def cp(k,n): return (0 if k==0 else beta.ppf(.025,k,n-k+1), 1 if k==n else beta.ppf(.975,k+1,n-k))
if __name__=='__main__':
    R=json.load(open(sys.argv[1])); nat=[r for r in R if r['grp']=='nat']; hi=[r for r in R if high(r)]; low=[r for r in nat if not high(r)]
    s=1-len(low)/len(nat); k=sum(map(free,hi)); q=sum(map(free,low))/len(low); c=cp(k,len(hi)); W=lambda p:s*p/(s*p+(1-s)*q); w=[W(p) for p in(k/len(hi),*c)]; x=[1-(1-a)**2 for a in w]
    print(f'{len(R)} kerbs, {set(r["split"] for r in R)}; natural mix {len(nat)}, over 3 cm there {s:.1%}')
    print(f'called free: {q:.1%} of the low ones, {k} of {len(hi)} over 3 cm ({k/len(hi):.2%})')
    print(f'WRONG PER KERB {w[0]:.2%} (95 %: {w[1]:.2%} to {w[2]:.2%}); PER CROSSING {x[0]:.2%} ({x[1]:.2%} to {x[2]:.2%})')
    n=[r for r in nat if free(r)]; b=sum(map(high,n)); d=cp(b,len(n)); print(f'plain count in the natural mix: {b} of {len(n)} = {b/len(n):.1%} ({d[0]:.1%} to {d[1]:.1%})')
    for r in hi:
        if free(r): print('  wrong:',r['id'],r['tag'],r['h_tag'],r['ts'],r['road'],'dist',round(r['dist'],2),[round(v[3]*100,1) for v in r['rows'] if abs(v[0]-r['at'])<2],r['xy'])
