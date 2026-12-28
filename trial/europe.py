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
    if os.environ.get('BASE'): t = int(os.environ['BASE']) + int(t) % 28800   # the eight hours the saved live data is about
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
if os.environ.get("MARKS"):   # the first search of each walking profile and direction computes something once: maybe minutes
    first = {}
    for k, q in qs.items(): first.setdefault((k.startswith("wheel"), q[3]), k)
    for k in first.values():
        for s in servers: t, st, raw = get(*req[s[0], k], timeout=900); print(f"first: {s[0]} {k} {t:.1f} s, status {st}", flush=True)
if os.environ.get("PAGES"):   # instead: the first two pages against the search's direction ("earlier" for depart-at), each as a question of its own
    old, req, keys = req, {}, []
    for tt in dict.fromkeys(s[0].split("-")[0] for s in servers):
        same = [s[0] for s in servers if s[0].split("-")[0] == tt]
        for k, q in qs.items():
            url, body = old[same[0], k]; c = None
            for i in (1, 2):
                _, st, raw = get(url + (f"&pageCursor={urllib.parse.quote(c)}" if c else ""), body)
                c = json.loads(raw).get("nextPageCursor" if q[3] else "previousPageCursor") if st == 200 else None
                if not c: break
                for s in same: u = old[s, k][0]; req[s, f"{k}/{i}"] = (f"{u}&pageCursor={urllib.parse.quote(c)}", old[s, k][1])
                keys.append(f"{k}/{i}")
    qs = {k: None for k in dict.fromkeys(keys) if all((s[0], k) in req for s in servers)}
    print(len(qs), "pages")
def clean(raw):
    try: j = json.loads(raw); j.pop("debugOutput", None); j.pop("requestParameters", None); return j
    except ValueError: return raw.decode(errors="replace")
if os.environ.get("REASK"):   # only these, again and again: does each server give both answers, as the live data comes in?
    import hashlib
    seen = {}; kept = {}
    for r in range(int(os.environ.get("ROUNDS", "12"))):
        for k in os.environ["REASK"].split(","):
            for s in servers:
                j = clean(ask(*req[s[0], k], "")[2]); h = hashlib.sha1(json.dumps(j, sort_keys=True).encode()).hexdigest()[:6]
                trips = " ".join(f"{i['startTime'][11:16]}-{i['endTime'][11:16]}/{i['transfers']}" for i in j["itineraries"]); live = sum(l.get("realTime", False) for i in j["itineraries"] for l in i["legs"])
                kept[f'{k} {h}'] = j; seen.setdefault(k, {}).setdefault((h, trips, live), []).append(f"{s[0][3:]}@{r}")
        time.sleep(20)
    json.dump(kept, open(out + "/kept.json", "w"))
    for k, v in seen.items():
        print("==", k)
        for (h, trips, live), who in v.items(): print("  ", h, "live legs", live, "|", trips, "|", " ".join(who))
    sys.exit()
if os.environ.get("WORK"):   # every question on its own: how much the search did (its own counters) and the CPU, the least of 5 turns; then perf's samples of the short ones
    import collections, subprocess
    order = list(qs); W = {}; answers = {}
    for turn in range(int(os.environ.get("TURNS", "6"))):
        for k in order:
            for s in (servers[turn % len(servers):] + servers[:turn % len(servers)]):
                c = used(s[2]); r = ask(*req[s[0], k], k.split("-")[0]); c = (used(s[2]) - c) * 1000
                e = W.setdefault(k, {}).setdefault(s[0], {"cpu": []})
                if turn: e["cpu"].append(round(c, 2))
                else:
                    try: j = json.loads(r[2]); e["stats"] = {a: b for a, b in (j.pop("debugOutput", None) or {}).items() if b}; answers[f"{s[0]} {k}"] = j
                    except (ValueError, AttributeError): e["stats"] = {}
        print("turn", turn, flush=True)
    json.dump(W, open(out + "/work.json", "w")); json.dump(answers, open(out + "/answers.json", "w"))
    if os.environ.get("PERF") == "0": sys.exit()
    short = sorted(order, key=lambda k: min(W[k][servers[0][0]]["cpu"]))[:len(order) // 3]
    for turn in range(4):
        for s in servers[::-1] if turn % 2 else servers:
            f = f"{out}/short.{s[0]}.{turn}"; pid = subprocess.run(["docker", "inspect", "-f", "{{.State.Pid}}", s[0]], capture_output=True, text=True).stdout.strip()
            perf = subprocess.Popen(["sudo", "perf", "record", "-q", "-F", "1999", "-e", "cpu-clock", "-p", pid, "-o", f + ".data"], stderr=subprocess.DEVNULL); time.sleep(1); c = used(s[2])
            for _ in range(3):
                for k in short: ask(*req[s[0], k], k.split("-")[0])
            c = used(s[2]) - c; subprocess.run(["sudo", "pkill", "-INT", "-x", "perf"]); perf.wait()
            subprocess.run(f"sudo perf script -i {f}.data -F ip,sym 2>/dev/null | sed 's/^ *//' | sort | uniq -c | sort -rn >{f}.ips; sudo rm {f}.data", shell=True)
            print(f"short turn {turn} {s[0]:8} {len(short)} questions, CPU {c * 1000:.0f} ms", flush=True)
    sys.exit()
if os.environ.get("REPLAY"):   # where does the time go? perf's samples of every server for the same questions, asked one at a time: OUT/<set>.<server>.<turn>.ips
    import collections, signal, subprocess
    group = lambda k: "later" if k.startswith("later") else "far"
    order = list(qs); docker = lambda n: subprocess.run(["docker", "inspect", "-f", "{{.State.Pid}}", n], capture_output=True, text=True).stdout.strip()
    for s in servers:
        for k in order: ask(*req[s[0], k], k.split("-")[0])
    for g in dict.fromkeys(map(group, order)):
        ks = [k for k in order if group(k) == g]
        for turn in range(4):
            for s in servers[::-1] if turn % 2 else servers:
                f = f"{out}/{g}.{s[0]}.{turn}"
                perf = subprocess.Popen(["sudo", "perf", "record", "-q", "-F", "1999", "-e", "cpu-clock", "-p", docker(s[0]), "-o", f + ".data"], stderr=subprocess.DEVNULL); time.sleep(1)
                c = used(s[2]); t = time.perf_counter(); stats = collections.Counter(); size = 0
                for k in ks:
                    r = ask(*req[s[0], k], k.split("-")[0]); size += len(r[2])
                    if g == "far":
                        for a, b in json.loads(r[2]).get("debugOutput", {}).items():
                            if isinstance(b, (int, float)): stats[a] += b
                c = used(s[2]) - c; t = time.perf_counter() - t
                subprocess.run(["sudo", "pkill", "-INT", "-x", "perf"]); perf.wait()
                subprocess.run(f"sudo perf script -i {f}.data -F ip,sym 2>/dev/null | sed 's/^ *//' | sort | uniq -c | sort -rn >{f}.ips; sudo rm {f}.data", shell=True)
                print(f"{g} turn {turn} {s[0]:8} {len(ks)} questions, CPU {c * 1000:.0f} ms, time {t * 1000:.0f} ms, {sum(int(l.split()[0]) for l in open(f + '.ips'))} samples, {size} bytes", dict(stats) if turn == 0 else "", flush=True)
    sys.exit()
res = {}; order = list(qs)
for warm in ((True, False) if os.environ.get('WARM', '1') == '1' else (False,)):   # the first round fills the page cache
    for i, k in enumerate(order):
        for s in servers[i % len(servers):] + servers[:i % len(servers)]:
            c = used(s[2]); t, st, raw = ask(*req[s[0], k], k.split('-')[0]); c = used(s[2]) - c
            if not warm: res[s[0], k] = (t, c, st, clean(raw))
json.dump({f"{s} {k}": v for (s, k), v in res.items()}, open(out + "/answers.json", "w"))
def p(x, q): x = sorted(x); return x[min(len(x) - 1, int(q * len(x)))]
sets = list(dict.fromkeys(k.split("-")[0] for k in order))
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
if os.environ.get("BASE"):
    from datetime import datetime as D
    for name, *_ in servers:
        L = [l for k in order if isinstance(res[name, k][3], dict) for i in res[name, k][3].get("itineraries", []) for l in i["legs"] if l.get("realTime")]
        late = [(D.fromisoformat(l["endTime"].replace("Z", "+00:00")) - D.fromisoformat(l["scheduledEndTime"].replace("Z", "+00:00"))).total_seconds() / 60 for l in L]
        print(f"{name}: {len(L)} rides with live data, {sum(x >= 1 for x in late)} late, {sum(x >= 15 for x in late)} by 15 min or more, most {max(late, default=0):.0f} min, cancelled in the answers: {sum(bool(l.get('cancelled')) for l in L)}")
for a in range(len(servers)):
    for b in range(a + 1, len(servers)):
        x, y = servers[a][0], servers[b][0]
        if x.split("-")[0] == y.split("-")[0]: print(f"{x} / {y}: {sum(res[x, k][3] == res[y, k][3] for k in order)} of {len(order)} answers identical; differ: {[k for k in order if res[x, k][3] != res[y, k][3]][:8]}")
for name, port, cg in servers if os.environ.get('LOAD', '1') == '1' else []:
    c = used(cg); t0 = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(4) as ex: r = list(ex.map(lambda k: (k, *get(*req[name, k])), order))
    el = time.perf_counter() - t0; t = [x[1] * 1000 for x in r]
    print(f"4 clients {name:12} p50 {p(t,.5):6.0f} p95 {p(t,.95):6.0f} max {max(t):6.0f} ms, over 3 s {sum(x > 3000 for x in t)}, all in {el:.1f} s, CPU {used(cg) - c:.1f} s, errors {sum(x[2] != 200 for x in r)}, same as alone {sum(clean(x[3]) == res[name, x[0]][3] for x in r)} of {len(r)}")
