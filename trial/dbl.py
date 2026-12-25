"""dbl.py A.zip DAY ZONE B.zip…: departures (line, time) of A within 150 m of the places that a B has too, by line."""
import csv,io,sys,json,zipfile,math,datetime as dt,collections
fa,day,zone,*fbs=sys.argv[1:]; Z=json.load(open(zone)); D=dt.date.fromisoformat(day); k=D.strftime("%Y%m%d"); w=D.strftime("%A").lower()
def load(p):
    z=zipfile.ZipFile(p); has=set(z.namelist())
    def rd(n):
        if n not in has: return iter(())
        return csv.DictReader(io.TextIOWrapper(io.BufferedReader(z.open(n),1<<20),"utf-8-sig"))
    S={}
    for s in rd("stops.txt"):
        try: a,b=float(s["stop_lat"]),float(s["stop_lon"])
        except ValueError: continue
        for i,(x,y) in enumerate(Z):
            if abs(a-x)<.0014 and abs(b-y)<.0025 and math.hypot((a-x)*111195,(b-y)*111195*math.cos(math.radians(a)))<=150: S[s["stop_id"]]=i
    if not S: return {}
    on={c["service_id"] for c in rd("calendar.txt") if c["start_date"]<=k<=c["end_date"] and c[w]=="1"}
    for c in rd("calendar_dates.txt"):
        if c["date"]==k: (on.add if c["exception_type"]=="1" else on.discard)(c["service_id"])
    ag={a.get("agency_id",""):a["agency_name"] for a in rd("agency.txt")}
    R={r["route_id"]:(r["route_short_name"] or r["route_long_name"],ag.get(r.get("agency_id",""),"")) for r in rd("routes.txt")}
    T={t["trip_id"]:R[t["route_id"]] for t in rd("trips.txt") if t["service_id"] in on}
    f=io.TextIOWrapper(io.BufferedReader(z.open("stop_times.txt"),1<<20),"utf-8-sig"); h=next(csv.reader([f.readline()])); ti,si,di=(h.index(c) for c in("trip_id","stop_id","departure_time"))
    o=collections.defaultdict(list)
    for r in csv.reader(f):
        if r[si] in S and r[ti] in T:
            H,M=r[di].split(":")[:2]; n,a=T[r[ti]]; o[S[r[si]],n.split()[-1].lower() if n else "",int(H)*60+int(M)].append(a)
    return o
A=load(fa)
for fb in fbs:
    B=load(fb); c=collections.Counter()
    if not B: continue
    for (i,n,m),a in A.items():
        b=next((B[i,n,m+d] for d in(0,-1,1) if (i,n,m+d) in B),None)
        if b: c[str(Z[i]),n,a[0],b[0]]+=len(a)
    print(fa.split("/")[-1],fb.split("/")[-1],day,sum(c.values()),"in both; A here",sum(map(len,A.values())),"B here",sum(map(len,B.values())),flush=True)
    for x,n in c.most_common(15): print("  ",n,*x)
