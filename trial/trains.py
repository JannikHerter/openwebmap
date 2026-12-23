#!/usr/bin/env python3
"""trains.py PORT OUT.json: the trains of a day at stations that two feeds serve, as one board (all stops within
600 m), and which of them are there twice: the same train number, leaving within 3 minutes."""
import collections, datetime, json, re, sys, urllib.parse, urllib.request
port, out = sys.argv[1:3]; api = f"http://127.0.0.1:{port}/api"
day = datetime.date.today() + datetime.timedelta(days=5); day += datetime.timedelta(days=(1 - day.weekday()) % 7)
if sys.argv[-1] == "g1": day = datetime.date(2027, 1, 5)  # Bratislava's file starts on 1 January
X = "" if len(sys.argv) < 4 or sys.argv[3] == "cz" else "-" + sys.argv[3]
P = json.load(open(sys.argv[0].replace("trains.py", f"places{X}.json")))
S = [l.strip() for l in open(sys.argv[0].replace("trains.py", f"boards{X}.txt")) if l.strip()] if X else ["Praha hl.n.", "Praha Holesovice", "Kolin", "Beroun", "Kutna Hora", "Karlstejn", "Brno hl.n.", "Breclav", "Plzen hl.n.", "Usti n.L.", "Decin"]
feed = lambda x: x["tripId"].split("_")[2] if x["tripId"].count("_") > 1 else "?"
num = lambda x: (re.findall(r"\d+", x.get("tripShortName") or "") or ["?"])[-1].lstrip("0")
at = lambda x: datetime.datetime.fromisoformat(x["place"]["scheduledDeparture"].replace("Z", "+00:00")).timestamp()
res = {}
for name in S:
    seen = {}; err = ""
    for h in range(3, 23, 2):
        q = dict(center=f"{P[name][0]},{P[name][1]}", radius=600, time=f"{day}T{h:02}:00:00Z", n=60, mode="REGIONAL_RAIL,REGIONAL_FAST_RAIL,LONG_DISTANCE,HIGHSPEED_RAIL,NIGHT_RAIL,SUBURBAN,RAIL")
        try: r = json.load(urllib.request.urlopen(f"{api}/v6/stoptimes?" + urllib.parse.urlencode(q, safe=","), timeout=60))
        except urllib.error.HTTPError as e: err = f"{e.code} {e.read()[:200]}"; continue
        for x in r["stopTimes"]:
            if x["place"].get("scheduledDeparture", "")[:10] == str(day): seen[x["tripId"], x["place"]["stopId"]] = x
    l = sorted(seen.values(), key=at); res[name] = l
    twice = [(a, b) for i, a in enumerate(l) for b in l[i + 1:] if at(b) - at(a) <= 180 and feed(a) != feed(b) and num(a) == num(b) != "?"]
    print(f"\n## {name}: {dict(collections.Counter(feed(x) for x in l))}, twice {len(twice)} {err}")
    show = lambda x: f"{feed(x)} {x['mode']} {x.get('displayName')}[{x.get('tripShortName')}] {x.get('agencyName')} to {x.get('headsign')} {x['place']['scheduledDeparture'][11:16]} {x['place']['name']}"
    for a, b in twice[:12]: print("  ", show(a), "||", show(b))
    for x in [x for x in l if feed(x) == "de" and not any(x in t for t in twice)][:10]: print("   only de:", show(x))
json.dump(res, open(out, "w"))
