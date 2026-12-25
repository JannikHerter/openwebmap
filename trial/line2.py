"""line2.py A.zip LINE_A[=long name] B.zip LINE_B[@operator] DAYS FROM: one line in two files, day by day: which trips only one of them has?"""
import collections, csv, datetime as dt, io, math, sys, zipfile
fa, la, fb, lb, nd, d0 = sys.argv[1:]; d0 = dt.date.fromisoformat(d0); days = [d0 + dt.timedelta(i) for i in range(int(nd))]
def load(p, line):
    z = zipfile.ZipFile(p); has = set(z.namelist()); short, _, long = line.partition("="); short, _, op = short.partition("@")
    rd = lambda n: csv.DictReader(io.TextIOWrapper(io.BufferedReader(z.open(n), 1 << 20), "utf-8-sig")) if n in has else iter(())
    ag = {a.get("agency_id", ""): a["agency_name"] for a in rd("agency.txt")}
    R = {r["route_id"] for r in rd("routes.txt") if r["route_short_name"] == short and long in (r.get("route_long_name") or "") and op in ag.get(r.get("agency_id", ""), "")}
    T = {t["trip_id"]: t["service_id"] for t in rd("trips.txt") if t["route_id"] in R}; on = collections.defaultdict(set)
    for c in rd("calendar.txt"):
        for d in days:
            if c["start_date"] <= d.strftime("%Y%m%d") <= c["end_date"] and c[d.strftime("%A").lower()] == "1": on[d].add(c["service_id"])
    for c in rd("calendar_dates.txt"):
        d = dt.datetime.strptime(c["date"], "%Y%m%d").date()
        if d in days: (on[d].add if c["exception_type"] == "1" else on[d].discard)(c["service_id"])
    f = io.TextIOWrapper(io.BufferedReader(z.open("stop_times.txt"), 1 << 20), "utf-8-sig"); h = next(csv.reader([f.readline()])); ti, si, di, qi = (h.index(c) for c in ("trip_id", "stop_id", "departure_time", "stop_sequence")); st = collections.defaultdict(list)
    for r in csv.reader(f):
        if r[ti] in T and r[di]: st[r[ti]].append((int(r[qi]), r[si], int(r[di][:-6]) * 60 + int(r[di][-5:-3])))
    use = {s for v in st.values() for _, s, _ in v}; S = {s["stop_id"]: (float(s["stop_lat"]), float(s["stop_lon"]), s["stop_name"]) for s in rd("stops.txt") if s["stop_id"] in use}
    return {d: [[(S[s], m) for _, s, m in sorted(st[t])] for t, sv in T.items() if sv in on[d] and st[t]] for d in days}, len(R), len(S)
A, ra, sa = load(fa, la); B, rb, sb = load(fb, lb)
near = lambda p, q: math.hypot((p[0] - q[0]) * 111195, (p[1] - q[1]) * 111195 * math.cos(math.radians(p[0]))) <= 250
same = lambda x, y: sum(any(abs(m - n) <= 1 and near(p, q) for q, n in y) for p, m in x)
hm = lambda t: f"{t[0][1] // 60:02}:{t[0][1] % 60:02} {t[0][0][2]} > {t[-1][0][2]} ({len(t)} stops)"
print(f"A {la}: {ra} lines, {sa} stops | B {lb}: {rb} lines, {sb} stops"); ex = collections.Counter(); part = collections.Counter()
for d in days:
    a, b = A[d], B[d]; oa = [x for x in a if not any(same(x, y) >= max(2, .5 * min(len(x), len(y))) for y in b)]; ob = [y for y in b if not any(same(x, y) >= max(2, .5 * min(len(x), len(y))) for x in a)]
    print(f"  {d:%a %d %b}: A {len(a)} B {len(b)} only A {len(oa)} only B {len(ob)}")
    for x in oa: ex["only A " + hm(x)] += 1
    for x in ob: ex["only B " + hm(x)] += 1
    for x in a:
        for y in b:
            if same(x, y) >= max(2, .5 * min(len(x), len(y))): part[f"A {x[0][0][2]} > {x[-1][0][2]} ({len(x)}) = B {y[0][0][2]} > {y[-1][0][2]} ({len(y)})"] += 1; break
for k, n in ex.most_common(24): print("   ", n, "days", k)
for k, n in part.most_common(10): print("   pair", n, k)
