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

n=0
for box in again "$@"; do
  name="piece-$n" n=$((n + 1))
  mkdir -p "$pieces/$name"
  pbf="$pieces/$name/region.osm.pbf"
  if [[ $box == again ]]; then
    ln "$osm/region.osm.pbf" "$pbf"
    area=-180,-85,180,85
  else
    osmium extract --no-progress -s complete_ways -b "$box" "$osm/region.osm.pbf" -o "$pbf"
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
