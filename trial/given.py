"""given.py QUESTIONS NOW_PORT GIVEN_PORT PAIRS CONFIG OUT.json ROUTED: each trip of today's list, does the new timetable have it (starting no
earlier, there no later)? If not, how much later is one there that starts no earlier? With ROUTED "true" as people on foot get their
trips (with the walks between stops), "false" as in a wheelchair. Same questions, same requests as europe.py."""
import concurrent.futures, datetime, json, re, sys, collections as C, statistics, urllib.parse
qf, pn, pg, pairs, cfg, answers, routed = sys.argv[1:]   # (europe.py has an `out` of its own)
sys.argv = ["europe.py", "/tmp/given", qf, "100000"]; src = open(__file__.replace("given.py", "europe.py")).read(); exec(src[:src.index("def ask(")])
ts = lambda s: int(datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())
hm = lambda t: f"{datetime.datetime.fromtimestamp(t, datetime.timezone.utc):%d. %H:%M}"
G = {}
for l in open(pairs):
    _, fid, a, b, s = l.rstrip("\n").split("\t"); G[f"{fid}_{a}", f"{fid}_{b}"] = int(s)
def plan(port, q, body, t=None):
    x = dict(q, useRoutedTransfers=routed);
    if t: x["time"] = datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for i in range(3):
        _, st, raw = get(f"http://127.0.0.1:{port}/api/v6/plan?{urllib.parse.urlencode(x)}", body)
        if st == 200: return json.loads(raw)["itineraries"]
    raise SystemExit(f"{port}: {st} {raw[:200]}")
def changes(i):
    """The changes of a trip: from, to, minutes between the two rides, minutes the file gives."""
    r = [l for l in i["legs"] if l["mode"] != "WALK" or l.get("tripId")]
    return [(x["to"]["name"], y["from"]["name"], (ts(y["startTime"]) - ts(x["endTime"])) // 60, G.get((x["to"].get("stopId"), y["from"].get("stopId")), 0) / 60, x.get("displayName") or x.get("routeShortName"), y.get("displayName") or y.get("routeShortName"), y.get("interlineWithPreviousLeg"), x["to"].get("stopId"), y["from"].get("stopId"), x.get("tripId"), y.get("tripId")) for x, y in zip(r, r[1:])]
def one(k):
    u, body = request(int(pn), qs[k], k.split("-")[0]); q = dict(urllib.parse.parse_qsl(u.split("?")[1], keep_blank_values=True))
    x, y = plan(pn, q, body), plan(pg, q, body); r = []
    for i in x:
        s, e = ts(i["startTime"]), ts(i["endTime"]); ok = lambda y: [ts(j["endTime"]) for j in y if ts(j["startTime"]) >= s]
        l = ok(y)
        if not l or min(l) > e: l += ok(plan(pg, dict(q, arriveBy="false"), body, s))
        r.append((s, e, min(l) if l else None, i["transfers"], [c for c in changes(i) if c[3] > c[2]], changes(i)))
    more = sum(not any(ts(i["startTime"]) >= ts(j["startTime"]) and ts(i["endTime"]) <= ts(j["endTime"]) for i in x) for j in y)
    return k, len(x), len(y), more, r
with concurrent.futures.ThreadPoolExecutor(4) as ex: R = list(ex.map(one, qs))
json.dump(R, open(answers, "w"), ensure_ascii=False)
print(f"{'set':22} questions, trips | later: trips (questions), minutes median/p90/most | none any more | later without a shorter change of the file's")
for s in dict.fromkeys(k.split("-")[0] for k in qs):
    r = [x for x in R if x[0].split("-")[0] == s]; t = [(x[0], *i) for x in r for i in x[4]]; late = [i for i in t if i[3] and i[3] > i[2]]; gone = [i for i in t if i[3] is None]
    m = sorted((i[3] - i[2]) // 60 for i in late); d = f"{statistics.median(m):.0f}/{m[int(.9 * len(m))]}/{m[-1]}" if m else "-"
    print(f"{s:22} {len(r):3}, {len(t):4} | {len(late):3} ({len({i[0] for i in late})}) {d:12} | {len(gone):3} | {sum(not i[5] for i in late + gone)}")
bad = sorted(((i[2] - i[1] if i[2] else 9e9), x[0], i) for x in R for i in x[4] if i[2] is None or i[2] > i[1]); print()
import random
random.seed(2); random.shuffle(bad)
for d, k, i in bad[:60]: print(f"{k} {hm(i[0])}-{hm(i[1])} -> {hm(i[2]) if i[2] else 'NONE'}: " + "; ".join(f"{c[4]} {c[0]} > {c[5]} {c[1]}: {c[2]} min, the file says {c[3]:.1f}" for c in (i[4] or i[5])))
