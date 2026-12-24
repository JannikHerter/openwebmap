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
z=zipfile.ZipFile(G); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),'utf-8-sig'))
svc=collections.defaultdict(set)
for x in rd('calendar_dates.txt'):
    if x['exception_type']=='1': svc[x['service_id']].add(x['date'])
sec=lambda s:(lambda p:int(p[0])*3600+int(p[1])*60+int(p[2]))(s.split(':'))
T={x['trip_id']:x['service_id'] for x in rd('trips.txt')}; span={}
for x in rd('stop_times.txt'):
    a,b=sec(x['arrival_time'] or x['departure_time']),sec(x['departure_time'] or x['arrival_time']); o=span.get(x['trip_id']); span[x['trip_id']]=(min(a,o[0]),max(b,o[1])) if o else (b,a)
ids=sorted(T); import bisect
def runs(p):
    i=bisect.bisect_left(ids,p)
    while i<len(ids) and ids[i].startswith(p):
        t=ids[i]; i+=1
        for d in svc[T[t]]:
            base=dt.datetime(int(d[:4]),int(d[4:6]),int(d[6:]),12,tzinfo=TZ).timestamp()-43200
            yield t,d,base+span[t][0],base+span[t][1]
# Which trains should carry a notice (the rule of nigiri-alerts.patch), and do they, in MOTIS A (before) and B (after)?
tx=lambda x: {dict(fields(v)).get(2,b'').decode():dict(fields(v)).get(1,b'').decode() for k,v in fields(x) if k==1}
one={}; many=set(); at={}; stopped=old=0
for f,v in fields(open(F,'rb').read()):
    if f!=2: continue
    for g,e in fields(v):
        if g!=5: continue
        al=list(fields(e)); p=[dict(fields(x)) for k,x in al if k==1][0]; a,b=p.get(1,0),p.get(2,0)
        last=(dt.datetime.fromtimestamp(b,TZ).replace(hour=0,minute=0,second=0)+dt.timedelta(1)).timestamp()
        for k,x in al:
            if k!=5: continue
            x=dict(fields(x)); t=dict(fields(x.get(4,b''))).get(1,b'').decode()
            if not t: continue
            if 5 in x: stopped+=1; continue # (about one stop of the train: MOTIS shows it there)
            if a<dt.datetime(2026,12,20,1,tzinfo=TZ).timestamp(): old+=1; continue # (the timetable begins on the 23rd)
            r=[r for r in runs(t) if r[2]<last and r[3]>=a]
            if len(r)==1: at.setdefault(r[0][:3],[]).append((a,last)); one.setdefault(r[0][:3],set()).add(tx(dict(al).get(10,b'')).get('fr',''))
            else: many|={q[:3] for q in r}
many-=set(one); print('references with a stop',stopped,'of a period from before the timetable',old)
def ask(port,r):
    h=dt.datetime.fromtimestamp(r[2],TZ).strftime('%H:%M'); u=f"http://127.0.0.1:{port}/api/v6/trip?"+urllib.parse.urlencode(dict(tripId=f"{r[1]}_{h}_{TAG}_{r[0]}",language="fr"))
    try: l=json.load(urllib.request.urlopen(u,timeout=60))["legs"][0]
    except Exception as e: return ('error '+str(e)[:40],False,[])
    return ('live' if l.get('realTime') else 'plan',l.get('cancelled',False),[x.get('headerText','') for x in l.get('alerts') or []])
random.seed(1); P=concurrent.futures.ThreadPoolExecutor(6); base=dt.datetime.now(TZ).strftime('%Y%m%d')
for name,L in (('the one run in the period',sorted(one)),('one of several (300 of %d)'%len(many),random.sample(sorted(many),min(300,len(many)))) ):
    x=list(P.map(lambda r:ask(A,r),L)); y=list(P.map(lambda r:ask(B,r),L)); print('==',name,len(L))
    print('  before',collections.Counter((q[0],'notice' if q[2] else 'none') for q in x)); print('  after ',collections.Counter((q[0],'notice' if q[2] else 'none') for q in y))
    x2=list(P.map(lambda r:ask(A,r),L)); print('  live state differs, before asked twice:',sum(p[:2]!=q[:2] for p,q in zip(x,x2)))
    ch=[(r[0][:14],r[1],p[:2],w[:2],q[:2]) for r,p,w,q in zip(L,x,x2,y) if p[:2]!=q[:2]]; print('  live state changed:',len(ch)); [print('    ',c) for c in ch]
    if L and L[0] in one or name.startswith('the'):
        bad=[(r,sorted(one[r]),q) for r,q in zip(L,y) if not one[r]<=set(q[2])]; print('  notice missing:',len(bad))
        for r,h,q in bad:
            print('    ',r[0][:14],r[1],h,q)
            for a,b in at[r]: # On which days of the period does MOTIS know this trip?
                o=dt.datetime.fromtimestamp(r[2],TZ); d=dt.datetime.fromtimestamp(a,TZ).date(); n=[]
                while d<dt.datetime.fromtimestamp(b,TZ).date() and len(n)<12:
                    k=ask(B,(r[0],d.strftime('%Y%m%d'),r[2])); n.append((d.strftime('%m%d'),k[0][:4])); d+=dt.timedelta(1)
                print('       ',dt.datetime.fromtimestamp(a,TZ).strftime('%d.%m %H:%M'),n)
        print('  days',collections.Counter(r[1] for r in L).most_common(8))
    else:
        w=[(r,q) for r,q in zip(L,y) if q[2]]; print('  with a notice:',len(w),w[:5])
