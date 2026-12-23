#!/usr/bin/env python3
"""Where ferries and car trains end: an area of small squares around both ends of each, as GeoJSON
for `osmium extract -p`.

    osmium tags-filter region.osm.pbf w/route=ferry,shuttle_train -f opl | ferry-boxes.py >ferries.geojson

A ferry can end hundreds of kilometres outside a shard. Its far harbour then lacks the other
roads, and mjolnir would build shortcuts through it that the whole graph doesn't have. With this
area cut out once and merged into every shard, each ferry's ends look the same everywhere."""
import json, os, sys

STEP = float(os.environ.get("STEP", 0.05))  # degrees: every end gets 3x3 squares, so at least one STEP on each side
nodes, ends = {}, set()
for line in sys.stdin:
    f = line.split()
    if line[0] == "n":
        x = next((v[1:] for v in f if v[0] == "x"), "")
        y = next((v[1:] for v in f if v[0] == "y"), "")
        if x and y:
            nodes[f[0][1:]] = float(x), float(y)
    elif line[0] == "w":
        refs = next((v[1:] for v in f if v[0] == "N"), "")
        if refs:
            r = [v.lstrip("n").split("x")[0] for v in refs.split(",")]
            ends |= {r[0], r[-1]}
cells = {(int((nodes[e][0] + 180) / STEP) + i, int((nodes[e][1] + 90) / STEP) + j)
         for e in ends if e in nodes for i in (-1, 0, 1) for j in (-1, 0, 1)}
# runs of squares in a row as one rectangle: they touch, but never overlap
rects = []
for c, r in sorted(cells, key=lambda q: (q[1], q[0])):
    if rects and rects[-1][2] == r and rects[-1][1] == c:
        rects[-1][1] = c + 1
    else:
        rects.append([c, c + 1, r])
p = lambda c, r: [round(c * STEP - 180, 7), round(r * STEP - 90, 7)]
json.dump({"type": "Feature", "properties": {}, "geometry": {"type": "MultiPolygon", "coordinates": [
    [[p(a, r), p(b, r), p(b, r + 1), p(a, r + 1), p(a, r)]] for a, b, r in rects]}}, sys.stdout)
print(f"{len(ends)} ends of ferries, {len(cells)} squares, {len(rects)} rectangles", file=sys.stderr)
