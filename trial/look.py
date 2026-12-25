#!/usr/bin/env python3
"""look.py PORT OUT.json: what a traveller sees. Trips between named places and a day's departure boards;
prints lines, names, colours, classes, platforms, and departures that are there twice."""
import collections, concurrent.futures, datetime, json, math, sys, urllib.parse, urllib.request
port, out = sys.argv[1:3]; X = "" if len(sys.argv) < 4 or sys.argv[3] == "cz" else "-" + sys.argv[3]; api = f"http://127.0.0.1:{port}/api"
def get(url, body=None):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"}), timeout=60) as f: return json.load(f)
    except Exception as e: return {"error": str(e)}
def dist(a, b): k = math.cos(math.radians(a[0])); return math.hypot((a[0]-b[0])*111195, (a[1]-b[1])*111195*k)
def stops(p, r):
    dy = r/111195; dx = dy/math.cos(math.radians(p[0]))
    s = get(f"{api}/v6/map/stops?min={p[0]-dy},{p[1]-dx}&max={p[0]+dy},{p[1]+dx}&grouped=false")
    return sorted(((dist(p, (x["lat"], x["lon"])), x) for x in s), key=lambda t: t[0]) if isinstance(s, list) else []
def off(p, r=1000): return [dict(stopId=x["stopId"], duration=int(d*1.3/1.2/60+1)*60, mode="WALK") for d, x in stops(p, r) if d <= r]
P = {k: tuple(v) for k, v in json.load(open(sys.argv[0].replace("look.py", f"places{X}.json"))).items()}
T = [l.split(" > ") for l in open(sys.argv[0].replace("look.py", f"look{X}.txt")).read().split("\n") if " > " in l]
# a Tuesday 5 to 11 days ahead: Prague publishes metro, trams and buses for 14 days only
day = datetime.date.today() + datetime.timedelta(days=5); day += datetime.timedelta(days=(1 - day.weekday()) % 7)
if sys.argv[-1] in ("g1", "all", "g23"): day = datetime.date(2027, 1, 5)  # Bratislava's file starts on 1 January
if sys.argv[-1] == "cities": day = datetime.date(2026, 12, 29)  # Warsaw's file ends on 31 December
def plan(t):
    a, b = P[t[0]], P[t[1]]
    q = dict(fromPlace=f"{a[0]},{a[1]}", toPlace=f"{b[0]},{b[1]}", time=f"{day}T07:00:00Z", numItineraries="5", searchWindow="3600", detailedTransfers="false", joinInterlinedLegs="false", directModes="", maxPreTransitTime="1200", maxPostTransitTime="1200")
    return get(f"{api}/v6/plan?{urllib.parse.urlencode(q)}", dict(fromOffsets=off(a), toOffsets=off(b)))
with concurrent.futures.ThreadPoolExecutor(3) as ex: R = list(ex.map(plan, T))
hm = lambda s: s[11:16]
for t, r in zip(T, R):
    print(f"\n## {t[0]} > {t[1]}: {len(r.get('itineraries', []))} trips {r.get('error', '')}")
    for i in r.get("itineraries", [])[:4]:
        print(f"  {hm(i['startTime'])}-{hm(i['endTime'])} {i['transfers']} changes: " + " | ".join(f"{l['mode']} {l.get('displayName') or l.get('routeShortName')}[{l.get('tripShortName','')}] #{l.get('routeColor','-')} to '{l.get('headsign')}' {l['from']['name']}({l['from'].get('scheduledTrack','')}) {hm(l['startTime'])}-{hm(l['endTime'])} {l['to']['name']} {l.get('tripId','').split('_')[2] if l.get('tripId','').count('_') > 1 else ''}" for l in i["legs"] if l["mode"] != "WALK"))
B = {}; errors = []
print("\n# Boards")
def board(name):
    s = stops(P[name], 350); seen = {}
    ids = [x["stopId"] for _, x in s][:60]
    for i in ids:
        r = get(f"{api}/v6/stoptimes?" + urllib.parse.urlencode(dict(stopId=i, time=f"{day}T05:00:00Z", n=60, radius=0, exactRadius="true")))
        if "error" in r: errors.append((name, i, r["error"]))
        for x in r.get("stopTimes", []):
            if (x["place"].get("scheduledDeparture") or "")[:10] == str(day): seen[x["tripId"]] = x
    if not ids: errors.append((name, "no stops within 350 m", ""))
    return name, list(seen.values())
with concurrent.futures.ThreadPoolExecutor(3) as ex:
    for name, l in ex.map(board, [l.strip() for l in open(sys.argv[0].replace("look.py", f"boards{X}.txt")) if l.strip()]):
        B[name] = l; g = collections.defaultdict(list); feed = lambda x: x["tripId"].split("_")[2] if x["tripId"].count("_") > 1 else "?"
        for x in l: g[x["place"].get("scheduledDeparture"), x["mode"] in ("BUS", "COACH", "TRAM", "SUBWAY")].append(x)
        c = collections.Counter((feed(x), x["mode"]) for x in l)
        dup = [v for (t, local), v in g.items() if not local and len({feed(x) for x in v}) > 1]
        print(f"\n{name}: {len(l)} departures {dict((' '.join(k), n) for k, n in c.most_common(14))}; trains at one minute from two feeds: {len(dup)}")
        for v in dup[:8]: print("   ", hm(v[0]["place"].get("scheduledDeparture") or "?" * 20), " || ".join(f"{feed(x)} {x['mode']} {x.get('displayName')}[{x.get('tripShortName','')}] {x.get('headsign')} pl.{x['place'].get('scheduledTrack','')}" for x in v))
        for m in sorted({x["mode"] for x in l}):
            v = [x for x in l if x["mode"] == m]; print(f"    {m}: " + ", ".join(sorted({f"{x.get('displayName')}#{x.get('routeColor','-')}" for x in v})[:14]) + f"; with platform {sum(bool(x['place'].get('scheduledTrack')) for x in v)}/{len(v)}")
print("\nErrors:", errors[:20])
json.dump(dict(trips=[(t, r) for t, r in zip(T, R)], boards=B), open(out, "w"))
