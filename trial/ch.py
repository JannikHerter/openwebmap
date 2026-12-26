"""ch.py CH.gtfs.zip NEAR.tsv: French trips the Swiss file has too: 2+ stops within 400 m in the same minute, at least half of the shorter trip's (near Switzerland's west)."""
import sys, csv, io, zipfile, math, datetime as dt, collections as C
csv.field_size_limit(1 << 28); z = zipfile.ZipFile(sys.argv[1]); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
Q = {"29": dt.date(2026, 12, 29), "7": dt.date(2027, 1, 7)}; W = "monday tuesday wednesday thursday friday saturday sunday".split(); S = {q: set() for q in Q}
for r in rd("calendar.txt"):
    for q, d in Q.items():
        if r[W[d.weekday()]] == "1" and r["start_date"] <= f"{d:%Y%m%d}" <= r["end_date"]: S[q].add(r["service_id"])
for r in rd("calendar_dates.txt"):
    for q, d in Q.items():
        if r["date"] == f"{d:%Y%m%d}": (S[q].add if r["exception_type"] == "1" else S[q].discard)(r["service_id"])
km = lambda a, b: math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))
P = {r["stop_id"]: (float(r["stop_lat"]), float(r["stop_lon"])) for r in rd("stops.txt")}; P = {k: v for k, v in P.items() if 45.4 < v[0] < 48.1 and 4.5 < v[1] < 7.9}; print(len(P), "Swiss file's stops in the west")
A = {r["agency_id"]: r["agency_name"] for r in rd("agency.txt")}; R = {r["route_id"]: (A.get(r["agency_id"]), r["route_short_name"] or r["route_long_name"]) for r in rd("routes.txt")}
T = {t["trip_id"]: (R[t["route_id"]], [q for q in Q if t["service_id"] in S[q]], []) for t in rd("trips.txt")}; T = {k: v for k, v in T.items() if v[1]}; print(len(T), "of its trips run then")
with z.open("stop_times.txt") as f:
    rows = csv.reader(io.TextIOWrapper(f, "utf-8-sig")); h = next(rows); a, b, c = h.index("trip_id"), h.index("departure_time"), h.index("stop_id")
    for r in rows:
        p = P.get(r[c]); t = T.get(r[a]) if p else None
        if t and r[b]: x = r[b].split(":"); t[2].append((int(x[0]) * 60 + int(x[1]), *p))
X = C.defaultdict(list); O = []
for r, q, e in T.values():
    if len(e) < 2: continue
    O.append((r, len(e)))
    for m, la, lo in e:
        for k in q: X[k, m, round(la * 100), round(lo * 100)].append((len(O) - 1, la, lo))
N, H, G = C.Counter(), C.Counter(), C.defaultdict(C.Counter)
for l in open(sys.argv[2]):
    i, q, line, _, *e = l.rstrip("\n").split("\t"); e = [tuple(map(float, x.split(","))) for x in e]; N[i, q] += 1; c = C.Counter()
    for m, la, lo in e:
        for y in {o for u in (-1, 0, 1) for v in (-1, 0, 1) for o, s, t in X.get((q, int(m), round(la * 100) + u, round(lo * 100) + v), ()) if km((la, lo), (s, t)) < .4}: c[y] += 1
    y = {y for y, k in c.items() if k > 1 and k >= .5 * min(len(e), O[y][1])}; H[i, q] += bool(y)
    for r in {O[v][0] for v in y}: G[i, q][line, *r] += 1
for k, n in sorted(N.items()): print(*k, n, "trips near the border,", H[k], "in the Swiss file too", G[k].most_common(8))
