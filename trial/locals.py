#!/usr/bin/env python3
"""locals.py PORT OUT.json: local lines (no trains) on the boards of places near the border, as the apps ask (150 m), the whole
day: how many departures are there twice, from two files, with the same line number (letters apart) within 5 minutes, and where."""
import collections, concurrent.futures, datetime, json, re, sys, urllib.parse, urllib.request
port, out = sys.argv[1:3]; api = f"http://127.0.0.1:{port}/api/v6/stoptimes?"; day = "2026-12-29"
P = {"Saint-Louis gare": (47.5905, 7.5553), "Basel Barfuesserplatz": (47.5545, 7.5885), "Basel Kinderspital": (47.5625, 7.5745), "Annemasse gare": (46.1995, 6.2365), "Annemasse centre": (46.1935, 6.2345), "Evian gare": (46.4003, 6.5806), "Thonon gare": (46.3697, 6.4800), "Sarreguemines gare": (49.1065, 7.0672), "Forbach gare": (49.1895, 6.9000), "Mulhouse Porte Haute": (47.7480, 7.3360), "Mulhouse gare": (47.7420, 7.3425), "Kehl Rathaus": (48.5733, 7.8157), "Longwy gare": (49.5265, 5.7665), "Thionville gare": (49.3543, 6.1690), "Esch gare": (49.4940, 5.9860), "Geneve Moillesulaz": (46.1945, 6.2050)}
RAIL = {"REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "LONG_DISTANCE", "HIGHSPEED_RAIL", "NIGHT_RAIL", "SUBURBAN"}
feed = lambda x: x["tripId"].split("_")[2]; num = lambda x: re.sub(r"^\D*0*(?=\d)", "", x.get("displayName") or "").lower()
at = lambda x: datetime.datetime.fromisoformat(x["place"]["scheduledDeparture"].replace("Z", "+00:00")).timestamp()
def board(n):
    seen = {}
    for h in range(3, 24):
        q = urllib.parse.urlencode(dict(center="%s,%s" % P[n], radius=150, time=f"{day}T{h:02}:00:00Z", n=150), safe=",")
        try: r = json.load(urllib.request.urlopen(api + q, timeout=60))
        except Exception as e: continue
        for x in r["stopTimes"]:
            if x["mode"] not in RAIL and x["place"].get("scheduledDeparture", "")[:10] == day: seen[x["tripId"], x["place"]["stopId"]] = x
    return n, sorted(seen.values(), key=at)
B = dict(concurrent.futures.ThreadPoolExecutor(3).map(board, P))
for n, l in B.items():
    twice = [(a, b) for i, a in enumerate(l) for b in l[i + 1:] if at(b) - at(a) <= 300 and feed(a) != feed(b) and num(a) == num(b) and a["mode"] == b["mode"]]
    same = [(a, b) for a, b in twice if at(a) == at(b)]
    print(f"\n## {n}: {len(l)} {dict(collections.Counter(feed(x) for x in l))}; pairs within 5 min {len(twice)}, same minute {len(same)}")
    for k, c in collections.Counter((feed(a), a["displayName"], feed(b), b["displayName"]) for a, b in twice).most_common(8): print("  ", c, k)
    for a, b in twice[:3]: print("     e.g.", *[f"{feed(x)} {x['displayName']} to {x.get('headsign')} {x['place']['scheduledDeparture'][11:16]} {x['place']['name']}" for x in (a, b)], sep=" | ")
json.dump(B, open(out, "w"))
