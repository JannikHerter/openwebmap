#!/usr/bin/env python3
"""Asks transit-ask and MOTIS the same questions and compares journey by journey.

against.py <transit-ask> <pack> <MOTIS url> <day, YYYY-MM-DD> <questions per kind> [kind …]
A journey counts as lost or extra if the other side has none that is as good or better. Kinds: after arrive before regional bike wheelchair (default: all). TAG: prefix of the stop ids in MOTIS (`nl_`; empty when the pack's ids
have it already). ONLY: only stops whose id starts with it. PAIRS: file with "from<TAB>to" stop ids instead of random pairs. HOUR: 7."""
import collections, datetime, json, os, random, subprocess, sys, urllib.parse, urllib.request

program, pack, server, day, each = sys.argv[1:6]
kinds = sys.argv[6:] or ["after", "arrive", "before", "regional", "bike", "wheelchair"]
tag, only = os.environ.get("TAG", ""), os.environ.get("ONLY", "")
utc = datetime.timezone.utc
midnight = int(datetime.datetime.fromisoformat(day + "T00:00:00+00:00").timestamp()) // 60
minute = lambda t: int(datetime.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()) // 60
text = lambda m: datetime.datetime.fromtimestamp(m * 60, utc).strftime("%Y-%m-%dT%H:%M:%SZ")
hours = 2
# classes as nigiri numbers them; the app's "regional only": no high-speed, long-distance, coach, night trains or planes
REGIONAL = ["REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN", "SUBWAY", "TRAM", "BUS", "FERRY", "FUNICULAR", "AERIAL_LIFT", "OTHER"]
CLASSES = sum(1 << c for c in (6, 7, 8, 9, 10, 11, 13, 14, 15))


def motis(kind, a, b, t):
    q = dict(fromPlace=tag + a, toPlace=tag + b, time=text(t), timetableView="true", searchWindow=hours * 3600, numItineraries=0,
             transitModes=",".join(REGIONAL) if kind == "regional" else "TRANSIT", directModes="", fastestDirectFactor=100,
             realtimeMode="OFF", detailedLegs="false", timeout=20, arriveBy="true" if kind == "arrive" else "false")
    if kind == "bike":
        q["requireBikeTransport"] = "true"
    body = dict(fromOffsets=[dict(stopId=tag + a, duration=0, mode="WALK")], toOffsets=[dict(stopId=tag + b, duration=0, mode="WALK")])
    r = urllib.request.Request(f"{server}/api/v6/plan?{urllib.parse.urlencode(q)}", json.dumps(body).encode(), {"content-type": "application/json"})
    out = {}
    for i in json.load(urllib.request.urlopen(r, timeout=60))["itineraries"]:
        out[minute(i["startTime"]), minute(i["endTime"]), i["transfers"] + 1] = i
    return out


def main():
    dice = random.Random(4711)
    rows = [l.rstrip("\n").split("\t") for l in open(pack + ".stops.tsv")]
    stops = [r[1] for r in rows if r[-1] != "0"]
    stops = sorted(s for s in stops if s.startswith(only))
    pairs = [l.rstrip("\n").split("\t")[:2] for l in open(os.environ["PAIRS"])] if "PAIRS" in os.environ else None
    start = midnight + int(os.environ.get("HOUR", 7)) * 60
    questions = []
    for kind in kinds:
        for i in range(int(each)):
            a, b = dice.choice(pairs) if pairs else (dice.choice(stops), dice.choice(stops))
            q = {"from": a, "to": b, "time": start, "count": 10}
            if kind in ("arrive", "before"):
                q |= {"time": start + 12 * 60 - 60, "when": kind}
            if kind == "regional":
                q["classes"] = CLASSES
            if kind in ("bike", "wheelchair"):
                q["able"] = {"wheelchair": 1, "bike": 2}[kind]
            questions.append((kind, q))
    lines = "\n".join(json.dumps(q) for _, q in questions)
    answers = subprocess.run([program, pack], input=lines, capture_output=True, text=True, check=True).stdout.splitlines()
    count, shown = collections.defaultdict(collections.Counter), collections.Counter()
    for (kind, q), answer in zip(questions, map(json.loads, answers)):
        ours = {(j["departure"], j["arrival"], len(j["legs"])): j for j in answer["journeys"]}
        low, high = answer["searched"]
        t, c = q["time"], count[kind]
        # what both looked at
        if kind == "arrive":
            both = lambda j: j[1] >= t - hours * 60 and j[1] < t and j[0] >= low
            theirs = motis(kind, q["from"], q["to"], t)
        elif kind == "before":
            both = lambda j: low <= j[0] <= high and j[0] >= t - hours * 60
            theirs = motis(kind, q["from"], q["to"], t - hours * 60)
        else:
            both = lambda j: j[0] <= high and j[0] < t + hours * 60
            theirs = motis(kind, q["from"], q["to"], t)
        x, y = {j for j in ours if both(j)}, {j for j in theirs if both(j)}
        covers = lambda x, y: x[0] >= y[0] and x[1] <= y[1] and x[2] <= y[2]
        lost = sorted(j for j in y if not any(covers(o, j) for o in ours))
        extra = sorted(j for j in x if not any(covers(o, j) for o in theirs))
        c["questions"] += 1
        c["same"] += not lost and not extra
        c["journeys"] += len(y)
        c["none"] += not y
        c["lost"] += len(lost)
        c["extra"] += len(extra)
        c["kB"] += answer["bytes"] / 1000 / int(each)
        if (lost or extra) and shown[kind] < int(os.environ.get("SHOW", 3)):
            shown[kind] += 1
            local = lambda js: [(d - midnight, a - midnight, n) for d, a, n in js]
            print(kind, q["from"], "->", q["to"], "lost", local(lost), "extra", local(extra), "both", local(sorted(x & y)))
            for j in lost[:1]:
                for l in theirs[j]["legs"]:
                    print("   motis", l["mode"], l.get("tripId"), l["from"].get("stopId"), l["startTime"], l["to"].get("stopId"), l["endTime"])
            for j in extra[:1]:
                for l in ours[j]["legs"]:
                    print("   ours ", l["line"], l["trip"], l["from"], text(l["departure"]), l["to"], text(l["arrival"]))
    for kind, c in count.items():
        print(kind, {k: round(v) for k, v in c.items()})


main()
