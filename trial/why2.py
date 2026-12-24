#!/usr/bin/env python3
"""why2.py TODAY NEW q-why.json: the connections neither algorithm finds, in parts: which ride or change is it?"""
import datetime as dt, json, os, sys
tp, np, qj = sys.argv[1:]; argv = sys.argv; sys.argv = ["x", tp, np, qj, "/dev/null", "0", "1"]
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "connections.py")).read().split("\ngood = lambda")[0].replace("Q = [", "Q = 0 and ["))
Z = lambda t: dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"); hm = lambda t: t[11:16]
rides = lambda i: [l for l in i["legs"] if l["mode"] != "WALK"]; key = lambda i: (iso(i["startTime"]) // 60, iso(i["endTime"]) // 60, len(rides(i)) - 1)
def ask(port, a, b, t, body=True, n=10, **k):
    q = dict(fromPlace=a if isinstance(a, str) else "%s,%s" % tuple(a), toPlace=b if isinstance(b, str) else "%s,%s" % tuple(b), language="en", numItineraries=n, searchWindow=3600, detailedTransfers="false", joinInterlinedLegs="false", directModes="", time=Z(t), algorithm="RAPTOR") | k
    return get(port, "v6/plan", dict(fromOffsets=offsets(port, a), toOffsets=offsets(port, b)) if body else None, **(q | dict(maxPreTransitTime=900, maxPostTransitTime=900)))["itineraries"]
show = lambda i: f"{hm(i['startTime'])}-{hm(i['endTime'])} {len(rides(i))-1}x " + " + ".join(f"{l.get('displayName')}/{l['tripId'].split('_')[2]} {l['from']['stopId']} {hm(l['startTime'])}-{hm(l['endTime'])} {l['to']['stopId']}" for l in rides(i))
for ((a, b), t), x, within in json.load(open(qj)):
    if any(z[0] == "D" and z[5] == "de" for z in x[4]): continue
    it = next((i for i in ask(tp, a, b, (x[0] - 3) * 60, algorithm="PONG") if key(i) == tuple(x[:3]) and [l.get("displayName") for l in rides(i)] == [z[0] for z in x[4]]), None)
    if not it: print("\n== not again", x[4]); continue
    new = ask(np, a, b, (x[0] - 3) * 60)
    if any(k[0] >= x[0] and k[1] <= x[1] and k[2] <= x[2] for k in map(key, new)): continue
    print("\n==", show(it)); L = rides(it)
    print("   today, RAPTOR:", *[show(i) for i in ask(tp, a, b, (x[0] - 3) * 60)][:12], sep="\n      ")
    print("   new, RAPTOR:", *[show(i) for i in new][:12], sep="\n      ")
    for m in range(len(L)):
        for k in range(m, len(L)):
            f, g = L[m]["from"]["stopId"], L[k]["to"]["stopId"]; r = []
            for port in (tp, np):
                o = [key(i) for i in ask(port, f, g, iso(L[m]["startTime"]) - 60, body=False, maxTransfers=k - m, n=5)]
                r.append(any(z[0] >= iso(L[m]["startTime"]) // 60 - 1 and z[1] <= iso(L[k]["endTime"]) // 60 and z[2] <= k - m for z in o))
            print("   rides", m + 1, "to", k + 1, "by stop ids: today", r[0], "new", r[1])
    for l in L:
        for name, port in (("today", tp), ("new", np)):
            s = [y for y in get(port, "v6/stoptimes", stopId=l["from"]["stopId"], radius=300, time=Z(iso(l["startTime"]) - 60), arriveBy="false", direction="LATER", n=1, window=120)["stopTimes"] if y.get("displayName", "").strip("0") == l.get("displayName", "").strip("0") or y["tripId"] == l["tripId"]]
            print("   board", name, l["displayName"], hm(l["startTime"]), [(y["tripId"], y["place"]["stopId"], hm(y["place"]["scheduledDeparture"]), y["place"].get("pickupType"), y["place"].get("dropoffType")) for y in s][:5])
