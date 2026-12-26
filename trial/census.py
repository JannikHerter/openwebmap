"""census.py FEED.zip OUT.json: every pair of regional trains in one file that the board rule `oncePerNumber` could take for one: same line, first departure, first and
last stop, on a common day in the next 60. Are they the same all the way (stops, platforms, minutes, what people stay seated to), or where not?"""
import collections, csv, datetime as dt, io, json, sys, zipfile
path, out = sys.argv[1:]; name = path.split("/")[-1].split(".")[0]; z = zipfile.ZipFile(path); has = set(z.namelist())
rd = lambda n: csv.DictReader(io.TextIOWrapper(io.BufferedReader(z.open(n), 1 << 20), "utf-8-sig", errors="replace")) if n in has else iter(())
def regional(t): return t == "2" or t.isdigit() and 100 <= int(t) < 118 and int(t) not in (101, 102, 105)
R = {r["route_id"]: (r.get("route_short_name") or "", r["route_type"]) for r in rd("routes.txt") if regional(r["route_type"])}
T = {t["trip_id"]: (R[t["route_id"]][0], t["service_id"], t.get("trip_short_name") or "", t.get("trip_headsign") or "") for t in rd("trips.txt") if t["route_id"] in R}
if not T: print(f"== {name}: no regional trains"); sys.exit()
S = {s["stop_id"]: (s["stop_name"], s.get("platform_code") or "", s.get("parent_station") or s["stop_id"], s.get("stop_lat"), s.get("stop_lon")) for s in rd("stops.txt")}
start = dt.date(2026, 12, 26); days = [start + dt.timedelta(i) for i in range(60)]; keys = {d.strftime("%Y%m%d"): 1 << i for i, d in enumerate(days)}; on = collections.defaultdict(int); W = "monday tuesday wednesday thursday friday saturday sunday".split()
for c in rd("calendar.txt"):
    for d, (k, b) in zip(days, keys.items()):
        if c["start_date"] <= k <= c["end_date"] and c[W[d.weekday()]] == "1": on[c["service_id"]] |= b
for c in rd("calendar_dates.txt"):
    if b := keys.get(c["date"]): on[c["service_id"]] = on[c["service_id"]] | b if c["exception_type"] == "1" else on[c["service_id"]] & ~b
T = {t: v for t, v in T.items() if on.get(v[1])}
st = collections.defaultdict(list); f = csv.reader(io.TextIOWrapper(io.BufferedReader(z.open("stop_times.txt"), 1 << 20), "utf-8-sig", errors="replace")); h = next(f); ti, si, ai, di, qi = (h.index(c) for c in ("trip_id", "stop_id", "arrival_time", "departure_time", "stop_sequence"))
for r in f:
    if r[ti] in T: st[r[ti]].append((int(r[qi]), r[si], r[ai][:-3].lstrip("0"), r[di][:-3].lstrip("0")))
G = collections.defaultdict(list)
for t, l in st.items(): l.sort(); G[T[t][0], l[0][3], l[0][1], l[-1][1]].append(t)
seated = collections.defaultdict(set)
for x in rd("transfers.txt"):
    if x.get("transfer_type") == "4":
        for a, b in (("from_trip_id", "to_trip_id"), ("to_trip_id", "from_trip_id")):
            if x.get(a) in T: seated[x[a]].add((a, tuple(c[1:] for c in st.get(x.get(b), ())) or x.get(b)))
n = collections.Counter(); ex = collections.defaultdict(list); lines = collections.defaultdict(collections.Counter); where = collections.Counter(); num = lambda s: "".join(c for c in s if c.isdigit()).lstrip("0")
for g in G.values():
    for i, a in enumerate(g):
        for b in g[i + 1:]:
            both = on[T[a][1]] & on[T[b][1]]
            if not both: continue
            A, B = ([c[1:] for c in st[t]] for t in (a, b)); shared = set(A) & set(B); plat = [c for c in shared if S[c[0]][1]]
            if not shared or len(num(T[a][2])) < 3 or len(num(T[b][2])) < 3: n["the rule doesn't look at it (no number, or no common call)"] += 1; continue
            k = ("same number" if num(T[a][2]) == num(T[b][2]) else "two numbers") + (", platforms known: " if plat else ", no platform known, both stay: ")
            if A != B: k += "other stops, platforms or minutes on the way"
            elif seated[a] != seated[b]: k += "same way, but people stay seated to another train"
            elif T[a][3] != T[b][3]: k += "same all the way, other headsign"
            else: k += "same all the way"
            n[k] += 1; lines[k][T[a][0]] += 1; d = days[(both & -both).bit_length() - 1]
            if plat:
                for c in plat: where[S[c[0]][2]] += 1
            diff = [f"{S[x[0]][0]} pl.{S[x[0]][1] or '-'} {x[1]}/{x[2]}" for x in sorted(set(A) ^ set(B), key=lambda x: x[1].zfill(5))]
            ex[k].append(f"{T[a][0]} {T[a][2]}/{T[b][2]} {S[A[0][0]][0]} {A[0][2]} > {S[A[-1][0]][0]} {A[-1][1]}/{B[-1][1]}, {len(shared)} shared of {len(A)}/{len(B)}, headsigns {T[a][3]!r}/{T[b][3]!r}, {both.bit_count()} days from {d}, {a}|{b}" + (f" | differ: {diff[:8]}" if diff else ""))
print(f"== {name}: {len(T)} regional trains"); [print(f"   {c} pairs {k} | {dict(lines[k].most_common(8))}") for k, c in n.most_common()]
for k, v in ex.items():
    if "both stay" not in k: print(f"  -- {k}"); [print("      ", e) for e in v[:: max(1, len(v) // (40 if "other" in k or "seated" in k else 6))][:40]]
pos = {S[s][2]: S.get(S[s][2], S[s]) for s in S}
json.dump({"places": [[pos[s][0], float(pos[s][3]), float(pos[s][4]), c] for s, c in where.most_common(25)], "ex": ex}, open(out, "w"), ensure_ascii=False)
