"""dbl2.py A.zip DAY B.zip…: lines of B that run like a line of A, whatever their names: most of B's departures near A's stops
have a departure of the same line of A within 200 m in the same minute, and the other way round."""
import collections, csv, datetime as dt, io, math, sys, zipfile
fa, day, *fbs = sys.argv[1:]; D = dt.date.fromisoformat(day); k = D.strftime("%Y%m%d"); w = D.strftime("%A").lower(); C = .003
cell = lambda a, b: (int(a / C), int(b / C)); around = lambda a, b: [(x + i, y + j) for x, y in [cell(a, b)] for i in (-1, 0, 1) for j in (-1, 0, 1)]
near = lambda p, q: math.hypot((p[0] - q[0]) * 111195, (p[1] - q[1]) * 111195 * math.cos(math.radians(p[0]))) <= 200
def load(p, cells=None):
    z = zipfile.ZipFile(p); has = set(z.namelist())
    rd = lambda n: csv.DictReader(io.TextIOWrapper(io.BufferedReader(z.open(n), 1 << 20), "utf-8-sig")) if n in has else iter(())
    S = {}
    for s in rd("stops.txt"):
        try: q = float(s["stop_lat"]), float(s["stop_lon"])
        except (ValueError, TypeError): continue
        if cells is None or any(near(q, o) for c in around(*q) for o in cells.get(c, ())): S[s["stop_id"]] = q
    if not S: return S, []
    on = {c["service_id"] for c in rd("calendar.txt") if c["start_date"] <= k <= c["end_date"] and c[w] == "1"}
    for c in rd("calendar_dates.txt"):
        if c["date"] == k: (on.add if c["exception_type"] == "1" else on.discard)(c["service_id"])
    ag = {a.get("agency_id", ""): a["agency_name"] for a in rd("agency.txt")}
    R = {r["route_id"]: ((r.get("route_short_name") or r.get("route_long_name") or "?"), ag.get(r.get("agency_id", ""), "")) for r in rd("routes.txt")}
    T = {t["trip_id"]: R[t["route_id"]] for t in rd("trips.txt") if t["service_id"] in on}
    f = io.TextIOWrapper(io.BufferedReader(z.open("stop_times.txt"), 1 << 20), "utf-8-sig"); h = next(csv.reader([f.readline()])); ti, si, di = (h.index(c) for c in ("trip_id", "stop_id", "departure_time")); o = []
    for r in csv.reader(f):
        if r[si] in S and r[ti] in T and r[di]: H, M = r[di].split(":")[:2]; o.append((T[r[ti]], S[r[si]], int(H) * 60 + int(M), r[ti]))
    return S, o
S, A = load(fa); cells = collections.defaultdict(list)
for q in S.values(): cells[cell(*q)].append(q)
by = collections.defaultdict(list)
for l, q, m, t in A: by[(*cell(*q), m)].append((l, q, t))
for fb in fbs:
    SB, B = load(fb, cells)
    if not B: continue
    n = collections.Counter(l for l, *_ in B); hit = collections.Counter(); trips = collections.defaultdict(set)
    for l, q, m, t in B:
        for la, ta in {(x, t2) for c in around(*q) for x, p, t2 in by.get((*c, m), ()) if near(p, q)}: hit[la, l, t, ta] += 1
    both = collections.Counter(); size = collections.Counter(t for *_, t in B)
    # two trips are one when most of B's stops near A's have the same trip of A at their minute (3 at least)
    for (la, l, t, ta), c in hit.items():
        if c >= 3 and c >= .6 * size[t]: trips[la, l].add(t)
    print(f"{fa.split('/')[-1]} {fb.split('/')[-1]}: {len(SB)} stops of the second within 200 m of the first's, {len(n)} lines there; the same trips:", sum(map(len, trips.values())) or "none", flush=True)
    allb = collections.defaultdict(set)
    for l, q, m, t in B: allb[l].add(t)
    for (la, l), ts in sorted(trips.items(), key=lambda x: -len(x[1]))[:25]: print(f"   {len(ts)} of {len(allb[l])} trips: {la[0]} ({la[1]}) = {l[0]} ({l[1]})")
