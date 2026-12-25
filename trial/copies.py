"""copies.py OLD_PORT NEW_PORT DAY…: whose copy of the trains and buses is on the boards at places near Germany's borders, before and after. Every departure (minute, kind) counted per feed."""
import collections, concurrent.futures as cf, datetime as dt, json, sys, urllib.error, urllib.parse, urllib.request
PLACES = {"Basel SBB": (47.5476, 7.5897), "Basel Bad": (47.5673, 7.6071), "Schaffhausen": (47.6967, 8.6322), "Singen": (47.7586, 8.8407), "Konstanz": (47.6586, 9.1772), "Zuerich": (47.3782, 8.5392), "Bern": (46.9488, 7.4391),
 "Waldshut": (47.6217, 8.2195), "Emmerich": (51.8342, 6.2437), "Arnhem": (51.9851, 5.8996), "Bad Bentheim": (52.3095, 7.1631), "Hengelo": (52.2619, 6.7946), "Enschede": (52.2222, 6.8903), "Gronau": (52.2128, 7.0403), "Venlo": (51.3646, 6.1716), "Kaldenkirchen": (51.3197, 6.2001), "Heerlen": (50.8907, 5.9755), "Aachen": (50.7678, 6.0912), "Amsterdam C": (52.3791, 4.9003), "Leer": (53.2307, 7.4650),
 "Luxembourg": (49.5999, 6.1342), "Trier": (49.7571, 6.6523), "Wasserbillig": (49.7143, 6.4997), "Strasbourg": (48.5850, 7.7345), "Kehl": (48.5764, 7.8081), "Saarbruecken": (49.2413, 6.9910), "Paris Est": (48.8768, 2.3591),
 "Salzburg": (47.8130, 13.0457), "Kufstein": (47.5838, 12.1659), "Passau": (48.5735, 13.4511), "Lindau-Reutin": (47.5524, 9.7032), "Bregenz": (47.5031, 9.7405), "Innsbruck": (47.2634, 11.4009), "Praha": (50.0830, 14.4353), "Decin": (50.7733, 14.2010), "Flensburg": (54.7742, 9.4366), "Hamburg": (53.5530, 10.0067), "Koeln": (50.9430, 6.9589), "Berlin": (52.5251, 13.3694), "Frankfurt": (50.1070, 8.6632), "Muenchen": (48.1402, 11.5580)}
RAIL = {"REGIONAL_RAIL", "REGIONAL_FAST_RAIL", "SUBURBAN", "HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL"}
def part(port, at, a, sec):
    q = urllib.parse.urlencode({"center": f"{at[0]},{at[1]}", "radius": 250, "time": dt.datetime.fromtimestamp(a, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "arriveBy": "false", "direction": "LATER", "n": 1, "window": sec}, safe=",:")
    try: r = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v6/stoptimes?{q}", timeout=120))["stopTimes"]
    except urllib.error.HTTPError as e:
        if e.code == 422 and sec > 240: return part(port, at, a, sec // 2) + part(port, at, a + sec // 2, sec - sec // 2)
        raise
    t = lambda x: dt.datetime.fromisoformat(x["place"]["scheduledDeparture"].replace("Z", "+00:00")).timestamp() if x["place"].get("scheduledDeparture") else 0
    return [(int(t(x)) // 60, "rail" if x["mode"] in RAIL else "road", x["tripId"].split("_")[2], x.get("displayName") or x.get("routeShortName"), x.get("headsign")) for x in r if a <= t(x) < a + sec]
def one(job):
    name, day = job; a = int(dt.datetime.fromisoformat(day + "T03:00:00+00:00").timestamp())
    return name, day, [set(part(p, PLACES[name], a, 76800)) for p in sys.argv[1:3]]
moves, tot = collections.Counter(), [collections.Counter(), collections.Counter()]
with cf.ThreadPoolExecutor(4) as pool:
    for name, day, (old, new) in pool.map(one, [(n, d) for d in sys.argv[3:] for n in PLACES]):
        c = [collections.Counter((k, f) for _, k, f, *_ in x) for x in (old, new)]
        for i in (0, 1): tot[i].update(c[i])
        diff = {f"{k} {f}": (c[0][k, f], c[1][k, f]) for k, f in sorted(c[0].keys() | c[1].keys()) if c[0][k, f] != c[1][k, f]}
        if diff: print(day, name, diff, "| gone e.g.", sorted(old - new)[:2], "| new e.g.", sorted(new - old)[:2])
        gone, came = collections.defaultdict(list), collections.defaultdict(list)
        for x in old - new: gone[x[:2]].append(x[2])
        for x in new - old: came[x[:2]].append(x[2])
        for k in gone.keys() | came.keys():
            g, n = sorted(gone[k]), sorted(came[k])
            while g or n: moves[g.pop() if g else "-", n.pop() if n else "-"] += 1
print("\nfrom whose copy to whose:"); [print(f"  {a} -> {b}: {n}") for (a, b), n in moves.most_common()]
print("\nall departures per file, before -> after:"); [print(f"  {k[0]} {k[1]}: {tot[0][k]} -> {tot[1][k]}") for k in sorted(tot[0].keys() | tot[1].keys())]
