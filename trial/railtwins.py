#!/usr/bin/env python3
"""railtwins.py FEEDS_DIR OUT.json DAY: trains that two timetable files both have (same two stations, 5 km apart, in the same minutes).
Per pair of files: how many, with the same number or not, whose run is longer, which operators. (python3 -I)"""
import collections, concurrent.futures, csv, datetime as dt, glob, importlib.util, io, json, math, os, sys, zipfile, zoneinfo
csv.field_size_limit(1 << 24); here = os.path.dirname(os.path.abspath(sys.argv[0]))
spec = importlib.util.spec_from_file_location("prep", os.path.join(here, "../scripts/data/transit-prepare-feed.py")); prep = importlib.util.module_from_spec(spec); spec.loader.exec_module(prep)
root, out, day = sys.argv[1], sys.argv[2], dt.date.fromisoformat(sys.argv[3])
def rows(z, n):
    if n not in z.namelist(): return
    with z.open(n) as raw:
        r = csv.reader(io.TextIOWrapper(raw, "utf-8-sig", errors="replace"), skipinitialspace=True); h = [x.strip() for x in next(r, [])]
        yield h
        yield from r
def dicts(z, n):
    it = rows(z, n); h = next(it, None)
    for r in it or (): yield {k: v.strip() for k, v in zip(h, r)}
def load(f):
    fid = os.path.basename(f)[:-9]
    try:
        z = zipfile.ZipFile(f); ag = {}; tz = "UTC"
        for a in dicts(z, "agency.txt"): ag[a.get("agency_id", "")] = a.get("agency_name", ""); tz = a.get("agency_timezone") or tz
        R = {}
        for r in dicts(z, "routes.txt"):
            t = int(r.get("route_type") or 3)
            if t == 2 or 100 <= t < 118: R[r["route_id"]] = (ag.get(r.get("agency_id", ""), next(iter(ag.values()), "")), r.get("route_short_name") or r.get("route_long_name") or "", t)
        if not R: return fid, []
        base = int(dt.datetime(day.year, day.month, day.day, 12, tzinfo=zoneinfo.ZoneInfo(tz)).timestamp()) // 60 - 720
        act = prep.active_services(z, set(z.namelist()), day, day); T = {}
        for r in dicts(z, "trips.txt"):
            if r.get("service_id") in act and r.get("route_id") in R: T[r["trip_id"]] = (*R[r["route_id"]], r.get("trip_short_name", ""), r.get("trip_headsign", ""))
        S = {}
        for r in dicts(z, "stops.txt"):
            try: S[r["stop_id"]] = (float(r["stop_lat"]), float(r["stop_lon"]), r.get("stop_name", ""))
            except (ValueError, KeyError): pass
        it = rows(z, "stop_times.txt"); h = next(it); t, s, d, q = (h.index(k) for k in ("trip_id", "stop_id", "departure_time", "stop_sequence")); w = max(t, s, d, q); C = collections.defaultdict(list)
        for r in it:
            if len(r) > w and (k := r[t].strip()) in T and r[d].strip():
                x = r[d].split(":"); p = S.get(r[s].strip())
                if p: C[k].append((int(r[q]), base + int(x[0]) * 60 + int(x[1]), *p))
        return fid, [(T[k], [c[1:] for c in sorted(v)]) for k, v in C.items() if len(v) > 1]
    except Exception as e: return fid, f"{e!r}"
dist = lambda a, b: math.hypot((a[1] - b[1]) * 111000, (a[2] - b[2]) * 111000 * math.cos(math.radians(a[1])))
if __name__ == "__main__":
    A = []
    with concurrent.futures.ProcessPoolExecutor(4) as ex:
        for fid, l in ex.map(load, sorted(glob.glob(root + "/*.gtfs.zip"), key=lambda p: -os.path.getsize(p))):
            if isinstance(l, str): print(fid, l); continue
            if l: print(fid, len(l), "trains", flush=True); A += [(fid, *x) for x in l]
    I = collections.defaultdict(list)
    for i, (_, _, c) in enumerate(A):
        for j, x in enumerate(c): I[x[0], round(x[1] * 100), round(x[2] * 60)].append((i, j))
    P = collections.defaultdict(list)
    for i, (f, _, c) in enumerate(A):
        for j, x in enumerate(c):
            for m in (-1, 0, 1):
                for a in (-1, 0, 1):
                    for b in (-1, 0, 1):
                        for k, l in I.get((x[0] + m, round(x[1] * 100) + a, round(x[2] * 60) + b), ()):
                            if k > i and A[k][0] != f and dist(x, A[k][2][l]) < 700: P[i, k].append(x)
    G = collections.defaultdict(list)
    for (i, k), v in P.items():
        if len(v) > 1 and max(dist(v[0], y) for y in v) > 5000:
            a, b = sorted((A[i], A[k]), key=lambda t: t[0]); G[a[0], b[0]].append((a, b, len(v)))
    num = lambda t: "".join(x for x in (t[3] or t[1]) if x.isdigit()).lstrip("0")
    res = {}
    for (fa, fb), v in sorted(G.items(), key=lambda t: -len(t[1])):
        same = sum(num(a[1]) == num(b[1]) != "" for a, b, _ in v); la = sum(len(a[2]) > len(b[2]) for a, b, _ in v); lb = sum(len(a[2]) < len(b[2]) for a, b, _ in v)
        print(f"\n## {fa} + {fb}: {len(v)} trains in both, same number {same}, longer in {fa} {la}, in {fb} {lb}")
        for (x, y), n in collections.Counter(((a[1][0][:24], a[1][2]), (b[1][0][:24], b[1][2])) for a, b, _ in v).most_common(6): print("   ", n, x, y)
        L = lambda t: f"{t[1][1]}[{t[1][3]}] {t[2][0][3]} - {t[2][-1][3]} ({len(t[2])})"
        for a, b, n in v[:: max(1, len(v) // 5)][:5]: print("     ", L(a), " | ", L(b), " both:", n)
        res[f"{fa}+{fb}"] = [(a[1], a[2][0], a[2][-1], b[1], b[2][0], b[2][-1], n) for a, b, n in v]
    json.dump(res, open(out, "w"), ensure_ascii=False)
