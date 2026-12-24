#!/usr/bin/env python3
"""borders.py TODAY_PORT NEW_PORT COUNTRY OUT.json DAY…: every trip of today's timetable at every stop that has one of COUNTRY's files' stops
within 700 m (MOTIS merges copies whose stops are up to 600 m apart): is it still there with the country, at all those stops?
Asks MOTIS' departures and arrivals of every such stop for the whole day, so what counts is what a passenger gets after the merge."""
import collections, concurrent.futures as cf, datetime as dt, json, math, re, sys, time, urllib.error, urllib.parse, urllib.request
tp, np, country, out, *days = sys.argv[1:]; T0 = time.time(); POOL = cf.ThreadPoolExecutor(4)
def get(port, path, **q):
    for i in range(3):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=120) as f: return json.load(f)
        except urllib.error.HTTPError as e:
            if e.code < 500: return None
        except OSError: time.sleep(1)
    raise SystemExit(f"no answer: {port} {path} {q}")
def say(*a): print(f"[{time.time() - T0:.0f} s]", *a, flush=True)
# --- all stops, by tiles (split while the answer is refused or full)
def tile(port, a, b, c, d):
    r = get(port, "v6/map/stops", min=f"{a},{b}", max=f"{c},{d}", grouped="false")
    if r is not None and len(r) < 19000 or c - a < .002: return r or []
    m, n = (a + c) / 2, (b + d) / 2
    return [s for t in ((a, b, m, n), (a, n, m, d), (m, b, c, n), (m, n, c, d)) for s in tile(port, *t)]
def stops(port):
    l = [f for la in range(41, 52) for lo in range(-6, 11) for f in [POOL.submit(tile, port, la, lo, la + 1, lo + 1)]]
    return {s["stopId"]: (s["lat"], s["lon"], s.get("name")) for f in l for s in f.result()}
C = .0065; cell = lambda p: (int(p[0] // C), int(p[1] // (C * 1.4)))
def grid(S):
    g = collections.defaultdict(list)
    for i, p in S.items(): g[cell(p)].append((i, p))
    return g
def dist(a, b): return math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * math.cos(math.radians(a[0])))
def close(p, g, r=700): c = cell(p); return any(dist(p, q) <= r for i in (-1, 0, 1) for j in (-1, 0, 1) for _, q in g.get((c[0] + i, c[1] + j), ()))
ST, SN = stops(tp), stops(np); own = {i: p for i, p in SN.items() if i.startswith(country + "-") or i.startswith(country + "_")}
gf = grid(own); ZT = {i: p for i, p in ST.items() if close(p, gf)}; gt = grid(ZT); ZN = {i: p for i, p in SN.items() if close(p, gt)}
say(f"stops: today {len(ST)}, new {len(SN)}, of {country} {len(own)}; today's within 700 m of one of those: {len(ZT)} {dict(collections.Counter(i.split('_')[0] for i in ZT))}; new ones asked: {len(ZN)}")
# --- events: (kind, stop, trip) -> (minute, ...)
def board(port, stop, day, arr, **k):
    r = get(port, "v6/stoptimes", stopId=stop, exactRadius="true", time=f"{day}T02:00:00Z", arriveBy=str(arr).lower(), direction="LATER", **(k or dict(n=1, window=86400)))
    return (r or {}).get("stopTimes", [])
def events(port, Z, day):
    E = collections.defaultdict(dict); M = {}
    end = f"{dt.date.fromisoformat(day) + dt.timedelta(1)}T02:00:00Z"
    def one(a):
        o = []
        for x in board(port, a[0], day, a[1]):
            p = x["place"]; t = p.get("scheduledArrival" if a[1] else "scheduledDeparture")
            if not t or t >= end or p.get("dropoffType" if a[1] else "pickupType") == "NOT_ALLOWED": continue
            o.append((x["tripId"], a[1], p["stopId"], t, p["lat"], p["lon"], x))
        return o
    for l in POOL.map(one, [(s, a) for s in Z for a in (False, True)], chunksize=1):
        for trip, arr, stop, t, la, lo, x in l:
            m = int(dt.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp() // 60)
            E[trip][arr, stop, m] = (la, lo); M.setdefault(trip, (x["mode"], x.get("agencyName"), x.get("displayName") or x.get("routeShortName") or "", x.get("headsign"), x["place"].get("name")))
    return E, M
# does `window` give the whole day? the same by paging, at the stops with most trips
def paged(port, stop, day):
    end = f"{dt.date.fromisoformat(day) + dt.timedelta(1)}T02:00:00Z"; s, t = set(), f"{day}T02:00:00Z"
    while True:
        l = (get(port, "v6/stoptimes", stopId=stop, exactRadius="true", time=t, arriveBy="false", direction="LATER", n=150) or {}).get("stopTimes", [])
        k = [(x["tripId"], x["place"]["scheduledDeparture"]) for x in l]; s |= {a for a in k if a[1] < end}
        if not k or k[-1][1] >= end or k[-1][1] == t: return s
        t = k[-1][1]
FEED = re.compile(r"^\d{8}_\d\d:\d\d_([^_]+)_"); feed = lambda t: (FEED.match(t) or [0, "?"])[1]
kind = lambda m: "rail" if m in ("REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "LONG_DISTANCE", "HIGHSPEED_RAIL", "NIGHT_RAIL", "SUBURBAN") else "bus" if m in ("BUS", "COACH") else m
num = lambda s: re.sub(r"^\D*0*(?=\d)", "", s or "").lower()
tw = collections.defaultdict(list); often_ = []; copied = set(); tot = collections.defaultdict(lambda: collections.Counter()); ex = collections.defaultdict(list)
for day in days:
    (A, MA), (B, MB) = events(tp, ZT, day), events(np, ZN, day)
    if day == days[0]:
        busy = [s for s, _ in collections.Counter(k[1] for v in A.values() for k in v if not k[0]).most_common(60)][::10] + ["ch_ch:1:sloid:78174"]
        for s in busy:
            w = {(x["tripId"], x["place"]["scheduledDeparture"]) for x in board(tp, s, day, False)}; q = paged(tp, s, day)
            w = {a for a in w if a[1] < f"{dt.date.fromisoformat(day) + dt.timedelta(1)}T02:00:00Z"}
            if w != q: raise SystemExit(f"the window misses departures at {s}: {len(w)} against {len(q)} by paging")
        say(f"window checked by paging at {len(busy)} stops")
    at = collections.defaultdict(list)
    for t, v in B.items():
        for (arr, s, m), p in v.items(): at[arr, m, cell(p)].append((t, p))
    n = collections.Counter()
    for t, v in A.items():
        key = (feed(t), MA[t][1], MA[t][2], MA[t][0]); T = tot[key]; T["trips"] += 1
        if t in B and set(v) <= set(B[t]):
            T["same"] += 1; n["same"] += 1; o2 = collections.Counter()
            for (arr, s, m), p in v.items():
                c = cell(p); o2.update({o for d in (0, 1, -1) for i in (-1, 0, 1) for j in (-1, 0, 1) for o, q in at.get((arr, m + d, (c[0] + i, c[1] + j)), ()) if feed(o) != feed(t) and num(MB[o][2]) == num(MA[t][2]) and kind(MB[o][0]) == kind(MA[t][0]) and dist(p, q) <= 700})
            if o2 and len(v) > 1 and max(o2.values()) >= .9 * len(v):
                w = [o for o, k in o2.items() if k >= .9 * len(v)]; T["twice"] += 1; n["twice"] += 1
                if any(o in A for o in w): T["twice today"] += 1; n["twice today"] += 1
                else: tw[(*key, feed(w[0]))].append((day, t, w[0]))
            continue
        # who else runs there then? the nearest event of each other trip, within 3 minutes and 700 m
        hits = collections.defaultdict(dict)
        for (arr, s, m), p in v.items():
            c = cell(p)
            for d in (0, 1, -1, 2, -2, 3, -3):
                for i in (-1, 0, 1):
                    for j in (-1, 0, 1):
                        for o, q in at.get((arr, m + d, (c[0] + i, c[1] + j)), ()):
                            r = dist(p, q)
                            if r <= 700 and kind(MB[o][0]) == kind(MA[t][0]):
                                z = hits[o].get((arr, s, m))
                                if z is None or (r, abs(d)) < z: hits[o][arr, s, m] = (r, abs(d))
        # best: the most of its events, then the same line, then the nearest. Two copies may share the work
        order = sorted(hits, key=lambda o: (-len(hits[o]), num(MB[o][2]) != num(MA[t][2]), sum(x[0] for x in hits[o].values())))
        b = order[0] if order else None; got = len(hits[b]) if b else 0
        both = len(set().union(*(hits[o] for o in order if num(MB[o][2]) == num(MA[t][2])))) if order else 0
        k = "gone" if got <= .1 * len(v) and both <= .1 * len(v) else "whole" if got == len(v) else "whole in parts" if both == len(v) else "part"
        T[k] += 1; n[k] += 1
        if b:
            r = max(x[0] for x in hits[b].values()); d = max(x[1] for x in hits[b].values())
            if k != "gone": copied |= {tuple(p) for p in v.values()}
            if k.startswith("whole"): T["moved"] += r > 200; T["minutes"] += d > 0; T["max m"] = max(T["max m"], round(r)); T["max min"] = max(T["max min"], d); T["other name"] += num(MB[b][2]) != num(MA[t][2])
        if k in ("gone", "part") or b and (max(x[0] for x in hits[b].values()) > 200):
            ex[key].append(dict(day=day, kind=k, trip=t, to=MA[t][3], events=len(v), got=got, by=b and [b, *MB[b]], lost=[(("arr" if e[0] else "dep"), ST[e[1]][2], e[2] * 60) for e in sorted(set(v) - set(hits[b] if b else {}), key=lambda e: e[2])][:60]))
    # the same without matching trips: how often does the line leave from a stop, today and with the country (its own stops within 700 m)?
    bad = {(k[2], k[3]) for k, v in tot.items() if v["part"] + v["gone"]}
    def often(E, M):
        o = collections.defaultdict(lambda: collections.Counter())
        for t, v in E.items():
            if (M[t][2], M[t][0]) in bad:
                for (arr, s, m), p in v.items():
                    if not arr: o[M[t][2], M[t][0], cell(p)][p, m] += 1
        return o
    OA, OB = often(A, MA), often(B, MB); names = {(round(p[0], 6), round(p[1], 6)): p[2] for p in ZT.values()}
    for (l, mode, c), x in sorted(OA.items(), key=lambda z: str(z[0])):
        for p in sorted({p for p, _ in x}):
            today = sum(k for (q, _), k in x.items() if q == p)
            there = [(q, m) for i in (-1, 0, 1) for j in (-1, 0, 1) for (q, m) in OB.get((l, mode, (c[0] + i, c[1] + j)), ()) if dist(p, q) <= 200]
            allt = [m for i in (-1, 0, 1) for j in (-1, 0, 1) for (q, m) in OA.get((l, mode, (c[0] + i, c[1] + j)), ()) if dist(p, q) <= 200]
            often_.append((day, l, mode, names.get((round(p[0], 6), round(p[1], 6))), today, len(allt), len(there)))
    say(day, f"trips today {len(A)}, events {sum(map(len, A.values()))}; new {len(B)}, events {sum(map(len, B.values()))}:", dict(n))
json.dump(dict(twice=[[*k, v[:5], len(v)] for k, v in tw.items()], days=days, zone=[list(p[:2]) for p in ZT.values()], replaced=sorted(copied), often=often_, total=[[*k, dict(v)] for k, v in tot.items()], examples=[[*k, v] for k, v in ex.items()]), open(out, "w"))
S = lambda c: sum(v[c] for v in tot.values())
print(f"\nall days: trips {S('trips')}, same {S('same')}, another file's copy at all stops {S('whole')}, by two {S('whole in parts')}, only a part {S('part')}, gone {S('gone')}; copies with a stop moved over 200 m {S('moved')}, with a minute or more {S('minutes')}")
print("\nlines with trips that are gone or only there in part: feed | operator | line | mode | trips, same, whole, part, gone")
for k, v in sorted(tot.items(), key=lambda z: -(z[1]["gone"] + z[1]["part"])):
    if v["gone"] + v["part"]:
        e = next((x for x in ex[k] if x["kind"] in ("gone", "part")), None)
        print(" | ".join(map(str, k)), "|", v["trips"], v["same"], v["whole"] + v["whole in parts"], v["part"], v["gone"], "| e.g.", e and (e["day"], e["to"], f"{e['got']} of {e['events']}", e["by"] and e["by"][:4], [x[1] for x in e["lost"][:4]]))
print("\nlines whose copy stands elsewhere (over 200 m) or at other minutes: trips, whole, moved, max m, other minutes, max min, other name")
for k, v in sorted(tot.items(), key=lambda z: -(z[1]["moved"] + z[1]["minutes"])):
    if v["moved"] or v["minutes"] > 2: print(" | ".join(map(str, k)), "|", v["trips"], v["whole"] + v["whole in parts"], v["moved"], v["max m"], v["minutes"], v["max min"], v["other name"])
print("\nlines of those with gaps, departures within 200 m of each stop: day, line, mode, stop | today, with the country")
for d, l, m, n, _, a, b in dict.fromkeys((d, l, m, n, 0, a, b) for d, l, m, n, _, a, b in often_):
    if a != b: print("  ", d, l, m, n, "|", a, b)
print("\ntrips that are there twice now and weren't: line, other file | trips, e.g.")
for k, v in sorted(tw.items(), key=lambda z: -len(z[1]))[:60]: print("  ", " | ".join(map(str, k)), "|", len(v), v[0])
