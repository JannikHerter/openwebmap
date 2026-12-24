import sys, json, collections
c=collections.defaultdict(collections.Counter)
for l in sys.stdin:
    d=json.loads(l)
    if d.get('type')!='Place': continue
    for p in d['content']:
        t=p.get('address_type')
        if t=='street' or p.get('housenumber'): continue
        k=p['osm_key']
        if k in('building','amenity','shop','office','highway','railway','tourism','craft','information'): 
            if t=='house': continue
        c[(k,p['osm_value'],p.get('osm_type') or p.get('object_type') or '?')][t]+=1
r=collections.defaultdict(list)
for (k,v,o),b in c.items(): r[k].append((sum(b.values()),v,o,dict(b)))
for k,x in r.items():
    print(k,'; '.join(f"{v}/{o} {b}" for n,v,o,b in sorted(x,key=lambda y:-y[0])[:16]))
