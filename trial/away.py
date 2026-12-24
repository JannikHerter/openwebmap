#!/usr/bin/env python3
"""away.py TODAY_PORT NEW_PORT COUNTRY N DAY...: whole-day departures at N of today's stops more than 20 km from any of COUNTRY's stops: the same with the country?"""
import collections, json, math, random, sys, importlib.util, concurrent.futures as cf, urllib.parse, urllib.request
tp, np, country, N, *days = sys.argv[1:]; random.seed(7); P = cf.ThreadPoolExecutor(4)
def get(port, path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=120))
    except urllib.error.HTTPError: return None
def tile(port, a, b, c, d):
    r = get(port, "v6/map/stops", min=f"{a},{b}", max=f"{c},{d}", grouped="false")
    if r is not None and len(r) < 19000 or c - a < .002: return r or []
    m, n = (a + c) / 2, (b + d) / 2
    return [s for t in ((a, b, m, n), (a, n, m, d), (m, b, c, n), (m, n, c, d)) for s in tile(port, *t)]
def stops(port): return {s["stopId"]: (s["lat"], s["lon"]) for f in [P.submit(tile, port, la, lo, la + 1, lo + 1) for la in range(41, 56) for lo in range(-6, 20)] for s in f.result()}
A, B = stops(tp), stops(np); c = lambda p: (int(p[0] // .2), int(p[1] // .3)); own = {(x + i, y + j) for k, p in B.items() if k.startswith(country + "-") for x, y in [c(p)] for i in (-1, 0, 1) for j in (-1, 0, 1)}
far = sorted(k for k, p in A.items() if c(p) not in own); pick = random.sample(far, min(int(N), len(far)))
# and the Dutch stops at the stations Eurostar's file has too
near = [k for k, p in A.items() if k.startswith("nl_") and any(math.hypot((p[0] - q[0]) * 111, (p[1] - q[1]) * 68) < .4 for q in ((51.9249, 4.4690), (52.3791, 4.8994), (52.3094, 4.7620)))]
print("Dutch stops within 400 m of Rotterdam, Amsterdam, Schiphol:", len(near)); pick += [k for k in near if k not in pick]
def board(port, s, day): return sorted((x["tripId"], x["place"]["stopId"], x["place"]["scheduledDeparture"], x["mode"], x.get("displayName") or "", x.get("headsign") or "", x["place"].get("track") or "") for x in (get(port, "v6/stoptimes", stopId=s, exactRadius="true", time=f"{day}T02:00:00Z", arriveBy="false", direction="LATER", n=1, window=86400) or {}).get("stopTimes", []))
def one(a): x, y = board(tp, *a), board(np, *a); return a, x == y, len(x), sorted(set(x) ^ set(y))[:4]
R = list(P.map(one, [(s, d) for d in days for s in pick])); D = [r for r in R if not r[1]]
print(f"stops today {len(A)}, more than about 20 km from {country}'s: {len(far)}, asked {len(pick)} {dict(collections.Counter(s.split('_')[0] for s in pick))}; missing in the new timetable {sum(s not in B for s in A)}")
print(f"boards {len(R)}, departures {sum(r[2] for r in R)}, boards that differ {len(D)}")
for r in D[:15]: print("  ", r)
