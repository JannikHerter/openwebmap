#!/usr/bin/env bash
# Learns the quiet speeds of Dutch main roads from the traffic archive and writes
# scripts/data/valhalla-build/learned-speeds.bin, which the routing build reads (README.md there).
# Takes about a quarter of an hour, 3 GB of memory and 2 cores. Only reads data/.
#
#   scripts/data/learned-speeds/run.sh [check]    check: only say how good it is where nothing was measured
#
# Env: ARCHIVE (default data/archive), NETHERLANDS (the OpenStreetMap extract), WORK (default data/learned-speeds).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
ARCHIVE="${ARCHIVE:-$ROOT/data/archive}"
NETHERLANDS="$(realpath "${NETHERLANDS:-$ROOT/data/osm/netherlands-latest.osm.pbf}")"
WORK="${WORK:-$ROOT/data/learned-speeds}"
IMAGE="openwebmap/datatools:local" # osmium: scripts/data/datatools
mkdir -p "$WORK"

pick() { # <out> <osmium filter> …
  [[ -s $WORK/$1 ]] && return
  docker run --rm --network none --memory 3g --cpus 2 -u "$(id -u):$(id -g)" \
    -v "$(dirname "$NETHERLANDS"):/in:ro" -v "$WORK:/out" "$IMAGE" \
    osmium tags-filter "/in/$(basename "$NETHERLANDS")" "${@:2}" -o "/out/new-$1" --overwrite
  mv "$WORK/new-$1" "$WORK/$1"
}
pick roads.osm.pbf w/highway n/highway n/traffic_calming w/landuse=residential,commercial,retail,industrial n/shop n/amenity
pick provinces.osm.pbf r/ISO3166-2
[[ -s $WORK/stretches.tsv ]] || {
  node "$HERE/stretches.ts" "$ARCHIVE" >"$WORK/new-stretches.tsv"
  mv "$WORK/new-stretches.tsv" "$WORK/stretches.tsv"
}
[[ -x $WORK/venv/bin/python ]] || python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" install -q -r "$HERE/requirements.txt"
export OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2
if [[ ${1:-} == check ]]; then
  "$WORK/venv/bin/python" "$HERE/learn.py" "$WORK" check
else
  "$WORK/venv/bin/python" "$HERE/learn.py" "$WORK" write "$ROOT/scripts/data/valhalla-build/learned-speeds.bin"
fi
