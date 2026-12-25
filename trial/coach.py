import json, sys, urllib.parse, urllib.request
port = sys.argv[1]
def get(path, **q):
    try: return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", timeout=120))
    except urllib.error.HTTPError as e: return {"error": e.read()[:200].decode()}
def show(r):
    if "error" in r: print("  ", r); return
    for i in r["itineraries"]:
        print("  ", i["startTime"][5:16], i["endTime"][5:16], i["transfers"], " > ".join(f"{l.get('displayName') or l['mode']} ({l.get('tripId', '')[15:24]}) {l['from']['name'][:14]} {l['startTime'][11:16]}-{l['to']['name'][:14]} {l['endTime'][11:16]}" for l in i["legs"] if l["mode"] != "WALK")[:420])
A, V, B = "eu-flixbus_dcbdbe76-9603-11e6-9066-549f350fcb0c", "eu-flixbus_dcbdc34e-9603-11e6-9066-549f350fcb0c", "eu-flixbus_dcbc32c3-9603-11e6-9066-549f350fcb0c"
for name, a, b, t in (("Zagreb to Berlin", A, B, "15:00"), ("Zagreb to Vienna", A, V, "15:00"), ("Vienna to Berlin", V, B, "21:00"), ("doors", "45.80527,15.98805", "52.51968,13.42084", "15:00")):
    for more in ({}, {"maxTransfers": 1}):
        print(name, more); show(get("v6/plan", fromPlace=a, toPlace=b, time=f"2026-12-30T{t}:00Z", numItineraries=8, searchWindow=7200, directModes="", detailedTransfers="false", **more))
