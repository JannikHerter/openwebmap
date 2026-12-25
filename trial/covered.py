"""covered.py A.gtfs.zip B.gtfs.zip LINES DAY…: is every departure of A's trips on LINES (S10,S40) in B, at the same place (1.5 km) within a minute?
And does B take a passenger as far: is each stop pair (next stop) of the trip in one B trip, or B's trip goes on in another (split)?"""
import collections, csv, datetime as dt, io, sys, zipfile
def load(p, days, lines):
    z = zipfile.ZipFile(p); names = z.namelist()
    r = lambda f: csv.DictReader(io.TextIOWrapper(z.open(f), "utf-8-sig", errors="replace"), skipinitialspace=True) if f in names else iter(())
    on = {d: set() for d in days}
    for c in r("calendar.txt"):
        for d in days:
            if c["start_date"] <= d.strftime("%Y%m%d") <= c["end_date"] and c["monday tuesday wednesday thursday friday saturday sunday".split()[d.weekday()]] == "1": on[d].add(c["service_id"])
    for c in r("calendar_dates.txt"):
        for d in days:
            if c["date"] == d.strftime("%Y%m%d"): (on[d].add if c["exception_type"] == "1" else on[d].discard)(c["service_id"])
    rail = lambda t: t == "2" or t.isdigit() and 100 <= int(t) < 200
    R = {x["route_id"]: x for x in r("routes.txt") if rail(x["route_type"]) and (not lines or x["route_short_name"] in lines)}
    every = set().union(*on.values()); T = {t["trip_id"]: t for t in r("trips.txt") if t["route_id"] in R and t["service_id"] in every}
    S = {s["stop_id"]: (float(s["stop_lat"]), float(s["stop_lon"]), s["stop_name"]) for s in r("stops.txt")}
    m = lambda s: int(s.split(":")[0]) * 60 + int(s.split(":")[1]); calls = collections.defaultdict(list)
    for x in r("stop_times.txt"):
        if x["trip_id"] in T: calls[x["trip_id"]].append((int(x["stop_sequence"]), m(x["departure_time"] or x["arrival_time"]), S[x["stop_id"]]))
    for v in calls.values(): v.sort()
    return on, R, T, calls
days = [dt.date.fromisoformat(d) for d in sys.argv[4:]]; lines = set(sys.argv[3].split(","))
A, B = load(sys.argv[1], days, lines), load(sys.argv[2], days, None)
for d in days:
    legs = collections.defaultdict(list)  # (minute of departure, cell) → [(place, next place, next minute)]
    for t, v in B[3].items():
        if B[2][t]["service_id"] in B[0][d]:
            for (_, m0, p), (_, m1, q) in zip(v, v[1:]): legs[m0].append((p, q, m1))
    near = lambda p, q, k=.0135: abs(p[0] - q[0]) < k and abs(p[1] - q[1]) < k * 1.45
    n = miss = trips = whole = 0; ex = collections.Counter(); per = collections.Counter()
    for t, v in A[3].items():
        if A[2][t]["service_id"] not in A[0][d]: continue
        trips += 1; gone = []
        for (_, m0, p), (_, m1, q) in zip(v, v[1:]):
            n += 1
            if not any(near(p, p2) for m in (m0 - 1, m0, m0 + 1) for p2, _, _ in legs[m]): gone.append((f"{m0 // 60}:{m0 % 60:02}", p[2]))
        line = A[1][A[2][t]["route_id"]]["route_short_name"]
        if gone: miss += len(gone); per[line] += 1; ex[f"{line} {A[2][t].get('trip_short_name')} {v[0][2][2]} {v[0][1] // 60}:{v[0][1] % 60:02} > {v[-1][2][2]}: {len(gone)} of {len(v) - 1}: {gone[:4]}"] += 1
        else: whole += 1
    print(f"== {d} {d:%a}: {trips} trips, {whole} wholly in the other file; {miss} of {n} departures not there; per line {dict(per)}")
    for k in list(ex)[:25]: print("  ", k)
