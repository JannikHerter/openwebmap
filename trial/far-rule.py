"""far-rule.py SCRIPT DIR: what the import's rule against misplaced stops (transit-prepare-feed.py) leaves out of every file: each stop, and time and memory."""
import collections, glob, importlib.util, multiprocessing, os, resource, shutil, sys, tempfile, time, zipfile
spec = importlib.util.spec_from_file_location("prepare", sys.argv[1]); P = importlib.util.module_from_spec(spec); spec.loader.exec_module(P)
def ends(d, f="stop_times.txt"):
    """Every trip's first and last stop."""
    at = {}
    for r in P.read_rows(P.Folder(d), f):
        i, t = int(r["stop_sequence"]), r["trip_id"]; a = at.get(t)
        if a is None: at[t] = [(i, r["stop_id"]), (i, r["stop_id"])]
        else: a[0] = min(a[0], (i, r["stop_id"])); a[1] = max(a[1], (i, r["stop_id"]))
    return at
def lost(d):
    """The trips that start or end elsewhere now, by what the apps can show as their destination: a headsign, or only the last stop."""
    before, after = ends(d, 'was.txt'), ends(d); c = collections.Counter(); some = {}; z = P.Folder(d); names = {r.get("stop_id"): r.get("stop_name", "") for r in P.read_rows(z, "stops.txt")}
    for r in P.read_rows(z, "trips.txt"):
        t = r.get("trip_id"); a, b = before.get(t), after.get(t)
        if not a or not b or a == b: continue
        for i, what in ((0, "first"), (1, "last")):
            if a[i] != b[i]:
                k = f"{what} call gone, " + ("headsign" if r.get("trip_headsign") else "NO headsign"); c[k] += 1
                some.setdefault(k, []).append(f"{names.get(a[i][1])!r} -> {names.get(b[i][1])!r}, headsign {r.get('trip_headsign')!r}")
    return [f"{k}: {n} trips, e.g. " + "; ".join(sorted(set(some[k]))[:6]) for k, n in c.items()]
def one(p):
    name, d = os.path.basename(p)[:-9], tempfile.mkdtemp(dir=os.environ.get("RUNNER_TEMP"))
    try:
        with zipfile.ZipFile(p) as z:
            for n in ("stops.txt", "routes.txt", "trips.txt", "stop_times.txt", "frequencies.txt"):
                if n in z.namelist():
                    with z.open(n) as a, open(f"{d}/{n}", "wb") as b: shutil.copyfileobj(a, b, 1 << 20)
        rows = lambda: sum(1 for _ in open(f"{d}/stop_times.txt", "rb")) if os.path.exists(f"{d}/stop_times.txt") else 0
        n = rows(); shutil.copy(f"{d}/stop_times.txt", f"{d}/was.txt") if n else None; more = []; t = time.time(); w, total, left = P.leave_out_misplaced(d); t = time.time() - t; names = {}
        if w:
            more = lost(d)
            if not left: more.append('NOT LEFT OUT: too many')
            z = P.Folder(d); names = {r.get("stop_id"): (r.get("stop_name", ""), r.get("stop_lat"), r.get("stop_lon")) for r in P.read_rows(z, "stops.txt")}
            trip = {v[3] for v in w.values()}; route = {r["trip_id"]: r["route_id"] for r in P.read_rows(z, "trips.txt") if r.get("trip_id") in trip}
            line = {r["route_id"]: f"{r.get('route_short_name') or r.get('route_long_name', '')} (type {r.get('route_type')})" for r in P.read_rows(z, "routes.txt")}
            w = {s: [*v, line.get(route.get(v[3])), names[s], names[v[2]]] for s, v in w.items()}
        return name, n, n - rows(), t, resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024, w, more
    except Exception as e: return name, 0, 0, 0, 0, repr(e)[:300], []
    finally: shutil.rmtree(d, ignore_errors=True)
if __name__ == "__main__":
    fs = sorted(glob.glob(f"{sys.argv[2]}/*.gtfs.zip"), key=os.path.getsize, reverse=True); total = [0, 0, 0]
    with multiprocessing.Pool(4, maxtasksperchild=1) as pool:
        for name, n, gone, t, mem, w, more in pool.imap_unordered(one, fs):
            if isinstance(w, str): print(name, "FAILED", w, flush=True); continue
            total[0] += n; total[1] += gone; total[2] += len(w)
            if w or t > 20: print(f"## {name}: {gone} of {n} calls left out, {len(w)} stops, {t:.0f} s, {mem} MB", flush=True)
            for s, (k, km, near, trip, line, a, b) in sorted(w.items(), key=lambda x: -x[1][1]): print(f"   {km:.0f} km: {a[0]!r} {s} at {a[1]},{a[2]}; {k} calls, line {line}, from {b[0]!r} at {b[1]},{b[2]}")
            for l in more: print("   ENDS", l)
    print("all:", total[1], "of", total[0], "calls,", total[2], "stops,", len(fs), "files")
