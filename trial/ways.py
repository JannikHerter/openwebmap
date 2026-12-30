"""Per feed: which platforms have ways to the street, with what data, and how long. ways.py OUT.json FEED.zip…"""
import csv,io,json,sys,zipfile,heapq,collections,statistics as st,os,math
def rows(z,names,n):
    if n not in names: return
    yield from csv.DictReader(io.TextIOWrapper(z.open(names[n]),'utf-8-sig',newline=''))
def dist(a,b):
    return math.hypot(a[0]-b[0],(a[1]-b[1])*math.cos(math.radians(a[0])))*111320
def one(p):
    z=zipfile.ZipFile(p); names={i.filename.split('/')[-1]:i for i in z.infolist()}
    if 'pathways.txt' not in names or names['pathways.txt'].file_size<300: return None
    kind={};par={};at={};name={}
    for r in rows(z,names,'stops.txt'):
        i=r['stop_id'];kind[i]=(r.get('location_type') or '0').strip() or '0';par[i]=r.get('parent_station') or '';name[i]=r.get('stop_name')
        try: at[i]=(float(r['stop_lat']),float(r['stop_lon']))
        except (ValueError,TypeError): pass
    pf={i:(par[i] if k=='4' else i) for i,k in kind.items() if k in('0','4')}  # a boarding area is its platform's
    ratio=[]
    g=collections.defaultdict(list); modes=collections.defaultdict(lambda:[0,0,0,0]); n=t=0
    for r in rows(z,names,'pathways.txt'):
        n+=1
        def f(k):
            try: return float(r.get(k) or 0)
            except ValueError: return 0
        s=f('traversal_time'); t+=s>0
        m=modes[r.get('pathway_mode')]; m[0]+=1; m[1]+=s>0; m[2]+=f('length')>0; m[3]+=f('stair_count')!=0
        a,b=r['from_stop_id'],r['to_stop_id']
        if s>0 and a in at and b in at and dist(at[a],at[b])>=10: ratio.append(s/dist(at[a],at[b]))
        g[a].append((b,s if s>0 else None))
        if r.get('is_bidirectional')=='1': g[b].append((a,s if s>0 else None))
    out={'feed':os.path.basename(p),'ways':n,'timed':t,'modes':{k:v for k,v in modes.items()},'kinds':dict(collections.Counter(kind.values()))}
    full={};anyway=set()
    # from a platform to exits; through junctions only (never through another platform)
    for s,k in kind.items():
        if k not in('0','4') or s not in g: continue
        d={s:0};q=[(0,s)];ex={}; dd={s}; qq=[s]; reach=False
        while qq:
            u=qq.pop()
            for v,_ in g.get(u,()):
                if v in dd: continue
                dd.add(v)
                if kind.get(v)=='2': reach=True
                elif kind.get(v) in('3','4'): qq.append(v)
        while q:
            w,u=heapq.heappop(q)
            if w>d[u]: continue
            if kind.get(u)=='2': ex[u]=w; continue
            if u!=s and kind.get(u) not in('3','4'): continue
            for v,c in g.get(u,()):
                if c is None: continue
                if w+c<d.get(v,1e9): d[v]=w+c; heapq.heappush(q,(w+c,v))
        if reach: anyway.add(pf[s])
        if ex:
            o=full.setdefault(pf[s],{})
            for x,w in ex.items(): o[x]=min(w,o.get(x,1e9))
    out['platforms with a way']=len(anyway); out['platforms with a time']=len(full)
    ratio.sort()
    if ratio: out['s per m of straight line (all the same: a formula)']={x:round(ratio[int(len(ratio)*x/100)],2) for x in(5,25,50,75,95)}
    if full:
        near=[min(e.values()) for e in full.values()]; near.sort()
        out['nearest exit s']={x:near[int(len(near)*x/100)] for x in(10,50,75,90,97)}
        # what is more than walking the straight line from the exit to the platform's point
        more=sorted(min(w+0*0 - dist(at[s],at[x])/1.2 for x,w in e.items() if x in at) for s,e in full.items() if s in at and any(x in at for x in e))
        out['more than the straight line s']={x:round(more[int(len(more)*x/100)]) for x in(10,50,75,90,97)}
        big=sorted(full,key=lambda s:-min(full[s].values()))[:12]
        out['longest']=[(name[s],round(min(full[s].values()))) for s in big]
    return out,{s:{x:round(w) for x,w in e.items()} for s,e in full.items()}
if __name__=='__main__':
    res=[]
    for p in sys.argv[2:]:
        try: r=one(p)
        except Exception as ex: print(p,'!!',repr(ex)); continue
        if not r: continue
        print(json.dumps(r[0],ensure_ascii=False)); res.append(r[0]); json.dump({'kinds':r[1]},open(sys.argv[1]+'.'+os.path.basename(p)+'.json','w'))
    json.dump(res,open(sys.argv[1],'w'),ensure_ascii=False)
