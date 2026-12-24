#!/usr/bin/env python3
"""forecasts.py TODAY_PORT NEW_PORT TODAY_DB NEW_DB: how many sections of the trains near French stops get an occupancy forecast, looked up as
apps/transit/src/occupancy.ts does (only rides of the Swiss file, by operator, train number, minute, this stop and the next). Then tram D at Kehl."""
import collections, concurrent.futures as cf, datetime as dt, json, sqlite3, sys, urllib.error, urllib.parse, urllib.request
tp, np, dt_, dn = sys.argv[1:]; P = cf.ThreadPoolExecutor(4)
def get(port, path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=120))
    except urllib.error.HTTPError: return None
sec = lambda t: int(dt.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp())
def stops(port): return [s for la in (45.6, 46.1, 46.6, 47.1, 47.6) for lo in (5.6, 6.1, 6.6, 7.1, 7.6) for s in get(port, "v6/map/stops", min=f"{la},{lo}", max=f"{la + .5},{lo + .5}", grouped="false") or []]
SN = stops(np); fr = {(int(s["lat"] / .0065) + i, int(s["lon"] / .0091) + j) for s in SN if s["stopId"].startswith("fr-sncf-tgv") for i in (-1, 0, 1) for j in (-1, 0, 1)}
near = lambda S: sorted({s["stopId"] for s in S if (int(s["lat"] / .0065), int(s["lon"] / .0091)) in fr})
def keys(port, ids, path):
    F = {tuple(r[:5]) for r in sqlite3.connect(f"file:{path}?mode=ro", uri=True).execute("SELECT agency, train, departure, origin, next_stop FROM forecasts WHERE level IS NOT NULL")}
    days = sorted({dt.datetime.fromtimestamp(r[2], dt.timezone.utc).strftime("%Y-%m-%d") for r in F})[:3]
    T = {x["tripId"] for l in P.map(lambda a: (get(port, "v6/stoptimes", stopId=a[0], exactRadius="true", time=a[1] + "T02:00:00Z", arriveBy="false", direction="LATER", n=1, window=86400) or {}).get("stopTimes", []), [(s, d) for s in ids for d in days]) for x in l if "RAIL" in x["mode"] or x["mode"] in ("LONG_DISTANCE", "SUBURBAN")}
    out = {}
    def one(t):
        r = []
        for g in (get(port, "v6/trip", tripId=t) or {}).get("legs", []):
            if not g.get("routeId", "").startswith("ch_"): continue
            s = [g["from"], *g.get("intermediateStops", []), g["to"]]
            for a, b in zip(s, s[1:]):
                k = (g.get("agencyId"), g.get("tripShortName"), sec(a["scheduledDeparture"]), a["name"], b["name"])
                if k in F: r.append((k, g.get("displayName")))
        return r
    for l in P.map(one, sorted(T)): out.update(l)
    print(f"  {len(ids)} stops, days {days}, forecasts in the index {len(F)}, trains {len(T)} {dict(collections.Counter(t.split('_')[2] for t in T).most_common(6))}, sections with a forecast {len(out)}, trains with one {len({k[:2] for k in out})}")
    return out
print("today"); A = keys(tp, near(stops(tp)), dt_); print("new"); B = keys(np, near(SN), dn)
gone = set(A) - set(B); print(f"sections with a forecast today {len(A)}, of those not in the new timetable {len(gone)}, only in the new one {len(set(B) - set(A))}")
print("by line, today / not in the new:", {l: (n, sum(A[k] == l for k in gone)) for l, n in collections.Counter(A.values()).most_common(30)}); print("e.g.", sorted(gone, key=str)[:8])
for name, port in (("today", tp), ("new", np)):
    ids = sorted({s["stopId"] for s in get(port, "v6/map/stops", min="48.565,7.795", max="48.585,7.83", grouped="false") if "Kehl" in s["name"] and "Rathaus" in s["name"]}); X = {}
    for i in ids:
        for x in (get(port, "v6/stoptimes", stopId=i, exactRadius="true", time="2026-12-24T03:00:00Z", arriveBy="false", direction="LATER", n=1, window=86400) or {}).get("stopTimes", []):
            if x.get("displayName") == "D": X[x["tripId"]] = (x["place"]["scheduledDeparture"][11:16], x.get("headsign"))
    print(f"tram D from Kehl Rathaus on 24 December, {name} (UTC), {ids}:", len(X), sorted(X.values())[:3], "…", [v for v in sorted(X.values()) if v[0] >= "16:30"])
