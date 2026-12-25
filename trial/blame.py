"""blame.py DIR…: an unpacked feed: trips that are the same by their calls; how many could go with ever fewer columns compared?"""
import collections, csv, hashlib, io, os, sys
def rows(d, n):
    p = os.path.join(d, n)
    if not os.path.exists(p): return
    with open(p, encoding="utf-8-sig", newline="") as f:
        r = csv.reader(f); h = [c.strip() for c in next(r)]
        for x in r:
            if x: yield dict(zip(h, x))
H = lambda x: hashlib.blake2b(repr(x).encode(), digest_size=8).digest()
for d in sys.argv[1:]:
    calls = {}; plain = {}; n = collections.Counter()
    for r in rows(d, "stop_times.txt"):
        t = r.pop("trip_id"); n[t] += 1
        calls[t] = hash((calls.get(t, 0), tuple(r.values()))); plain[t] = hash((plain.get(t, 0), r["stop_id"], r["arrival_time"], r["departure_time"]))
    R = {r["route_id"]: H(sorted((k, v) for k, v in r.items() if k != "route_id")) for r in rows(d, "routes.txt")}
    S = {}
    for r in rows(d, "shapes.txt"): S[r["shape_id"]] = hash((S.get(r["shape_id"], 0), r["shape_pt_lat"], r["shape_pt_lon"]))
    T = list(rows(d, "trips.txt")); print("==", os.path.basename(d), len(T), "trips; columns", list(T[0]), "| routes", len(R), "different", len(set(R.values())), "| shapes", len(S), "different", len(set(S.values())), "| a shape", round(sum(1 for _ in open(os.path.join(d, "shapes.txt"))) / max(1, len(S))), "points")
    B = collections.Counter(r.get("block_id") for r in T if r.get("block_id"))
    alone = lambda r: not (r.get("block_id") and B[r["block_id"]] > 1)
    cols = ["trip_headsign", "trip_short_name", "direction_id", "wheelchair_accessible", "bikes_allowed"]
    base = lambda r: tuple(r.get(c) for c in cols)
    def left(name, key, ok=alone):
        seen = set(); gone = gr = 0
        for r in T:
            t = r["trip_id"]
            if t not in calls or not ok(r): continue
            k = key(r)
            if k in seen: gone += 1; gr += n[t]
            else: seen.add(k)
        print(f"  {name:55} {gone:7} trips {gr / sum(n.values()):5.1%} of the rows")
    c = lambda r: calls[r["trip_id"]]
    left("now: route, shape, all", lambda r: (base(r), r["route_id"], r["shape_id"], c(r)))
    left("the shape by its points", lambda r: (base(r), r["route_id"], S.get(r["shape_id"]), c(r)))
    left("the route by its row", lambda r: (base(r), R.get(r["route_id"]), r["shape_id"], c(r)))
    left("both", lambda r: (base(r), R.get(r["route_id"]), S.get(r["shape_id"]), c(r)))
    left("both, blocks too", lambda r: (base(r), R.get(r["route_id"]), S.get(r["shape_id"]), c(r)), lambda r: True)
    left("the shape doesn't matter, route by its row", lambda r: (base(r), R.get(r["route_id"]), c(r)))
    left("only the calls' stops and times", lambda r: plain[r["trip_id"]], lambda r: True)
