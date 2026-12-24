import json,random,concurrent.futures,urllib.request,urllib.parse,sys,io,csv,zipfile,collections,datetime as dt,re
from zoneinfo import ZoneInfo
A,B,F,G,TAG=sys.argv[1:]; TZ=ZoneInfo('Europe/Paris')
def fields(b):
    i=0
    def var():
        nonlocal i; r=s=0
        while True:
            c=b[i]; i+=1; r|=(c&127)<<s; s+=7
            if c<128: return r
    while i<len(b):
        k=var(); w=k&7
        if w==0: yield k>>3,var()
        elif w==2: n=var(); yield k>>3,b[i:i+n]; i+=n
        elif w==1: i+=8
        else: i+=4
# The trains that another feed's notices name by their whole id: is all the same in MOTIS A (before) and B (after)?
want={}
for f,v in fields(open(F,'rb').read()):
    if f!=2: continue
    for g,e in fields(v):
        if g!=5: continue
        for k,x in fields(e):
            t=dict(fields(dict(fields(x)).get(4,b''))) if k==5 else {}
            if t.get(1): want.setdefault(t[1].decode(),set()).add(t.get(3,b'').decode())
def ask(port,r):
    h,m=r[2].split(':')[:2]; u=f"http://127.0.0.1:{port}/api/v6/trip?"+urllib.parse.urlencode(dict(tripId=f"{r[1]}_{int(h):02}:{m}_{TAG}_{r[0]}",language="en"))
    try: l=json.load(urllib.request.urlopen(u,timeout=60))["legs"][0]
    except Exception as e: return ('error '+str(e)[:40],False,[],[])
    al=lambda p: sorted(x.get('headerText','') for x in p.get('alerts') or [])
    return ('live' if l.get('realTime') else 'plan',l.get('cancelled',False),al(l),[al(p) for p in [l['from'],*l.get('intermediateStops',[]),l['to']]],l['startTime'],l['endTime'])
P=concurrent.futures.ThreadPoolExecutor(6)
if G!='-':
    z=zipfile.ZipFile(G); op=lambda n: io.TextIOWrapper(z.open(n),'utf-8-sig')
    T={x['trip_id']:x['service_id'] for x in csv.DictReader(op('trips.txt')) if x['trip_id'] in want}
    days=collections.defaultdict(set); sv=set(T.values())
    if 'calendar.txt' in z.namelist():
        for x in csv.DictReader(op('calendar.txt')):
            if x['service_id'] in sv:
                for n in range(6):
                    d=dt.date(2026,12,23)+dt.timedelta(n); s=d.strftime('%Y%m%d')
                    if x['start_date']<=s<=x['end_date'] and x[d.strftime('%A').lower()]=='1': days[x['service_id']].add(s)
    if 'calendar_dates.txt' in z.namelist():
        for x in csv.DictReader(op('calendar_dates.txt')):
            if x['service_id'] in sv and '20261223'<=x['date']<='20261228': (days[x['service_id']].add if x['exception_type']=='1' else days[x['service_id']].discard)(x['date'])
    f=op('stop_times.txt'); h=next(csv.reader([f.readline()])); dep={}; ids=tuple(T); it,iq,di=h.index('trip_id'),h.index('stop_sequence'),h.index('departure_time')
    for l in f:
        if l.replace('"','').split(',')[it] in T:
            r=next(csv.reader([l]))
            o=dep.get(r[it]); q=int(r[iq])
            if not o or q<o[0]: dep[r[it]]=(q,r[di])
    L=[(t,d,dep[t][1]) for t in sorted(T) if t in dep for d in sorted(days[T[t]]) if not (want[t]-{''}) or d in want[t]][:400]
else: # Without the timetable: the day is in the notice, the time is tried.
    T={t:0 for t in want}; first=lambda t,d: next(((t,d,f'{n//60}:{n%60:02}') for n in range(240,1680) if ask(A,(t,d,f'{n//60%24}:{n%60:02}'))[0][:5]!='error'),None)
    L=[r for r in P.map(lambda q:first(*q),[(t,d) for t in want for d in want[t] if d]) if r]
x=list(P.map(lambda r:ask(A,r),L)); y=list(P.map(lambda r:ask(B,r),L))
c=lambda x: collections.Counter((q[0],'cancelled' if q[1] else '','notice' if q[2] else 'at a stop' if any(q[3]) else 'none') for q in x)
print('==',TAG,'named',len(want),'in the timetable',len(T),'asked',len(L)); print('  before',c(x)); print('  after ',c(y)); print('  different',sum(a!=b for a,b in zip(x,y)))
[print('    ',r,a,b) for r,a,b in [q for q in zip(L,x,y) if q[1]!=q[2]][:8]]
