#!/usr/bin/env python3
"""Asks MOTIS the questions of `transit-lab ask` and compares journey by journey.
usage: compare.py <server> <feed tag> <YYYY-MM-DD> < answers"""
import collections, datetime, json, sys, urllib.parse, urllib.request

server, tag, day = sys.argv[1:4]
midnight = datetime.datetime.fromisoformat(day + "T00:00:00+00:00")
minute = lambda t: round((datetime.datetime.fromisoformat(t.replace("Z", "+00:00")) - midnight).total_seconds() / 60)


def ask(a, b):
    q = dict(fromPlace=f"{tag}_{a}", toPlace=f"{tag}_{b}", time=f"{day}T07:00:00Z", timetableView="true",
             searchWindow=7200, numItineraries=0, transitModes="TRANSIT", directModes="", fastestDirectFactor=100,
             realtimeMode="OFF", detailedLegs="false", timeout=20)
    body = dict(fromOffsets=[dict(stopId=f"{tag}_{a}", duration=0, mode="WALK")],
                toOffsets=[dict(stopId=f"{tag}_{b}", duration=0, mode="WALK")])
    r = urllib.request.Request(f"{server}/api/v6/plan?{urllib.parse.urlencode(q)}", json.dumps(body).encode(),
                               {"content-type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=60))


count = collections.Counter()
shown = 0
for line in sys.stdin:
    kind, a, b, ours = line.rstrip("\n").split("\t")
    ours = {tuple(map(int, j.split(","))) for j in ours.split(";") if j}
    answer = ask(a, b)
    legs = {}
    for i in answer["itineraries"]:
        k = (minute(i["startTime"]), minute(i["endTime"]), i["transfers"] + 1)
        if 420 <= k[0] < 540:
            legs[k] = i
    theirs = set(legs)
    covers = lambda x, y: x[0] >= y[0] and x[1] <= y[1] and x[2] <= y[2]
    lost = {j for j in theirs if not any(covers(o, j) for o in ours)}
    extra = {j for j in ours if not any(covers(t, j) for t in theirs)}
    count["questions"] += 1
    count["same"] += ours == theirs
    count["journeys"] += len(theirs)
    count["lost"] += len(lost)
    count["better or more"] += len(extra)
    if ours != theirs and shown < 12:
        shown += 1
        print(kind, a, b, "\n   lost", sorted(lost), "\n   extra", sorted(extra))
        for j in sorted(lost)[:1]:
            for l in legs[j]["legs"]:
                print("     ", l["mode"], l.get("tripId"), l["from"].get("stopId"), l["startTime"], l["to"].get("stopId"), l["endTime"])
print(dict(count))
