"""Third sample, fresh: tagged Dutch kerbs at least 30 m from any used before, not in Utrecht. All raised ones, 1,800 of the others in their natural mix."""
import json,random,collections,re,numpy as np
from scipy.spatial import cKDTree
def num(v):
    m=re.fullmatch(r'\s*([\d.]+)\s*(cm)?',v or ''); return None if not m else float(m[1])/(100 if m[2] else 1)
K=json.load(open('osm/nl_kerbs.json')); used=[s['xy'] for f in('sample.json','sample2.json','sample_l.json') for s in json.load(open(f)) if f!='sample.json' or s.get('split')!='test']  # sample.json's test half was never fetched; T=cKDTree(used); rnd=random.Random(3); rnd.shuffle(K); out=[]; cnt=collections.Counter(); low=0
hi=lambda e:(num(e['tags'].get('kerb:height'))>.031) if num(e['tags'].get('kerb:height')) is not None else e['tags'].get('kerb')=='raised'
ok=[e for e in K if e['tags'].get('kerb') in('raised','lowered','flush') and e['jaar'] in(2025,2026)]
share=sum(map(hi,ok))/len(ok)
for e in ok:
    x,y=e['xy']; t=(int(x//1000),int(y//1000)); h=hi(e)
    if 130<=t[0]<=140 and 450<=t[1]<=460 or not(8<x%1000<992 and 8<y%1000<992) or T.query([x,y])[0]<30 or cnt[t,h]>=(60 if h else 6) or (not h and low>=1800): continue
    cnt[t,h]+=1; low+=not h; out.append(dict(id=e['id'],xy=[round(x,2),round(y,2)],jaar=e['jaar'],ts=e['ts'][:10],tags={a:b for a,b in e['tags'].items() if a in('kerb','kerb:height')},cls=e['tags']['kerb'],h=num(e['tags'].get('kerb:height')),grp='raised' if h else 'low',split='s3'))
tiles=sorted({(int(o['xy'][0]//1000),int(o['xy'][1]//1000)) for o in out}); half=set(tiles[::2])
for i in(0,1): json.dump([o for o in out if ((int(o['xy'][0]//1000),int(o['xy'][1]//1000)) in half)==(i==0)],open(f'sample3_{i}.json','w'))
print(len(out),collections.Counter(o['cls'] for o in out),'high',sum(o['grp']=='raised' for o in out),len(tiles),'tiles; share of raised in all tagged kerbs',round(share,4))
