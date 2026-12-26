"""ch2.py CH.gtfs.zip: the Swiss file's copies of three French lines: how many trips on which day, from where to where, with how many stops."""
import sys, csv, io, zipfile, datetime as dt, collections as C
csv.field_size_limit(1 << 28); z = zipfile.ZipFile(sys.argv[1]); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
Q = [dt.date(2026, 12, 29), dt.date(2027, 1, 7), dt.date(2027, 1, 9), dt.date(2027, 1, 10), dt.date(2027, 3, 18), dt.date(2027, 6, 17)]; W = "monday tuesday wednesday thursday friday saturday sunday".split()
A = {r["agency_id"]: r["agency_name"] for r in rd("agency.txt")}; want = {("272", "Alpbus Fournier"), ("274", "Jacquet Autocars"), ("X33", "Société Nationale des Chemins de fer Français")}
R = {r["route_id"]: r for r in rd("routes.txt")}; print("same line names:", C.Counter((r["route_short_name"], A.get(r["agency_id"]), r["route_type"]) for r in R.values() if r["route_short_name"] in ("272", "274", "X33")))
mine = {k: r["route_short_name"] for k, r in R.items() if (r["route_short_name"], A.get(r["agency_id"])) in want}; T = {t["trip_id"]: t for t in rd("trips.txt") if t["route_id"] in mine}
S = C.defaultdict(set); need = {t["service_id"] for t in T.values()}
for r in rd("calendar.txt"):
    if r["service_id"] in need: S[r["service_id"]] |= {d for d in Q if r[W[d.weekday()]] == "1" and r["start_date"] <= f"{d:%Y%m%d}" <= r["end_date"]}
for r in rd("calendar_dates.txt"):
    if r["service_id"] in need:
        d = dt.date(int(r["date"][:4]), int(r["date"][4:6]), int(r["date"][6:])); (S[r["service_id"]].add if r["exception_type"] == "1" else S[r["service_id"]].discard)(d) if d in Q else None
E = C.defaultdict(list)
with z.open("stop_times.txt") as f:
    rows = csv.reader(io.TextIOWrapper(f, "utf-8-sig")); h = next(rows); a, b, c = h.index("trip_id"), h.index("stop_sequence"), h.index("stop_id")
    for r in rows:
        if r[a] in T: E[r[a]].append((int(r[b]), r[c]))
N = {r["stop_id"]: r["stop_name"] for r in rd("stops.txt")}
for l in sorted(set(mine.values())):
    t = [x for x in T if mine[T[x]["route_id"]] == l]; print(l, "trips per day", {str(d): sum(d in S[T[x]["service_id"]] for x in t) for d in Q})
    v = C.Counter((N[min(E[x])[1]], N[max(E[x])[1]], len(E[x])) for x in t if Q[1] in S[T[x]["service_id"]]); [print("   ", n, *k) for k, n in v.most_common(14)]
    print("    stops:", sorted({N[s] for x in t for _, s in E[x]}))
