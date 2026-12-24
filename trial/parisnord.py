#!/usr/bin/env python3
"""parisnord.py NEW: changes at Paris-Nord and Lille between SNCF's trains and the Eurostars of the Dutch file."""
import json, sys, urllib.parse, urllib.request
def get(path, **q): return json.load(urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[1]}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=60))
F = dict(Amiens="49.8907,2.3083", Creil="49.2639,2.4686", Compiegne="49.4217,2.8243", SaintQuentin="49.8397,3.3007", ParisNord="48.8809,2.3553", Lille="50.6366,3.0700")
G = dict(Rotterdam="51.9250,4.4692", Amsterdam="52.3791,4.9003")
def stop(c, feed):
    la, lo = map(float, c.split(",")); s = [x for x in get("v6/map/stops", min=f"{la-.004},{lo-.006}", max=f"{la+.004},{lo+.006}", grouped="false") if x["stopId"].startswith(feed)]
    s.sort(key=lambda x: abs(x["lat"] - la) + abs(x["lon"] - lo)); return s
F = {k: next(x["stopId"] for x in stop(v, "fr-sncf") if "Gare" in x["name"] or k[:4] in x["name"].replace("è", "e")) for k, v in F.items()}
G = {k: next(x["stopId"] for x in stop(v, "nl_") if "entraal" in x["name"]) for k, v in G.items()}; print(F, G)
def show(l): return " > ".join(f"{g.get('displayName') or g['mode']}[{(g.get('tripId') or '--').split('_')[2][:14] if g.get('tripId') else ''}] {g['from']['name'][:16]} {g['startTime'][11:16]}-{g['endTime'][11:16]} {g['to']['name'][:16]}" for g in l if g["mode"] != "WALK" or g["duration"] > 60)
for back in (False, True):
    for a, p in F.items():
        for b, q in G.items():
            r = get("v6/plan", fromPlace=q if back else p, toPlace=p if back else q, time="2027-01-05T07:00:00Z", numItineraries=5, maxTransfers=6, searchWindow=14400)
            its = r["itineraries"]; es = [i for i in its if any("urostar" in (l.get("displayName") or "") for l in i["legs"])]
            print(f"## {'to' if back else 'from'} {a} {'from' if back else 'to'} {b}: {len(its)}, with a Eurostar {len(es)}")
            for i in its[:4]: print("  ", i["startTime"][11:16], i["endTime"][11:16], f"{i['transfers']}x", show(i["legs"]))
for port_stop in ("48.8809,2.3553",):
    r = get("v6/stoptimes", center=port_stop, radius=400, time="2027-01-05T07:00:00Z", n=400, arriveBy="false", direction="LATER")
    seen = {}
    for x in r["stopTimes"]: seen.setdefault((x["place"]["stopId"].split("_")[0], x["place"]["name"], round(x["place"]["lat"], 4), round(x["place"]["lon"], 4)), []).append(x.get("displayName"))
    for k, v in sorted(seen.items()): print(k, len(v), sorted(set(map(str, v)))[:6])
