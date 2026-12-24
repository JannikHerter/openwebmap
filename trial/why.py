#!/usr/bin/env python3
"""why.py TODAY NEW FASTER_NEW|- q-why.json OUT: for every connection of today's that has none as good with the country: are its trips still there at the same
minutes, is each change still possible, and is it found when asked for with no more changes, or with the other search algorithm?"""
import datetime as dt, importlib.util, json, sys, os, urllib.error
tp, np, fp, qj, out = sys.argv[1:]
argv, sys.argv = sys.argv, ["x", tp, np, qj, "/dev/null", "0", "1"]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "connections.py")).read().split("\ngood = lambda")[0]
exec(src.replace("Q = [", "Q = 0 and ["))
def ask(port, a, b, t, n=10, **k):
    r = get(port, "v6/plan", dict(fromOffsets=offsets(port, a), toOffsets=offsets(port, b)), **dict(fromPlace="%s,%s" % tuple(a), toPlace="%s,%s" % tuple(b), language="en", numItineraries=n, searchWindow=3600, detailedTransfers="false", joinInterlinedLegs="false", directModes="", time=dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), maxPreTransitTime=900, maxPostTransitTime=900) | k)
    return r["itineraries"]
rides = lambda i: [l for l in i["legs"] if l["mode"] != "WALK"]; key = lambda i: (iso(i["startTime"]) // 60, iso(i["endTime"]) // 60, len(rides(i)) - 1)
as_good = lambda x, l: any(k[0] >= x[0] and k[1] <= x[1] and k[2] <= x[2] for k in map(key, l))
hm = lambda t: t[11:16]; R = []
def trip(port, i):
    try: g = get(port, "v6/trip", tripId=i)["legs"]
    except urllib.error.HTTPError: return None
    return [s for l in g for s in (l["from"], *l.get("intermediateStops", []), l["to"])]
for (((a, b), t), x, within) in json.load(open(qj)):
    A = ask(tp, a, b, (x[0] - 3) * 60); it = next((i for i in A if key(i) == tuple(x[:3]) and [l.get("displayName") for l in rides(i)] == [z[0] for z in x[4]]), None)
    print(f"\n== within {within}: {hm(dt.datetime.fromtimestamp(x[0]*60, dt.timezone.utc).isoformat())}-{hm(dt.datetime.fromtimestamp(x[1]*60, dt.timezone.utc).isoformat())} {x[2]}x", " + ".join(f"{z[0]}/{z[5]}" for z in x[4]), a, b, dt.date.fromtimestamp(t))
    if not it: print("   not in today's list again"); continue
    found = {}
    for name, port in (("new", np), ("faster", fp)):
        if port == "-": continue
        for v, k in (("same", {}), ("no more changes", dict(maxTransfers=x[2])), ("raptor", dict(algorithm="RAPTOR")), ("raptor, no more changes", dict(algorithm="RAPTOR", maxTransfers=x[2]))):
            try: found[name + ", " + v] = as_good(x, ask(port, a, b, (x[0] - 3) * 60, **k))
            except Exception as e: found[name + ", " + v] = repr(e)[:60]
    print("   as good found:", found); legs = rides(it)
    W = [(l["mode"], l["from"].get("stopId"), l["to"].get("stopId"), round(l["duration"] / 60)) for l in it["legs"] if l["mode"] == "WALK"]; print("   walks today:", W)
    for l in legs:
        s = trip(np, l["tripId"]); f, g = l["from"], l["to"]
        there = "TRIP GONE" if s is None else "same" if any(z["stopId"] == f["stopId"] and z.get("departure") == f["departure"] for z in s) and any(z["stopId"] == g["stopId"] and z.get("arrival") == g["arrival"] for z in s) else ("DIFFERENT", [(z["stopId"], z["name"], z.get("arrival", "")[11:16], z.get("departure", "")[11:16]) for z in s][:40])
        print("  ", l.get("displayName"), l["tripId"], f["stopId"], hm(l["startTime"]), g["stopId"], hm(l["endTime"]), "->", there)
    for l, m in zip(legs, legs[1:]):
        T = {}
        for name, port in (("today", tp), ("new", np)):
            try: d = get(port, "debug/transfers", id=l["to"]["stopId"]); T[name] = next((z.get("default") for z in d.get("transfers", []) if z["to"]["stopId"] == m["from"]["stopId"]), "none") if l["to"]["stopId"] != m["from"]["stopId"] else "same stop"
            except Exception as e: T[name] = repr(e)[:80]
        print("   change", l["to"]["stopId"], "->", m["from"]["stopId"], f"{(iso(m['startTime']) - iso(l['endTime'])) // 60:.0f} min there,", T)
    ends = {}
    for name, port in (("today", tp), ("new", np)): ends[name] = [next((o["duration"] for o in offsets(port, p) if o["stopId"] == s), None) for p, s in ((a, legs[0]["from"]["stopId"]), (b, legs[-1]["to"]["stopId"]))]
    print("   walk to the first and from the last stop:", ends)
