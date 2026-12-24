#!/usr/bin/env python3
"""connections.py TODAY_PORT NEW_PORT borders.json OUT.json N: N trips between stops near the borders, asked as our service asks, today and with the
country: is every connection of today's list still there, or one as good (leaves no earlier, arrives no later, no more changes)?
One that isn't in the new list is asked for again at its own time. Half the questions start at a stop of a line that got another file's copy."""
import concurrent.futures as cf, collections, datetime as dt, json, math, os, random, subprocess, sys, urllib.parse, urllib.request
tp, np, bj, out, N, seed, *DAYS = sys.argv[1:]; random.seed(int(seed)); J = json.load(open(bj)); SAME = isinstance(J, list)   # a list of questions: part `seed` of 3
iso = lambda t: dt.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()
def get(port, path, body=None, **q):
    r = urllib.request.Request(f"http://127.0.0.1:{port}/api/{path}?{urllib.parse.urlencode(q, safe=',')}", data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(r, timeout=90) as f: return json.load(f)
def dist(a, b): return math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * math.cos(math.radians(a[0])))
def offsets(port, p, r=900):
    dy = r / 111195; dx = dy / math.cos(math.radians(p[0]))
    l = [(dist(p, (s["lat"], s["lon"])), s["stopId"]) for s in get(port, "v6/map/stops", min=f"{p[0]-dy},{p[1]-dx}", max=f"{p[0]+dy},{p[1]+dx}", grouped="false")]
    return [dict(stopId=i, duration=int(d * 1.3 / 1.2 / 60 + 1) * 60, mode="WALK") for d, i in sorted(l) if d <= r]
def plan(port, a, b, t, n=5):
    r = get(port, "v6/plan", dict(fromOffsets=offsets(port, a), toOffsets=offsets(port, b)), fromPlace="%s,%s" % a, toPlace="%s,%s" % b, language="en", numItineraries=n, searchWindow=3600, detailedTransfers="false", joinInterlinedLegs="false", directModes="", time=dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), maxPreTransitTime=900, maxPostTransitTime=900)
    o = []
    for i in r["itineraries"]:
        l = [x for x in i["legs"] if x["mode"] != "WALK"]
        o.append((iso(i["startTime"]) // 60, iso(i["endTime"]) // 60, i["transfers"],   # (a through train under another number is no change)
             "+".join(f"{x.get('displayName')}" for x in l), [(x.get("displayName"), x["from"]["name"], x["startTime"][11:16], x["to"]["name"], x["endTime"][11:16], x["tripId"].split("_")[2], bool(x.get("interlineWithPreviousLeg"))) for x in l]))
    return o
if not SAME: Z = [tuple(p) for p in J["zone"]]; R = [tuple(p) for p in J["replaced"]]
def question():
    a = random.choice(R if random.random() < .5 else Z); c = [b for b in Z if 2000 < dist(a, b) < 40000]
    if not c: return question()
    b = random.choice(c); day = random.choice(DAYS or J["days"]); h = random.uniform(5, 21)
    return (a, b) if random.random() < .5 else (b, a), dt.datetime.fromisoformat(day + "T00:00:00+00:00").timestamp() + h * 3600
Q = [((tuple(a), tuple(b)), t) for (a, b), t in J[int(seed) - 1::3]] if SAME else [question() for _ in range(int(N))]
good = lambda t, l, s: any(n[0] >= t[0] - s and n[1] <= t[1] + s and n[2] <= t[2] for n in l)
def one(q):
    (a, b), t = q
    try: A, B = plan(tp, a, b, t), plan(np, a, b, t)
    except Exception as e: return dict(q=q, error=repr(e)[:200])
    r = dict(q=q, today=len(A), new=len(B), better=sum(not good(x, A, 0) for x in B), lost=[])
    for x in A:
        if good(x, B, 0): continue
        more = plan(np, a, b, (x[0] - 3) * 60, 10)
        if good(x, more, 0): continue
        r["lost"].append(dict(trip=x, within=next((s for s in (1, 2, 3, 5, 10) if good(x, B + more, s)), None), instead=sorted(B + more, key=lambda n: abs(n[0] - x[0]) + abs(n[1] - x[1]))[:2]))
    return r
T0 = __import__("time").time(); res = []
for r in cf.ThreadPoolExecutor(4).map(one, Q):
    res.append(r)
    if len(res) % 100 == 0: print(f"[{__import__('time').time() - T0:.0f} s] {len(res)}", file=sys.stderr, flush=True)
json.dump(res, open(out, "w"))
ok = [r for r in res if "error" not in r]; L = [(r["q"], l) for r in ok for l in r["lost"]]
print(f"{len(res)} questions, errors {len(res) - len(ok)}, with an answer today {sum(r['today'] > 0 for r in ok)}, only with the country {sum(not r['today'] and r['new'] > 0 for r in ok)}, only today {sum(r['today'] > 0 and not r['new'] for r in ok)}")
print(f"today's connections {sum(r['today'] for r in ok)}; not there nor one as good: {len(L)}; of those one as good within 1/2/3/5/10 min: {dict(collections.Counter(l['within'] for _, l in L))}; connections of the new lists that beat today's: {sum(r['better'] for r in ok)}")
C = collections.Counter(n for _, l in L if l["within"] is None or l["within"] > 2 for n in set(l["trip"][3].split("+"))); print("lines in the ones lost by over 2 min:", C.most_common(40))
h = lambda m: dt.datetime.fromtimestamp(m * 60, dt.timezone.utc).strftime("%d. %H:%M")
for q, l in sorted(L, key=lambda z: -(z[1]["within"] or 99))[:80]:
    t = l["trip"]; print(f"  within {l['within']}: {h(t[0])}-{h(t[1])} {t[2]}x {t[4]}\n       instead: {[(h(n[0]), h(n[1]), n[2], n[3]) for n in l['instead']]}  {q}")
