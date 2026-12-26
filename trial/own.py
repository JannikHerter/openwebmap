"""own.py FEEDS_DIR ID…: rows of transfers.txt that give a stop's own time to change (from = to, for everybody, first row counts as MOTIS takes the least) with seconds over"""
import csv,sys,zipfile,io,os
csv.field_size_limit(1<<28)
def op(p,n):
    if os.path.isdir(p): f=os.path.join(p,n); return open(f,encoding="utf-8-sig",newline="") if os.path.exists(f) else None
    z=zipfile.ZipFile(p); return io.TextIOWrapper(z.open(n),"utf-8-sig",newline="") if n in z.namelist() else None
for fid in sys.argv[2:]:
    p=f"{sys.argv[1]}/{fid}"; p=p if os.path.isdir(p) else f"{p}.gtfs.zip"
    if not os.path.exists(p): print(fid,"not here"); continue
    f=op(p,"transfers.txt")
    if not f: continue
    own={}; named=0
    for r in csv.DictReader(f):
        if (r.get("transfer_type") or "0").strip() in("3","4","5") or r["from_stop_id"]!=r["to_stop_id"]: continue
        x=(r.get("min_transfer_time") or "").strip()
        if not x or float(x)<=0: continue
        if any(r.get(c) for c in("from_trip_id","to_trip_id","from_route_id","to_route_id")): named+=1
        own.setdefault(r["from_stop_id"],[]).append(int(float(x)))
    odd={s:v for s,v in own.items() if min(-(-t//60) for t in v)!=min(t//60 for t in v)}
    if own: print(fid,len(own),"stops with an own time,",named,"rows for one trip or line;",len(odd),"with seconds over:",dict(list(odd.items())[:12]))
