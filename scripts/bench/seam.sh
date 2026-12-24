#!/usr/bin/env bash
# Can a planet's road graph be built in pieces, on machines too small for all of it? Cuts pieces out of a
# region's OSM data, builds each with Valhalla on its own, and compares the engine's cells with those of the
# region built at once: how many differ, and how far from the piece's rim. The first "piece" is the whole region
# again, to see what differs from one build to the next.
#
#   scripts/bench/seam.sh <osm folder> <out> <graph-pack's folder> <west,south,east,north> …
#
# <osm folder> and <out> are those of planet-region.sh's fetch and build, which has to be done. The pieces share its
# admins.sqlite and time zones, as the pieces of a planet would. Needs Docker, osmium and zstd.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
osm="$(realpath "$1")" out="$(realpath "$2")" bin="$(realpath "$3")"
shift 3
image="${IMAGE:-$("$ROOT/scripts/data/build-routing-valhalla.sh")}"
pieces="$out/pieces"
mkdir -p "$pieces" "$out/seam"

root() { grep -oP 'root at \K[0-9]+' "$1"; }

zstd -dq "$out/graph/valhalla_tiles.tar.zst" -o "$pieces/whole.tar"
"$bin/graph-pack-all" "$pieces/whole.tar" "$pieces/whole.pack" | tee "$out/seam/whole.txt"
rm "$pieces/whole.tar"

osmium tags-filter --no-progress "$osm/region.osm.pbf" w/route=ferry -o "$pieces/ferries.osm.pbf"
osmium export --no-progress --geometry-types=linestring,polygon -f geojsonseq -x print_record_separator=false \
  "$pieces/ferries.osm.pbf" -o "$pieces/ferries.jsonl"

# The land around the ends of all ferries, ~5 km: squares of a grid, as areas that overlap would cancel each other out
python3 -I - "$pieces/ferries.jsonl" >"$pieces/ports.geojson" <<'PY'
import json, math, sys

STEP = 0.025
squares = set()
for line in open(sys.argv[1]):
    g = json.loads(line)["geometry"]
    line = g["coordinates"] if g["type"] == "LineString" else g["coordinates"][0][0]
    for x, y in (line[0], line[-1]):
        more = math.ceil(1 / math.cos(math.radians(y)))
        column, row = math.floor(x / STEP), math.floor(y / STEP)
        squares |= {(column + i, row + j) for i in range(-more, more + 1) for j in (-1, 0, 1)}
ring = lambda x, y: [[[(x + i) * STEP, (y + j) * STEP] for i, j in ((0, 0), (1, 0), (1, 1), (0, 1), (0, 0))]]
print(len(squares), "squares around the ends of ferries", file=sys.stderr)
areas = {"type": "MultiPolygon", "coordinates": [ring(*q) for q in sorted(squares)]}
json.dump({"type": "Feature", "properties": {}, "geometry": areas}, sys.stdout)
PY
osmium extract --no-progress -s complete_ways -p "$pieces/ports.geojson" "$osm/region.osm.pbf" -o "$pieces/ports.osm.pbf"

n=0
for box in again "$@"; do
  name="piece-$n" n=$((n + 1))
  mkdir -p "$pieces/$name"
  pbf="$pieces/$name/region.osm.pbf"
  if [[ $box == again ]]; then
    ln "$osm/region.osm.pbf" "$pbf"
    area=-180,-85,180,85
  else
    # A ferry that the rim cuts is a road with another end, however far inside its other end is: all ferries are whole
    # in each piece, with the land around their ends.
    osmium extract --no-progress -s complete_ways -b "$box" "$osm/region.osm.pbf" -o "$pieces/$name/box.osm.pbf"
    osmium merge --no-progress "$pieces/$name/box.osm.pbf" "$pieces/ferries.osm.pbf" "$pieces/ports.osm.pbf" -o "$pbf"
    area=$box
  fi
  echo "==> $name: $box, $(stat -c %s "$pbf") bytes"
  OWM_DATA="$out/data" OUT="$pieces/build" IMAGE="$image" ELEV=0 VALHALLA_EXTRACT_MOVE=1 \
    CONFIG_EXTRA='{"mjolnir":{"max_cache_size":200000000}}' \
    "$ROOT/scripts/bench/valhalla-build/run.sh" "$name" "$pbf" "$(nproc)" 14g
  "$bin/graph-pack-all" "$pieces/build/$name/valhalla_tiles.tar" "$pieces/$name.pack" \
    --tables "$pieces/whole.pack" --root "$(root "$out/seam/whole.txt")" | tee "$out/seam/$name.txt"
  { echo "$box"; "$bin/examples/seam" "$pieces/whole.pack" "$(root "$out/seam/whole.txt")" \
    "$pieces/$name.pack" "$(root "$out/seam/$name.txt")" "$area"; } | tee "$out/seam/$name-differs.txt"
  rm -rf "$pieces/build/$name"
done
cp "$pieces"/*.pack "$out/stats/LICENCE.txt" "$out/seam/"
