"""Trial. layers.py <live generation.json> <new generation.json> <live folder> <new folder>: sizes of all parts' files, and what the layers have on the islands"""
import collections, json, math, re, subprocess, sys
g = [json.load(open(p)) for p in sys.argv[1:3]]; D = sys.argv[3:5]
BOX = {"Canaries": (-18.3, 27.5, -13.3, 29.5), "Azores": (-31.4, 36.8, -24.9, 39.9), "Madeira": (-17.4, 32.3, -16.1, 33.2), "Svalbard": (10, 74, 34, 81)}
print("## Files, live and new\n\n| | live | new | |\n|---|---|---|---|")
s = [collections.Counter(), collections.Counter()]
for i in (0, 1):
    for part, v in g[i]["parts"].items():
        for f in v["files"]:
            p = f["path"].split("/"); k = "/".join(p[:-1]) if "junctions/" in f["path"] or "tantivy" in f["path"] or "names" in f["path"] else f["path"]
            s[i][part + ": " + k] += f["size"]
for k in sorted(set(s[0]) | set(s[1])):
    a, b = s[0][k], s[1][k]; note = "**missing**" if not b else "new" if not a else f"{100 * (b / a - 1):+.1f} %"
    print(f"| {k} | {a} | {b} | {note}{' **look**' if a and b and abs(b / a - 1) > .05 else ''} |")
print("\n", {k: v for k, v in g[1].items() if k not in ("parts", "routing_inputs")})
def first(s):  # of an encoded line
    i, o = 0, []
    for _ in (0, 1):
        r = sh = 0
        while True:
            b = ord(s[i]) - 63; i += 1; r |= (b & 31) << sh; sh += 5
            if b < 32: break
        o.append((~(r >> 1) if r & 1 else r >> 1) / 1e5)
    return o[1], o[0]
def pts(x):  # every position in any JSON
    if isinstance(x, dict):
        if x.get("line") and isinstance(x["line"], str): yield first(x["line"])
        la, lo = x.get("lat"), x.get("lon", x.get("lng"))
        if isinstance(la, (int, float)) and isinstance(lo, (int, float)): yield lo, la
        for v in x.values(): yield from pts(v)
    elif isinstance(x, list):
        if len(x) >= 2 and all(isinstance(v, (int, float)) for v in x[:2]): yield x[0], x[1]
        else:
            for v in x: yield from pts(v)
def where(x):
    for lo, la in pts(x):
        for n, (w, so, e, no) in BOX.items():
            if w <= lo <= e and so <= la <= no: return n
        return None
print("\n## Entries on the islands (first position of each)\n\n| | " + " | ".join(BOX) + " | everywhere |\n|---|---" + "|---" * len(BOX) + "|")
for f in ("geocoder/venues.geojsonl", "overture/search/places.jsonl", "tiles/carparks.json", "tiles/hiking-routes.json", "tiles/junctions-hiking.json"):
    c = [collections.Counter(), collections.Counter()]
    for i in (0, 1):
        try:
            with open(f"{D[i]}/{f}", encoding="utf-8") as h:
                if f.endswith("jsonl"):
                    for n, l in enumerate(h):
                        if n == 0 and i: print("<!--", f, l[:900].strip(), "-->", file=sys.stderr)
                        c[i][where(json.loads(l))] += 1
                else:
                    j = json.load(h)
                    if i: print(f, str(j)[:300], file=sys.stderr)
                    while isinstance(j, dict) and len(j) < 6 and any(isinstance(v, (list, dict)) for v in j.values()): j = max((v for v in j.values() if isinstance(v, (list, dict))), key=len)
                    for x in (j.values() if isinstance(j, dict) else j): c[i][where(x)] += 1
        except OSError as e: print(e)
    print(f"| {f} | " + " | ".join(f"{c[0][b]} → {c[1][b]}" for b in BOX) + f" | {sum(c[0].values())} → {sum(c[1].values())} |")
T = {"Santa Cruz de Tenerife": (28.4682, -16.2546), "Funchal": (32.6489, -16.9084), "Ponta Delgada": (37.7394, -25.6687), "Longyearbyen": (78.2205, 15.65), "Berlin": (52.52, 13.4)}
print("\n## Bytes of the tile at these places, live → new\n\n| | zoom | " + " | ".join(T) + " |\n|---|---" + "|---" * len(T) + "|")
for a in ("boundaries", "overlays", "pois", "transit"):
    info = subprocess.run(["data/bin/pmtiles", "show", f"{D[1]}/tiles/{a}.pmtiles"], capture_output=True, text=True).stdout
    z = int(re.search(r"max zoom: (\d+)", info)[1])
    for zz in (5, z):
        n = 2 ** zz; cells = []
        for la, lo in T.values():
            x, y = int((lo + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(la))) / math.pi) / 2 * n)
            cells.append(" → ".join(str(len(subprocess.run(["data/bin/pmtiles", "tile", f"{d}/tiles/{a}.pmtiles", str(zz), str(x), str(y)], capture_output=True).stdout)) for d in D))
        print(f"| {a} | {zz} | " + " | ".join(cells) + " |")
