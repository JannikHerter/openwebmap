# trips of agency set A in file 1 against file 2: same train by overlap of (time, place)
import sys,zipfile,csv,io,collections,datetime as dt
def load(p,day,ags):
    z=zipfile.ZipFile(p); n=z.namelist()
    r=lambda f:csv.DictReader(io.TextIOWrapper(z.open(f),'utf-8-sig',errors='replace'),skipinitialspace=True) if f in n else iter(())
    wd='monday tuesday wednesday thursday friday saturday sunday'.split()[day.weekday()]; k=day.strftime('%Y%m%d')
    a={c['service_id'] for c in r('calendar.txt') if c['start_date']<=k<=c['end_date'] and c[wd]=='1'}
    for c in r('calendar_dates.txt'):
        if c['date']==k: (a.add if c['exception_type']=='1' else a.discard)(c['service_id'])
    ag={x.get('agency_id',''):x['agency_name'] for x in r('agency.txt')}
    rail=lambda t:t=='2' or (t.isdigit() and 100<=int(t)<200)
    rt={x['route_id']:x for x in r('routes.txt') if rail(x['route_type']) and (not ags or ag.get(x.get('agency_id',''),'') in ags)}
    tr={t['trip_id']:t for t in r('trips.txt') if t['route_id'] in rt and t['service_id'] in a}
    st={s['stop_id']:s for s in r('stops.txt')}; se=collections.defaultdict(list)
    m=lambda s:int(s.split(':')[0])*60+int(s.split(':')[1])
    for x in r('stop_times.txt'):
        if x['trip_id'] in tr:
            s=st[x['stop_id']]; se[x['trip_id']].append((int(x['stop_sequence']),m(x['departure_time'] or x['arrival_time']),float(s['stop_lat']),float(s['stop_lon']),s['stop_name']))
    out={}
    for i,v in se.items():
        v.sort(); q=rt[tr[i]['route_id']]; out[i]=(ag.get(q.get('agency_id',''),''),q.get('route_short_name'),tr[i].get('trip_short_name'),v)
    return out
day=dt.date.fromisoformat(sys.argv[3]); A=load(sys.argv[1],day,set(filter(None,sys.argv[4].split('|')))); B=load(sys.argv[2],day,set(filter(None,sys.argv[5].split('|'))))
ix=collections.defaultdict(set)
for j,b in B.items():
    for s in b[3]: ix[(s[1],round(s[2],1),round(s[3],1))].add(j)
def same(s,u): return abs(s[1]-u[1])<=1 and abs(s[2]-u[2])<.01 and abs(s[3]-u[3])<.016
c=collections.Counter(); ex={}
for i,a in sorted(A.items()):
    k=set()
    for s in a[3]:
        for d in (-1,0,1):
            for y in (-.1,0,.1):
                for x in (-.1,0,.1): k|=ix.get((s[1]+d,round(round(s[2],1)+y,1),round(round(s[3],1)+x,1)),set())
    best=max(((sum(any(same(s,u) for u in B[j][3]) for s in a[3]),j) for j in k),default=(0,None))
    n=len(a[3]); m=len(B[best[1]][3]) if best[1] else 0
    kind='none' if best[0]<2 else ('all of A, B same length' if best[0]==n==m else 'all of A, B longer' if best[0]==n else 'all of B, A longer' if best[0]>=m else 'part')
    c[(a[0],a[1],kind,B[best[1]][0] if best[1] and best[0]>1 else '')]+=1
    ex.setdefault((a[0],a[1],kind),(a[2],a[3][0][4],a[3][0][1],a[3][-1][4],n,best[0],m,(B[best[1]][1:3]+(B[best[1]][3][0][4],B[best[1]][3][-1][4])) if best[1] else ''))
print(len(A),len(B))
for k,v in sorted(c.items()): print(v,k,ex[k[:3]])
