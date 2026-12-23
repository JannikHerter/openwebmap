#!/usr/bin/env python3
"""Plans across Europe as our transit service asks them (POST /v6/plan with the stops in walking
distance as offsets), answers saved for `bench-transit.py compare`.

  plans.py API OUT [--sets local,region,far] [--clients N] [--places PLACES_JSON]
The offsets (from map/stops) are written to PLACES_JSON once, so every server gets the same requests.
"""
import argparse, concurrent.futures, json, math, os, random, statistics, time, urllib.error, urllib.parse, urllib.request

CITIES = {
 "berlin": (52.5200, 13.4050), "hamburg": (53.5503, 9.9930), "munich": (48.1374, 11.5755), "cologne": (50.9375, 6.9603), "leipzig": (51.3397, 12.3731), "freiburg": (47.9990, 7.8421),
 "amsterdam": (52.3730, 4.8924), "utrecht": (52.0907, 5.1214), "luxembourg": (49.6106, 6.1319), "zurich": (47.3769, 8.5417), "bern": (46.9480, 7.4474), "geneva": (46.2044, 6.1432),
 "vienna": (48.2082, 16.3738), "brussels": (50.8467, 4.3525), "paris": (48.8566, 2.3522), "lyon": (45.7640, 4.8357), "marseille": (43.2965, 5.3698), "bordeaux": (44.8378, -0.5792), "lille": (50.6292, 3.0573),
 "london": (51.5074, -0.1278), "manchester": (53.4808, -2.2426), "edinburgh": (55.9533, -3.1883), "dublin": (53.3498, -6.2603),
 "madrid": (40.4168, -3.7038), "barcelona": (41.3874, 2.1686), "valencia": (39.4699, -0.3763), "lisbon": (38.7223, -9.1393), "porto": (41.1579, -8.6291),
 "rome": (41.9028, 12.4964), "milan": (45.4642, 9.1900), "turin": (45.0703, 7.6869), "copenhagen": (55.6761, 12.5683), "stockholm": (59.3293, 18.0686), "oslo": (59.9139, 10.7522), "bergen": (60.3913, 5.3221),
 "helsinki": (60.1699, 24.9384), "tallinn": (59.4370, 24.7536), "riga": (56.9496, 24.1052), "warsaw": (52.2297, 21.0122), "krakow": (50.0647, 19.9450), "poznan": (52.4064, 16.9252),
 "prague": (50.0755, 14.4378), "budapest": (47.4979, 19.0402), "zagreb": (45.8150, 15.9819), "athens": (37.9838, 23.7275), "bucharest": (44.4268, 26.1025), "sofia": (42.6977, 23.3219),
}
REGION = [("berlin", "leipzig"), ("cologne", "amsterdam"), ("munich", "vienna"), ("zurich", "geneva"), ("paris", "lille"), ("lyon", "marseille"), ("london", "manchester"), ("madrid", "valencia"), ("rome", "milan"),
          ("milan", "turin"), ("copenhagen", "stockholm"), ("oslo", "bergen"), ("warsaw", "krakow"), ("prague", "leipzig"), ("lisbon", "porto"), ("brussels", "utrecht"), ("freiburg", "zurich"), ("luxembourg", "cologne"), ("poznan", "berlin"), ("budapest", "vienna")]
FAR = [("berlin", "paris"), ("amsterdam", "barcelona"), ("hamburg", "rome"), ("london", "munich"), ("madrid", "lisbon"), ("stockholm", "berlin"), ("warsaw", "brussels"), ("zurich", "copenhagen"), ("vienna", "milan"), ("paris", "marseille"),
       ("edinburgh", "paris"), ("bordeaux", "cologne"), ("budapest", "prague"), ("oslo", "hamburg"), ("krakow", "zurich")]

def get(url, body=None, timeout=60):
    t = time.perf_counter()
    try:
        r = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
        with urllib.request.urlopen(r, timeout=timeout) as f: raw, st = f.read(), f.status
    except urllib.error.HTTPError as e: raw, st = e.read(), e.code
    except OSError as e: raw, st = str(e).encode(), 0
    return time.perf_counter() - t, st, raw

def dist(a, b):
    k = math.cos(math.radians(a[0])); return math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * k)

def offsets(api, p, r=900):
    dy = r / 111195; dx = dy / math.cos(math.radians(p[0]))
    _, st, raw = get(f"{api}/v6/map/stops?min={p[0]-dy},{p[1]-dx}&max={p[0]+dy},{p[1]+dx}&grouped=false")
    if st != 200: _, st, raw = get(f"{api}/v6/map/stops?min={p[0]-dy},{p[1]-dx}&max={p[0]+dy},{p[1]+dx}")
    if st != 200: return []
    o = [(dist(p, (s["lat"], s["lon"])), s["stopId"]) for s in json.loads(raw)]
    return [dict(stopId=i, duration=int(d * 1.3 / 1.2 / 60 + 1) * 60, mode="WALK") for d, i in sorted(o) if d <= r]

ap = argparse.ArgumentParser(); ap.add_argument("api"); ap.add_argument("out"); ap.add_argument("--sets", default="local,region,far")
ap.add_argument("--clients", type=int, default=1); ap.add_argument("--places"); ap.add_argument("--time", default="2027-01-13T06:30:00Z"); ap.add_argument("--label", default="")
a = ap.parse_args(); api = a.api.rstrip("/"); os.makedirs(a.out, exist_ok=True)
places = json.load(open(a.places)) if a.places and os.path.exists(a.places) else None
if places is None:
    rnd = random.Random(7); places = {}
    for c, p in CITIES.items():
        o = offsets(api, p)
        if len(o) < 2: print("no stops:", c); continue
        places[c] = [p, o]
        for i in range(2):
            for _ in range(8):  # somewhere within ~4 km of the centre with stops around it
                q = (round(p[0] + rnd.uniform(-.035, .035), 5), round(p[1] + rnd.uniform(-.05, .05), 5)); o = offsets(api, q)
                if len(o) >= 2 and dist(p, q) > 1500: places[f"{c}{i}"] = [q, o]; break
    if a.places: json.dump(places, open(a.places, "w"))
pairs = {"local": [(f"{c}0", f"{c}1") for c in CITIES] + [(c, f"{c}0") for c in CITIES], "region": REGION, "far": FAR}
jobs = []
for s in a.sets.split(","):
    for x, y in pairs[s]:
        if x in places and y in places:
            (p, o), (q, r) = places[x], places[y]
            qs = urllib.parse.urlencode(dict(fromPlace=f"{p[0]},{p[1]}", toPlace=f"{q[0]},{q[1]}", arriveBy="false", language="en", numItineraries="5", searchWindow="3600", detailedTransfers="false",
                                             joinInterlinedLegs="false", directModes="", time=a.time, maxPreTransitTime="900", maxPostTransitTime="900"))
            jobs.append((s, f"plan-{s}-{x}-{y}", f"{api}/v6/plan?{qs}", dict(fromOffsets=o, toOffsets=r)))
def one(j):
    s, k, u, b = j; t, st, raw = get(u, b); open(os.path.join(a.out, k + ".json"), "wb").write(raw)
    n = -1
    if st == 200: n = len(json.loads(raw).get("itineraries", []))
    return s, k, t, st, n
random.Random(3).shuffle(jobs) if a.clients > 1 else None
t0 = time.perf_counter()
with concurrent.futures.ThreadPoolExecutor(a.clients) as ex: res = list(ex.map(one, jobs))
el = time.perf_counter() - t0
json.dump(dict(departure=a.time, times={k: [t] for _, k, t, _, _ in res}), open(os.path.join(a.out, "_times.json"), "w"))
for s in a.sets.split(","):
    x = sorted(t for q, _, t, st, _ in res if q == s); ok = [n for q, _, _, st, n in res if q == s and st == 200]
    if x: print(f"{a.label}{s:7} n={len(x):3} ok={len(ok):3} found={sum(n > 0 for n in ok):3} p50={statistics.median(x)*1e3:7.0f} ms p95={x[min(len(x)-1, round(.95*(len(x)-1)))]*1e3:7.0f} ms max={x[-1]*1e3:7.0f} ms")
print(f"{a.label}all {len(res)} plans in {el:.1f} s with {a.clients} clients")
bad = [(k, st) for _, k, _, st, _ in res if st != 200]
if bad: print(f"{a.label}FAILED {len(bad)}:", bad[:5])
