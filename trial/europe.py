#!/usr/bin/env python3
"""Sets with a name of their own ask in a special way: see request(). NAME=PORT=CGROUP@TIME asks at TIME (realtime).
Same questions to several MOTIS servers in turns, as our transit service asks them (stops within a walk as offsets).
  europe.py OUT QUESTIONS PER_SET NAME=PORT=CGROUP…    then every server alone with 4 clients
Prints times and the server's CPU per question; plans over 3 s count as "would be cut off" on production's slower cores."""
import concurrent.futures, datetime, json, math, os, statistics, sys, time, urllib.error, urllib.parse, urllib.request
out, qfile, per = sys.argv[1], sys.argv[2], int(sys.argv[3]); servers = [s.split("=", 2) for s in sys.argv[4:]]; os.makedirs(out, exist_ok=True)
def get(url, body=None, timeout=60):
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json"}), timeout=timeout) as f: raw, st = f.read(), f.status
    except urllib.error.HTTPError as e: raw, st = e.read(), e.code
    except OSError as e: raw, st = str(e).encode(), 0
    return time.perf_counter() - t, st, raw
def used(cg): return int(open(cg + "/cpu.stat").readline().split()[1]) / 1e6
def disk(when):   # what each server's cgroup holds, and what it has read from the disk since its start
    for name, port, cg in servers:
        m = dict(l.split() for l in open(cg + "/memory.stat")); M = lambda k: int(m.get(k, 0)) / 1048576
        try: io = sum(int(x[7:]) for l in open(cg + "/io.stat") for x in l.split() if x.startswith("rbytes=")) / 1048576
        except OSError: io = -1
        print(f"memory {when:22} {name:8} anon {M('anon'):5.0f} file {M('file'):5.0f} MiB, read from disk {io:7.0f} MiB, major faults {m.get('pgmajfault')}, refaults {m.get('workingset_refault_file')} pages", flush=True)
def dist(a, b): k = math.cos(math.radians(a[0])); return math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * k)
def stations(api, p, r=15000):   # park and ride: the nearest 40 stops with trains, by car
    dy = r / 111195; dx = dy / math.cos(math.radians(p[0]))
    _, st, raw = get(f"{api}/v6/map/stops?min={p[0]-dy},{p[1]-dx}&max={p[0]+dy},{p[1]+dx}&grouped=false&modes=REGIONAL_RAIL,SUBURBAN,HIGHSPEED_RAIL,LONG_DISTANCE")
    o = sorted((dist(p, (s["lat"], s["lon"])), s["stopId"]) for s in json.loads(raw)) if st == 200 else []
    return [dict(stopId=i, duration=int(d * 1.4 / 11 / 60 + 6) * 60, mode="CAR") for d, i in o if d <= r][:40]
def offsets(api, p, r=900):
    dy = r / 111195; dx = dy / math.cos(math.radians(p[0]))
    _, st, raw = get(f"{api}/v6/map/stops?min={p[0]-dy},{p[1]-dx}&max={p[0]+dy},{p[1]+dx}&grouped=false")
    o = [(dist(p, (s["lat"], s["lon"])), s["stopId"]) for s in json.loads(raw)] if st == 200 else []
    return [dict(stopId=i, duration=int(d * 1.3 / 1.2 / 60 + 1) * 60, mode="WALK") for d, i in sorted(o) if d <= r]
qs = {}; n = {}
for l in open(qfile):
    s, a, b, c, d, t, arr = l.split(); n[s] = n.get(s, 0) + 1
    if os.environ.get('TODAY'): now = int(time.time()) + 600; t = now + (int(t) - now) % 86400   # the next time it is that late: live data matters
    if n[s] <= per: qs[f"{s}-{n[s]:02}"] = ((float(a), float(b)), (float(c), float(d)), int(t), arr == "1")
def request(port, q, kind):
    api = f"http://127.0.0.1:{port}/api"; a, b, t, arr = q; walk = 2700 if kind == "walk" else 900
    x = dict(fromPlace=f"{a[0]},{a[1]}", toPlace=f"{b[0]},{b[1]}", arriveBy=str(arr).lower(), language="en", numItineraries="1" if kind == "one" else "5", searchWindow="1800" if kind == "one" else "3600", detailedTransfers="false", joinInterlinedLegs="false", directModes="",
             time=datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), maxPreTransitTime=str(walk), maxPostTransitTime=str(walk))
    if kind == "wheel": x["pedestrianProfile"] = "WHEELCHAIR"
    if kind == "via":   # a station about halfway
        m = stations(api, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), 25000)
        if m: x.update(via=m[0]["stopId"], viaMinimumStay="0")
    body = dict(fromOffsets=offsets(api, a, walk), toOffsets=offsets(api, b, walk))
    if kind == "ride": body["fromOffsets"] += stations(api, a); x["maxPreTransitTime"] = "2700"
    return f"{api}/v6/plan?{urllib.parse.urlencode(x)}", body
def ask(url, body, kind):   # "later": the list, then two pages in each direction, as the app's buttons do
    t, st, raw = get(url, body)
    if kind != "later" or st != 200: return t, st, raw
    pages = [json.loads(raw)]
    for c in ("nextPageCursor", "previousPageCursor"):
        p = pages[0]
        for _ in range(2):
            if not p.get(c): break
            t1, st, raw = get(url + "&pageCursor=" + urllib.parse.quote(p[c]), body); t = max(t, t1)
            if st != 200: return t, st, raw
            p = json.loads(raw); pages.append(p)
    return t, 200, json.dumps(dict(itineraries=[i for p in pages for i in p["itineraries"]], cursors=[(p.get("nextPageCursor"), p.get("previousPageCursor")) for p in pages])).encode()
req = {(s[0], k): request(s[1], q, k.split('-')[0]) for s in servers for k, q in qs.items()}
def clean(raw):
    try: j = json.loads(raw); j.pop("debugOutput", None); j.pop("requestParameters", None); return j
    except ValueError: return raw.decode(errors="replace")
res = {}; first = {}; order = list(qs); disk("after the start")
for warm in ((True, False) if os.environ.get('WARM', '1') == '1' else (False,)):   # the first round fills the page cache
    for i, k in enumerate(order):
        for s in servers[i % len(servers):] + servers[:i % len(servers)]:
            c = used(s[2]); t, st, raw = ask(*req[s[0], k], k.split('-')[0]); c = used(s[2]) - c
            if not warm: res[s[0], k] = (t, c, st, clean(raw))
            else: first[s[0], k] = t * 1000
    disk("after round " + ("1" if warm else "2"))
json.dump({f"{s} {k}": v for (s, k), v in res.items()}, open(out + "/answers.json", "w"))
def p(x, q): x = sorted(x); return x[min(len(x) - 1, int(q * len(x)))]
sets = list(dict.fromkeys(k.split("-")[0] for k in order))
for st in sets:
    for name, *_ in servers:
        for r, l in ("first round", [first[name, k] for k in order if (name, k) in first and k.startswith(st + "-")]), ("second", [res[name, k][0] * 1000 for k in order if k.startswith(st + "-")]):
            if l: print(f"one client {name:8} {st:5} {r:11} p50 {p(l,.5):6.0f} p95 {p(l,.95):6.0f} max {max(l):6.0f} ms")
print(f"{'one client':12} {'set':5}  n  found | time p50  p95  max ms | CPU p50  p95  sum ms | over 3 s | errors")
for st in sets:
    for name, *_ in servers:
        r = [res[name, k] for k in order if k.startswith(st + '-')]; f = sum(isinstance(x[3], dict) and bool(x[3].get("itineraries")) for x in r)
        t, c = [x[0] * 1000 for x in r], [x[1] * 1000 for x in r]
        print(f"{name:12} {st:5} {len(r):3} {f:4} | {p(t,.5):6.0f} {p(t,.95):6.0f} {max(t):6.0f} | {p(c,.5):6.0f} {p(c,.95):6.0f} {sum(c):8.0f} | {sum(x > 3000 for x in t):3} | {sum(x[2] != 200 for x in r)}")
x, y = servers[0][0], servers[1][0]
if x.split("-")[0] == y.split("-")[0]:   # the same timetable: where does the new one cost more?
    for st in sets:
        ks = [k for k in order if k.startswith(st + "-")]; m = sorted(((res[y, k][1] - res[x, k][1]) * 1000, res[y, k][1] / max(.001, res[x, k][1]), k) for k in ks)
        w = [z for z in m if z[0] > 50 and z[1] > 1.1]
        print(f"{st:8} {sum(res[x, k][3] == res[y, k][3] for k in ks)} of {len(ks)} the same, CPU {sum(res[y, k][1] for k in ks) / sum(res[x, k][1] for k in ks):.2f} times; more than 10 % and 50 ms dearer: {len(w)}" + "".join(f", {k} +{d:.0f} ms (x{q:.2f})" for d, q, k in w[::-1][:4]))
for a in range(len(servers)):
    for b in range(a + 1, len(servers)):
        x, y = servers[a][0], servers[b][0]
        if x.split("-")[0] == y.split("-")[0]: print(f"{x} / {y}: {sum(res[x, k][3] == res[y, k][3] for k in order)} of {len(order)} answers identical; differ: {[k for k in order if res[x, k][3] != res[y, k][3]][:8]}")
late = {s[0]: {} for s in servers}; disk("before four clients")
for name, port, cg in servers * int(os.environ.get('LOAD', '1')):
    c = used(cg); t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(4) as ex: r = list(ex.map(lambda k: (k, *get(*req[name, k])), order))
    el = time.perf_counter() - t0; t = [x[1] * 1000 for x in r]
    print(f"4 clients {name:12} p50 {p(t,.5):6.0f} p95 {p(t,.95):6.0f} max {max(t):6.0f} ms, over 3 s {sum(x > 3000 for x in t)}, all in {el:.1f} s, CPU {used(cg) - c:.1f} s, errors {sum(x[2] != 200 for x in r)}, same as alone {sum(clean(x[3]) == res[name, x[0]][3] for x in r)} of {len(r)}")
    for st in sets:
        l = [x[1] * 1000 for x in r if x[0].startswith(st + "-")]; print(f"   {name:9} {st:7} p50 {p(l,.5):6.0f} p95 {p(l,.95):6.0f} max {max(l):6.0f} ms")
    for z in r: late[name].setdefault(z[0], []).append(z[1] * 1000)
disk("at the end")
for name, l in late.items():   # is the slowest one the same every time?
    if l: print(f"slowest with 4 clients, {name}: " + "; ".join(f"{k} {'/'.join(f'{t:.0f}' for t in v)} (alone {res[name, k][0] * 1000:.0f})" for k, v in sorted(l.items(), key=lambda z: -max(z[1]))[:6]))
