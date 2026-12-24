import sys,gzip,collections,math,statistics as st
o=collections.defaultdict(dict)
for l in open('out/imp.tags'):
    k,i,v=l.rstrip('\n').split('\t')[:3]; o[i][k]=v
need={t['wikidata'].split(';')[0] for t in o.values() if 'wikidata' in t}
q={}
for l in gzip.open('wiki/qrank.csv.gz','rt'):
    a,b=l.rstrip().split(',')
    if a in need: q[a]=int(b)
g=collections.defaultdict(list); n=collections.Counter()
for i,t in o.items():
    k='place='+t['place'] if 'place' in t else next((x for x in('railway','historic','tourism','amenity','natural','waterway','boundary','highway') if x in t),None)
    if not k: continue
    if k in('railway','historic','amenity','natural','highway','tourism'): k+='='+t[k]
    n[k]+=1
    if 'wikidata' in t: g[k].append(q.get(t['wikidata'].split(';')[0],0))
for k,v in sorted(g.items(),key=lambda x:-st.median(x[1])):
    if len(v)<25: continue
    v.sort(); print(f"{k:28} n {n[k]:6} wiki {100*len(v)/n[k]:5.1f}% views", *(v[int(len(v)*f)] for f in(.1,.25,.5,.75,.9,.999)))
pts=[(math.log10(float(t['population'])),math.log10(q[t['wikidata']])) for t in o.values() if t.get('population','').isdigit() and float(t['population'])>0 and q.get(t.get('wikidata'),0)>0]
b=collections.defaultdict(list)
for x,y in pts: b[int(x*2)/2].append(y)
print(len(pts),'corr',st.correlation(*zip(*pts)),st.linear_regression(*zip(*pts)))
for k,v in sorted(b.items()): print(f"population 10^{k}: n {len(v)} median views {10**st.median(v):.0f} sd {st.pstdev(v):.2f}")
