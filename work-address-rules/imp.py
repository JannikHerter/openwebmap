# importance in a dump against QRank, for rows whose object has a wikidata tag: from the store's tags (stdin: id \t qid)
import json,sys,gzip,collections,math
qid=dict(l.rstrip('\n').split('\t')[:2] for l in open(sys.argv[2]))
need=set(qid.values()); q={}
for l in gzip.open(sys.argv[3],'rt'):
    a,b=l.rstrip().split(',')
    if a in need: q[a]=int(b)
pts=[];kinds=collections.defaultdict(list)
for l in open(sys.argv[1]):
    j=json.loads(l)
    if j["type"]!="Place": continue
    k=j["content"]; k=k if isinstance(k,list) else [k]
    for r in k:
        if "object_type" not in r: continue
        i=f'{r["object_type"]}{r["object_id"]}'
        if i in qid: pts.append((q.get(qid[i],0),r["importance"],i,(r.get("name") or {}).get("name"),r["osm_key"]+"="+r["osm_value"]))
        else: kinds[(r["address_type"],r["osm_key"]+"="+(r["osm_value"] if r["osm_key"] in("place","boundary","highway","railway") else "*"))].append(r["importance"])
pts.sort(reverse=True)
print(len(pts)); 
for p in pts[:25]+pts[25::max(1,len(pts)//50)]: print(p)
for k,v in sorted(kinds.items(),key=lambda x:-len(x[1]))[:45]:
    v.sort(); print(k,len(v),*(f"{v[int(len(v)*f)]:.2e}" for f in (0,.1,.5,.9,.999)))
