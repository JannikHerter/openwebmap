"""cd070.py DE PID LINE OPERATOR: every trip of one of DELFI's lines on every day of the import's window: does one train of Prague's file stop at all its stops at the same minutes?"""
import subprocess,tempfile,csv,io,zipfile,sys,collections,datetime as dt,math
A,B=dt.date(2026,12,24),dt.date(2027,2,21); line,op=sys.argv[3:5]
def load(p,want):
    z=zipfile.ZipFile(p); T=lambda n:csv.DictReader(io.TextIOWrapper(z.open(n),"utf-8-sig"))
    ag={a["agency_id"]:a["agency_name"] for a in T("agency.txt")}; R={r["route_id"]:r["route_short_name"] for r in T("routes.txt") if want(ag.get(r.get("agency_id"),""),r)}
    t={x["trip_id"]:x for x in T("trips.txt") if x["route_id"] in R}; sv={x["service_id"] for x in t.values()}; run=collections.defaultdict(set)
    for c in T("calendar.txt"):
        if c["service_id"] in sv:
            a,b=(dt.datetime.strptime(c[k],"%Y%m%d").date() for k in("start_date","end_date")); d=max(a,A)
            while d<=min(b,B):
                if c[d.strftime("%A").lower()]=="1": run[c["service_id"]].add(d)
                d+=dt.timedelta(1)
    for c in T("calendar_dates.txt"):
        if c["service_id"] in sv:
            d=dt.datetime.strptime(c["date"],"%Y%m%d").date()
            if A<=d<=B: (run[c["service_id"]].add if c["exception_type"]=="1" else run[c["service_id"]].discard)(d)
    with tempfile.NamedTemporaryFile("w") as ids:
        ids.write("\n".join(t)+"\n"); ids.flush(); head=z.open("stop_times.txt").readline().decode("utf-8-sig")
        g=subprocess.run(f"unzip -p {p} stop_times.txt | LC_ALL=C grep -F -f {ids.name}",shell=True,capture_output=True,text=True).stdout
    L=collections.defaultdict(list)
    for x in csv.DictReader(io.StringIO(head+g)):
        if x["trip_id"] in t: L[x["trip_id"]].append((int(x["stop_sequence"]),x["arrival_time"].zfill(8)[:5],x["departure_time"].zfill(8)[:5],x["stop_id"],x.get("pickup_type") or "0",x.get("drop_off_type") or "0"))
    S={s["stop_id"]:(s["stop_name"],float(s["stop_lat"] or 0),float(s["stop_lon"] or 0)) for s in T("stops.txt")}
    return {i:(R[t[i]["route_id"]],run[t[i]["service_id"]],[(a,d,*S[s],pu,dr) for _,a,d,s,pu,dr in sorted(l)]) for i,l in L.items()}
de=load(sys.argv[1],lambda a,r:a==op and r["route_short_name"]==line); pid=load(sys.argv[2],lambda a,r:r["route_type"] in("2","100","106","109"))
mi=lambda h:int(h[:2])*60+int(h[3:])
same=lambda x,y,s=0:near(x,y) and min(abs(mi(x[1])-mi(y[1])-s*1440),abs(mi(x[0])-mi(y[0])-s*1440))<=5
exact=lambda x,y:(mi(x[1])-mi(y[1]))%1440==0 or (mi(x[0])-mi(y[0]))%1440==0
near=lambda x,y:math.hypot((x[3]-y[3])*111195,(x[4]-y[4])*111195*.64)<700; ix=collections.defaultdict(set)
for i,(r,days,l) in pid.items():
    for x in l: [ix[(mi(x[1])+k)%1440].add(i) for k in range(-5,6)]
c=collections.Counter(); bad=collections.defaultdict(list); lines=collections.Counter()
for i,(r,days,l) in de.items():
    cand={j for x in l for j in ix[mi(x[1])%1440]}; fit={}
    for j in cand:
        for sh in (-1,0,1):   # Prague's trip of the day d+sh
            fit[j,sh]=[next((y for y in pid[j][2] if same(x,y,sh)),None) for x in l]
    for d in sorted(days):
        c["trip days"]+=1; o=[(sum(y is not None for y in m),j) for j,m in fit.items() if d+dt.timedelta(j[1]) in pid[j[0]][1]]
        n,j=max(o,default=(0,None))
        if n==len(l):
            c["whole trip in Prague's"]+=1; c["of them a stop at another minute"]+=any(not exact(x,y) for x,y in zip(l,fit[j])); lines[pid[j[0]][0]]+=1
            c["Prague's goes further"]+=len(pid[j[0]][2])>len(l)
            if any(int(y[5]=="1")>int(x[5]=="1") or int(y[6]=="1")>int(x[6]=="1") for k,(x,y) in enumerate(zip(l,fit[j])) if 0<k<len(l)-1): c["Prague's allows less at a stop"]+=1
        else: c["not whole"]+=1; bad[i].append((d,n,len(l),j))
print(line,op,len(de),"trips",dict(c),dict(lines))
by=collections.Counter(len(v) for v in bad.values()); print("trips with days missing:",len(bad),"of",len(de),"; whole trip never there:",sum(len(v)==len(de[i][1]) for i,v in bad.items()))
K=collections.Counter(("no stop" if n<=1 else "under half" if n*2<k else "over half") for v in bad.values() for d,n,k,j in v); print("missing trip days by stops found:",dict(K))
for i,v in sorted(bad.items(),key=lambda x:-len(x[1])):
    l=de[i][2]; d,n,k,j=v[0]; print("  ",i,l[0][1],l[0][2],"-",l[-1][0],l[-1][2],len(v),"of",len(de[i][1]),"days, first",d,f"{n} of {k} stops in",j and pid[j[0]][0],"missing",[x[2] for x,y in zip(l,fit_[j] if j else [None]*k) if y is None][:4] if (fit_:={j:[next((y for y in pid[j[0]][2] if same(x,y,j[1])),None) for x in l]} if j else {1:1}) else "")
