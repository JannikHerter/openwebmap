import json,sys,collections
c=collections.Counter(); keys=collections.Counter(); t=collections.Counter(); ex={}
for l in open(sys.argv[1]):
    j=json.loads(l)
    if j["type"]!="Place": continue
    k=j["content"]; k=k if isinstance(k,list) else [k]
    for r in k:
        n=r.get("name") or {}
        t[r.get("address_type")]+=1
        for q in n: keys[q.split(":")[0]]+=1
        if "name" not in n:
            s=(tuple(sorted({q.split(":")[0] for q in n})), "nr" if r.get("housenumber") else "")
            c[s]+=1; ex.setdefault(s,(r.get("object_type"),r.get("object_id"),r.get("osm_key"),r.get("osm_value"),n))
print(t); print(keys)
for s,n in c.most_common(20): print(n,s,ex[s])
