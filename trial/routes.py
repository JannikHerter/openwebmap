"""The drives and ferries around Türkiye and Cyprus, for a graph of bg gr cy tr."""
import json, sys, urllib.error, urllib.request
C = {"Athens": (37.98, 23.73), "Limassol": (34.68, 33.04), "Tasucu": (36.319, 33.883), "Mersin": (36.8, 34.63), "Kyrenia": (35.336, 33.318),
     "Famagusta": (35.125, 33.941), "Larnaca": (34.92, 33.62), "Ankara": (39.93, 32.86), "Istanbul": (41.01, 28.96), "Thessaloniki": (40.64, 22.94),
     "Plovdiv": (42.145, 24.75), "Cesme": (38.323, 26.305), "Chios": (38.371, 26.137), "Marmaris": (36.855, 28.27), "Rhodes": (36.444, 28.226),
     "Ayvalik": (39.316, 26.692), "Mytilini": (39.104, 26.555)}
def route(a, b, mode="auto"):
    body = {"locations": [{"lat": C[x][0], "lon": C[x][1]} for x in (a, b)], "costing": mode, "alternates": 2}
    try:
        r = json.load(urllib.request.urlopen(urllib.request.Request(sys.argv[1] + "/route", json.dumps(body).encode(), {"Content-Type": "application/json"}), timeout=120))
    except urllib.error.HTTPError as e:
        return "no route: " + json.loads(e.read()).get("error", "?")
    t = r["trip"]
    ferries = [m.get("street_names", ["ferry"])[0] for l in t["legs"] for m in l["maneuvers"] if m["type"] == 28]
    return f"{t['summary']['length']:.0f} km, {t['summary']['time'] / 3600:.1f} h {ferries or ''} (+{len(r.get('alternates', []))})"
for a, b in [("Athens", "Limassol"), ("Limassol", "Athens"), ("Tasucu", "Kyrenia"), ("Kyrenia", "Tasucu"), ("Mersin", "Famagusta"), ("Tasucu", "Limassol"),
             ("Ankara", "Limassol"), ("Limassol", "Istanbul"), ("Kyrenia", "Limassol"), ("Famagusta", "Larnaca"), ("Kyrenia", "Athens"),
             ("Thessaloniki", "Istanbul"), ("Plovdiv", "Istanbul"), ("Cesme", "Chios"), ("Marmaris", "Rhodes"), ("Ayvalik", "Mytilini")]:
    print(f"{a} – {b}: {route(a, b)}")
print("Tasucu – Kyrenia on foot:", route("Tasucu", "Kyrenia", "pedestrian"))
