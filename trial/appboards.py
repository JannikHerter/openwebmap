#!/usr/bin/env python3
"""appboards.py PORT_A PORT_B OUT: the boards as both apps ask for them (150 m around a point, 12 rows), from two servers."""
import json, sys, urllib.parse, urllib.request
P = json.load(open(sys.argv[0].replace("appboards.py", "places-all.json")))
P.update({"Hannover Hbf": [52.3769, 9.7410], "Stuttgart Hbf": [48.7841, 9.1829], "Frankfurt Hbf": [50.1071, 8.6638], "Muenchen Hbf": [48.1402, 11.5600], "Essen Hbf": [51.4513, 7.0138], "Leipzig Hbf": [51.3455, 12.3821], "Basel SBB": [47.5476, 7.5896], "Freiburg Hbf": [47.9977, 7.8421],
  "Hamburg ZOB": [53.5517, 10.0118], "Koeln Flughafen": [50.8786, 7.1200], "Paris CDG": [49.0040, 2.5711], "Bruxelles Midi": [50.8357, 4.3363], "Nice Aeroport": [43.6653, 7.2150], "Aachen Westbf": [50.7805, 6.0707]})
def ask(port, p, n=12):
    q = dict(center=f"{p[0]},{p[1]}", radius="150", n=n, language="de", time="2027-01-05T09:00:00Z")
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/stoptimes?" + urllib.parse.urlencode(q), timeout=60) as f: return json.load(f)
    except Exception as e: return {"error": str(e), "stopTimes": [], "place": {}}
R = {}
for name, p in P.items():
    a, b = ask(sys.argv[1], p), ask(sys.argv[2], p); R[name] = [a, b]
    f = lambda r: [f"{x['place'].get('scheduledDeparture', '')[11:16]} {x.get('displayName')} {x.get('headsign')} @{x['place']['name']}" for x in r["stopTimes"]]
    x, y = f(a), f(b); print(f"{name}: '{a['place'].get('name')}' {len(x)} | '{b['place'].get('name')}' {len(y)}" + (" SAME" if x == y else ""))
    if x != y and x: print("    gone:", [i for i in x if i not in y][:4], "\n    new: ", [i for i in y if i not in x][:4])
json.dump(R, open(sys.argv[3], "w"))
