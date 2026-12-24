#!/usr/bin/env python3
"""rtcheck.py PORT RT_DIR FEEDS_DIR OUT.json: do the delays of a feed reach its trips, also where another file's copy stays? Asks MOTIS for the trips the realtime copies name."""
import collections, concurrent.futures as cf, csv, io, json, os, random, sys, urllib.parse, urllib.request, zipfile, datetime as dt, zoneinfo
port, rt, feeds, out = sys.argv[1:]; random.seed(5); Z = zoneinfo.ZoneInfo("Europe/Paris")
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
sg = lambda x: x - (1 << 64) if x >> 63 else x
def event(b): d = dict(fields(b)); return sg(d[1]) if 1 in d and 2 not in d else None, d.get(2)
def updates(path):
    for f, v in fields(open(path, "rb").read()):
        if f != 2: continue
        for g, e in fields(v):
            if g != 3: continue
            t, st = {}, []
            for h, s in fields(e):
                if h == 1: t = dict(fields(s))
                if h == 2:
                    d = dict(fields(s)); st.append((d.get(1), d[4].decode() if 4 in d else None, event(d[2]) if 2 in d else None, event(d[3]) if 3 in d else None, d.get(5, 0)))
            if 1 in t: yield t[1].decode(), t.get(3, b"").decode(), t.get(4, 0), st
def trip(i):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/trip?{urllib.parse.urlencode(dict(tripId=i))}", timeout=60))
    except urllib.error.HTTPError as e: return None
ts = lambda s: dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
R = {}
for fid in ("fr-distribus", "fr-europeen-eurostar", "fr-tac-mobilite", "fr-eva-d", "fr-cts", "fr-express-zou", "fr-diviamobilites", "fr-sncf-tgv-intercites-ter", "fr-star", "nl"):
    U = {}
    for n in sorted(os.listdir(rt)):
        if n.rsplit("-", 1)[0] == fid:
            for i, d, rel, st in updates(os.path.join(rt, n)):
                if rel == 0 and st: U[i, d] = st
    if not U: print(fid, "no updates"); continue
    z = zipfile.ZipFile(os.path.join(feeds, fid + ".gtfs.zip")); want = {i for i, _ in U}; T = collections.defaultdict(list)
    for x in csv.DictReader(io.TextIOWrapper(z.open("stop_times.txt"), "utf-8-sig")):
        if x["trip_id"] in want: T[x["trip_id"]].append((int(x["stop_sequence"]), x["stop_id"], x["arrival_time"], x["departure_time"]))
    c = collections.Counter(updates=len(U), known=sum(i in T for i, _ in U)); copies = collections.defaultdict(collections.Counter); eg = []
    ask = [k for k in U if k[0] in T]; random.shuffle(ask)
    def one(k):
        l = sorted(T[k[0]]); h, m, _ = l[0][3].split(":"); d = k[1] or dt.datetime.now(Z).strftime("%Y%m%d")
        return k, l, d, trip(f"{d}_{int(h):02}:{m}_{fid}_{k[0]}")
    for k, l, d, r in cf.ThreadPoolExecutor(4).map(one, ask[:250]):
        if not r: c["not found"] += 1; continue
        legs = r["legs"]; s = [legs[0]["from"], *[x for g in legs for x in (*g.get("intermediateStops", []), g["to"])]]; src = collections.Counter(x["stopId"].split("_")[0] for x in s).most_common(1)[0][0]
        C = copies["own" if src == fid else src]; C["trips"] += 1; C["realtime"] += any(g.get("realTime") for g in legs)
        if len(s) != len(l): C["other number of stops"] += 1; continue
        day = dt.datetime.strptime(d, "%Y%m%d").replace(hour=12, tzinfo=Z).timestamp() - 43200
        want = got = 0
        for q, i, a, b, rel in U[k]:
            j = next((n for n, x in enumerate(l) if (q is not None and x[0] == q) or (q is None and x[1] == i)), None); e = b or a
            if j is None or not e or rel: continue
            hh, mm, ss = map(int, l[j][3 if b else 2].split(":")); plan = day + hh * 3600 + mm * 60 + ss; late = e[0] if e[0] is not None else e[1] - plan if e[1] else None
            x = s[j]; key = "Departure" if b and x.get("departure") else "Arrival"
            if late is None or abs(late) < 60 or not x.get(key.lower()): continue
            want += 1; got += abs(ts(x[key.lower()]) - ts(x["scheduled" + key]) - late) <= 90
        C["late stops"] += want; C["shown so"] += got
        if want and not got and len(eg) < 3: eg.append((k, src, U[k][:3], [(x["name"], x["stopId"], x.get("scheduledDeparture"), x.get("departure")) for x in s[:3]]))
    R[fid] = dict(c), {k: dict(v) for k, v in copies.items()}, eg
    print(fid, dict(c)); [print("    copy of", k, dict(v)) for k, v in sorted(copies.items(), key=lambda x: -x[1]["trips"])]; [print("      e.g.", str(x)[:600]) for x in eg]
json.dump(R, open(out, "w"), indent=1, default=str)
