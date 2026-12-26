"""trips.py TRIPS PORT…: the trips, leg by leg, as the transit service asks for them (with the walks between stops)."""
import json, sys, datetime, urllib.parse
from zoneinfo import ZoneInfo
f, *ports = sys.argv[1:]; sys.argv = ["europe.py", "/tmp/trips", "/dev/null", "1"]; src = open(__file__.replace("trips.py", "europe.py")).read(); exec(src[:src.index("def ask(")])
Z = ZoneInfo("Europe/Paris"); tm = lambda s: datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(Z).strftime("%H:%M")
for l in open(f):
    a, la, lo, b, lb, mo, t = l.rstrip("\n").split("|"); d, h = t.split(); at = datetime.datetime(2026, 12, 1, *map(int, h.split(":")), tzinfo=Z) + datetime.timedelta(days=int(d) - 1); print(f"\n## {a} > {b}, {at:%a %d. %b %H:%M}")
    for p in ports:
        u, body = request(int(p), ((float(la), float(lo)), (float(lb), float(mo)), int(at.timestamp()), False), "city"); _, st, raw = get(u + "&useRoutedTransfers=true", body); its = json.loads(raw).get("itineraries", [])
        print(f"  port {p}: {len(its)} trips")
        for i in its[:4]:
            print(f"   {tm(i['startTime'])}-{tm(i['endTime'])} ({i['duration'] // 60} min, {i['transfers']}x): " + " | ".join(f"{x['mode'][:12]} {x.get('displayName') or x.get('routeShortName')} [{x.get('headsign')}] {x['from']['name']} {tm(x['startTime'])} > {x['to']['name']} {tm(x['endTime'])}" if x["mode"] != "WALK" else f"walk {x['duration'] // 60}" for x in i["legs"]))
