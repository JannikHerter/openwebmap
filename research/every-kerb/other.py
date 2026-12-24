"""What else the measurement can say. Exploring, both halves: no claim, a new sample must confirm it."""
import json,numpy as np
from final import high
R=json.load(open('e2_dev.json'))+json.load(open('e2_test.json')); nat=[r for r in R if r['grp']=='nat']
def med(r):
    if 'rows' not in r or r['dist']>1: return None
    w=np.array([q for q in r['rows'] if abs(q[0]-r['at'])<=.51],float)
    return None if len(w)<2 or not np.isfinite(w[:,3]).all() or w[:,7].min()<6 or w[:,6].max()>.03 else (np.median(w[:,3]),abs(w[:,3]).min())
print('said "a kerb of at least X": how the kerb is tagged (natural mix)')
for X in(.04,.05,.06,.08):
    k=[r for r in nat if med(r) and med(r)[1]>=X]; c={t:sum((r['tag'] if not high(r) else 'over 3')==t for r in k) for t in('flush','lowered','over 3','raised')}
    print(f'{X*100:.0f} cm n {len(k)}',c)
F=[r for r in nat if r['tag']=='flush']; m=[med(r) for r in F]; print('flush tags measured',sum(x is not None for x in m),'of',len(F),'of those over 5 cm',sum(x is not None and x[1]>.05 for x in m))
# wrong frees by age of the tag
hi=[r for r in R if high(r) and med(r)]
for a,b in(('2000','2023'),('2023','2025'),('2025','2027')): k=[r for r in hi if a<=(r['ts'] or '')<b]; print('raised tags edited',a,b,len(k),'measured <=1.5 cm',sum(med(r)[0]<=.015 for r in k))
