import zipfile,csv,io,collections,sys,datetime as dt,subprocess,re
def deps(zp,D,line,ag_part):
    z=zipfile.ZipFile(zp); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig")); w="monday tuesday wednesday thursday friday saturday sunday".split(); k=f"{D:%Y%m%d}"
    on={c["service_id"] for c in rd("calendar.txt") if c["start_date"]<=k<=c["end_date"] and c[w[D.weekday()]]=="1"}
    for c in rd("calendar_dates.txt"):
        if c["date"]==k: (on.add if c["exception_type"]=="1" else on.discard)(c["service_id"])
    ro={r["route_id"] for r in rd("routes.txt") if r["route_short_name"]==line}; T={t["trip_id"] for t in rd("trips.txt") if t["service_id"] in on and t["route_id"] in ro}
    f={}
    for r in rd("stop_times.txt"):
        if r["trip_id"] in T:
            q=int(r["stop_sequence"])
            if r["trip_id"] not in f or q<f[r["trip_id"]][0]: f[r["trip_id"]]=(q,r["stop_id"],r["departure_time"][:5])
    o=collections.defaultdict(list)
    for q,s,t in f.values(): o[s].append(t)
    return {s:sorted(v) for s,v in o.items()}
txt=subprocess.run(["pdftotext","-layout",sys.argv[1],"-"],capture_output=True,text=True).stdout
wk=[]
for l in txt.splitlines():
    m=re.findall(r"(?<!\d)([012]\d[0-5]\d)(?!\d)",l)
    if len(m)>=5: wk.append((m[0],l))
print(len(wk),"rows in the PDF"); first=[f"{a[:2]}:{a[2:]}" for a,_ in wk]
for zp in sys.argv[2:]:
    for D in ("2027-01-13","2027-01-06"):
        for s,v in deps(zp,dt.date.fromisoformat(D),"PR1","First").items(): print(zp,D,s,len(v),"extra",[x for x in v if x not in first or v.count(x)>1][:30],"missing",[x for x in dict.fromkeys(first) if x not in v][:60])
