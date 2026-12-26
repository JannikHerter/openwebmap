"""rail2.py SNCB.zip B.zip DAY…: which trains of B are also in SNCB's file? Both have two calls or more at the same
stations (600 m, as MOTIS), in the same direction, at most 15 min apart. Per operator and line of B: the same minute everywhere, some minutes apart, only in B;
and with the same number or another. Then what only B has, and single examples."""
import collections, csv, datetime as dt, io, math, sys, zipfile
fa, fb, *days = sys.argv[1:]; days = [dt.date.fromisoformat(d) for d in days]; ks = {d.strftime("%Y%m%d"): d for d in days}; C = .006
cell = lambda a, b: (int(a / C), int(b / C)); near = lambda p, q: math.hypot((p[0] - q[0]) * 111195, (p[1] - q[1]) * 111195 * math.cos(math.radians(p[0])))
def rail(t): return t.isdigit() and (int(t) == 2 or 100 <= int(t) < 200 or int(t) in (400, 401, 402, 403, 404))
def load(p, cells=None):   # cells: only stops near a station of the first file, given its name
    z = zipfile.ZipFile(p); has = set(z.namelist())
    rd = lambda n: csv.DictReader(io.TextIOWrapper(io.BufferedReader(z.open(n), 1 << 20), "utf-8-sig")) if n in has else iter(())
    S = {}
    for s in rd("stops.txt"):
        try: q = float(s["stop_lat"]), float(s["stop_lon"])
        except (ValueError, TypeError): continue
        if cells is None: S[s["stop_id"]] = (q, s["stop_name"])
        else:
            c = [(near(q, o), n) for i in (-1, 0, 1) for j in (-1, 0, 1) for o, n in cells.get((cell(*q)[0] + i, cell(*q)[1] + j), ())]
            if c and min(c)[0] <= 600: S[s["stop_id"]] = (q, min(c)[1])
    on = collections.defaultdict(set)
    for c in rd("calendar.txt"):
        for k, d in ks.items():
            if c["start_date"] <= k <= c["end_date"] and c[d.strftime("%A").lower()] == "1": on[c["service_id"]].add(k)
    for c in rd("calendar_dates.txt"):
        if c["date"] in ks: (on[c["service_id"]].add if c["exception_type"] == "1" else on[c["service_id"]].discard)(c["date"])
    ag = {a.get("agency_id", ""): a["agency_name"] for a in rd("agency.txt")}
    R = {r["route_id"]: (ag.get(r.get("agency_id", ""), ""), r.get("route_short_name") or r.get("route_long_name") or "?", r["route_type"]) for r in rd("routes.txt")}
    T = {t["trip_id"]: (R[t["route_id"]], t.get("trip_short_name", ""), t.get("trip_headsign", ""), on[t["service_id"]]) for t in rd("trips.txt") if on.get(t["service_id"]) and (rail(R[t["route_id"]][2]) or cells is None)}
    st = collections.defaultdict(list)
    if S and T:
        f = io.TextIOWrapper(io.BufferedReader(z.open("stop_times.txt"), 1 << 20), "utf-8-sig"); h = next(csv.reader([f.readline()])); ti, si, ai, di, qi = (h.index(c) for c in ("trip_id", "stop_id", "arrival_time", "departure_time", "stop_sequence"))
        m = lambda x: int(x.split(":")[0]) * 60 + int(x.split(":")[1])
        for r in csv.reader(f):
            if r[si] in S and r[ti] in T and (r[di] or r[ai]): st[r[ti]].append((int(r[qi]), S[r[si]][1], m(r[ai] or r[di]), m(r[di] or r[ai])))
    for v in st.values(): v.sort()
    return S, T, st
SA, TA, A = load(fa); cells = collections.defaultdict(list)
for q, n in SA.values(): cells[cell(*q)].append((q, n))
_, TB, B = load(fb, cells); num = lambda x: "".join(c for c in x if c.isdigit()).lstrip("0")
at = collections.defaultdict(list)
for t, v in A.items():
    for _, n, a, d in v: at[n].append((d, a, t))
name = fb.split("/")[-1].split(".")[0]; res = collections.defaultdict(collections.Counter); ex = collections.defaultdict(list); only = collections.defaultdict(collections.Counter); gaps = collections.Counter()
for t, v in B.items():
    if len({n for _, n, *_ in v}) < 2: continue
    for k in TB[t][3]:
        cand = collections.defaultdict(list)
        for _, n, a, d in v:
            for d2, a2, u in at.get(n, ()):
                if k in TA[u][3] and min(abs(d - d2), abs(a - a2)) <= 15: cand[u].append((d2, min(abs(d - d2), abs(a - a2)), n))
        best = None
        for u, l in cand.items():
            if len({x[2] for x in l}) < 2 or [x[0] for x in l] != sorted(x[0] for x in l): continue
            sc = (num(TA[u][1]) == num(TB[t][1]) != "", len(l), -sum(x[1] for x in l))
            if best is None or sc > best[0]: best = (sc, u, l)
        line = (*TB[t][0], ); 
        if not best: res[line]["only " + name] += 1; only[line][f"{v[0][1]} > {v[-1][1]}"] += 1; continue
        g = max(x[1] for x in best[2]); same = "same number" if best[0][0] else "other number"
        # calls that are apart by chance: another train of the same line a few minutes later has another number and few shared calls
        kind = "same minute" if g == 0 else "1-5 min apart" if g <= 5 else "6-15 min apart"; res[line][f"{kind}, {same}"] += 1
        if g or same == "other number": ex[line].append(f"{k} {name} {TB[t][1]!r} to {TB[t][2]!r} {v[0][3] // 60:02}:{v[0][3] % 60:02} {v[0][1]}, {len(v)} calls = SNCB {TA[best[1]][0][1]} {TA[best[1]][1]} to {TA[best[1]][2]}, {len(best[2])} shared of {len(A[best[1]])}, up to {g} min")
print(f"== {name}: {len(B)} trains with a call at a station of SNCB's file")
for l, c in sorted(res.items(), key=lambda x: -sum(x[1].values())): print("  ", *l, "|", ", ".join(f"{k}: {n}" for k, n in c.most_common())); [print("       only:", n, k) for k, n in only[l].most_common(4)]; [print("       e.g.", e) for e in ex[l][:: max(1, len(ex[l]) // 3)][:4]]
