"""gbdays.py DIR: Great Britain's files: trips per day around New Year, and departures that a board would show twice."""
import collections, csv, datetime as dt, glob, io, multiprocessing, os, sys, zipfile, zlib
csv.field_size_limit(1 << 26); D0 = dt.date(2026, 12, 29); DAYS = [D0 + dt.timedelta(n) for n in range(16)]; DAY = dt.date(2027, 1, 13)
def load(p):
    z = zipfile.ZipFile(p); names = z.namelist(); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")) if n in names else iter(())
    on = collections.defaultdict(set); w = "monday tuesday wednesday thursday friday saturday sunday".split(); all_days = [*DAYS, DAY]
    for c in rd("calendar.txt"):
        for d in all_days:
            if c["start_date"] <= d.strftime("%Y%m%d") <= c["end_date"] and c[w[d.weekday()]] == "1": on[c["service_id"]].add(d)
    for c in rd("calendar_dates.txt"):
        d = dt.datetime.strptime(c["date"], "%Y%m%d").date()
        if d in all_days: (on[c["service_id"]].add if c["exception_type"] == "1" else on[c["service_id"]].discard)(d)
    ag = {a.get("agency_id", ""): a["agency_name"] for a in rd("agency.txt")}; ro = {r["route_id"]: (ag.get(r.get("agency_id", ""), "?"), r.get("route_short_name") or r.get("route_long_name", "")) for r in rd("routes.txt")}
    per, trips = collections.defaultdict(collections.Counter), {}
    for t in rd("trips.txt"):
        a, line = ro[t["route_id"]]
        for d in on[t["service_id"]]: per[a][d] += 1
        if DAY in on[t["service_id"]]: trips[t["trip_id"]] = (a, line)
    deps, first, last = [], {}, {}
    for x in rd("stop_times.txt"):
        t = x["trip_id"]
        if t not in trips: continue
        q = int(x["stop_sequence"])
        if t not in last or q > last[t][0]: last[t] = (q, x["stop_id"])
        if zlib.crc32(x["stop_id"].encode()) % 20 == 0: deps.append((x["stop_id"], x["departure_time"][:5], t, q))
    f = os.path.basename(p)[:-9]
    return f, per, [(s, tm, trips[t][1].upper(), last[t][1], trips[t][0], f, t) for s, tm, t, q in deps if q != last[t][0]]
if __name__ == "__main__":
    with multiprocessing.Pool(3) as pool: R = pool.map(load, sorted(glob.glob(sys.argv[1] + "/gb-*.gtfs.zip")), chunksize=1)
    print("trips a day:", " ".join(d.strftime("%a%d.%m") for d in DAYS))
    for f, per, _ in R:
        tot = [sum(c[d] for c in per.values()) for d in DAYS]; print(f"{f:20}", *tot)
        for a, c in sorted(per.items(), key=lambda x: -x[1][DAYS[-2]])[:6]: print(f"     {a[:34]:34}", *(c[d] for d in DAYS))
    deps = collections.defaultdict(list)
    for *_, x in R:
        for s, tm, line, end, a, f, t in x: deps[s, tm, line].append((a, f, end, t))
    n = sum(len(v) for v in deps.values()); same = collections.Counter(); ex = {}
    for k, v in deps.items():
        for i in range(1, len(v)):
            a, b = v[0], v[i]; key = (*sorted({a[1], b[1]}), "|", *sorted({a[0], b[0]}), "same end" if a[2] == b[2] else "other end"); same[key] += 1; ex.setdefault(key, (k, a, b))
    print(f"\n{DAY}: {n} departures at every 20th stop; with the same stop, minute and line as another one: {sum(same.values())} ({100 * sum(same.values()) / max(n, 1):.1f} %)")
    inside = sum(c for k, c in same.items() if k.index("|") == 1); print(f"within one file {inside}, between two files {sum(same.values()) - inside}")
    for k, c in same.most_common(40): print(c, *k, "   e.g.", ex[k])
