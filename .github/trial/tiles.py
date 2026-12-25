"""Trial. tiles.py <tiles dir> <pmtiles binary>: are the tiles whole where they must be, and left out beyond?"""
import gzip, math, subprocess, sys
D, BIN = sys.argv[1:]
P = {  # name: lat, lon, True = whole, False = left out below zoom 10
  "Lisboa": (38.7223, -9.1393, 1), "Reykjavik": (64.1466, -21.9426, 1), "Tromsoe": (69.6492, 18.9553, 1), "Helsinki": (60.17, 24.94, 1), "Tallinn": (59.437, 24.754, 1),
  "Valletta": (35.8989, 14.5146, 1), "Berlin": (52.52, 13.405, 1), "Chisinau": (47.01, 28.86, 1), "Nicosia": (35.17, 33.36, 1), "Paphos": (34.775, 32.424, 1),
  "Istanbul": (41.01, 28.96, 1), "Ankara": (39.93, 32.86, 1), "Izmir": (38.42, 27.14, 1), "Antakya": (36.2, 36.16, 1), "Van": (38.49, 43.38, 1), "Hakkari": (37.57, 43.74, 1),
  "Igdir": (39.92, 44.04, 1), "Trabzon": (41.0, 39.72, 1), "Artvin": (41.18, 41.82, 1), "Batumi": (41.64, 41.64, 1), "Aleppo": (36.2, 37.13, 1),
  "Kyiv": (50.45, 30.52, 1), "Moscow": (55.75, 37.62, 0), "Tbilisi": (41.72, 44.79, 1), "Rostov": (47.23, 39.7, 0), "Homs": (34.73, 36.71, 0), "Mosul": (36.34, 43.13, 1), "Kharkiv": (49.99, 36.23, 0), "Sochi": (43.6, 39.73, 0)}
def tile(f, z, lat, lon):
    n = 2 ** z; x = int((lon + 180) / 360 * n); y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    r = subprocess.run([BIN, "tile", f, str(z), str(x), str(y)], capture_output=True)
    b = r.stdout
    if not b: return "none"
    if b[:2] == b"\x1f\x8b": b = gzip.decompress(b)
    return "MARK" if b"owm:coarser" in b and len(b) < 100 else str(len(b))
bad = 0
for f, zs in (("basemap", (10, 11, 13, 15)), ("terrain", (10, 11, 12)), ("shields", (10, 12, 14))):
    print(f"\n| {f} | " + " | ".join(f"z{z}" for z in zs) + " |\n|---|" + "---|" * len(zs))
    for n, (lat, lon, whole) in P.items():
        t = [tile(f"{D}/{f}.pmtiles", z, lat, lon) for z in zs]
        print(f"| {n} | " + " | ".join(t) + " |")
        if f != "shields" and (t[0] in ("none", "MARK") or (whole and set(t) & {"none", "MARK"}) or (not whole and set(t[1:]) != {"MARK"})): bad += 1; print("  ^ other than expected")
print("\nother than expected:", bad)
