#!/usr/bin/env bash
# turn.sh <n> <main|new>: one run of threads.json into out/<n>-<variant>, with that image of Valhalla (trial-valhalla:<variant>)
set -euo pipefail
out="out/$1-$2"
sudo rm -f data/tiles/basemap.pmtiles
mkdir -p "$out"
docker tag "trial-valhalla:$2" "$OWM_IMAGES/valhalla:$OWM_VERSION"
want="$(docker image inspect -f '{{.Id}}' "trial-valhalla:$2")"
export SETS_DIR="$PWD/requests" TITLE="$1 $2" COUNTRIES=threads RATES="" VALHALLA_MEMORY=9g MOTIS_MEMORY=2560m
export AFTER_START="[[ \$(docker inspect -f '{{.Image}}' openwebmap-valhalla-1) == $want ]] && echo 'Valhalla: $2 $want' || { echo '::error::not the image of $2'; exit 1; }
.github/trial/like-server.sh
sudo python3 -I .github/trial/own.py $out/own.jsonl >/dev/null 2>&1 </dev/null &"
export AFTER_SET="docker logs openwebmap-valhalla-1 2>&1 | grep -a -e Warm-up -e 'ower bounds'; docker inspect -f '{{.Name}} restarts {{.RestartCount}} oom {{.State.OOMKilled}}' openwebmap-valhalla-1 openwebmap-motis-1 openwebmap-geocoder-1; sudo python3 -I .github/trial/cached.py data/valhalla"
scripts/bench/stack/run.sh test "$out"
rm -f "$out/threads.json"
