"""prep.py FEEDS_DIR OUT.json: transfers.txt of every feed, as published and as prepared for MOTIS.
 1. Does the least time of a change (nigiri-transfers.patch) get lost or longer in the preparation?
 2. Times that a station's row gives everybody, and that its platforms' changes don't have.
 3. Rows for certain trips or lines without a time (not type 1) that make the least time 0."""
import multiprocessing as mp, collections as C, concurrent.futures as cf, csv, io, itertools, json, math, os, subprocess, sys, tempfile, zipfile
csv.field_size_limit(1 << 28)
F, OUT = sys.argv[1:]
IDS = ("from_trip_id", "from_route_id", "to_trip_id", "to_route_id")
sh = subprocess.run([sys.executable, "-I", "scripts/data/transit-feeds.py", "shell"], capture_output=True, text=True, check=True).stdout
opts = C.defaultdict(list)
for l in sh.splitlines():
    if l.startswith("prepare "):
        i, o, v = l[8:].split("|", 2); opts[i] += [o, v]
def opener(p):
    if os.path.isdir(p): return lambda n: open(f"{p}/{n}", encoding="utf-8-sig", errors="replace", newline="") if os.path.exists(f"{p}/{n}") else None
    z = zipfile.ZipFile(p); names = set(z.namelist())
    return lambda n: io.TextIOWrapper(z.open(n), encoding="utf-8-sig", errors="replace", newline="") if n in names else None
def rows(o, n):
    f = o(n)
    if f:
        r = csv.reader(f); h = [x.strip() for x in next(r, [])]
        for x in r: yield dict(zip(h, x))
def times(o):
    every, named, empty, own, last = {}, {}, {}, {}, 0
    for r in rows(o, "transfers.txt"):
        ty = (r.get("transfer_type") or "0").strip() or "0"
        if ty in "34": continue
        k = r.get("from_stop_id"), r.get("to_stop_id"); s = (r.get("min_transfer_time") or "").strip()
        t = int(float(s)) if s else 0; m = -(-t // 60)
        who = any((r.get(c) or "").strip() for c in IDS)
        if k[0] == k[1]: own[k[0]] = min(own.get(k[0], 1e9), t // 60)
        if not who and t > 0: every[k] = min(every.get(k, 1e9), m)
        elif who and not s and ty != "1": empty[k] = 0
        elif who or ty == "1": named[k] = min(named.get(k, 1e9), m)
    return every, named, empty, own
def least(every, low, par):
    out = {}
    for (a, b), t in every.items():
        for x in {a, par.get(a)}:
            for y in {b, par.get(b)}: t = min(t, low.get((x, y), 1e9))
        out[a, b] = t
    return out
def one(i):
    src = f"{F}/{i}.gtfs.zip"; o = opener(src); res = {}
    if not o("transfers.txt"): return i, None
    stops = {r["stop_id"]: r for r in rows(o, "stops.txt")}
    par = {s: r["parent_station"] for s, r in stops.items() if (r.get("parent_station") or "").strip()}
    ev, na, em, own = times(o); g = least(ev, na, par)
    res["rows"] = [len(ev), len(na), len(em)]
    low = dict(na); low.update(em); ge = least(ev, low, par)
    res["empty_lowers"] = sum(ge[k] != g[k] for k in g); res["empty_ex"] = [(k, g[k]) for k in g if ge[k] != g[k]][:5]
    # station rows
    kids = C.defaultdict(list)
    for s, p in par.items(): kids[p].append(s)
    used = set()
    if any(a in kids or b in kids for a, b in ev):
        used = {r["stop_id"] for r in rows(o, "stop_times.txt")}
    st = {}; now = lambda a, b: 0
    for (a, b), t in ev.items():
        if a not in kids and b not in kids: continue
        for x in [a] + kids.get(a, []):
            if x not in used: continue
            for y in [b] + kids.get(b, []):
                if y in used and (x, y) != (a, b): st[x, y] = min(st.get((x, y), 1e9), t)
    longer, dist, plat = 0, C.Counter(), set(); ex = []
    for (x, y), t in st.items():
        X, Y = {x, par.get(x)}, {y, par.get(y)}
        t = min([t] + [low.get((p, q), 1e9) for p in X for q in Y] + [ev.get((p, q), 1e9) for p in X for q in Y])
        try:
            la, lo, lb, lp = (float(stops[s][c]) for s in (x, y) for c in ("stop_lat", "stop_lon"))
            d = math.hypot((la - lb) * 111320, (lo - lp) * 111320 * math.cos(math.radians(la)))
        except ValueError: d = 0
        cur = max(own.get(x, 2), own.get(y, 2), int(d / 90) if x != y else 0, g.get((x, y), 0))
        if t > cur:
            longer += 1; dist[t - cur if t - cur < 10 else 10] += 1; plat |= {x, y}
            if len(ex) < 5: ex.append((stops[x].get("stop_name"), x, y, cur, t))
    res["station"] = dict(rows=sum(a in kids or b in kids for a, b in ev), changes=len(st), longer=longer, by=dict(sorted(dist.items())), platforms=len(plat), used=len(used), ex=ex)
    # prepared
    with tempfile.TemporaryDirectory(dir="w") as d:
        p = subprocess.run([sys.executable, "-I", "trial/prepare-new.py", src, f"{d}/x", "--first-day", os.environ["FIRST_DAY"], "--days", os.environ["DAYS"], *opts[i]], capture_output=True, text=True)
        if p.returncode: res["error"] = p.stderr[-300:]
        else:
            q = opener(f"{d}/x"); ev2, na2, em2, own2 = times(q); g2 = least(ev2, na2, par)
            left = {r["stop_id"] for r in rows(q, "stops.txt")}
            ks = [k for k in set(g) | set(g2) if k[0] in left and k[1] in left]
            res["prep"] = dict(options=opts[i], pairs=len(ks), gone=sum(k not in g2 for k in ks), new=sum(k not in g for k in ks), **{n: sum(k in g and k in g2 and f(g[k], g2[k]) for k in ks) for n, f in (("longer", lambda a, b: b > a), ("shorter", lambda a, b: b < a))},
                named_gone=sum(k not in na2 and k[0] in left and k[1] in left for k in na), ex=[(k, g.get(k), g2.get(k)) for k in ks if g.get(k) != g2.get(k)][:6])
    return i, res
ids = sorted(l.split("|")[0][5:] for l in sh.splitlines() if l.startswith("feed "))
ids = [i for i in ids if os.path.exists(f"{F}/{i}.gtfs.zip")]
os.makedirs("w", exist_ok=True); all_ = {}
with cf.ProcessPoolExecutor(4, mp_context=mp.get_context("fork")) as ex:
    fs = {ex.submit(one, i): i for i in ids}
    for f in cf.as_completed(fs):
        try: i, r = f.result()
        except Exception as e: i, r = fs[f], dict(error=repr(e))
        if r: all_[i] = r
json.dump(all_, open(OUT, "w"), ensure_ascii=False, indent=1)
print(len(ids), "feeds,", len(all_), "with transfers.txt; errors:", {i: r["error"] for i, r in all_.items() if "error" in r})
ok = {i: r for i, r in sorted(all_.items()) if "error" not in r}
print("\n1. PREPARATION\nfeed\tleast times\tgone\tnew\tlonger\tshorter\tnamed pairs\tnamed gone\toptions")
for i, r in ok.items():
    p = r["prep"]
    if p["gone"] or p["new"] or p["longer"] or p["shorter"] or p["named_gone"]: print(i, p["pairs"], p["gone"], p["new"], p["longer"], p["shorter"], r["rows"][1], p["named_gone"], " ".join(p["options"])[:80], p["ex"], sep="\t")
print("\n2. STATION ROWS\nfeed\trows\tplatform changes\tlonger\tby minutes\tplatforms/used")
for i, r in ok.items():
    s = r["station"]
    if s["rows"]: print(i, s["rows"], s["changes"], s["longer"], s["by"], f'{s["platforms"]}/{s["used"]}', s["ex"][:3], sep="\t")
print("\n3. NAMED ROWS WITHOUT A TIME\nfeed\tpairs\tlower a least time")
for i, r in ok.items():
    if r["rows"][2]: print(i, r["rows"][2], r["empty_lowers"], r["empty_ex"], sep="\t")
