#!/usr/bin/env bash
# What scripts/build-store.ts reads from OSM: the places and, for how quiet they are, the busy
# roads and the railways. Needs osmium-tool (scripts/data/download.sh runs it in a container).
#   apps/ask/scripts/extract-osm.sh <in.osm.pbf> <w,s,e,n|all> <out folder>
set -euo pipefail
in=$1 box=$2 out=$3
mkdir -p "$out"
part="$out/part.osm.pbf"
if [[ $box == all ]]; then ln -sf "$(realpath "$in")" "$part"; else
  osmium extract --overwrite -s smart -b "$box" "$in" -o "$part"
fi
# (the keys are KIND_KEYS of src/places.ts; a place's name says where a question is about)
osmium tags-filter --overwrite "$part" -o "$out/pois.osm.pbf" \
  nwr/amenity,shop,leisure,tourism,sport,historic,natural,healthcare,office,craft,playground \
  nwr/man_made,club,emergency nwr/railway=station,halt,tram_stop nwr/waterway=waterfall \
  nwr/landuse=cemetery,winter_sports,recreation_ground,village_green \
  nwr/highway=services,rest_area,trailhead,bus_stop \
  nwr/aerialway=cable_car,gondola,mixed_lift,chair_lift,station \
  nwr/place=city,town,village,suburb,quarter,neighbourhood,hamlet,island,square
osmium export --overwrite "$out/pois.osm.pbf" -a type,id -f geojsonseq -o "$out/pois.geojsonl"
osmium tags-filter --overwrite "$part" -o "$out/roads.osm.pbf" \
  w/highway=motorway,motorway_link,trunk,trunk_link,primary,secondary,tertiary \
  w/railway=rail,light_rail,narrow_gauge,subway,tram
osmium export --overwrite "$out/roads.osm.pbf" --geometry-types=linestring \
  -c <(printf '{"include_tags":["highway","railway","tunnel","covered","service","usage"]}') \
  -f geojsonseq -o "$out/roads.geojsonl"
rm -f "$part" "$out/pois.osm.pbf" "$out/roads.osm.pbf"
