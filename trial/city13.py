#!/usr/bin/env python3
"""The 608 from Allschwil: is it found with France, and from today's stop ids too?"""
import json, sys, urllib.parse, urllib.request
def get(port, path, **q): return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=60))
for name, port in (("today", sys.argv[1]), ("new", sys.argv[2])):
    near = sorted((s["stopId"], s["name"], round(s["lat"], 5), round(s["lon"], 5)) for s in get(port, "v6/map/stops", min="47.5520,7.5415", max="47.5545,7.5450", grouped="false")); print("==", name, near)
    ids = [s[0] for s in near]
    for f in ids:
        for to in ("47.62990,7.48085", "47.61320,7.52742"):
            r = get(port, "v6/plan", fromPlace=f, toPlace="ch_ch:1:sloid:1401300" if to.startswith("47.629") else "ch_ch:1:sloid:1401314", time="2027-01-05T11:01:00Z", numItineraries=5, directModes="", language="en", detailedTransfers="false")
            print("  ", f, "->", r["to"]["name"], [(i["startTime"][11:16], i["endTime"][11:16], "+".join(l.get("displayName", "") for l in i["legs"] if l["mode"] != "WALK")) for i in r["itineraries"]])

# city-13 itself, from the coordinates with the walks our service would give (a straight line times 1.3)
import subprocess, tempfile, os
with tempfile.TemporaryDirectory() as d:
    q = [[[[47.54990, 7.54479], [47.61320, 7.52742]], 1799751660 - 604800 * k + 600 * j] for k in (0, 1) for j in (0, 3, 6)]
    json.dump(q, open(d + "/q.json", "w"))
    for s in "123": subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "connections.py"), sys.argv[1], sys.argv[2], d + "/q.json", d + "/o.json", "9", s], check=True)
