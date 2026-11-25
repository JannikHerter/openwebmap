#!/usr/bin/env bash
# Builds our own map layers from the region's OSM extract into data/tiles/overlays.pmtiles:
#   routes   hiking and cycling route relations (international → local, by zoom)
#   signals  traffic lights (zoom 13+)
#   indoor   rooms and corridors with their level (zoom 15+, overzoomed beyond)
# Licence: OpenStreetMap contributors, ODbL (same as the basemap).
#
#   scripts/data/build-overlays.sh        (~5 min; needs data/valhalla/region.osm.pbf)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
OUT="$DATA/overlays"
IMAGE="openwebmap/datatools:local"
mkdir -p "$OUT" "$DATA/tiles"
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -v "$ROOT/scripts/data:/scripts:ro" \
    -e OSM_CONFIG_FILE=/scripts/overlays-osmconf.ini -e OSM_MAX_TMPFILE_SIZE=4000 \
    -e OSM_USE_CUSTOM_INDEXING=NO \
    -w /data/overlays "$IMAGE" "$@"
}

echo "==> filtering the OSM extract"
run osmium tags-filter /data/valhalla/region.osm.pbf \
  r/route=hiking,foot,bicycle,mtb n/highway=traffic_signals nwr/indoor=room,corridor,area,level \
  -o filtered.raw.osm.pbf --overwrite
# region.osm.pbf joins four country extracts: objects on the borders are in it twice
run osmium sort filtered.raw.osm.pbf -o filtered.sorted.osm.pbf --overwrite
run osmium merge filtered.sorted.osm.pbf -o filtered.osm.pbf --overwrite

echo "==> routes"
run ogr2ogr -f GeoJSONSeq routes.raw.geojsonl filtered.osm.pbf multilinestrings \
  -where "route IN ('hiking','foot','bicycle','mtb')" -overwrite
node "$ROOT/scripts/data/overlay-zooms.ts" <"$OUT/routes.raw.geojsonl" >"$OUT/routes.geojsonl"

echo "==> traffic lights"
run ogr2ogr -f GeoJSONSeq signals.geojsonl filtered.osm.pbf points \
  -where "highway = 'traffic_signals'" -select osm_id -overwrite

echo "==> indoor"
run ogr2ogr -f GeoJSONSeq indoor.geojsonl filtered.osm.pbf multipolygons \
  -where "indoor IS NOT NULL" -select osm_id,name,indoor,level,ref -overwrite
run ogr2ogr -f GeoJSONSeq indoor-lines.geojsonl filtered.osm.pbf lines \
  -where "indoor IS NOT NULL" -select osm_id,name,indoor,level -overwrite
cat "$OUT/indoor-lines.geojsonl" >>"$OUT/indoor.geojsonl"

echo "==> tiles"
run tippecanoe -o routes.mbtiles -l routes -Z5 -z14 --drop-densest-as-needed \
  --simplification=4 --force routes.geojsonl
run tippecanoe -o signals.mbtiles -l signals -Z13 -z14 --force signals.geojsonl
run tippecanoe -o indoor.mbtiles -l indoor -Z15 -z15 --force indoor.geojsonl
run tile-join -o overlays.mbtiles --force routes.mbtiles signals.mbtiles indoor.mbtiles
"$DATA/bin/pmtiles" convert "$OUT/overlays.mbtiles" "$DATA/tiles/overlays.pmtiles.tmp"
mv "$DATA/tiles/overlays.pmtiles.tmp" "$DATA/tiles/overlays.pmtiles"
ls -la "$DATA/tiles/overlays.pmtiles"
# intermediates are several GB
rm -f "$OUT"/*.osm.pbf "$OUT"/*.geojsonl "$OUT"/*.mbtiles
