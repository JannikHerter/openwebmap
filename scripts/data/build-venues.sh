#!/usr/bin/env bash
# The outlines of venues (malls, stations, airports and terminals, museums, zoos, hospitals,
# universities, exhibition centres, stadiums) for "At this place" on the place card: the
# geocoder lists the places inside them (apps/geocoder/src/venues.rs, its /inside). The transit
# service plans trips to an airport to its terminals (apps/transit/src/airports.ts).
#
# From the region's OSM extract rather than the Photon dumps: those leave out unnamed objects,
# and the main buildings of Frankfurt, München and Köln Hbf are unnamed building=train_station
# ways next to a station node. Writes data/geocoder/venues.geojsonl (one polygon per line,
# GeoJSON with @type, @id and a few tags; ~19 MB, ~24k venues for DE+NL+BE+LU in 2026-12),
# then restarts the geocoder, which reads it on start (SWAP=0 on a separate builder).
# Licence: OpenStreetMap contributors, ODbL.
#
#   scripts/data/build-venues.sh        (~4 min; needs data/valhalla/region.osm.pbf)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# OWM_DATA: another data folder (a test build, a GitHub runner)
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/venues"
IMAGE="openwebmap/datatools:local"
read -r -a COMPOSE <<<"${COMPOSE:-docker compose -f $ROOT/infra/docker-compose.yml}"
mkdir -p "$OUT" "$DATA/geocoder"
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -v "$ROOT/scripts/data:/scripts:ro" \
    -w /data/venues "$IMAGE" "$@"
}

source "$ROOT/scripts/data/filter-layer.sh"
layers_input
echo "==> filtering the OSM extract"
# keep the list in step with venues::group_of (apps/geocoder), VENUES (apps/web
# place/inside.ts) and LAYER_FILTERS (filter-layer.sh)
run osmium tags-filter "/data/$LAYERS_PBF" \
  wr/shop=mall,department_store wr/building=train_station wr/public_transport=station \
  wr/railway=station wr/aeroway=terminal,aerodrome wr/tourism=museum,zoo,theme_park \
  wr/amenity=hospital,university,exhibition_centre,conference_centre wr/leisure=stadium \
  -o filtered.osm.pbf --overwrite

echo "==> outlines"
# Country extracts can overlap along borders (the geocoder keeps one copy).
run osmium export filtered.osm.pbf -c /scripts/venues-export.json --geometry-types=polygon \
  -f geojsonseq -x print_record_separator=false -o venues.geojsonl --overwrite
venue_count=$(wc -l <"$OUT/venues.geojsonl")
# far fewer than a country has (Luxembourg: 277): something went wrong
source "$ROOT/scripts/data/regions.sh"
((venue_count > 100 * ${#COUNTRY_CODES[@]})) || { echo "only $venue_count venues: not swapped in" >&2; exit 1; }
mv "$OUT/venues.geojsonl" "$DATA/geocoder/venues.geojsonl"
rm -f "$OUT"/*.osm.pbf
ls -la "$DATA/geocoder/venues.geojsonl"

if [[ ${SWAP:-1} != 0 && -n "$("${COMPOSE[@]}" ps -q geocoder 2>/dev/null)" ]]; then
  echo "==> restarting the geocoder"
  "${COMPOSE[@]}" restart geocoder
fi
