#!/usr/bin/env python3
"""direct.py PORT FEED.gtfs.zip LINE DAY…: every ride of LINE's trips in FEED between the first, middle and last of its big stops:
does MOTIS (which has the line from another file only) take a passenger there in the same minutes, without a change?"""
import collections, concurrent.futures as cf, csv, datetime as dt, io, json, math, sys, urllib.parse, urllib.request, zipfile, zoneinfo
port, feed, line, *days = sys.argv[1:]; z = zipfile.ZipFile(feed); TZ = zoneinfo.ZoneInfo("Europe/Rome")
BIG = {"Biasca", "Bellinzona", "Lugano", "Mendrisio", "Chiasso", "Como S.Giovanni", "Como Camerlata"}
rows = lambda f: csv.DictReader(io.TextIOWrapper(z.open(f), "utf-8-sig"))
S = {s["stop_id"]: ((float(s["stop_lat"]), float(s["stop_lon"])), s["stop_name"]) for s in rows("stops.txt")}
R = {r["route_id"] for r in rows("routes.txt") if r["route_short_name"] == line}; T = {t["trip_id"]: t for t in rows("trips.txt") if t["route_id"] in R}
C = collections.defaultdict(list)
for x in rows("stop_times.txt"):
    if x["trip_id"] in T: C[x["trip_id"]].append((int(x["stop_sequence"]), x["arrival_time"], x["departure_time"], x["stop_id"]))
def on(day):
    d = dt.date.fromisoformat(day); k = d.strftime("%Y%m%d"); s = set()
    if "calendar.txt" in z.namelist(): s = {c["service_id"] for c in rows("calendar.txt") if c["start_date"] <= k <= c["end_date"] and c[d.strftime("%A").lower()] == "1"}
    for c in rows("calendar_dates.txt") if "calendar_dates.txt" in z.namelist() else ():
        if c["date"] == k: (s.add if c["exception_type"] == "1" else s.discard)(c["service_id"])
    return s
def at(day, t): h, m, s = map(int, t.split(":")); return (dt.datetime.fromisoformat(day + "T00:00:00").replace(tzinfo=TZ) + dt.timedelta(hours=h, minutes=m)).timestamp()
iso = lambda t: dt.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()
def get(path, body=None, **q):
    r = urllib.request.Request(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(r, timeout=90) as f: return json.load(f)
def dist(a, b): return math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * math.cos(math.radians(a[0])))
def offsets(p, r=400, memo={}):
    if p not in memo:
        dy = r / 111195; dx = dy / math.cos(math.radians(p[0]))
        memo[p] = [dict(stopId=s["stopId"], duration=0, mode="WALK") for s in get("v6/map/stops", min=f"{p[0]-dy},{p[1]-dx}", max=f"{p[0]+dy},{p[1]+dx}", grouped="false") if dist(p, (s["lat"], s["lon"])) <= r]
    return memo[p]
def ask(q):
    a, b, t0, t1, trip = q
    r = get("v6/plan", dict(fromOffsets=offsets(S[a][0]), toOffsets=offsets(S[b][0])), fromPlace="%s,%s" % S[a][0], toPlace="%s,%s" % S[b][0], numItineraries=6, searchWindow=1800, detailedTransfers="false", joinInterlinedLegs="false", directModes="",
            time=dt.datetime.fromtimestamp(t0 - 120, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), maxPreTransitTime=900, maxPostTransitTime=900)
    best = None
    for i in r["itineraries"]:
        l = [x for x in i["legs"] if x["mode"] != "WALK"]
        if not l or abs(iso(l[0]["startTime"]) - t0) > 60 or iso(l[-1]["endTime"]) > t1 + 60: continue
        w = (i["transfers"], " + ".join(f"{x.get('displayName')} {x.get('tripShortName')} {x['from']['name']}-{x['to']['name']}{' (stay seated)' if x.get('interlineWithPreviousLeg') else ''}" for x in l), len(l))
        best = min(best or w, w)
    return q, best
for day in days:
    s = on(day); Q = []; trips = 0
    for t, c in C.items():
        if T[t]["service_id"] not in s: continue
        c.sort(); trips += 1; big = [x for x in c if S[x[3]][1] in BIG]
        for i, x in enumerate(big):
            for y in big[i + 1:]: Q.append((x[3], y[3], at(day, x[2]), at(day, y[1]), T[t].get("trip_short_name") or t))
    n = collections.Counter(); bad = []; seated = []
    for (a, b, t0, t1, trip), w in cf.ThreadPoolExecutor(4).map(ask, Q):
        k = "no such ride" if not w else f"{w[0]} changes" + (", stay seated" if w[0] == 0 and w[2] > 1 else ""); n[k] += 1
        text = f"{trip} {S[a][1]} {dt.datetime.fromtimestamp(t0, TZ):%H:%M} > {S[b][1]} {dt.datetime.fromtimestamp(t1, TZ):%H:%M}: {w and w[1]}"
        if not w or w[0]: bad.append(text)
        elif w[2] > 1: seated.append(text)
    print(f"== {day}: {trips} trips of {line}, {len(Q)} rides: {dict(n)}")
    for x in bad[:60]: print("  NOT DIRECT", x)
    for x in seated[:6]: print("  seated", x)
