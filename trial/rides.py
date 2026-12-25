"""rides.py A B: two unpacked copies of a feed. Every (day, all a passenger sees of the trip and its calls) of A must be in B and the other way round."""
import collections, csv, datetime as dt, hashlib, io, os, sys
# the columns of trips.txt that nigiri reads (trip.cc), without the ids: nobody sees the others
READ = {"route_id", "trip_headsign", "trip_short_name", "direction_id", "shape_id", "bikes_allowed", "cars_allowed", "wheelchair_accessible", "pickup_type", "trip_route_type", "ticketing_trip_id", "ticketing_type"}
W = "monday tuesday wednesday thursday friday saturday sunday".split(); LO, HI = dt.date(2026, 12, 18), dt.date(2027, 3, 2)
def rows(d, n):
    p = os.path.join(d, n)
    if not os.path.exists(p): return
    with open(p, encoding="utf-8-sig", newline="") as f:
        r = csv.reader(f); h = [c.strip() for c in next(r)]
        for x in r:
            if not x: return  # MOTIS stops reading at an empty line
            yield dict(zip(h, x))
def load(d):
    """(day, everything of the ride): a ride is a trip, or the trips of a block that are joined on that day, as MOTIS does it."""
    on = collections.defaultdict(set); D = lambda s: dt.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
    for r in rows(d, "calendar.txt"):
        for i in range((HI - LO).days + 1):
            x = LO + dt.timedelta(i)
            if D(r["start_date"]) <= x <= D(r["end_date"]) and r[W[x.weekday()]].strip() == "1": on[r["service_id"]].add(i)
    for r in rows(d, "calendar_dates.txt"):
        i = (D(r["date"]) - LO).days
        if 0 <= i <= (HI - LO).days: (on[r["service_id"]].add if r["exception_type"].strip() == "1" else on[r["service_id"]].discard)(i)
    calls = collections.defaultdict(list); stops = {r["stop_id"] for r in rows(d, "stops.txt")}
    for r in rows(d, "stop_times.txt"):
        if r["stop_id"] not in stops: continue  # MOTIS leaves such a call out
        t = r.pop("trip_id"); s = int(r.pop("stop_sequence")); calls[t].append((s, r["stop_id"], (r["departure_time"].strip() or r["arrival_time"].strip()).zfill(8), hashlib.blake2b(repr(sorted(r.items())).encode(), digest_size=8).digest()))
    out = collections.Counter(); block = collections.defaultdict(list)
    pts = {}
    for r in rows(d, "shapes.txt"): i = r.pop("shape_id"); pts[i] = hashlib.blake2b(pts.get(i, b"") + repr(sorted(r.items())).encode(), digest_size=8).digest()
    for r in rows(d, "trips.txt"):
        t = r.pop("trip_id"); s = r.pop("service_id"); b = r.pop("block_id", "").strip(" \t\n"); r = {c: v for c, v in r.items() if c in READ}
        if "shape_id" in r: r["shape_id"] = pts.get(r["shape_id"], r["shape_id"] and "none")
        c = sorted(calls.pop(t, []))
        if not c: continue
        k = hashlib.blake2b(repr(sorted(r.items())).encode() + b"".join(x[3] for x in c), digest_size=12).digest()
        if b: block[b].append((c[0][2], k, c[0][1], c[-1][1], on.get(s, set())))
        else:
            for i in on.get(s, ()): out[hashlib.blake2b(k, digest_size=12).digest(), i] += 1
    for v in block.values():
        v.sort(key=lambda x: x[:2])
        for i in set().union(*(x[4] for x in v)):
            left = [x for x in v if i in x[4]]; used = [False] * len(left)
            for n, x in enumerate(left):
                if used[n]: continue
                ride, end, at = x[1], x[3], n
                while True:
                    m = next((m for m in range(at + 1, len(left)) if left[m][2] == end), None)
                    if m is None: break
                    used[m] = True; ride += left[m][1]; end = left[m][3]; at = m
                out[hashlib.blake2b(ride, digest_size=12).digest(), i] += 1
    return out
a, b = load(sys.argv[1]), load(sys.argv[2]); print(os.path.basename(sys.argv[1]), len(a), "rides,", len(a.keys() - b.keys()), "missing,", len(b.keys() - a.keys()), "new; several at once:", sum(v > 1 for v in a.values()), "->", sum(v > 1 for v in b.values()))
