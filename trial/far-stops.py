"""far-stops.py DIR [PREFIX]: stops that no vehicle can get to in time, in every file: a publisher's wrong position. One trip per
line, direction and shape is looked at. A stop counts when all its rides to the stops before and after are impossible."""
import collections, csv, glob, io, math, multiprocessing, os, sys, zipfile
csv.field_size_limit(1 << 26)
def sec(t):
    try: h, m, s = t.split(":"); return int(h) * 3600 + int(m) * 60 + int(s)
    except ValueError: return None
def km(a, b):
    x = math.sin(math.radians(b[0] - a[0]) / 2) ** 2 + math.cos(math.radians(a[0])) * math.cos(math.radians(b[0])) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 12742 * math.asin(min(1, math.sqrt(x)))
def limit(kind):   # km/h, generous
    k = int(kind or 3); return 1200 if 1100 <= k < 1200 else 450 if k == 2 or 100 <= k < 200 else 200 if k in (1, 4, 1000, 1200) or 400 <= k < 700 else 160
def scan(p):
    name = os.path.basename(p)[:-9]
    try:
        z = zipfile.ZipFile(p); names = z.namelist(); rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
        kind = {r["route_id"]: (r.get("route_type"), r.get("route_short_name") or r.get("route_long_name", "")) for r in rd("routes.txt")}
        pick, seen = {}, set()
        for t in rd("trips.txt"):
            k = (t["route_id"], t.get("direction_id"), t.get("shape_id") or t.get("trip_headsign"))
            if k not in seen: seen.add(k); pick[t["trip_id"]] = t["route_id"]
        pos, label = {}, {}
        for s in rd("stops.txt"):
            try: pos[s["stop_id"]] = (float(s["stop_lat"]), float(s["stop_lon"])); label[s["stop_id"]] = s.get("stop_name", "")
            except (ValueError, KeyError): pass
        rows = collections.defaultdict(list)
        with z.open("stop_times.txt") as f:
            r = csv.reader(io.TextIOWrapper(f, "utf-8-sig")); h = next(r); T, A, D, S, Q = (h.index(x) for x in ("trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"))
            for x in r:
                if len(x) > max(T, A, D, S, Q) and x[T] in pick: rows[x[T]].append((int(x[Q]), x[S], x[A], x[D]))
        good, bad = collections.Counter(), collections.defaultdict(list)
        for t, v in rows.items():
            v.sort(); v = [(s, sec(a), sec(d)) for _, s, a, d in v if s in pos]; lim = limit(kind[pick[t]][0])
            timed = [i for i, x in enumerate(v) if x[1] is not None and x[2] is not None]
            if len(timed) < 2: continue
            legs = []
            for i in range(len(v) - 1):   # stops without a time: that of the timed ones around them
                a = max((j for j in timed if j <= i), default=timed[0]); b = min((j for j in timed if j > i), default=timed[-1])
                d = km(pos[v[i][0]], pos[v[i + 1][0]]); h = max(0, v[b][1] - v[a][2]) / 3600 + 2 / 60
                legs.append((d > 5 and d / h > lim, d, d / h))
            for i, x in enumerate(v):
                near = legs[max(0, i - 1):i + 1]
                if near and all(l[0] for l in near): bad[x[0]].append((max(l[1] for l in near), max(l[2] for l in near), kind[pick[t]][1], label[v[i - 1 if i else 1][0]], len(near)))
                elif near: good[x[0]] += 1
        found = sorted(((max(b)[0], s, b) for s, b in bad.items() if not good[s]), reverse=True)
        return name, len(pos), len(pick), [(round(d), s, label[s], pos[s], len(b), round(b[0][1]), b[0][2], b[0][3], max(x[4] for x in b)) for d, s, b in found]
    except Exception as e: return name, 0, 0, repr(e)[:200]
if __name__ == "__main__":
    fs = sorted(glob.glob(f"{sys.argv[1]}/{sys.argv[2] if len(sys.argv) > 2 else ''}*.gtfs.zip"), key=os.path.getsize, reverse=True); total = 0
    with multiprocessing.Pool(os.cpu_count()) as pool:
        for name, n, t, found in pool.imap_unordered(scan, fs):
            if isinstance(found, str): print(name, "FAILED", found, flush=True); continue
            total += len(found)
            if found:
                print(f"{name}: {len(found)} of {n} stops ({t} trips looked at), over 50 km: {sum(x[0] > 50 for x in found)}", flush=True)
                for d, s, l, p, k, v, line, other, sides in found[:12]: print(f"     {d} km off, {v} km/h, {sides} side(s): {l!r} {s} at {p[0]:.4f},{p[1]:.4f}; line {line}, next to {other!r}; {k} trips")
    print(total, "stops in", len(fs), "files")
