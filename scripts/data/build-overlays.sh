#!/usr/bin/env bash
# Builds our own map layers from the region's OSM extract into data/tiles/overlays.pmtiles:
#   routes   hiking and cycling route relations (international → local, by zoom)
#   indoor   rooms and corridors with their level (zoom 15+, overzoomed beyond)
#   junctions  numbered junctions of the cycling and walking node networks (fietsknooppunten,
#            wandelknooppunten, Knotenpunkte; OSM rcn_ref / rwn_ref), zoom 11–15
#   pois     the named offices and healthcare places the basemap leaves out, and toilets and
#            playgrounds mapped as an area without a name, and the places of worship whose name
#            only another source has (extra-pois.ts; data/worship/names/names.jsonl, when
#            build-worship-names.sh made one), and the Overture places OSM lacks
#            (data/overture/places.geojsonl, when build-overture.sh made one), zoom 15,
#            overzoomed beyond (the web app's `pois_extra` layer)
# and data/tiles/junctions-{cycling,hiking}.json and junctions/, the same junctions for
# planning a trip by their numbers, and data/tiles/boundaries.pmtiles, the admin boundaries
# (countries to districts) that the web app draws around a selected place, and
# data/tiles/carparks.json, the park-and-ride and hikers' car parks the transit service drives
# to (docs/data-sources/transit.md#park-and-ride; it reloads the file when it changes), and
# data/tiles/hiking-routes.json, the hiking routes as one line each for hikes by public
# transport (docs/data-sources/transit.md#hikes; reloaded the same way), and
# data/tiles/pois.pmtiles, the `pois` layer alone, for the Android app's offline regions
# (build-offline.sh), the Overture places included.
# Licence: OpenStreetMap contributors, ODbL (same as the basemap); the Overture places in
# `pois` are a derivative database of it, also ODbL (docs/data-sources/overture-places.md).
# Traffic lights on a route come from the routing graph (Valhalla), not from these tiles.
#
#   scripts/data/build-overlays.sh        (~5 min; needs data/valhalla/region.osm.pbf and
#                                          data/osm/admin-boundaries.osm.pbf: download.sh osm)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# OWM_DATA: another data folder (a test build of your own, with the inputs linked in)
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/overlays"
IMAGE="openwebmap/datatools:local"
# before 24.2 Node has no import.meta.main: hiking-routes.ts, extra-pois.ts and
# boundary-lines.ts would write nothing and still exit 0
node --input-type=module -e 'process.exit(import.meta.main ? 0 : 1)' || {
  echo "build-overlays.sh needs Node >= 24.2 (this is $(node --version || echo "no Node"))" >&2
  exit 1
}
mkdir -p "$OUT" "$DATA/tiles"
[[ -s "$DATA/osm/admin-boundaries.osm.pbf" ]] || {
  echo "no data/osm/admin-boundaries.osm.pbf — run: scripts/data/download.sh osm" >&2
  exit 1
}
"$ROOT/scripts/data/download.sh" pmtiles
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -v "$ROOT/scripts/data:/scripts:ro" \
    -e OSM_CONFIG_FILE=/scripts/overlays-osmconf.ini -e OSM_MAX_TMPFILE_SIZE=4000 \
    -e OSM_USE_CUSTOM_INDEXING=NO \
    -w /data/overlays "$IMAGE" "$@"
}

echo "==> filtering the OSM extract"
run osmium tags-filter /data/valhalla/region.osm.pbf \
  r/route=hiking,foot,bicycle,mtb nwr/indoor=room,corridor,area,level n/rcn_ref n/rwn_ref \
  nwr/healthcare nwr/office nwr/amenity=place_of_worship wr/amenity=toilets \
  wr/leisure=playground -o filtered.raw.osm.pbf --overwrite
# region.osm.pbf joins four country extracts: objects on the borders are in it twice
run osmium sort filtered.raw.osm.pbf -o filtered.sorted.osm.pbf --overwrite
run osmium merge filtered.sorted.osm.pbf -o filtered.osm.pbf --overwrite

echo "==> routes"
run ogr2ogr -f GeoJSONSeq routes.raw.geojsonl filtered.osm.pbf multilinestrings \
  -where "route IN ('hiking','foot','bicycle','mtb')" -overwrite
node "$ROOT/scripts/data/overlay-zooms.ts" <"$OUT/routes.raw.geojsonl" >"$OUT/routes.geojsonl"
# the hiking routes as one line each, for hikes by public transport (transit service)
node "$ROOT/scripts/data/hiking-routes.ts" "$OUT/routes.raw.geojsonl" "$DATA/tiles/hiking-routes.json"

echo "==> indoor"
run ogr2ogr -f GeoJSONSeq indoor.geojsonl filtered.osm.pbf multipolygons \
  -where "indoor IS NOT NULL" -select osm_id,name,indoor,level,ref -overwrite
run ogr2ogr -f GeoJSONSeq indoor-lines.geojsonl filtered.osm.pbf lines \
  -where "indoor IS NOT NULL" -select osm_id,name,indoor,level -overwrite
cat "$OUT/indoor-lines.geojsonl" >>"$OUT/indoor.geojsonl"

echo "==> junctions"
run ogr2ogr -f GeoJSONSeq junctions.raw.geojsonl filtered.osm.pbf points \
  -where "rcn_ref IS NOT NULL OR rwn_ref IS NOT NULL" -select osm_id,rcn_ref,rwn_ref -overwrite
node "$ROOT/scripts/data/build-junctions.ts" "$OUT/junctions.raw.geojsonl" \
  "$OUT/junctions.geojsonl" "$DATA/tiles"
source "$ROOT/scripts/data/regions.sh"
# only a faster way to the files above: without the cells the apps load those. The previous
# build's cells must go then, their junctions are older.
cells_warning=""
if ! node "$ROOT/scripts/data/junction-tiles.ts" "$DATA/tiles" "$TILES_BBOX"; then
  rm -rf "$DATA/tiles/junctions"
  cells_warning="WARNING: no junction cells (data/tiles/junctions), junction-tiles.ts failed: planning a trip by junction numbers works, but its first use is slower"
  echo "$cells_warning" >&2
fi

echo "==> extra POIs"
run osmium tags-filter filtered.osm.pbf nwr/healthcare nwr/office nwr/amenity=place_of_worship \
  wr/amenity=toilets wr/leisure=playground -o pois.osm.pbf --overwrite
run osmium export pois.osm.pbf -a type,id -f geojsonseq --geometry-types=point,polygon \
  -o pois.raw.geojsonseq --overwrite
# the names OSM lacks for places of worship: the last build-worship-names.sh's
worship=()
if [[ -s $DATA/worship/names/names.jsonl ]]; then
  worship=("$DATA/worship/names/names.jsonl")
  echo "with $(wc -l <"${worship[0]}") names for places of worship (${worship[0]})"
else
  echo "no names for places of worship (scripts/data/build-worship-names.sh): OSM's only"
fi
node "$ROOT/scripts/data/extra-pois.ts" "${worship[@]}" \
  <"$OUT/pois.raw.geojsonseq" >"$OUT/pois.geojsonl"
# the Overture places OSM lacks (ADR 0020): the last build-overture.sh's
if [[ -s $DATA/overture/places.geojsonl ]]; then
  cat "$DATA/overture/places.geojsonl" >>"$OUT/pois.geojsonl"
  echo "with $(wc -l <"$DATA/overture/places.geojsonl") Overture places ($DATA/overture)"
else
  echo "no Overture places (scripts/data/build-overture.sh): OSM's only"
fi

echo "==> car parks"
run osmium tags-filter /data/valhalla/region.osm.pbf nwr/park_ride nwr/hiking=yes \
  -o carparks.osm.pbf --overwrite
run osmium export carparks.osm.pbf -a type,id -f geojsonseq -o carparks.geojsonseq --overwrite
python3 "$ROOT/scripts/data/transit-carparks.py" "$OUT/carparks.geojsonseq" "$DATA/tiles/carparks.json"

echo "==> boundaries"
# admin-boundaries.osm.pbf: the boundary relations, with complete country relations
# (download.sh boundaries)
run osmium tags-filter /data/osm/admin-boundaries.osm.pbf r/boundary=administrative \
  -o boundaries.osm.pbf --overwrite
run osmium export boundaries.osm.pbf -o boundaries.raw.geojsonl -f geojsonseq \
  --geometry-types=polygon -a type,id --overwrite
node "$ROOT/scripts/data/boundary-lines.ts" <"$OUT/boundaries.raw.geojsonl" >"$OUT/boundaries.geojsonl"

echo "==> tiles"
# every layer up to zoom 15, the archive's maximum (indoor): beyond the last zoom a layer has,
# MapLibre finds nothing in the archive's deeper tiles (routes vanished from zoom 15 on)
run tippecanoe -o routes.mbtiles -l routes -Z5 -z15 --drop-densest-as-needed \
  --simplification=4 --force routes.geojsonl
run tippecanoe -o indoor.mbtiles -l indoor -Z15 -z15 --force indoor.geojsonl
run tippecanoe -o junctions.mbtiles -l junctions -Z11 -z15 -r1 --force junctions.geojsonl
# every POI: a dense tile in a city centre has a few hundred
run tippecanoe -o pois.mbtiles -l pois -Z15 -z15 -r1 --no-feature-limit --no-tile-size-limit \
  --force pois.geojsonl
run tile-join -o overlays.mbtiles --force routes.mbtiles indoor.mbtiles junctions.mbtiles \
  pois.mbtiles
"$DATA/bin/pmtiles" convert "$OUT/overlays.mbtiles" "$DATA/tiles/overlays.pmtiles.tmp"
mv "$DATA/tiles/overlays.pmtiles.tmp" "$DATA/tiles/overlays.pmtiles"
"$DATA/bin/pmtiles" convert "$OUT/pois.mbtiles" "$DATA/tiles/pois.pmtiles.tmp"
mv "$DATA/tiles/pois.pmtiles.tmp" "$DATA/tiles/pois.pmtiles"
# an archive of its own: up to z13 and overzoomed beyond (in overlays.pmtiles it would have to
# go to z15 like the indoor maps). No dropped features: the selected outline must be there.
run tippecanoe -o boundaries.mbtiles -l boundaries -Z0 -z13 --no-feature-limit \
  --no-tile-size-limit --force boundaries.geojsonl
"$DATA/bin/pmtiles" convert "$OUT/boundaries.mbtiles" "$DATA/tiles/boundaries.pmtiles.tmp"
mv "$DATA/tiles/boundaries.pmtiles.tmp" "$DATA/tiles/boundaries.pmtiles"
ls -la "$DATA/tiles/overlays.pmtiles" "$DATA/tiles/pois.pmtiles" "$DATA/tiles/boundaries.pmtiles" "$DATA/tiles"/junctions-*.json
# intermediates are several GB
rm -f "$OUT"/*.osm.pbf "$OUT"/*.geojsonl "$OUT"/*.geojsonseq "$OUT"/*.mbtiles
# again at the end: the one above is far up in the log
if [[ -n $cells_warning ]]; then echo "$cells_warning" >&2; fi
