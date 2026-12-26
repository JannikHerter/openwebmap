#!/usr/bin/env bash
# Learns the quiet speeds of Dutch main roads from the traffic archive and writes
# scripts/data/valhalla-build/learned-speeds.bin, which the routing build reads (README.md there).
# Also says how good they are where nothing was measured. Starts from scratch every time: about a quarter of an
# hour, 3 GB of memory and 2 cores. Only reads data/.
#
#   scripts/data/learned-speeds/run.sh <from> <to>    e.g. 2026-12-24T08:47Z 2026-12-24T11:41Z: quiet hours without jams
#
# Reads the archive with apps/archive (#791).
# Env: ARCHIVE (default data/archive), NETHERLANDS (the OpenStreetMap extract), WORK (default data/learned-speeds).
set -euo pipefail
FROM="${1:?from when?}" TO="${2:?until when?}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
ARCHIVE="${ARCHIVE:-$ROOT/data/archive}"
NETHERLANDS="$(realpath "${NETHERLANDS:-$ROOT/data/osm/netherlands-latest.osm.pbf}")"
WORK="${WORK:-$ROOT/data/learned-speeds}"
IMAGE="openwebmap/datatools:local" # osmium
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
mkdir -p "$WORK"

pick() { # <out> <osmium filter> …
  docker run --rm --network none --memory 3g --cpus 2 -u "$(id -u):$(id -g)" \
    -v "$(dirname "$NETHERLANDS"):/in:ro" -v "$WORK:/out" "$IMAGE" \
    osmium tags-filter "/in/$(basename "$NETHERLANDS")" "${@:2}" -o "/out/$1" --overwrite
}
pick roads.osm.pbf w/highway n/highway n/traffic_calming w/landuse=residential,commercial,retail,industrial n/shop n/amenity
pick provinces.osm.pbf r/ISO3166-2
node "$HERE/stretches.ts" "$ARCHIVE" "$FROM" "$TO" >"$WORK/stretches.tsv"
[[ -x $WORK/venv/bin/python ]] || python3 -m venv "$WORK/venv"
"$WORK/venv/bin/pip" install -q -r "$HERE/requirements.txt"
export OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=2
"$WORK/venv/bin/python" "$HERE/learn.py" "$WORK" "$ROOT/scripts/data/valhalla-build/learned-speeds.bin"
