"""rawboard.py PORT FEED ZIP DAY PLACES.json OUT: MOTIS' whole-day boards at the stops near each place against the publisher's own file.
Every departure (line, local time) of the file has to be there once, with the class of its route_type. Prints per place what is missing or too many."""
import collections, concurrent.futures as cf, csv, datetime as dt, io, json, math, sys, urllib.error, urllib.parse, urllib.request, zipfile, zoneinfo
port, feed, path, day, places, out = sys.argv[1:]; day = dt.date.fromisoformat(day); TZ = zoneinfo.ZoneInfo("Europe/Brussels")
CLASS = {"0": {"TRAM"}, "1": {"SUBWAY"}, "2": {"REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN"}, "3": {"BUS"}}
z = zipfile.ZipFile(path); names = z.namelist()
def rows(n):
    if n not in names: return
    r = csv.reader(io.TextIOWrapper(io.BufferedReader(z.open(n), 1 << 20), "utf-8-sig", errors="replace")); h = [c.strip() for c in next(r)]; yield h
    yield from r
def dicts(n):
    it = rows(n); h = next(it, None)
    for r in it: yield dict(zip(h, r))
dist = lambda a, b: math.hypot((a[0] - b[0]) * 111195, (a[1] - b[1]) * 111195 * math.cos(math.radians(a[0])))
P = json.load(open(places)); S = {}
for s in dicts("stops.txt"):
    if s.get("location_type", "0") in ("", "0"):
        for n, p in P.items():
            if dist(p, (float(s["stop_lat"]), float(s["stop_lon"]))) <= 300: S[s["stop_id"]] = (n, s["stop_name"])
def services(d):
    k, w = d.strftime("%Y%m%d"), d.strftime("%A").lower(); a = {c["service_id"] for c in dicts("calendar.txt") if c["start_date"] <= k <= c["end_date"] and c[w] == "1"}
    for c in dicts("calendar_dates.txt"):
        if c["date"] == k: (a.add if c["exception_type"] == "1" else a.discard)(c["service_id"])
    return a
on = {d: services(day + dt.timedelta(d)) for d in (-1, 0)}
R = {r["route_id"]: (r["route_short_name"], r["route_type"]) for r in dicts("routes.txt")}
T = {t["trip_id"]: (R[t["route_id"]], [d for d in on if t["service_id"] in on[d]]) for t in dicts("trips.txt") if any(t["service_id"] in s for s in on.values())}
it = rows("stop_times.txt"); h = next(it); I = {c: i for i, c in enumerate(h)}; last, rec = {}, []
for r in it:
    t = r[I["trip_id"]]
    if t in T:
        q = int(r[I["stop_sequence"]]); last[t] = max(last.get(t, -1), q); s = r[I["stop_id"]]
        if s in S: rec.append((t, q, s, r[I["departure_time"]], r[I["pickup_type"]] if "pickup_type" in I else "0"))
a = dt.datetime.combine(day, dt.time(4), TZ); b = a + dt.timedelta(hours=19)
want = collections.defaultdict(collections.Counter)
for t, q, s, x, pick in rec:
    if q == last[t] or pick == "1": continue
    H, M, _ = map(int, x.split(":")); (line, ty), days = T[t]
    for d in days:
        # (GTFS: from noon minus 12 h)
        w = (dt.datetime.combine(day + dt.timedelta(d), dt.time(12), TZ).astimezone(dt.timezone.utc) + dt.timedelta(hours=H - 12, minutes=M))
        if a <= w < b: want[s][line, w.astimezone(TZ).strftime("%H:%M"), ty] += 1
def ask(s, t0, sec):
    q = urllib.parse.urlencode(dict(stopId=f"{feed}_{s}", exactRadius="true", radius=3, time=t0.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), arriveBy="false", direction="LATER", n=1, window=int(sec), language="nl"))
    try: j = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/stoptimes?{q}", timeout=60))["stopTimes"]
    except urllib.error.HTTPError as e:
        if e.code == 422 and sec > 240: return ask(s, t0, sec / 2) + ask(s, t0 + dt.timedelta(seconds=sec / 2), sec / 2)
        raise
    o = []
    for x in j:
        w = dt.datetime.fromisoformat(x["place"]["scheduledDeparture"].replace("Z", "+00:00")) if x["place"].get("scheduledDeparture") else None
        # (radius 0 finds nothing: the coordinates are rounded. So 3 m, and only the stop itself)
        if w and x["place"].get("stopId") == f"{feed}_{s}" and t0 <= w < t0 + dt.timedelta(seconds=sec): o.append((x, w.astimezone(TZ).strftime("%H:%M")))
    return o
def one(s):
    try: return s, ask(s, a, 68400)
    except Exception as e: return s, repr(e)[:100]
tot = collections.defaultdict(collections.Counter); ex = collections.defaultdict(list); heads = collections.defaultdict(collections.Counter)
with cf.ThreadPoolExecutor(4) as pool:
    for s, got in pool.map(one, sorted(S)):
        n = S[s][0]
        if isinstance(got, str): tot[n]["no answer"] += 1; ex[n].append((s, got)); continue
        have = collections.Counter((x.get("routeShortName") or x.get("displayName"), t) for x, t in got if x["tripId"].split("_")[2] == feed)
        other = sum(x["tripId"].split("_")[2] != feed for x, _ in got); w = collections.Counter()
        for (line, t, ty), c in want[s].items(): w[line, t] += c
        kind = {(l, t): ty for l, t, ty in want[s]}
        for x, t in got:
            ty = kind.get((x.get("routeShortName") or x.get("displayName"), t))
            if ty and x["mode"] not in CLASS[ty]: tot[n]["other class"] += 1; ex[n].append(("class", ty, x["mode"], x.get("displayName")))
            heads[n][f"{x['mode']} {x.get('displayName')} #{x.get('routeColor', '-')} > {x.get('headsign')} @ {x['place']['name']}"] += 1
        miss, more = w - have, have - w
        tot[n].update({"in the file": sum(w.values()), "on the board": sum(have.values()), "of other files": other, "missing": sum(miss.values()), "too many": sum(more.values())})
        ex[n] += [("missing", S[s][1], *k) for k in list(miss)[:2]] + [("too many", S[s][1], *k) for k in list(more)[:2]]
for n in P:
    if n in tot: print(f"{feed} {day} {n}: {dict(tot[n])}"); [print("    ", e) for e in ex[n][:4]]; [print("      ", c, h) for h, c in heads[n].most_common(6)]
json.dump({n: dict(c) for n, c in tot.items()}, open(out, "w"), ensure_ascii=False)
