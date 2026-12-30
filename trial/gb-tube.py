import zipfile,csv,io,collections,sys,datetime as dt
z=zipfile.ZipFile("gtfs/london.zip"); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig")); W="monday tuesday wednesday thursday friday saturday sunday".split()
cal={c["service_id"]:c for c in rd("calendar.txt")}; ex=collections.defaultdict(dict)
for c in rd("calendar_dates.txt"): ex[c["date"]][c["service_id"]]=c["exception_type"]
def on(D):
    k=f"{D:%Y%m%d}"; return ({s for s,c in cal.items() if c["start_date"]<=k<=c["end_date"] and c[W[D.weekday()]]=="1"}|{s for s,t in ex[k].items() if t=="1"})-{s for s,t in ex[k].items() if t=="2"}
ag={a["agency_id"]:a["agency_name"] for a in rd("agency.txt")}; ro={r["route_id"]:r["route_short_name"] for r in rd("routes.txt") if "TfL" in ag[r["agency_id"]] or "Tramlink" in ag[r["agency_id"]]}
n=collections.defaultdict(collections.Counter); T={}
for t in rd("trips.txt"):
    if t["route_id"] in ro: n[ro[t["route_id"]]][t["service_id"]]+=1; T[t["trip_id"]]=(ro[t["route_id"]],t["service_id"])
days=[dt.date(2026,12,30)+dt.timedelta(i) for i in range(20)]; O={d:on(d) for d in days}
print("line".ljust(20)," ".join(f"{d:%a%d}" for d in days))
for l,c in n.items(): print(l.ljust(20)," ".join(f"{sum(v for s,v in c.items() if s in O[d]):5d}" for d in days))
d=dt.date(2027,1,13); print({l:[(s,v,cal[s]["start_date"],cal[s]["end_date"],"".join(cal[s][w] for w in W)) for s,v in c.items() if s in O[d]] for l,c in n.items()})
st={s["stop_id"]:s["stop_name"] for s in rd("stops.txt") if "Brixton Underground" in s["stop_name"] or "Bank DLR" in s["stop_name"]}
by=collections.defaultdict(list); f={}
with z.open("stop_times.txt") as s:
    h=s.readline().decode("utf-8-sig").strip().replace('"','').split(","); a,b,c,q=(h.index(x) for x in ("trip_id","stop_id","departure_time","stop_sequence"))
    for r in s:
        r=r.decode().rstrip("\r\n").split(",")
        if r[a] in T and (r[a] not in f or int(r[q])<f[r[a]][0]): f[r[a]]=(int(r[q]),r[b],r[c])
for t,(_,s,x) in f.items():
    if s in st and T[t][1] in O[d]: by[T[t]].append(x)
for k,v in by.items(): v.sort(); print(k,len(v),"08h:",[x for x in v if x[:2]=="08"],"first",v[:4])
# copies: same line, first stop and second-exact time
c=collections.Counter((T[t][0],s,x) for t,(_,s,x) in f.items() if T[t][1] in O[d]); m=collections.Counter()
for (l,_,_),v in c.items(): m[l]+=v-1
print("same first stop and second:",dict(m))
