#!/usr/bin/env python3
"""skips.py PORT RT_DIR FEEDS_DIR FEED OTHER: FEED's updates that skip stops or cancel the trip: does the train shown have as many cancelled stops? And its trips that are not in the timetable (ADDED): how do they look?"""
import collections, csv, datetime as dt, io, json, os, sys, urllib.error, urllib.parse, urllib.request, zipfile, zoneinfo
P, rt, feeds, fid = sys.argv[1:]; Z = zoneinfo.ZoneInfo("Europe/Paris")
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
U = {}; added = {}
for n in sorted(os.listdir(rt)):
    if n.rsplit("-", 1)[0] != fid: continue
    for f, v in fields(open(os.path.join(rt, n), "rb").read()):
        for g, e in fields(v) if f == 2 else ():
            if g != 3: continue
            t, sk, stops = {}, 0, []
            for h, s in fields(e):
                if h == 1: t = dict(fields(s))
                if h == 2: d = dict(fields(s)); sk += d.get(5) == 1; stops.append(d.get(4, b"").decode())
            if 1 not in t: continue
            if t.get(4) == 1: added[t[1].decode(), t.get(3, b"").decode()] = stops
            elif t.get(4) == 3: U[t[1].decode(), t.get(3, b"").decode()] = "all", len(stops)
            elif sk: U[t[1].decode(), t.get(3, b"").decode()] = sk, len(stops)
def get(path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{P}/api/v6/{path}?{urllib.parse.urlencode(q)}", timeout=60))
    except urllib.error.HTTPError as e: return dict(error=e.code, text=e.read()[:120].decode(errors="replace"))
first = {}; where = {}
with zipfile.ZipFile(os.path.join(feeds, fid + ".gtfs.zip")) as z:
    T = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
    want = {i for i, _ in U}
    for x in T("stop_times.txt"):
        if x["trip_id"] in want: q = int(x["stop_sequence"]); first[x["trip_id"]] = min(first.get(x["trip_id"], (1 << 30, "")), (q, x["departure_time"].strip()))
c = collections.Counter(); eg = []
for (i, day), (sk, n) in U.items():
    if i not in first: c["trip not in the timetable"] += 1; continue
    h, m, _ = first[i][1].split(":"); r = get("trip", tripId=f"{day or dt.datetime.now(Z).strftime('%Y%m%d')}_{int(h):02}:{m}_{fid}_{i}")
    if "error" in r: c[f"error {r['error']}"] += 1; continue
    l = r["legs"]; s = [l[0]["from"], *[x for g in l for x in (*g.get("intermediateStops", []), g["to"])]]
    src = collections.Counter(x["stopId"].split("_")[0] for x in s).most_common(1)[0][0]; off = sum(bool(x.get("cancelled")) for x in s); whole = any(g.get("cancelled") for g in l)
    # with one stop left or none, the whole trip is cancelled
    ok = whole if sk == "all" or n - sk <= 1 else off == sk
    c["own copy" if src == fid else "copy of " + src, "as sent" if ok else "not as sent"] += 1
    if not ok and len(eg) < 6: eg.append((i, day, sk, n, src, off, whole))
print(fid, "skipped stops or cancelled:", len(U), dict(c)); [print("   e.g.", x) for x in eg]
A = collections.Counter(); shown = []
for (i, day), stops in list(added.items())[:60]:
    r = get("trip", tripId=f"{day}_{fid}_{i}")
    if "error" in r: r = get("trip", tripId=f"{fid}_{i}")
    if "error" in r: A["error", r["error"], r["text"][:60]] += 1; continue
    g = r["legs"][0]; A["shown", g["mode"], g.get("agencyName"), g.get("displayName"), g.get("tripShortName"), g.get("routeShortName")] += 1
print(fid, "ADDED:", len(added)); [print("   ", n, k) for k, n in A.most_common(12)]
# the same on a board: what stands there without a line name
stop = collections.Counter(s for v in added.values() for s in v).most_common(3)
for s, n in stop:
    b = get("stoptimes", stopId=f"{fid}_{s}", n=60, time=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")).get("stopTimes", [])
    print("   board", s, n, "added;", len(b), "rows;", [(x["mode"], x.get("displayName"), x.get("tripShortName"), x.get("headsign"), x.get("agencyName"), x["tripId"][-40:]) for x in b if not x.get("routeShortName") or any(a in x["tripId"] for a, _ in added)][:5])
