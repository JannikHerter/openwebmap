#!/usr/bin/env python3
"""Compares transit-ask with MOTIS on the same feeds, journey by journey.

against.py ask <pack> <MOTIS url> <answers.jsonl> <first day, YYYY-MM-DD> <questions per kind> [kind …]
    asks MOTIS (stops from <pack>.stops.tsv) and keeps its answers: small, and good for every later version of the pack.
    URL `none`: only questions, to see how much they read
against.py check <transit-ask> <pack> <answers.jsonl>
    asks the pack the same. A journey is lost if ours has none that is as good or better, extra if MOTIS has none.
against.py pages <transit-ask> <pack> <answers.jsonl>
    five pages of three journeys, forwards and backwards, must give what one long question gives.

Kinds: soon near far abroad arrive before regional bike (default: all). `soon` is near and far on the first two days, the others are later. Half of the stops are any that has service, half are taken by how many
lines stop there; those with bikes start and end where a line takes them. ONLY: only stops whose id starts with it. TAG: prefix of the stop ids in MOTIS that the pack leaves out. SHOW: how many
differences per kind to print. AT: with delays, as of this time (like 2026-12-24T09:42:00Z), asking for the five hours after it; check then
needs LIVE, the file of `transit-live`. Stops are platforms: for a whole station the asker lists them."""
import collections, concurrent.futures, datetime, json, os, random, subprocess, sys, urllib.error, urllib.parse, urllib.request

TAG = os.environ.get("TAG", "")
KINDS = ["soon", "near", "far", "abroad", "arrive", "before", "regional", "bike"]
utc = datetime.timezone.utc
AT = os.environ.get("AT")
minute = lambda t: int(datetime.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()) // 60
text = lambda m: datetime.datetime.fromtimestamp(m * 60, utc).strftime("%Y-%m-%dT%H:%M:%SZ")
HOURS = 2
# the app's "regional only", and the same as nigiri's classes: no high-speed, long-distance or night trains, coaches, planes
REGIONAL = "REGIONAL_RAIL REGIONAL_FAST_RAIL SUBURBAN SUBWAY TRAM BUS FERRY FUNICULAR AERIAL_LIFT OTHER".split()
CLASSES = sum(1 << c for c in (6, 7, 8, 9, 10, 11, 13, 14, 15))


def motis(server, kind, q):
    if server == "none":
        return []
    late = kind == "before"
    a, b, t = TAG + q["from"], TAG + q["to"], q["time"] - late * HOURS * 60
    p = dict(fromPlace=a, toPlace=b, time=text(t), timetableView="true", searchWindow=HOURS * 3600, numItineraries=0,
             transitModes=",".join(REGIONAL) if kind == "regional" else "TRANSIT", directModes="", fastestDirectFactor=100,
             realtimeMode="REALTIME" if AT else "OFF", detailedLegs="false", timeout=20, arriveBy="true" if kind == "arrive" else "false")
    if kind == "bike":
        p["requireBikeTransport"] = "true"
    body = dict(fromOffsets=[dict(stopId=a, duration=0, mode="WALK")], toOffsets=[dict(stopId=b, duration=0, mode="WALK")])
    r = urllib.request.Request(f"{server}/api/v6/plan?{urllib.parse.urlencode(p)}", json.dumps(body).encode(), {"content-type": "application/json"})
    leg = lambda l: [l["mode"], l.get("tripId"), l["from"].get("stopId"), minute(l["startTime"]), l["to"].get("stopId"), minute(l["endTime"])]
    try:
        found = json.load(urllib.request.urlopen(r, timeout=90))["itineraries"]
    except urllib.error.HTTPError as e:
        print(kind, json.dumps(q), text(t), e.code, e.read()[:300], file=sys.stderr)
        return None
    return [[minute(i["startTime"]), minute(i["endTime"]), i["transfers"] + 1, [leg(l) for l in i["legs"]]] for i in found]


def questions(pack, first, each, kinds):
    rows = [l.rstrip("\n").split("\t") for l in open(pack + ".stops.tsv")]
    rows = [r for r in rows if r[1].startswith(os.environ.get("ONLY", ""))]
    feed = lambda s: s.split("_")[0]
    dice = random.Random(4711)
    midnight = int(datetime.datetime.fromisoformat(first + "T00:00:00+00:00").timestamp()) // 60
    for kind in kinds:
        # stop numbers follow a curve over the map, so close numbers are mostly close stops
        served = sorted((int(r[0]), r[1], int(r[4 if kind == "bike" else 3])) for r in rows)
        ids, weights = zip(*[(s[1], s[2]) for s in served if s[2]])
        for i in range(each):
            busy = i % 2 == 1
            pick = lambda: dice.choices(range(len(ids)), weights)[0] if busy else dice.randrange(len(ids))
            a = b = pick()
            while a == b or feed(ids[a]) == feed(ids[b]) and kind == "abroad":
                near = kind != "far" and kind != "abroad" and (kind != "soon" or i % 4 < 2)
                b = min(len(ids) - 1, max(0, a + dice.randrange(-3000, 3000))) if near else pick()
            # any day but the last ones, any time from the first buses until midnight
            days = [1, 2] if kind == "soon" else [7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 21, 25, 26, 29, 31, 40, 43]
            t = midnight + dice.choice(days) * 1440
            clock = t + dice.choice([4, 6, 7, 7, 9, 12, 15, 16, 18, 20, 22]) * 60 + dice.randrange(60)
            if AT:
                now = minute(AT)
                clock = now + dice.randrange(300)
            q = {"from": ids[a], "to": ids[b], "time": clock, "count": 10}
            if AT:
                q["now"] = now * 60_000
            if kind in ("arrive", "before"):
                q["when"] = kind
            if kind == "regional":
                q["classes"] = CLASSES
            if kind == "bike":
                q["able"] = 2
            yield kind, q


def ask(pack, server, out, first, each, *kinds):
    todo = list(questions(pack, first, int(each), kinds or KINDS))
    with concurrent.futures.ThreadPoolExecutor(int(os.environ.get("THREADS", 1))) as pool, open(out, "w") as f:
        for (kind, q), found in zip(todo, pool.map(lambda x: motis(server, *x), todo)):
            if found is not None:
                f.write(json.dumps({"kind": kind, "question": q, "journeys": found}) + "\n")
    print(len(todo), "questions asked")


def answers_to(program, pack, asked):
    live = ["--live", os.environ["LIVE"]] if "LIVE" in os.environ else []
    lines = "\n".join(map(json.dumps, asked))
    return map(json.loads, subprocess.run([program, pack, *live], input=lines, capture_output=True, text=True, check=True).stdout.splitlines())


def pages(program, pack, truth):
    asked = [json.loads(l) for l in open(truth)]
    key = lambda j: (j["departure"], j["arrival"], len(j["legs"]))
    for way in "after", "before":
        todo = [a["question"] | {"when": way, "count": 3} for a in asked if a["kind"] in ("near", "far")]
        found, at, wrong, late = [[] for _ in todo], [q["time"] for q in todo], 0, way == "before"
        for _ in range(5):
            for i, page in enumerate(answers_to(program, pack, [q | {"time": t} for q, t in zip(todo, at)])):
                found[i] += map(key, page["journeys"])
                at[i] = page["searched"][0] if late else page["searched"][1] + 1
        for q, part, end, whole in zip(todo, found, at, answers_to(program, pack, [q | {"count": 60} for q in todo])):
            low, high = whole["searched"]
            (low, high) = (max(low, end), high) if late else (low, min(high, end - 1))
            x, y = sorted(j for j in part if low <= j[0] <= high), sorted(j for j in map(key, whole["journeys"]) if low <= j[0] <= high)
            if x != y:
                wrong += 1
                print(way, json.dumps(q), "only in pages:", [j for j in x if j not in y], "only at once:", [j for j in y if j not in x])
        print(f"{way}: {wrong} of {len(todo)} questions differ, {sum(map(len, found))} journeys on their pages")


def check(program, pack, truth):
    asked = [json.loads(l) for l in open(truth)]
    answers = answers_to(program, pack, [a["question"] for a in asked])
    count, shown, size = collections.defaultdict(collections.Counter), collections.Counter(), collections.defaultdict(list)
    covers = lambda x, y: x[0] >= y[0] and x[1] <= y[1] and x[2] <= y[2]
    for a, answer in zip(asked, answers):
        kind, q, c = a["kind"], a["question"], count[a["kind"]]
        c["questions"] += 1
        if "journeys" not in answer:
            c["unknown stop"] += 1
            continue
        theirs = {tuple(j[:3]): j[3] for j in a["journeys"]}
        ours = {(j["departure"], j["arrival"], len(j["legs"])): j["legs"] for j in answer["journeys"]}
        low, high = answer["searched"]
        t = q["time"]
        # what both looked at
        if kind == "arrive":
            both = lambda j: t - HOURS * 60 <= j[1] < t and j[0] >= low
        elif kind == "before":
            both = lambda j: max(low, t - HOURS * 60) <= j[0] < t
        else:
            both = lambda j: t <= j[0] <= min(high, t + HOURS * 60 - 1)
        x, y = {j for j in ours if both(j)}, {j for j in theirs if both(j)}
        lost = sorted(j for j in y if not any(covers(o, j) for o in ours))
        extra = sorted(j for j in x if not any(covers(o, j) for o in theirs))
        # no journey on either side is no proof of anything
        c["with journeys"] += bool(x or y)
        c["same"] += bool(x or y) and not lost and not extra
        c["journeys"] += len(y)
        c["lost"] += len(lost)
        c["extra"] += len(extra)
        size[kind].append((answer["bytes"], answer["roundTrips"]))
        if (lost or extra) and shown[kind] < int(os.environ.get("SHOW", 3)):
            shown[kind] += 1
            local = lambda js: [(j[0] - t, j[1] - t, j[2]) for j in js]
            print(kind, json.dumps(q), text(t), "\n  lost", local(lost), "extra", local(extra), "both", local(sorted(x & y)))
            for j in lost[:1]:
                for l in theirs[j]:
                    print("    motis", l[0], l[1], l[2], l[3] - t, l[4], l[5] - t)
            for j in extra[:1]:
                for l in ours[j]:
                    print("    ours ", l["line"], l["trip"], l["from"], l["departure"] - t, l["to"], l["arrival"] - t)
    for kind, c in count.items():
        s = sorted(b for b, _ in size[kind])
        print(kind, dict(c), "kB p50", s[len(s) // 2] // 1000, "p95", s[len(s) * 95 // 100] // 1000, "round trips", max(r for _, r in size[kind]))
    print("together", dict(sum(count.values(), collections.Counter())))


{"ask": ask, "check": check, "pages": pages}[sys.argv[1]](*sys.argv[2:])
