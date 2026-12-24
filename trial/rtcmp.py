#!/usr/bin/env python3
"""rtcmp.py OLD_PORT NEW_PORT RT_DIR FEEDS_DIR OUT.json: the same trips, timetable and realtime copies on two MOTIS: which trips get other times, stops or platforms?"""
import collections, concurrent.futures as cf, csv, datetime as dt, io, json, os, random, re, sys, urllib.error, urllib.parse, urllib.request, zipfile, zoneinfo
P, N, rt, feeds, out = sys.argv[1:]; random.seed(7); Z = zoneinfo.ZoneInfo("Europe/Paris")
def fields(b):
    i = 0
    def var():
        nonlocal i; r = s = 0
        while True:
            c = b[i]; i += 1; r |= (c & 127) << s; s += 7
            if c < 128: return r
    while i < len(b):
        k = var(); w = k & 7
        if w == 0: yield k >> 3, var()
        elif w == 2: n = var(); yield k >> 3, b[i:i + n]; i += n
        elif w == 1: i += 8
        else: i += 4
U = collections.defaultdict(dict)
for n in sorted(os.listdir(rt)):
    fid = n.rsplit("-", 1)[0] if re.search(r"-\d+$", n) else n
    try:
        for f, v in fields(open(os.path.join(rt, n), "rb").read()):
            for g, e in fields(v) if f == 2 else ():
                if g != 3: continue
                t, seq, ids = {}, 0, 0
                for h, s in fields(e):
                    if h == 1: t = dict(fields(s))
                    if h == 2: d = dict(fields(s)); seq += 1 in d; ids += 4 in d
                if 1 in t: U[fid][t[1].decode(), t.get(3, b"").decode()] = "numbers" if seq else "ids only" if ids else "no stops"
    except Exception as x: print("  unreadable", n, repr(x)[:80])
def trip(port, i):
    for _ in range(3):
        try: r = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/trip?{urllib.parse.urlencode(dict(tripId=i))}", timeout=60)); break
        except urllib.error.HTTPError as e:
            if e.code < 500: return None
    else: return "error"
    l = r["legs"]; s = [l[0]["from"], *[x for g in l for x in (*g.get("intermediateStops", []), g["to"])]]
    return dict(rt=any(g.get("realTime") for g in l), off=any(g.get("cancelled") for g in l), src=collections.Counter(x["stopId"].split("_")[0] for x in s).most_common(1)[0][0],
                stops=[[x.get(k) for k in ("stopId", "scheduledDeparture", "departure", "scheduledArrival", "arrival", "track", "scheduledTrack", "cancelled")] for x in s])
R = {}; total = collections.Counter()
for fid, u in sorted(U.items()):
    p = os.path.join(feeds, fid + ".gtfs.zip")
    if not os.path.isfile(p): print(fid, "no file", len(u)); continue
    want = {i for i, _ in u}; first = {}
    with zipfile.ZipFile(p) as z:
        for x in csv.DictReader(io.TextIOWrapper(z.open(next(n for n in z.namelist() if n.endswith("stop_times.txt"))), "utf-8-sig")):
            if x["trip_id"] in want: q = int(x["stop_sequence"]); first[x["trip_id"]] = min(first.get(x["trip_id"], (1 << 30, "")), (q, x["departure_time"].strip()))
    ask = [k for k in u if k[0] in first and first[k[0]][1]]; random.shuffle(ask); ask = ask[:2500]
    def one(k):
        h, m, _ = first[k[0]][1].split(":"); i = f"{k[1] or dt.datetime.now(Z).strftime('%Y%m%d')}_{int(h):02}:{m}_{fid}_{k[0]}"
        return k, i, trip(P, i), trip(N, i)
    c = collections.Counter(updates=len(u), asked=len(ask)); by = collections.defaultdict(collections.Counter); eg = collections.defaultdict(list)
    for k, i, a, b in cf.ThreadPoolExecutor(6).map(one, ask):
        if a is None or b is None or "error" in (a, b): c["not found" if a is b is None else "found or answered by one only"] += 1; continue
        C = by[("own copy" if b["src"] == fid else "copy of " + b["src"]) + ", " + u[k]]; C["trips"] += 1; C["delays before"] += a["rt"]; C["delays after"] += b["rt"]
        if a == b: C["same"] += 1; continue
        kind = "new delays" if b["rt"] and not a["rt"] else "had delays, other now" if b["rt"] else "lost delays" if a["rt"] else "other"
        if [x[0] for x in a["stops"]] != [x[0] for x in b["stops"]]: C["other stops"] += 1
        if [x[5:7] for x in a["stops"]] != [x[5:7] for x in b["stops"]]: C["other platforms"] += 1
        C[kind] += 1; total[kind] += 1; d = [[x, y] for x, y in zip(a["stops"], b["stops"]) if x != y]
        if len(eg[kind]) < 4: eg[kind].append([i, b["src"], len(d), d[:3]])
    R[fid] = dict(c), {k: dict(v) for k, v in by.items()}, eg
    if any(set(v) - {"trips", "same", "delays before", "delays after"} or not k.startswith("own") for k, v in by.items()) or len(c) > 2:
        print(fid, dict(c)); [print("   ", k, dict(v)) for k, v in sorted(by.items())]
print("all", len(R), "feeds,", sum(r[0]["asked"] for r in R.values()), "trips:", dict(total)); json.dump(R, open(out, "w"), indent=1)
