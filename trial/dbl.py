"""dbl.py PORT: departures at stations of the region where two files have trains: two at the same minute to the same place."""
import collections as C, json, sys, urllib.parse, urllib.request
port = sys.argv[1]; G = lambda p, **q: json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/api/{p}?{urllib.parse.urlencode(q)}", timeout=60))
for n, la, lo in (("Gare de Lyon", 48.8443, 2.3743), ("Bercy", 48.8391, 2.3826), ("Saint-Lazare", 48.8763, 2.3254), ("Montparnasse", 48.8412, 2.3205), ("Gare du Nord", 48.8809, 2.3553), ("Gare de l'Est", 48.8768, 2.3591), ("Austerlitz", 48.8424, 2.3649), ("CDG 2 TGV", 49.0040, 2.5711), ("Marne-la-Vallée Chessy", 48.8706, 2.7826), ("Massy TGV", 48.7257, 2.2613), ("Melun", 48.5273, 2.6553), ("Mantes-la-Jolie", 48.9896, 1.7033), ("Creil", 49.2640, 2.4690), ("Meaux", 48.9563, 2.8734), ("Versailles Chantiers", 48.7955, 2.1354)):
    st = G("v6/map/stops", min=f"{la-.004},{lo-.006}", max=f"{la+.004},{lo+.006}", grouped="false"); S = {}
    for s in st:
        try: r = G("v6/stoptimes", stopId=s["stopId"], time="2026-12-29T07:00:00Z", n=150)
        except Exception: continue
        for t in r["stopTimes"]:
            if t["mode"] in ("BUS", "SUBWAY", "TRAM", "COACH"): continue
            S[t["tripId"]] = (t["place"].get("departure") or t["place"].get("arrival"), t.get("displayName") or t.get("routeShortName"), t["headsign"], t.get("tripTo", {}).get("name"), t["agencyName"], t["mode"], t["tripId"].split("_")[2] if t["tripId"].count("_") > 1 else "")
    by = C.defaultdict(list)
    for v in S.values(): by[v[0][:16], v[5][:8]].append(v)
    d = [v for v in by.values() if len({x[6] for x in v}) > 1]
    print(f"\n{n}: {len(st)} stops, {len(S)} trains {dict(C.Counter(v[4] for v in S.values()))}, minutes with trains of two files: {len(d)}"); [print("   ", x) for x in d[:6]]
