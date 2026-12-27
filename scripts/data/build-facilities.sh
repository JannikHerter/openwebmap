#!/usr/bin/env bash
# Facilities for category search, including those without a name or address that Photon omits.
# OpenStreetMap contributors, ODbL. Run before import-geocoder.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/facilities"
IMAGE=openwebmap/datatools:local
mkdir -p "$OUT"
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm --log-driver none -u "$(id -u):$(id -g)" -v "$DATA:/data" -w /data/facilities "$IMAGE" "$@"
}
source "$ROOT/scripts/data/filter-layer.sh"
layers_input
filter_layer "$OUT" "/data/$LAYERS_PBF" nwr/amenity=drinking_water,toilets,atm nwr/leisure=playground
run osmium export filtered.osm.pbf -a type,id -f geojsonseq --geometry-types=point,polygon |
  node "$ROOT/scripts/data/facilities.ts" >"$OUT/places.jsonl.part"
rm -f "$OUT/filtered.osm.pbf"
mv "$OUT/places.jsonl.part" "$OUT/places.jsonl"
