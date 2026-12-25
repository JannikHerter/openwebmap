#!/usr/bin/env bash
# go.sh <name> [twelve|tr]: one run of the load test into out/<name>, with the long drives after each set of requests
set -euo pipefail
sudo rm -f data/tiles/basemap.pmtiles
mkdir -p "out/$1"
export VALHALLA_WARM_UP="${VALHALLA_WARM_UP:-1}" SETS_DIR="$PWD/requests" TITLE="$1"
g="${GEOCODER%%:*}"
EXTRA_COMPOSE="$(.github/trial/geocoder.sh use "$g")"; export EXTRA_COMPOSE
export AFTER_START=".github/trial/geocoder.sh check $g && .github/trial/like-server.sh && { .github/trial/watch.sh out/$1 >/dev/null 2>&1 & .github/trial/geo.sh out/$1 >/dev/null 2>&1 & }"
export AFTER_SET="docker logs openwebmap-valhalla-1 2>&1 | grep -a -e Warm-up -e 'ower bounds'; sudo python3 -I .github/trial/cached.py data/valhalla; sudo python3 -I .github/trial/lasts.py openwebmap-valhalla-1 ${2:-} || true"
scripts/bench/stack/run.sh test "out/$1"
