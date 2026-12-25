"""farpairs.py PORT OUT DAY…: long-distance trains of two files with the same number at the same station, up to 40 minutes apart. The stations are found from the trains: every start and end of one, from a few big ones on."""
import collections, concurrent.futures as cf, datetime as dt, json, math, sys, urllib.error, urllib.parse, urllib.request, re
sys.path.insert(0, "trial")
FAR = {"HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"}; port, out, days = sys.argv[1], sys.argv[2], sys.argv[3:]
SEED = [(53.5530, 10.0067), (52.5251, 13.3694), (48.1402, 11.5580), (50.1070, 8.6632), (50.9430, 6.9589), (47.3782, 8.5392), (48.1850, 16.3780), (50.0830, 14.4353), (52.2288, 21.0034), (48.8809, 2.3553), (48.8443, 2.3735), (45.4860, 9.2040), (41.9010, 12.5020), (40.4066, -3.6903), (59.3303, 18.0590), (55.6728, 12.5646), (59.9110, 10.7530), (60.1719, 24.9414), (52.3791, 4.9003), (50.8357, 4.3363), (47.5000, 19.0830), (45.8045, 15.9790), (46.0580, 14.5100), (48.1590, 17.1060), (53.5530, 9.9350), (54.7742, 9.4366), (50.9176, 14.1390), (51.0657, 13.7410), (54.5160, 9.5690), (51.0400, 13.7320), (47.8130, 13.0457), (47.5476, 7.5897), (49.2413, 6.9910), (48.5850, 7.7345)]
def km(a, b): return math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * math.cos(math.radians(a[0])))
def part(at, a, sec):
    q = urllib.parse.urlencode({"center": f"{at[0]},{at[1]}", "radius": 500, "time": dt.datetime.fromtimestamp(a, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "arriveBy": "false", "direction": "LATER", "n": 1, "window": sec, "mode": ",".join(sorted(FAR))}, safe=",:")
    try: r = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/stoptimes?{q}", timeout=120))["stopTimes"]
    except urllib.error.HTTPError as e:
        if e.code == 422 and sec > 600: return part(at, a, sec // 2) + part(at, a + sec // 2, sec - sec // 2)
        return []
    return [x for x in r if x["mode"] in FAR and x["place"].get("scheduledDeparture")]
t = lambda s: dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
def pt(p): return (p["lat"], p["lon"]) if p and p.get("lat") is not None else None
def num(x):
    m = re.search(r"(?:^|\D)0*([1-9]\d*)$", x.get("tripShortName") or "") or re.search(r"^([1-9]\d*)$", x.get("displayName") or ""); return m and m[1]
def one(at):
    ends, found = set(), []
    for d in days:
        rows = part(at, int(t(d + "T00:00:00Z")), 86400); groups = collections.defaultdict(list)
        for x in rows:
            for p in (x.get("tripFrom"), x.get("tripTo")):
                if pt(p): ends.add(pt(p))
            if num(x): groups[num(x)].append(x)
        for n, g in groups.items():
            g.sort(key=lambda x: x["place"]["scheduledDeparture"]); seen = set()
            for i, a in enumerate(g):
                for b in g[i + 1:]:
                    fa, fb = (x["place"]["stopId"].split("_")[0] for x in (a, b)); m = (t(b["place"]["scheduledDeparture"]) - t(a["place"]["scheduledDeparture"])) / 60
                    if fa == fb or m > 40 or (a["tripId"], b["tripId"]) in seen: continue
                    seen.add((a["tripId"], b["tripId"])); P = pt(a["place"]); f = lambda x: [x.get("displayName"), x.get("mode"), x.get("agencyName"), x["headsign"], (x.get("tripFrom") or {}).get("name"), (x.get("tripTo") or {}).get("name"), pt(x.get("tripFrom")), pt(x.get("tripTo")), pt(x["place"]), x["place"]["scheduledDeparture"][11:16], x["place"].get("scheduledArrival", "")[11:16]]
                    found.append({"day": d, "at": a["place"]["name"], "n": n, "min": m, "feeds": [fa, fb], "a": f(a), "b": f(b)})
    return ends, found
done, todo, all_ = [], list(SEED), []
with cf.ThreadPoolExecutor(4) as pool:
    while todo and len(done) < 900:
        now, todo = todo, []; done += now
        for ends, found in pool.map(one, now):
            all_ += found
            for e in ends:
                if all(km(e, x) > .4 for x in done) and all(km(e, x) > .4 for x in todo): todo.append(e)
        print(len(done), "stations,", len(all_), "pairs", flush=True)
json.dump(all_, open(out, "w"), ensure_ascii=False)
print(collections.Counter(int(x["min"]) for x in all_).most_common(50))
print(collections.Counter("-".join(x["feeds"]) for x in all_ if x["min"] > 1).most_common(40))
for x in all_:
    if x["min"] > 1: print(x["day"], x["at"], x["n"], int(x["min"]), "min", *x["feeds"], "|", *[str(v) for v in x["a"][:6]], x["a"][9], "|", *[str(v) for v in x["b"][:6]], x["b"][9])
