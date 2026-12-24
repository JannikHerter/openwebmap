"""How often is 'free' wrong? Truth = OSM's kerb tag ('raised' = over 3 cm; a kerb:height number wins)."""
import json,sys,collections,numpy as np
from rule import verdict
R=json.load(open(sys.argv[1])); split=sys.argv[2]; grp=sys.argv[3].split(','); show=len(sys.argv)>4
C=collections.Counter(); bad=[]
for r in R:
    if r['split']!=split or r['grp'] not in grp: continue
    t='>3' if (r['h_tag'] is not None and r['h_tag']>.031) or (r['h_tag'] is None and r['tag']=='raised') else r['tag'] if r['tag']!='raised' else 'lowered'
    v='no line' if 'rows' not in r else verdict(r['rows'],r['at'],r.get('guard'))[0]; C[t,v]+=1
    if v=='free' and t=='>3': bad.append(r)
V=['free','unsure','step','unknown','no line']; print(split,grp); print('%-9s'%'tag',*['%8s'%v for v in V])
for t in('flush','lowered','>3'): print('%-9s'%t,*['%8d'%C[t,v] for v in V])
f=sum(C[t,'free'] for t in('flush','lowered','>3')); n=C['>3','free']; print(f'said free {f}, of those tagged over 3 cm: {n} = {n/max(f,1):.1%}; of all kerbs over 3 cm, {n/max(1,sum(C[">3",v] for v in V)):.1%} said free; free+step coverage {sum(C[t,v] for t in("flush","lowered",">3") for v in("free","step"))/max(1,sum(C.values())):.0%}')
if show:
    for r in bad: print(r['id'],r['tag'],r['h_tag'],r['ts'],r['road'],'dist',round(r['dist'],2),'guard',r['guard'],[round(v[3]*100,1) for v in r['rows'] if abs(v[0]-r['at'])<1.6])
