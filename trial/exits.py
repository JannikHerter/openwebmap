"""Derived per platform: exits with seconds in and out. exits.py FEED.zip OUT.json; prints how the times look."""
import csv,io,json,sys,zipfile,heapq,collections,math
def rows(z,n):
    m={i.filename.split('/')[-1]:i for i in z.infolist()}
    yield from csv.DictReader(io.TextIOWrapper(z.open(m[n]),'utf-8-sig',newline=''))
def dist(a,b): return math.hypot(a[0]-b[0],(a[1]-b[1])*math.cos(math.radians(a[0])))*111320
def search(g,s,kind,through):
    d={s:0};q=[(0,s)];end={}
    while q:
        w,u=heapq.heappop(q)
        if w>d[u]: continue
        if u!=s and kind[u]=='2': end[u]=w; continue
        if u!=s and kind[u] not in through: continue
        for v,c in g.get(u,()):
            if w+c<d.get(v,1e9): d[v]=w+c; heapq.heappush(q,(w+c,v))
    return end,d
z=zipfile.ZipFile(sys.argv[1]); kind={};par={};at={};name={};desc={};pc={}
for r in rows(z,'stops.txt'):
    i=r['stop_id'];kind[i]=(r.get('location_type') or '0');par[i]=r.get('parent_station') or '';name[i]=r['stop_name'];desc[i]=r.get('stop_desc') or '';pc[i]=r.get('platform_code') or ''
    try: at[i]=(float(r['stop_lat']),float(r['stop_lon']))
    except ValueError: pass
fw=collections.defaultdict(list);bw=collections.defaultdict(list);per=collections.defaultdict(lambda:collections.defaultdict(collections.Counter));rat=collections.defaultdict(list)
land=lambda i:i.split(':')[1][:2] if i.startswith('de:') and ':' in i else i[:3]
top=lambda i:par.get(i) or i
for r in rows(z,'pathways.txt'):
    a,b=r['from_stop_id'],r['to_stop_id'];s=float(r.get('traversal_time') or 0)
    if a not in kind or b not in kind or top(a)!=top(b): continue
    if s<=0:
        per[land(a)][r['pathway_mode']]['none']+=1; continue
    per[land(a)][r['pathway_mode']][int(s)]+=1
    if a in at and b in at and dist(at[a],at[b])>=15: rat[land(a),r['pathway_mode']].append(s/dist(at[a],at[b]))
    fw[a].append((b,s));bw[b].append((a,s))
    if r.get('is_bidirectional')=='1': fw[b].append((a,s));bw[a].append((b,s))
for l,m in sorted(per.items()):
    for k,c in sorted(m.items()):
        v=sorted(rat[l,k]); q=[round(v[int(len(v)*x/100)],2) for x in(5,50,95)] if v else None
        print('land',l,'mode',k,'n',sum(c.values()),'most',c.most_common(6),'s/m',q)
out={}
for s,k in kind.items():
    if k!='0' or s not in at: continue
    o,_=search(fw,s,kind,('3','4')); i,_=search(bw,s,kind,('3','4'))
    ex=[[*at[x],round(i[x]) if x in i else None,round(o[x]) if x in o else None,desc[x]] for x in {*o,*i} if x in at]
    if ex: out[s]=[name[s],pc[s],*at[s],ex]
json.dump(out,open(sys.argv[2],'w'),ensure_ascii=False)
# the file's own times to change against its ways between the same two platforms
seen=0;diff=[]
try:
    for r in rows(z,'transfers.txt'):
        a,b=r['from_stop_id'],r['to_stop_id'];t=r.get('min_transfer_time')
        if a==b or not t or a not in fw or b not in bw or r.get('from_trip_id') or r.get('from_route_id') or top(a)!=top(b): continue
        _,d=search(fw,a,kind,('3','4','0'))
        if b in d: seen+=1; diff.append((d[b]-float(t),a,b,float(t),d[b]))
    diff.sort(key=lambda x:x[0]); print('changes with both',seen,'way minus given',{x:diff[int(len(diff)*x/100)][0] for x in(5,25,50,75,95)} if diff else '')
    c=collections.Counter(int(x[3]) for x in diff); print('given',c.most_common(8))
except KeyError: print('no transfers')
