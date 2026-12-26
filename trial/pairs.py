"""pairs.py CONFIG FEEDS_DIR PAIRS QUESTIONS: the change times the prepared files give everybody (as nigiri reads them: the first
row of a pair, no trip or line named, over 0 s): "source from to seconds minutes_today", and 40 questions per file that gives some."""
import csv, collections as C, math, os, random, re, sys, zipfile, io
cfg, d, out, qout = sys.argv[1:]; csv.field_size_limit(1 << 28)
t = open(cfg).read(); t = t[t.index("  datasets:"):]
ids = re.findall(r"^    ([a-z0-9-]+):\n      path: (\S+)", t, re.M); ids.sort(); print(len(ids), "datasets")  # (MOTIS keeps them by name)
T0 = 1798545600   # Tuesday 29 December, 12:00 UTC
def files(p):
    if os.path.isdir(p): return lambda n: open(os.path.join(p, n), encoding="utf-8-sig", newline="") if os.path.exists(os.path.join(p, n)) else None
    z = zipfile.ZipFile(p); return lambda n: io.TextIOWrapper(z.open(n), "utf-8-sig", newline="") if n in z.namelist() else None
rows = 0
with open(out, "w") as o, open(qout, "w") as q:
    for s, (fid, path) in enumerate(ids):
        p = f"{d}/build/feeds/{fid}"; p = p if os.path.isdir(p) else f"{d}/feeds/{fid}.gtfs.zip"  # (the prepared folder, where it says other times)
        try: rd = files(p); f = rd("transfers.txt")
        except Exception as e: print(fid, path, e); continue
        if not f: continue
        g, own, n, named = {}, {}, C.Counter(), {}; up = lambda t: int(float(t)) if t.strip() else 0
        par = {r["stop_id"]: r.get("parent_station") or "" for r in csv.DictReader(rd("stops.txt"))}
        for r in csv.DictReader(f):
            k = (r.get("transfer_type") or "0").strip()
            if k in ("3", "4", "5"): continue
            a, b = r.get("from_stop_id"), r.get("to_stop_id")
            many = any(r.get(c) for c in ("from_trip_id", "to_trip_id", "from_route_id", "to_route_id")); n["named"] += many
            if many or k == "1" and not up(r.get("min_transfer_time") or ""): named[a, b] = min(up(r.get("min_transfer_time") or ""), named.get((a, b), 1 << 30)); continue
            x = (r.get("min_transfer_time") or "").strip()
            if x and float(x) > 0: (own if a == b else g)[a, b] = min(int(float(x)), (own if a == b else g).get((a, b), 1 << 30))
        for t in (own, g):   # certain lines or trips need less: that is the least then (the station's rows are its platforms', too)
            for (a, b), x in t.items(): t[a, b] = min(x, *(named.get((p, q), 1 << 30) for p in (a, par.get(a)) for q in (b, par.get(b)))); n["less"] += t[a, b] < x
        if n["less"]: print(fid, n["less"], "times that are shorter for certain lines or trips")
        for (a, b), x in own.items(): o.write(f"{s}\t{fid}\t{a}\t{b}\t{x}\n")   # a change at one stop
        if own: print(fid, len(own), "times for a change at one stop")
        if not g: continue
        for (a, b), x in g.items(): o.write(f"{s}\t{fid}\t{a}\t{b}\t{x}\n")
        rows += len(g); st = {r["stop_id"]: (float(r["stop_lat"]), float(r["stop_lon"])) for r in csv.DictReader(rd("stops.txt")) if r.get("stop_lat") and r.get("stop_lon")}
        # places round stops with a time to change, and as many round any stop, 2 to 40 km apart
        rnd = random.Random(1); here = [st[a] for a, b in sorted(g) if a in st]; allst = sorted(st.values()); m = tries = 0; name = fid.replace("-", "")
        while m < 40 and tries < 20000 and here:
            tries += 1; a, b = rnd.choice(here), rnd.choice(here if tries % 2 else allst); k = math.cos(math.radians(a[0])); dist = math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * k)
            if not 2 < dist < 40: continue
            m += 1; at = T0 + rnd.randrange(-6, 7) * 3600 + rnd.randrange(60) * 60; j = lambda: rnd.uniform(-.002, .002)
            q.write(f"{name} {a[0]+j():.5f} {a[1]+j():.5f} {b[0]+j():.5f} {b[1]+j():.5f} {at} 0\n")
        print(fid, len(g), "times,", n["named"], "rows for one trip or line,", m, "questions")
print(rows, "times")
