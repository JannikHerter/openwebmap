#!/usr/bin/env python3
"""eurostar.py TODAY NEW: the Eurostars at Rotterdam: which copy, and where may people get on and off? And boards from around the station."""
import json, sys, urllib.parse, urllib.request, urllib.error
def get(port, path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=60))
    except urllib.error.HTTPError as e: return {}
W = dict(arriveBy="false", direction="LATER", n=1, window=79200)
for day in ("2027-01-05", "2027-01-10"):
    for name, port in (("today", sys.argv[1]), ("new", sys.argv[2])):
        l = [x for x in get(port, "v6/stoptimes", center="51.9242,4.4695", radius=400, time=day + "T03:00:00Z", **W).get("stopTimes", []) if "urostar" in (x.get("displayName", "") + x.get("agencyName", ""))]
        print("\n##", day, name, len(l))
        for x in l[:9]:
            t = get(port, "v6/trip", tripId=x["tripId"]).get("legs", []); s = [z for g in t for z in (g["from"], *g.get("intermediateStops", []), g["to"])]
            print("  ", x["tripId"], x.get("tripShortName"), x["place"]["stopId"], x["place"]["scheduledDeparture"][11:16], "|", *[f"{z['name']} {(z.get('scheduledArrival') or z.get('scheduledDeparture'))[11:16]} on:{(z.get('pickupType') or '-')[:3]} off:{(z.get('dropoffType') or '-')[:3]};" for z in s])
        for c in ("51.9249,4.4690", "51.9252,4.4689", "51.92495,4.46985", "51.92439,4.46922", "51.9244,4.4710"):
            for r in (150, 250): print("   board from", c, r, "m: Eurostars", sum("urostar" in (x.get("displayName", "") + x.get("agencyName", "")) for x in get(port, "v6/stoptimes", center=c, radius=r, time=day + "T03:00:00Z", **W).get("stopTimes", [])))
