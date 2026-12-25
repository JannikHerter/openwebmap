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
# (build-offline.sh), the Overture places included, and
# the themes (themes.sh), layers with an archive of their own: data/tiles/pistes.pmtiles, ski
# pistes and lifts (docs/data-sources/pistes.md), cycleways.pmtiles, cycle tracks and lanes
# (docs/data-sources/cycleways.md), and trails.pmtiles, how hard paths are, huts, shelters and
# drinking water (docs/data-sources/trails.md).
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
#       carparks boundaries pistes cycleways trails   each writes its own file in data/tiles
#       join                           overlays.pmtiles from the four .mbtiles, and pois.pmtiles
#     No part but join needs another one, so each can have a machine of its own
#     (.github/workflows/region-data.yml).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# OWM_DATA: another data folder (a test build of your own, with the inputs linked in)
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/overlays"
IMAGE="openwebmap/datatools:local"
source "$ROOT/scripts/data/themes.sh"
all=(routes indoor junctions pois carparks boundaries "${THEMES[@]}" join)
parts=("$@")
((${#parts[@]})) || parts=("${all[@]}")
for p in "${parts[@]}"; do
  [[ " ${all[*]} " == *" $p "* ]] || { echo "unknown part: $p" >&2; exit 1; }
done
# before 24.2 Node has no import.meta.main: hiking-routes.ts, extra-pois.ts, pistes.ts,
# cycleways.ts, trails.ts and boundary-lines.ts would write nothing and still exit 0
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
# publish <name>: data/overlays/<name>.mbtiles as data/tiles/<name>.pmtiles
publish() {
  "$DATA/bin/pmtiles" convert "$OUT/$1.mbtiles" "$DATA/tiles/$1.pmtiles.tmp"
  mv "$DATA/tiles/$1.pmtiles.tmp" "$DATA/tiles/$1.pmtiles"
  ls -la "$DATA/tiles/$1.pmtiles"
}
source "$ROOT/scripts/data/filter-layer.sh"
# (all but these two read it)
for p in "${parts[@]}"; do
  if [[ $p != boundaries && $p != join ]]; then layers_input; break; fi
done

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
  tiles -o routes.mbtiles -l routes -Z5 -z15 --drop-densest-as-needed \
    --simplification=4 --force routes.geojsonl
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
  tiles -o indoor.mbtiles -l indoor -Z15 -z15 --force indoor.geojsonl
}

cells_warning=""
build_junctions() {
  filter_layer "$OUT" "/data/$LAYERS_PBF" n/rcn_ref n/rwn_ref
  run ogr2ogr -f GeoJSONSeq junctions.raw.geojsonl filtered.osm.pbf points \
    -where "rcn_ref IS NOT NULL OR rwn_ref IS NOT NULL" -select osm_id,rcn_ref,rwn_ref -overwrite
  node "$ROOT/scripts/data/build-junctions.ts" "$OUT/junctions.raw.geojsonl" \
    "$OUT/junctions.geojsonl" "$DATA/tiles"
  source "$ROOT/scripts/data/regions.sh"
  # only a faster way to the files above: without the cells the apps load those. The previous
  # build's cells must go then, their junctions are older.
  if ! node "$ROOT/scripts/data/junction-tiles.ts" "$DATA/tiles" "$TILES_BBOX"; then
    rm -rf "${DATA:?}/tiles/junctions"
    cells_warning="WARNING: no junction cells (data/tiles/junctions), junction-tiles.ts failed: planning a trip by junction numbers works, but its first use is slower"
    echo "$cells_warning" >&2
  fi
  ls -la "$DATA/tiles"/junctions-*.json
  tiles -o junctions.mbtiles -l junctions -Z11 -z15 -r1 --force junctions.geojsonl
}

build_pois() {
  run osmium tags-filter "/data/$LAYERS_PBF" nwr/healthcare nwr/office \
    nwr/amenity=place_of_worship wr/amenity=toilets wr/leisure=playground \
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
  # every POI: a dense tile in a city centre has a few hundred
  tiles -o pois.mbtiles -l pois -Z15 -z15 -r1 --no-feature-limit --no-tile-size-limit \
    --force pois.geojsonl
}

build_carparks() {
  run osmium tags-filter "/data/$LAYERS_PBF" nwr/park_ride nwr/hiking=yes \
    -o carparks.osm.pbf --overwrite
  run osmium export carparks.osm.pbf -a type,id -f geojsonseq -o carparks.geojsonseq --overwrite
  python3 "$ROOT/scripts/data/transit-carparks.py" "$OUT/carparks.geojsonseq" "$DATA/tiles/carparks.json"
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

# Cycle tracks and lanes, from zoom 11 on (cycleways.ts says what from which zoom), overzoomed
# beyond 14.
build_cycleways() {
  filter_layer "$OUT" "/data/$LAYERS_PBF" w/highway=cycleway w/cycleway w/cycleway:left \
    w/cycleway:right w/cycleway:both w/bicycle_road=yes w/cyclestreet=yes w/bicycle=designated \
    w/sidewalk:bicycle=designated w/sidewalk:both:bicycle=designated \
    w/sidewalk:left:bicycle=designated w/sidewalk:right:bicycle=designated
  # (the signed routes without their ways: only the numbers count)
  run osmium tags-filter -R "/data/$LAYERS_PBF" r/route=bicycle,mtb \
    -f opl,add_metadata=false -o relations.opl --overwrite
  # (ways cut at the extract's edge name nodes it doesn't have)
  run osmium add-locations-to-ways -n --ignore-missing-nodes filtered.osm.pbf -o located.osm.pbf \
    --overwrite
  run osmium cat -t way -f opl,add_metadata=false,locations_on_ways=true located.osm.pbf \
    -o ways.opl --overwrite
  node "$ROOT/scripts/data/cycleways.ts" "$OUT/relations.opl" "$OUT/ways.opl" "$OUT"
  if [[ ! -s $OUT/cycleways.geojsonl && ! -s $OUT/sides.geojsonl ]]; then
    echo "no cycle tracks or lanes in this region: no cycleways.pmtiles"
    rm -f "$DATA/tiles/cycleways.pmtiles"
    return
  fi
  # (nothing dropped: a gap in a track would be wrong)
  tiles -o cycleways.mbtiles -Z11 -z14 --simplification=4 --force -L cycleways:cycleways.geojsonl \
    -L sides:sides.geojsonl
  publish cycleways
  rm -f "${OUT:?}/cycleways.mbtiles"
}

# How hard paths are, huts, shelters and drinking water, from zoom 10 on (trails.ts says what from
# which zoom), overzoomed beyond 14.
build_trails() {
  run osmium tags-filter "/data/$LAYERS_PBF" nwr/tourism=alpine_hut,wilderness_hut \
    nwr/amenity=shelter,drinking_water nwr/drinking_water=yes -o places.osm.pbf --overwrite
  run osmium export places.osm.pbf -a type,id -f geojsonseq --geometry-types=point,polygon \
    -o places.geojsonseq --overwrite
  filter_layer "$OUT" "/data/$LAYERS_PBF" w/sac_scale w/highway=via_ferrata
  # (the signed routes without their ways: only the numbers count)
  run osmium tags-filter -R "/data/$LAYERS_PBF" r/route=hiking,foot \
    -f opl,add_metadata=false -o relations.opl --overwrite
  # (ways cut at the extract's edge name nodes it doesn't have)
  run osmium add-locations-to-ways -n --ignore-missing-nodes filtered.osm.pbf -o located.osm.pbf \
    --overwrite
  run osmium cat -t way -f opl,add_metadata=false,locations_on_ways=true located.osm.pbf \
    -o ways.opl --overwrite
  node "$ROOT/scripts/data/trails.ts" "$OUT/relations.opl" "$OUT/ways.opl" \
    "$OUT/places.geojsonseq" "$OUT"
  if [[ ! -s $OUT/trails.geojsonl && ! -s $OUT/places.geojsonl ]]; then
    echo "no graded paths, huts or drinking water in this region: no trails.pmtiles"
    rm -f "$DATA/tiles/trails.pmtiles"
    return
  fi
  # (nothing dropped: a gap in a hard path would be wrong)
  tiles -o trails.mbtiles -Z10 -z14 -r1 --simplification=4 --force -L trails:trails.geojsonl \
    -L places:places.geojsonl
  publish trails
  rm -f "${OUT:?}/trails.mbtiles"
}

# Ski pistes and lifts, from zoom 9 on (pistes.ts says what from which zoom), overzoomed beyond 14.
build_pistes() {
  filter_layer "$OUT" "/data/$LAYERS_PBF" wr/piste:type r/route=piste,ski w/railway=funicular \
    w/aerialway=cable_car,gondola,mixed_lift,chair_lift,drag_lift,t-bar,j-bar,platter,rope_tow,magic_carpet
  run osmium tags-filter filtered.osm.pbf wr/piste:type -o areas.osm.pbf --overwrite
  run osmium export areas.osm.pbf -a type,id -f geojsonseq --geometry-types=polygon \
    -o areas.geojsonseq --overwrite
  # (ways cut at the extract's edge name nodes it doesn't have)
  run osmium add-locations-to-ways -n --ignore-missing-nodes filtered.osm.pbf -o located.osm.pbf \
    --overwrite
  run osmium cat -t relation -f opl,add_metadata=false located.osm.pbf -o relations.opl --overwrite
  run osmium cat -t way -f opl,add_metadata=false,locations_on_ways=true located.osm.pbf \
    -o ways.opl --overwrite
  node "$ROOT/scripts/data/pistes.ts" "$OUT/relations.opl" "$OUT/ways.opl" \
    "$OUT/areas.geojsonseq" "$OUT"
  # (a flat country has none, and tippecanoe fails without a feature)
  if [[ ! -s $OUT/pistes.geojsonl && ! -s $OUT/areas.geojsonl && ! -s $OUT/lifts.geojsonl ]]; then
    echo "no pistes or lifts in this region: no pistes.pmtiles"
    rm -f "$DATA/tiles/pistes.pmtiles"
    return
  fi
  # (nothing dropped: a gap in a piste would be wrong, and the fullest tile has 45 kB)
  tiles -o pistes.mbtiles -Z9 -z14 --simplification=4 --force -L pistes:pistes.geojsonl \
    -L areas:areas.geojsonl -L lifts:lifts.geojsonl
  publish pistes
  rm -f "${OUT:?}/pistes.mbtiles"
}

build_join() {
  local f
  for f in routes indoor junctions pois; do
    [[ -e $OUT/$f.mbtiles ]] ||
      { echo "join: no $OUT/$f.mbtiles (build-overlays.sh $f)" >&2; return 1; }
  done
  run tile-join -o overlays.mbtiles --force routes.mbtiles indoor.mbtiles junctions.mbtiles \
    pois.mbtiles
  publish overlays
  # the `pois` layer alone, for the Android app's offline regions
  publish pois
  rm -f "${OUT:?}"/{routes,indoor,junctions,pois,overlays}.mbtiles
}

for p in "${parts[@]}"; do
  echo "==> $(date +%H:%M:%S) $p"
  "build_$p"
  # intermediates are several GB: gone before the next part starts
  rm -f "${OUT:?}"/*.osm.pbf "${OUT:?}"/*.geojsonl "${OUT:?}"/*.geojsonseq "${OUT:?}"/*.opl
done
# again at the end: the one above is far up in the log
if [[ -n $cells_warning ]]; then echo "$cells_warning" >&2; fi
