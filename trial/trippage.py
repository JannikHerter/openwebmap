"""trippage.py PORT ZONE.json DAY…: opens the trip page of departures all over the day's boards: is the trip there, with this departure at this stop?"""
import collections, concurrent.futures, json, random, sys, urllib.error, urllib.parse, urllib.request
port, zone, days = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3:]
def get(path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=60))
    except (urllib.error.URLError, OSError) as e: return {"error": repr(e)[:80]}
def place(z):
    v = z if isinstance(z, list) else [z.get("lat"), z.get("lon")] if isinstance(z, dict) else None
    return v if v and isinstance(v[0], (int, float)) else (z[1:3] if isinstance(z, list) else None)
zs = [p for p in map(place, zone if isinstance(zone, list) else zone.get("places") or list(zone.values())) if p]; random.seed(1)
rows = []
for a, b in zs[:60]:
    for d in days:
        for h in ("07:10", "13:40", "21:20"):
            rows += [r for r in get("v6/stoptimes", center=f"{a},{b}", radius=400, n=25, time=f"{d}T{h}:00Z").get("stopTimes", [])]
rows = random.sample(rows, min(3000, len(rows))); c = collections.Counter(); bad = []
def one(r):
    j = get("v6/trip", tripId=r["tripId"])
    if "error" in j: return "no trip", r
    stops = [p for l in j["legs"] for p in [l["from"], *l.get("intermediateStops", []), l["to"]]]
    return ("ok" if any(p.get("stopId") == r["place"]["stopId"] and p.get("scheduledDeparture") == r["place"]["scheduledDeparture"] for p in stops) else "other times"), r
with concurrent.futures.ThreadPoolExecutor(6) as ex:
    for k, r in ex.map(one, rows):
        c[k, r["tripId"].split("_")[2]] += 1
        if k != "ok" and len(bad) < 8: bad.append((k, r["tripId"], r["place"]["name"], r["place"]["scheduledDeparture"]))
t = collections.Counter()
for (k, _), n in c.items(): t[k] += n
print(len(zs), "places;", dict(t), "| not ok by feed:", {f: n for (k, f), n in c.items() if k != "ok"}); [print("  ", *b) for b in bad]
