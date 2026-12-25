#!/usr/bin/env bash
# search-test.sh <graph> "<set of requests> …" <geocoder> …: each geocoder with each set, results in out/<graph>-<geocoder>-<set>
set -euo pipefail
graph=$1 sets=$2; shift 2
IFS=: read -r valhalla motis <<<"$LIMITS"
mkdir -p data/tiles
for f in terrain shields overlays; do [[ -s data/tiles/$f.pmtiles ]] || head -c 100M /dev/urandom >"data/tiles/$f.pmtiles"; done
failed=0
for spec in "$@"; do
  name="${spec%%:*}"
  for set in $sets; do
    out="out/$graph-$name-$set"
    echo "::group::$graph, geocoder $name, $set"
    mkdir -p "$out"
    sudo rm -f data/tiles/basemap.pmtiles
    EXTRA_COMPOSE="$(.github/trial/geocoder.sh use "$name")"; export EXTRA_COMPOSE
    VALHALLA_MEMORY=$valhalla MOTIS_MEMORY=$motis VALHALLA_WARM_UP=1 SETS_DIR="$PWD/requests" TITLE="$graph, geocoder $name" \
      COUNTRIES=$set RATES=1 SECONDS_PER_RATE="${WIDE_SECONDS:-600}" \
      AFTER_START=".github/trial/geocoder.sh check $name && .github/trial/like-server.sh && { .github/trial/geo.sh $out >/dev/null 2>&1 & }" \
      AFTER_SET=".github/trial/deploy.sh $out $set" \
      scripts/bench/stack/run.sh test "$out" || failed=1
    docker rm -f owm-ballast-host >/dev/null 2>&1 || true
    echo "::endgroup::"
  done
done
exit $failed
