import zipfile,csv,io,collections,sys,datetime as dt
W="monday tuesday wednesday thursday friday saturday sunday".split()
def go(p,pat):
    z=zipfile.ZipFile(p); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig")); cal={c["service_id"]:c for c in rd("calendar.txt")}; ex=collections.defaultdict(dict)
    for c in rd("calendar_dates.txt"): ex[c["date"]][c["service_id"]]=c["exception_type"]
    ag={a["agency_id"]:a["agency_name"] for a in rd("agency.txt")}; ro={r["route_id"]:r["route_short_name"] for r in rd("routes.txt") if ag[r["agency_id"]] in pat}; n=collections.defaultdict(collections.Counter)
    for t in rd("trips.txt"):
        if t["route_id"] in ro: n[ro[t["route_id"]]][t["service_id"]]+=1
    D=[dt.date(2026,12,30)+dt.timedelta(i) for i in range(270)]; g=collections.defaultdict(list)
    for l,c in n.items():
        r=[]
        for d in D:
            k=f"{d:%Y%m%d}"; v=0
            for s,x in c.items():
                q=cal.get(s); o=bool(q and q["start_date"]<=k<=q["end_date"] and q[W[d.weekday()]]=="1"); e=ex[k].get(s); o=(o or e=="1") and e!="2"; v+=x*o
            r.append(v)
        for i,d in enumerate(D):
            if r[i]==0 and i+7<len(D) and r[i+7]: g[l].append(f"{d:%a %d %b}")
    by=collections.defaultdict(list)
    for l,v in g.items(): by[tuple(v)].append(l)
    print("##",p,pat); [print("  ",", ".join(sorted(v)),"| none on:",", ".join(k)) for k,v in by.items()]
go("gtfs/london.zip",["London Underground (TfL)","London Docklands Light Railway - TfL","London Tramlink"]); go("gtfs/north_west.zip",["Metrolink","Blackpool Transport"][:1])
