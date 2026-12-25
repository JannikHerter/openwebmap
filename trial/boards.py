"""boards.py OLD_PORT NEW_PORT TIME...: the same departure and arrival boards and every trip on them from both servers.
Stops: the busiest ones around cities of many countries, so lines of every kind. Prints what differs."""
import concurrent.futures, json, sys, urllib.parse, urllib.request
old, new, *times = sys.argv[1:]
CITIES = "52.525,13.369 48.14,11.56 50.94,6.96 53.55,10.0 52.38,4.9 51.92,4.47 50.84,4.34 49.6,6.13 47.38,8.54 46.95,7.44 48.19,16.38 50.08,14.43 48.84,2.37 45.76,4.86 43.3,5.38 48.58,7.73 48.16,17.1 46.06,14.51 45.8,15.98 60.17,24.94 59.33,18.06 59.91,10.75 53.35,-6.25 40.4,-3.68 41.38,2.14 38.71,-9.14 41.9,12.5 45.48,9.2 52.23,21.0 50.07,19.95 54.35,18.64 56.95,24.12".split()
def get(port, path, **q):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q)}", timeout=60) as f: j = json.load(f)
    except OSError as e: return str(e)
    if isinstance(j, dict): j.pop("debugOutput", None); j.pop("requestParameters", None)
    return j
def both(path, **q):
    a, b = (get(p, path, **q) for p in (old, new)); return a, b
def stops(c):
    lat, lon = map(float, c.split(",")); s = get(old, "v6/map/stops", min=f"{lat-.012},{lon-.018}", max=f"{lat+.012},{lon+.018}", grouped="false")
    s = sorted((x for x in s if isinstance(x, dict)), key=lambda x: -x.get("importance", 0)); return [x["stopId"] for x in s[:6]]
with concurrent.futures.ThreadPoolExecutor(3) as ex:
    ids = [i for l in ex.map(stops, CITIES) for i in l]
    jobs = [dict(stopId=i, time=t, arriveBy=a, n="30", withScheduledSkippedStops="true") for i in ids for t in times for a in ("false", "true")]
    r = list(ex.map(lambda q: (q, *both("v6/stoptimes", **q)), jobs)); bad = [q for q, a, b in r if a != b or isinstance(a, str)]
    rows = [e for _, a, _ in r if isinstance(a, dict) for e in a["stopTimes"]]; trips = sorted({e["tripId"] for e in rows})
    live = sum(e.get("realTime", False) for e in rows); late = sum(any(e["place"].get(k) != e["place"].get("scheduled" + k.capitalize()) for k in ("arrival", "departure") if k in e["place"]) for e in rows)
    print(f"{len(ids)} stops, {len(jobs)} boards with {len(rows)} rows ({live} live, {late} late or early): {len(bad)} differ"); [print("  ", q) for q in bad[:5]]
    t = list(ex.map(lambda i: (i, *both("v6/trip", tripId=i, withScheduledSkippedStops="true")), trips)); bad2 = [i for i, a, b in t if a != b or isinstance(a, str)]
    print(f"{len(trips)} trips with {sum(len(a['legs'][0].get('intermediateStops', [])) + 2 for _, a, _ in t if isinstance(a, dict))} stops: {len(bad2)} differ"); [print("  ", i) for i in bad2[:5]]
sys.exit(bool(bad or bad2 or not rows))
