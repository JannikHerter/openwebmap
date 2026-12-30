"""at_stops.py GTFS.zip SPEC.json: departures of lines at stops on days, compared with what the operator publishes.
SPEC: [{"name", "lines": ["64"], "agency": "regex", "date": "2027-01-13", "at": {"stop id or name regex, all lower case": ["06:30", ...] or null}, "dest": "headsign regex, optional", "dep": true leaves arrivals at a trip's last stop out}]
A stop's times are departures (the arrival at a trip's last stop); null prints them only."""
import collections, csv, datetime as dt, io, json, re, sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); S = json.load(open(sys.argv[2])); W = "monday tuesday wednesday thursday friday saturday sunday".split()
def rd(n): return csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
cal = list(rd("calendar.txt")); cd = collections.defaultdict(dict)
for c in rd("calendar_dates.txt"): cd[c["date"]][c["service_id"]] = c["exception_type"]
def on(D):
    k = D.replace("-", ""); w = W[dt.date.fromisoformat(D).weekday()]
    s = {c["service_id"] for c in cal if c["start_date"] <= k <= c["end_date"] and c[w] == "1"}
    return (s | {i for i, t in cd[k].items() if t == "1"}) - {i for i, t in cd[k].items() if t == "2"}
act = {D: on(D) for D in {s["date"] for s in S}}
ag = {a["agency_id"]: a["agency_name"] for a in rd("agency.txt")}; ro = {r["route_id"]: (ag.get(r["agency_id"], "?"), r["route_short_name"] or r["route_long_name"]) for r in rd("routes.txt")}
want = {i: {r for r, (a, l) in ro.items() if l in s["lines"] and re.search(s.get("agency", ""), a, re.I)} for i, s in enumerate(S)}
allr = set().union(*want.values()); trips = {}
for t in rd("trips.txt"):
    if t["route_id"] in allr: trips[t["trip_id"]] = t
names = {s["stop_id"]: s["stop_name"] for s in rd("stops.txt")}; calls = collections.defaultdict(list)
with z.open("stop_times.txt") as f:
    h = f.readline().decode("utf-8-sig").strip().replace('"', "").split(","); it, isq, ist, ia, id_ = (h.index(c) for c in ("trip_id", "stop_sequence", "stop_id", "arrival_time", "departure_time"))
    for l in f:
        c = l.decode().rstrip("\r\n").split(",") if b'"' not in l else next(csv.reader([l.decode()]))
        if c[it] in trips: calls[c[it]].append((int(c[isq]), c[ist], c[id_][:5] or c[ia][:5]))
for v in calls.values(): v.sort()
clock = lambda x: f"{int(x[:2]) % 24:02d}{x[2:]}"
for i, s in enumerate(S):
    T = [t for t in trips.values() if t["route_id"] in want[i] and t["service_id"] in act[s["date"]] and re.search(s.get("dest", ""), t["trip_headsign"], re.I)]
    print(f"\n## {s['name']} | {s['date']} | {len(T)} trips, operators {sorted({ro[t['route_id']][0] for t in T})}, versions (blocks of service ids) {len({t['service_id'] for t in T})}")
    ends = collections.Counter((names[calls[t["trip_id"]][0][1]], names[calls[t["trip_id"]][-1][1]]) for t in T if calls[t["trip_id"]]); print("   runs:", "; ".join(f"{a} → {b} {n}" for (a, b), n in ends.most_common(6)))
    miss = extra = right = twice = 0
    for k, exp in s["at"].items():
        got = sorted(clock(d) for t in T for _, st, d in (calls[t["trip_id"]][:-1] if s.get("dep") else calls[t["trip_id"]]) if st.lower() == k.lower() or (not re.fullmatch(r"\d{4}[a-z0-9]{6,}|\d{8,}", k.lower()) and re.search(k, names[st], re.I)))
        if exp is None: print(f"   {k}: {len(got)}: {' '.join(got)}"); continue
        g, e = collections.Counter(got), collections.Counter(exp); m, x = sorted((e - g).elements()), sorted((g - e).elements()); d = [t for t in x if e[t]]; x = [t for t in x if not e[t]]
        miss += len(m); extra += len(x); twice += len(d); right += sum((g & e).values())
        if m or x or d: print(f"   {k} {names.get(k, '')}: published {len(exp)}, file {len(got)}; missing {m[:6]}; not published {x[:6]}; doubled {d[:6]}")
    if any(v is not None for v in s["at"].values()): print(f"   TOTAL {len(s['at'])} stops: {right} right, {miss} missing, {extra} not published, {twice} doubled")
