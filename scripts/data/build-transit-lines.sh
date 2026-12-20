#!/usr/bin/env bash
# Builds the public transport map layer, data/tiles/transit.pmtiles, from the region's OSM
# extract: train, S-Bahn, U-Bahn, tram, bus and ferry route relations, bundled per stretch of
# track (scripts/data/transit-lines.ts), and stations and tram stops.
# Licence: OpenStreetMap contributors, ODbL (same as the basemap).
#
#   scripts/data/build-transit-lines.sh   (~20 min, peak ~2.3 GB RAM; needs data/valhalla/region.osm.pbf)
#   IN=… WORK=… OUT=… scripts/data/build-transit-lines.sh   (another extract, folder or output)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
IN="$(realpath "${IN:-$DATA/valhalla/region.osm.pbf}")"
WORK="${WORK:-$DATA/transit-lines}"
OUT="${OUT:-$DATA/tiles/transit.pmtiles}"
IMAGE="openwebmap/datatools:local"
mkdir -p "$WORK" "$(dirname "$OUT")"
WORK="$(realpath "$WORK")"
"$ROOT/scripts/data/download.sh" pmtiles
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$(dirname "$IN"):/in:ro" -v "$WORK:/work" \
    -w /work "$IMAGE" "$@"
}
PBF="/in/$(basename "$IN")"

echo "==> filtering the OSM extract"
run osmium tags-filter "$PBF" \
  r/route=train,light_rail,subway,tram,monorail,bus,trolleybus,ferry r/route_master \
  n/railway=station,halt,tram_stop \
  -o raw.osm.pbf --overwrite
# region.osm.pbf joins four country extracts: objects on the borders are in it twice
run osmium sort raw.osm.pbf -o sorted.osm.pbf --overwrite
run osmium merge sorted.osm.pbf -o merged.osm.pbf --overwrite
# ways cut at the extract's edge name nodes it doesn't have
run osmium add-locations-to-ways -n --ignore-missing-nodes merged.osm.pbf -o loc.osm.pbf \
  --overwrite

echo "==> OPL"
run osmium cat -t relation -f opl,add_metadata=false loc.osm.pbf -o relations.opl --overwrite
run osmium cat -t way -f opl,add_metadata=false,locations_on_ways=true loc.osm.pbf \
  -o ways.opl --overwrite
run osmium tags-filter -R loc.osm.pbf n/railway=station,halt,tram_stop \
  -f opl,add_metadata=false -o nodes.opl --overwrite

echo "==> lines and stops"
# peak 2.3 GB for DE + NL + BE + LU (2026-12)
node --max-old-space-size=4000 "$ROOT/scripts/data/build-transit-lines.ts" \
  "$WORK/relations.opl" "$WORK/ways.opl" "$WORK/nodes.opl" \
  "$WORK/lines.geojsonl" "$WORK/stops.geojsonl"

echo "==> tiles"
# lines must not get gaps: no dropping; tippecanoe simplifies them per zoom instead
run tippecanoe -o transit.mbtiles -Z5 -z14 --simplification=4 --force \
  -L lines:lines.geojsonl -L stops:stops.geojsonl
"$DATA/bin/pmtiles" convert "$WORK/transit.mbtiles" "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
ls -la "$OUT"
# intermediates are a few GB
rm -f "$WORK"/*.osm.pbf "$WORK"/*.opl "$WORK"/*.geojsonl "$WORK"/*.mbtiles
