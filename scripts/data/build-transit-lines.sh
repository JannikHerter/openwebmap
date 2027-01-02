#!/usr/bin/env bash
# Builds the public transport map layer, data/tiles/transit.pmtiles, from the region's OSM
# extract: train, S-Bahn, U-Bahn, tram, bus and ferry route relations, bundled per stretch of
# track (scripts/data/transit-lines.ts), and stations and tram stops.
# Licence: OpenStreetMap contributors, ODbL (same as the basemap).
#
#   scripts/data/build-transit-lines.sh   (needs data/valhalla/region.osm.pbf; reads what
#                                         layers_input keeps of it, filter-layer.sh)
#   IN=… WORK=… OUT=… scripts/data/build-transit-lines.sh   (another extract, folder or output)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
WORK="${WORK:-$DATA/transit-lines}"
OUT="${OUT:-$DATA/tiles/transit.pmtiles}"
IMAGE="openwebmap/datatools:local"
mkdir -p "$WORK" "$(dirname "$OUT")"
WORK="$(realpath "$WORK")"
"$ROOT/scripts/data/download.sh" pmtiles
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
source "$ROOT/scripts/data/filter-layer.sh"
source "$ROOT/scripts/data/regions.sh"
if [[ -z ${IN:-} ]]; then
  # (with a run of its own: the one below has no data folder)
  LAYERS_PBF="$(
    run() { docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" "$IMAGE" "$@"; }
    layers_input >&2 && echo "$LAYERS_PBF"
  )"
  IN="$DATA/$LAYERS_PBF"
fi
IN="$(realpath "$IN")"
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$(dirname "$IN"):/in:ro" -v "$WORK:/work" \
    -w /work "$IMAGE" "$@"
}
PBF="/in/$(basename "$IN")"

echo "==> filtering the OSM extract"
filter_layer "$WORK" "$PBF" \
  r/route=train,light_rail,subway,tram,monorail,bus,trolleybus,ferry r/route_master \
  n/railway=station,halt,tram_stop
# ways cut at the extract's edge name nodes it doesn't have
run osmium add-locations-to-ways -n --ignore-missing-nodes filtered.osm.pbf -o loc.osm.pbf \
  --overwrite

echo "==> OPL"
run osmium cat -t relation -f opl,add_metadata=false loc.osm.pbf -o relations.opl --overwrite
run osmium cat -t way -f opl,add_metadata=false,locations_on_ways=true loc.osm.pbf \
  -o ways.opl --overwrite
run osmium tags-filter -R loc.osm.pbf n/railway=station,halt,tram_stop \
  -f opl,add_metadata=false -o nodes.opl --overwrite

echo "==> lines and stops"
# Temporary SQLite files go in WORK alongside the OPL inputs.
node --max-old-space-size=4000 "$ROOT/scripts/data/build-transit-lines.ts" \
  "$WORK/relations.opl" "$WORK/ways.opl" "$WORK/nodes.opl" \
  "$WORK/lines.geojsonl" "$WORK/stops.geojsonl"

echo "==> tiles"
# lines must not get gaps: no dropping; tippecanoe simplifies them per zoom instead
run tippecanoe -t /work -o transit.mbtiles -Z5 -z14 --simplification=4 --force \
  -L lines:lines.geojsonl -L stops:stops.geojsonl
lean_pmtiles convert "$WORK/transit.mbtiles" "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
ls -la "$OUT"
# intermediates are a few GB
rm -f "$WORK"/*.osm.pbf "$WORK"/*.opl "$WORK"/*.geojsonl "$WORK"/*.mbtiles
