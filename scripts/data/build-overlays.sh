#!/usr/bin/env bash
# Builds our own map layers from the region's OSM extract into data/tiles/overlays.pmtiles:
#   routes   hiking and cycling route relations (international → local, by zoom)
#   indoor   rooms and corridors with their level (zoom 15+, overzoomed beyond)
#   junctions  numbered junctions of the cycling and walking node networks (fietsknooppunten,
#            wandelknooppunten, Knotenpunkte; OSM rcn_ref / rwn_ref), zoom 11–15
#   pois     the named offices and healthcare places the basemap leaves out, unnamed toilet
#            areas, public playgrounds, and the places of worship whose name
#            only another source has (extra-pois.ts; data/worship/names/names.jsonl, when
#            build-worship-names.sh made one), and the Overture places OSM lacks
#            (data/overture/places.geojsonl, when build-overture.sh made one), zoom 15,
#            overzoomed beyond (the web app's `pois_extra` layer)
# and data/tiles/junctions-{cycling,hiking}.json and junctions/, the same junctions for
# planning a trip by their numbers, and data/tiles/boundaries.pmtiles, the admin boundaries
# (countries to districts) that the web app draws around a selected place, and
# data/tiles/carparks.json, the park-and-ride and hikers' car parks the transit service drives
# to (docs/data-sources/transit.md#park-and-ride; it reloads the file when it changes), and
# data/tiles/subway-entrances.json, the entrances of metro stations for the timetable import
# (docs/data-sources/map-layers.md), and
# data/tiles/hiking-routes.json, the hiking routes as one line each for hikes by public
# transport (docs/data-sources/transit.md#hikes; reloaded the same way), and
# data/tiles/pois.pmtiles, the `pois` layer alone, for the Android app's offline regions
# (build-offline.sh), the Overture places included.
# Licence: OpenStreetMap contributors, ODbL (same as the basemap); the Overture places in
# `pois` are a derivative database of it, also ODbL (docs/data-sources/overture-places.md).
# Traffic lights on a route come from the routing graph (Valhalla), not from these tiles.
#
#   scripts/data/build-overlays.sh              everything (needs data/valhalla/region.osm.pbf
#                                               and data/osm/admin-boundaries.osm.pbf:
#                                               download.sh osm)
#   scripts/data/build-overlays.sh <part ...>   only these parts:
#       routes indoor junctions pois   each leaves data/overlays/<part>.mbtiles for join
#                                      (routes also writes hiking-routes.json, junctions the
#                                      junction files)
#       carparks entrances boundaries  each writes its own file in data/tiles
#       join                           overlays.pmtiles from the four .mbtiles, and pois.pmtiles
#     No part but join needs another one, so each can have a machine of its own
#     (.github/workflows/region-data.yml).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# OWM_DATA: another data folder (a test build of your own, with the inputs linked in)
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/overlays"
IMAGE="openwebmap/datatools:local"
parts=("$@")
((${#parts[@]})) || parts=(routes indoor junctions pois carparks entrances boundaries join)
for p in "${parts[@]}"; do
  [[ $p =~ ^(routes|indoor|junctions|pois|carparks|entrances|boundaries|join)$ ]] ||
    { echo "unknown part: $p" >&2; exit 1; }
done
# before 24.2 Node has no import.meta.main: hiking-routes.ts, extra-pois.ts and
# boundary-lines.ts would write nothing and still exit 0
node --input-type=module -e 'process.exit(import.meta.main ? 0 : 1)' || {
  echo "build-overlays.sh needs Node >= 24.2 (this is $(node --version || echo "no Node"))" >&2
  exit 1
}
mkdir -p "$OUT" "$DATA/tiles"
if [[ " ${parts[*]} " == *" boundaries "* && ! -s $DATA/osm/admin-boundaries.osm.pbf ]]; then
  echo "no data/osm/admin-boundaries.osm.pbf — run: scripts/data/download.sh osm" >&2
  exit 1
fi
"$ROOT/scripts/data/download.sh" pmtiles
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -v "$ROOT/scripts/data:/scripts:ro" \
    -e OSM_CONFIG_FILE=/scripts/overlays-osmconf.ini -e OSM_MAX_TMPFILE_SIZE=4000 \
    -e OSM_USE_CUSTOM_INDEXING=NO \
    -w /data/overlays "$IMAGE" "$@"
}
# (its temporary files, several times the input, next to the data and not in the container)
tiles() { run tippecanoe -t /data/overlays "$@"; }
# layer <name> <tippecanoe's options ...>: data/overlays/<name>.geojsonl as <name>.mbtiles for join.
# A region can have nothing of a layer (no numbered junctions in Georgia), and tippecanoe fails
# without a feature: then the .mbtiles is an empty file, which join leaves out. It only gets its
# name once it is complete, so what a failed build leaves is never taken for that.
layer() {
  local name=$1
  shift
  rm -f "${OUT:?}/$name.mbtiles"
  if [[ ! -s $OUT/$name.geojsonl ]]; then
    echo "$name: nothing in this region, overlays.pmtiles will have no such layer"
    : >"$OUT/$name.mbtiles"
    return 0
  fi
  tiles -o "$name.part.mbtiles" -l "$name" "$@" --force "$name.geojsonl"
  mv "$OUT/$name.part.mbtiles" "$OUT/$name.mbtiles"
}
# publish <name>: data/overlays/<name>.mbtiles as data/tiles/<name>.pmtiles
publish() {
  lean_pmtiles convert "$OUT/$1.mbtiles" "$DATA/tiles/$1.pmtiles.tmp"
  mv "$DATA/tiles/$1.pmtiles.tmp" "$DATA/tiles/$1.pmtiles"
  ls -la "$DATA/tiles/$1.pmtiles"
}
source "$ROOT/scripts/data/filter-layer.sh"
source "$ROOT/scripts/data/regions.sh"
if [[ "${parts[*]}" =~ (routes|indoor|junctions|pois|carparks|entrances) ]]; then layers_input; fi

# Every tile layer of overlays.pmtiles goes up to zoom 15, the archive's maximum (indoor):
# beyond the last zoom a layer has, MapLibre finds nothing in the archive's deeper tiles
# (routes vanished from zoom 15 on).

build_routes() {
  filter_layer "$OUT" "/data/$LAYERS_PBF" r/route=hiking,foot,bicycle,mtb
  run ogr2ogr -f GeoJSONSeq routes.raw.geojsonl filtered.osm.pbf multilinestrings \
    -where "route IN ('hiking','foot','bicycle','mtb')" -overwrite
  node "$ROOT/scripts/data/overlay-zooms.ts" <"$OUT/routes.raw.geojsonl" >"$OUT/routes.geojsonl"
  # the hiking routes as one line each, for hikes by public transport (transit service)
  node "$ROOT/scripts/data/hiking-routes.ts" "$OUT/routes.raw.geojsonl" "$DATA/tiles/hiking-routes.json"
  layer routes -Z5 -z15 --drop-densest-as-needed --simplification=4
}

build_indoor() {
  # The other layers' filters are in the list because their objects can be on the indoor map
  # too: an office mapped as `indoor=yes` is there because it is an office. Of all that, GDAL
  # only gets what has the tag.
  filter_layer "$OUT" "/data/$LAYERS_PBF" \
    r/route=hiking,foot,bicycle,mtb nwr/indoor=room,corridor,area,level n/rcn_ref n/rwn_ref \
    nwr/healthcare nwr/office nwr/amenity=place_of_worship wr/amenity=toilets \
    wr/leisure=playground
  run osmium tags-filter filtered.osm.pbf nwr/indoor -o indoor.osm.pbf --overwrite
  run ogr2ogr -f GeoJSONSeq indoor.geojsonl indoor.osm.pbf multipolygons \
    -where "indoor IS NOT NULL" -select osm_id,name,indoor,level,ref -overwrite
  run ogr2ogr -f GeoJSONSeq indoor-lines.geojsonl indoor.osm.pbf lines \
    -where "indoor IS NOT NULL" -select osm_id,name,indoor,level -overwrite
  cat "$OUT/indoor-lines.geojsonl" >>"$OUT/indoor.geojsonl"
  layer indoor -Z15 -z15
}

cells_warning=""
build_junctions() {
  filter_layer "$OUT" "/data/$LAYERS_PBF" n/rcn_ref n/rwn_ref
  run ogr2ogr -f GeoJSONSeq junctions.raw.geojsonl filtered.osm.pbf points \
    -where "rcn_ref IS NOT NULL OR rwn_ref IS NOT NULL" -select osm_id,rcn_ref,rwn_ref -overwrite
  node "$ROOT/scripts/data/build-junctions.ts" "$OUT/junctions.raw.geojsonl" \
    "$OUT/junctions.geojsonl" "$DATA/tiles"
  # only a faster way to the files above: without the cells the apps load those. The previous
  # build's cells must go then, their junctions are older.
  if ! node "$ROOT/scripts/data/junction-tiles.ts" "$DATA/tiles" "$TILES_BOXES"; then
    rm -rf "${DATA:?}/tiles/junctions"
    cells_warning="WARNING: no junction cells (data/tiles/junctions), junction-tiles.ts failed: planning a trip by junction numbers works, but its first use is slower"
    echo "$cells_warning" >&2
  fi
  ls -la "$DATA/tiles"/junctions-*.json
  layer junctions -Z11 -z15 -r1
}

build_pois() {
  run osmium tags-filter "/data/$LAYERS_PBF" nwr/healthcare nwr/office \
    nwr/amenity=place_of_worship wr/amenity=toilets nwr/leisure=playground \
    -o pois.osm.pbf --overwrite
  run osmium export pois.osm.pbf -a type,id -f geojsonseq --geometry-types=point,polygon \
    -o pois.raw.geojsonseq --overwrite
  # the names OSM lacks for places of worship: the last build-worship-names.sh's
  local worship=()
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
  # every POI: a dense tile in a city centre has a few hundred. (Not `layer`: a region without
  # one office, doctor or church is a mistake, and pois.pmtiles has to have something.)
  tiles -o pois.mbtiles -l pois -Z15 -z15 -r1 --no-feature-limit --no-tile-size-limit \
    --force pois.geojsonl
}

build_carparks() {
  run osmium tags-filter "/data/$LAYERS_PBF" nwr/park_ride nwr/hiking=yes \
    -o carparks.osm.pbf --overwrite
  run osmium export carparks.osm.pbf -a type,id -f geojsonseq -o carparks.geojsonseq --overwrite
  python3 "$ROOT/scripts/data/transit-carparks.py" "$OUT/carparks.geojsonseq" "$DATA/tiles/carparks.json"
}

build_entrances() {
  run osmium tags-filter "/data/$LAYERS_PBF" n/railway=subway_entrance -o entrances.osm.pbf --overwrite
  run osmium export entrances.osm.pbf -f geojsonseq -o entrances.geojsonseq --overwrite
  python3 "$ROOT/scripts/data/transit-entrances.py" "$OUT/entrances.geojsonseq" "$DATA/tiles/subway-entrances.json"
}

build_boundaries() {
  # admin-boundaries.osm.pbf: the boundary relations, with complete country relations
  # (download.sh boundaries)
  run osmium tags-filter /data/osm/admin-boundaries.osm.pbf r/boundary=administrative \
    -o boundaries.osm.pbf --overwrite
  run osmium export boundaries.osm.pbf -o boundaries.raw.geojsonl -f geojsonseq \
    --geometry-types=polygon -a type,id --overwrite
  node "$ROOT/scripts/data/boundary-lines.ts" <"$OUT/boundaries.raw.geojsonl" >"$OUT/boundaries.geojsonl"
  # an archive of its own: up to z13 and overzoomed beyond (in overlays.pmtiles it would have to
  # go to z15 like the indoor maps). No dropped features: the selected outline must be there.
  tiles -o boundaries.mbtiles -l boundaries -Z0 -z13 --no-feature-limit \
    --no-tile-size-limit --force boundaries.geojsonl
  publish boundaries
  rm -f "${OUT:?}/boundaries.mbtiles"
}

build_join() {
  local f layers=()
  for f in routes indoor junctions pois; do
    [[ -e $OUT/$f.mbtiles ]] ||
      { echo "join: no $OUT/$f.mbtiles (build-overlays.sh $f)" >&2; return 1; }
    # (empty: the region has nothing of it, see `layer`)
    if [[ $f == pois || -s $OUT/$f.mbtiles ]]; then layers+=("$f.mbtiles"); fi
  done
  run tile-join -o overlays.mbtiles --force "${layers[@]}"
  publish overlays
  # the `pois` layer alone, for the Android app's offline regions
  publish pois
  rm -f "${OUT:?}"/{routes,indoor,junctions,pois,overlays}.mbtiles
}

for p in "${parts[@]}"; do
  echo "==> $(date +%H:%M:%S) $p"
  "build_$p"
  # intermediates are several GB: gone before the next part starts
  rm -f "${OUT:?}"/*.osm.pbf "${OUT:?}"/*.geojsonl "${OUT:?}"/*.geojsonseq
done
# again at the end: the one above is far up in the log
if [[ -n $cells_warning ]]; then echo "$cells_warning" >&2; fi
