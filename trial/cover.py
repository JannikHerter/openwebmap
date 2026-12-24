"""cover.py FEEDS_DIR OUT DAY… : what each timetable file covers: operators, kinds of transport with trips on the days, stops, dates, sizes. (python3 -I)"""
import collections, csv, datetime as dt, io, json, os, sys, zipfile
csv.field_size_limit(10**8); src, out, days = sys.argv[1], sys.argv[2], sys.argv[3:]
def kind(t):
    t = int(t or 3)
    return {0: "tram", 1: "metro", 2: "rail", 3: "bus", 4: "ferry", 5: "tram", 6: "lift", 7: "funicular", 11: "bus", 12: "metro"}.get(t) or \
        ("rail" if 100 <= t < 200 else "coach" if 200 <= t < 300 else "metro" if 400 <= t < 700 else "bus" if 700 <= t < 900 else "tram" if 900 <= t < 1000 else "ferry" if t in range(1000, 1300) else "air" if 1100 <= t < 1200 else f"other{t}")
res = {}
for n in sorted(os.listdir(src)):
    if not n.endswith(".gtfs.zip"): continue
    i = n[:-9]
    try: z = zipfile.ZipFile(os.path.join(src, n)); names = {os.path.basename(x.filename): x for x in z.infolist()}
    except Exception as e: print(f"## {i}: {e!r}"); continue
    def rows(f):
        if f not in names: return iter(())
        r = csv.reader(io.TextIOWrapper(z.open(names[f]), "utf-8-sig", errors="replace"), skipinitialspace=True); h = [x.strip() for x in next(r, [])]
        return ({k: (x[j].strip() if j < len(x) else "") for j, k in enumerate(h)} for x in r if x) # (Renfe pads names and values)
    try:
        ag = {}; first = None
        for a in rows("agency.txt"): ag[a.get("agency_id") or ""] = a.get("agency_name", "")
        first = next(iter(ag.values()), "")
        R = {r["route_id"]: (ag.get(r.get("agency_id") or "", first), kind(r.get("route_type")), r.get("route_short_name") or r.get("route_long_name") or "") for r in rows("routes.txt")}
        on = collections.defaultdict(set); lo, hi = "9999", "0"; W = "monday tuesday wednesday thursday friday saturday sunday".split()
        for c in rows("calendar.txt"):
            if any(c.get(w) == "1" for w in W): lo = min(lo, c["start_date"]); hi = max(hi, c["end_date"])
            for d in days:
                if c["start_date"] <= d <= c["end_date"] and c.get(W[dt.date(int(d[:4]), int(d[4:6]), int(d[6:])).weekday()]) == "1": on[d].add(c["service_id"])
        for c in rows("calendar_dates.txt"):
            if c["exception_type"] == "1": lo = min(lo, c["date"]); hi = max(hi, c["date"])
            if c["date"] in days: (on[c["date"]].add if c["exception_type"] == "1" else on[c["date"]].discard)(c["service_id"])
        trips = 0; per = {d: collections.Counter() for d in days}; op = {d: collections.Counter() for d in days}; lines = collections.defaultdict(collections.Counter); nums = 0
        for t in rows("trips.txt"):
            trips += 1; a, k, name = R.get(t["route_id"], ("?", "?", "?"))
            for d in days:
                if t["service_id"] in on[d]: per[d][k] += 1; op[d][a, k] += 1; d == days[-1] and lines[a, k].update([name]); nums += k == "rail" and bool(t.get("trip_short_name"))
        xy = [(float(s["stop_lat"]), float(s["stop_lon"])) for s in rows("stops.txt") if (s.get("stop_lat") or "").strip() and (s.get("stop_lon") or "").strip()]
        xy = sorted(p for p in xy if p != (0, 0)); q = lambda v: [round(sorted(v)[int(len(v) * x)], 2) for x in (.01, .5, .99)] if v else []
        d = days[-1]; mb = lambda f: round(names[f].file_size / 1e6, 1) if f in names else 0
        r = res[i] = dict(zip_mb=round(os.path.getsize(os.path.join(src, n)) / 1e6, 1), stop_times_mb=mb("stop_times.txt"), shapes_mb=mb("shapes.txt"), first=lo, last=hi, trips=trips, stops=len(xy), lat=q([p[0] for p in xy]), lon=q([p[1] for p in xy]), days={x: dict(per[x]) for x in days}, operators=[[a, k, c] for (a, k), c in op[d].most_common(60)], n_operators=len({a for a, _ in op[d]}), rail=[[a, c, dict(lines[a, k].most_common(12))] for (a, k), c in op[d].most_common() if k == "rail"][:40], rail_numbers=nums)
        print(f"## {i}: {r['zip_mb']} MB zip, stop_times {r['stop_times_mb']}, {lo}-{hi}, {len(xy)} stops {r['lat']} {r['lon']}\n   " + " | ".join(f"{x}: {dict(per[x])}" for x in days) + f"\n   {r['n_operators']} operators: " + ", ".join(f"{a} ({k} {c})" for a, k, c in r["operators"][:14]) + (f"\n   rail: " + "; ".join(f"{a} {c}" for a, c, _ in r["rail"][:20]) if r["rail"] else ""), flush=True)
    except Exception as e: print(f"## {i}: {e!r}", flush=True)
json.dump(res, open(out, "w"), ensure_ascii=False)
