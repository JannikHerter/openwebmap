# trips per operator on the holidays against ordinary days; which services lose a day by calendar_dates
import zipfile,csv,io,collections,sys,datetime as dt
W="monday tuesday wednesday thursday friday saturday sunday".split()
for p in sys.argv[1:]:
    z=zipfile.ZipFile(p); rd=lambda n: csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig")); cal={c["service_id"]:c for c in rd("calendar.txt")}; ex=collections.defaultdict(dict)
    for c in rd("calendar_dates.txt"): ex[c["date"]][c["service_id"]]=c["exception_type"]
    def on(D):
        k=f"{D:%Y%m%d}"; return ({s for s,c in cal.items() if c["start_date"]<=k<=c["end_date"] and c[W[D.weekday()]]=="1"}|{s for s,t in ex[k].items() if t=="1"})-{s for s,t in ex[k].items() if t=="2"}
    ag={a["agency_id"]:a["agency_name"] for a in rd("agency.txt")}; ro={r["route_id"]:ag[r["agency_id"]] for r in rd("routes.txt")}; n=collections.Counter((ro[t["route_id"]],t["service_id"]) for t in rd("trips.txt"))
    D=[dt.date(2027,1,x) for x in (1,2,4,5,8,9,11,16)]+[dt.date(2027,3,26),dt.date(2027,3,29),dt.date(2027,4,5),dt.date(2027,8,2),dt.date(2027,8,9),dt.date(2027,8,30)]; O=[on(d) for d in D]; C=collections.defaultdict(lambda:[0]*len(D))
    for (a,s),v in n.items():
        for i,o in enumerate(O):
            if s in o: C[a][i]+=v
    print("\n##",p," ".join(f"{d:%a %d%b}" for d in D)); print("all",[sum(c[i] for c in C.values()) for i in range(len(D))])
    bad=sorted((a for a,c in C.items() if c[6]>=20 and c[2]<.5*c[6]),key=lambda a:-C[a][6]); print(f"under half of 11 Jan on Mon 4 Jan: {len(bad)} of {sum(c[6]>=20 for c in C.values())} operators, {sum(C[a][6]-C[a][2] for a in bad)} trips")
    for a in bad[:14]: print("  ",a,C[a])
    bad=[a for a,c in C.items() if c[8+4]>=20 and c[11]<.5*c[12]]; print("under half on Mon 2 Aug (Scotland's summer holiday) of 9 Aug:",len(bad),[(a,C[a][11],C[a][12]) for a in bad][:6])
