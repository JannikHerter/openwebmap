import json,sys,gzip,math,statistics as st,collections
o=collections.defaultdict(dict)
for l in open('out/imp.tags'):
    k,i,v=l.rstrip('\n').split('\t')[:3]
    if k in('wikidata','population'): o[i][k]=v
need={t['wikidata'] for t in o.values() if 'wikidata' in t}; q={}
for l in gzip.open('wiki/qrank.csv.gz','rt'):
    a,b=l.rstrip().split(',')
    if a in need: q[a]=int(b)
pts=[]
for l in open('dumps/lu.jsonl'):
    j=json.loads(l)
    if j['type']!='Place': continue
    k=j['content']; k=k if isinstance(k,list) else [k]
    for r in k:
        i=f"{r.get('object_type')}{r.get('object_id')}"; t=o.get(i,{})
        if 'wikidata' in t: pts.append((q.get(t['wikidata'],0),r['importance'],r['osm_key']+'='+r['osm_value']))
print(len(pts))
w=[(math.log10(v),i) for v,i,_ in pts if v>0 and i>0.12]
print('with importance',len(w),'corr',st.correlation(*zip(*w)),st.linear_regression(*zip(*w)))
b=collections.defaultdict(list)
for v,i,_ in pts: b[int(2*math.log10(v+1))/2].append(i)
for k,v in sorted(b.items()): print(k,len(v),'none',sum(x<.12 for x in v),'median',st.median(v))
# spearman of the known ones
def rank(x): s=sorted(range(len(x)),key=lambda i:x[i]); r=[0]*len(x); [r.__setitem__(j,n) for n,j in enumerate(s)]; return r
print('ranks',st.correlation(rank([a for a,_ in w]),rank([b for _,b in w])))
