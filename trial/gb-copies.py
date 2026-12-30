import zipfile,csv,io,collections,sys
p=sys.argv[1]; z=zipfile.ZipFile(p); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig")); k="20270113"
on={c["service_id"] for c in rd("calendar.txt") if c["start_date"]<=k<=c["end_date"] and c["wednesday"]=="1"}
for c in rd("calendar_dates.txt"):
    if c["date"]==k: (on.add if c["exception_type"]=="1" else on.discard)(c["service_id"])
ag={a["agency_id"]:a["agency_name"] for a in rd("agency.txt")}; ro={r["route_id"]:(ag.get(r["agency_id"]),r["route_short_name"]) for r in rd("routes.txt")}
T={t["trip_id"]:ro[t["route_id"]] for t in rd("trips.txt") if t["service_id"] in on}; f,l={},{}
with z.open("stop_times.txt") as s:
    h=s.readline().decode("utf-8-sig").strip().replace('"','').split(","); a,b,c,d=(h.index(x) for x in ("trip_id","stop_id","departure_time","arrival_time"))
    for r in s:
        r=r.decode(); r=r.rstrip("\r\n").split(",") if '"' not in r else next(csv.reader([r]))
        if r[a] in T: f.setdefault(r[a],(r[b],r[c])); l[r[a]]=(r[b],r[d])
g=collections.Counter((T[t],f[t],l[t]) for t in f); al,co=collections.Counter(),collections.Counter()
for (x,_,_),n in g.items(): al[x[0]]+=n; co[x[0]]+=n-1
print(p,"trips",sum(al.values()),"copies",sum(co.values()),"operators",len(al),"with over 5 % copies:",sum(co[o]>.05*al[o] for o in al)); print("  ",[(o,al[o],n) for o,n in co.most_common(8)])
