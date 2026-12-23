"""Simplified coverage polygons for the aerial imagery sources (apps/places).

Reads country/state boundaries exported by build-imagery-coverage.sh (GeoJSON sequence)
and writes apps/places/src/imagery-coverage.json: {code: [[ [lon, lat], ... ], ...]} with
outer rings only (holes and islands under ~4 km² are dropped), simplified to ~300 m. The
other areas in that file (whole countries, from imagery-coverage-land.ts) stay as they are.
"""
import json
import sys

# region code (= ISO 3166-2, or ISO 3166-1 for countries) -> OSM relation id
WANTED = {
    "NL": 2323309, "LU": 2171347, "BE-VLG": 53134, "BE-BRU": 54094, "BE-WAL": 90348,
    "DE-BW": 62611, "DE-BY": 2145268, "DE-BE": 62422, "DE-BB": 62504, "DE-HB": 62718,
    "DE-HH": 62782, "DE-HE": 62650, "DE-MV": 28322, "DE-NI": 62771, "DE-NW": 62761,
    "DE-RP": 62341, "DE-SL": 62372, "DE-SN": 62467, "DE-ST": 62607, "DE-SH": 51529,
    "DE-TH": 62366, "AT": 16239, "CH": 51701, "LI": 1155955,
}
TOLERANCE = 0.003  # degrees (~200–330 m here)
MIN_AREA = 0.0005  # deg² (~4 km²)
# European part only (the Kingdom of the Netherlands includes Caribbean islands): a polygon
# not wholly inside is dropped, so this is Europe's box, not the region's (a source of a new
# country south of 47° N or east of 16° E lost its areas without a word)
CLIP = (-32.0, 27.0, 45.0, 72.0)


def simplify(points, tol):
    """Douglas-Peucker on an open polyline."""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = points[a]
        bx, by = points[b]
        dx, dy = bx - ax, by - ay
        norm = (dx * dx + dy * dy) ** 0.5
        best, index = 0.0, -1
        for i in range(a + 1, b):
            px, py = points[i]
            if norm == 0:
                d = ((px - ax) ** 2 + (py - ay) ** 2) ** 0.5
            else:
                d = abs(dy * px - dx * py + bx * ay - by * ax) / norm
            if d > best:
                best, index = d, i
        if best > tol and index > 0:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, k in zip(points, keep) if k]


def area(ring):
    return abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]))) / 2


def main(src, dst):
    by_id = {v: k for k, v in WANTED.items()}
    out = {}
    for line in open(src, encoding="utf-8"):
        line = line.strip().lstrip("\x1e")
        if not line:
            continue
        feature = json.loads(line)
        rel = feature["properties"].get("@id")
        if rel not in by_id or feature["geometry"]["type"] not in ("Polygon", "MultiPolygon"):
            continue
        geometry = feature["geometry"]
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        rings = []
        for polygon in polygons:
            outer = [tuple(p) for p in polygon[0]]
            if area(outer) < MIN_AREA:
                continue
            if not all(CLIP[0] <= x <= CLIP[2] and CLIP[1] <= y <= CLIP[3] for x, y in outer):
                x, y = outer[0]
                print(f"  {by_id[rel]}: an area at {x:.1f}, {y:.1f} is outside Europe's box, dropped", file=sys.stderr)
                continue
            ring = simplify(outer, TOLERANCE)
            if len(ring) >= 4:
                rings.append([[round(x, 4), round(y, 4)] for x, y in ring])
        out[by_id[rel]] = rings
    missing = set(WANTED) - set(out)
    if missing:
        sys.exit(f"missing boundaries: {sorted(missing)}")
    with open(dst, encoding="utf-8") as f:
        areas = {**json.load(f), **out}
    with open(dst, "w", encoding="utf-8") as f:
        json.dump({k: areas[k] for k in sorted(areas)}, f, separators=(",", ":"))
        f.write("\n")
    for k in sorted(out):
        print(f"{k:7} {len(out[k]):3} rings {sum(len(r) for r in out[k]):5} points")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
