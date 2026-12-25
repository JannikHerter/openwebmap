#!/usr/bin/env bash
# Trial: the runbook's update and every way back in it, with the real scripts and services, on Luxembourg's data of two builds
set -euo pipefail
export HEALTH_QUERY=Luxembourg HEALTH_FROM=49.6116,6.1319 HEALTH_TO=49.4958,5.9806
export REGION_UPDATE_REPO=owner/map GITHUB_API=http://127.0.0.1:9100 RELEASE_URL=http://127.0.0.1:9100/web
U=scripts/data/region-update.sh
say() { printf '\n######## %s\n' "$*"; }
id() { sha256sum "$1" 2>/dev/null | cut -c1-12; }
graph() { id "data/${1:-valhalla}/valhalla_tiles.tar"; }
index() { find data/geocoder/index -type f ! -name meta.json -printf '%P %s\n' | sort | sha256sum | cut -c1-12; }
layers() { stat -c %Y data/tiles/overlays.pmtiles; }
answers() {
  curl -fsS "http://127.0.0.1:2322/api?q=Luxembourg&limit=1" | grep -q '"features":\[{' && echo "  search answers"
  curl -fsS http://127.0.0.1:8080/api/route/route -H 'content-type: application/json' -d '{"locations":[{"lat":49.6116,"lon":6.1319},{"lat":49.4958,"lon":5.9806}],"costing":"auto"}' | jq -ce '.trip.summary|{length,time}'
  # the gateway serves the file that is there now
  [[ $(curl -fsS -r 0-1000000 http://127.0.0.1:8080/tiles/basemap.pmtiles | sha256sum) == "$(head -c 1000001 data/tiles/basemap.pmtiles | sha256sum)" ]] && echo "  the gateway has this basemap"
  curl -fsS http://127.0.0.1:8080/tiles/region.json; [[ $(docker ps -q | wc -l) -ge 3 ]]
}
want() { [[ $2 == "$3" ]] && echo "  ok: $1 $2" || { echo "::error::$1 is $2, not $3"; exit 1; }; }

say "two releases"
box="$(REGION_COUNTRIES=lu; export REGION_COUNTRIES; . scripts/data/regions.sh; echo "$TILES_BBOX")"
inputs="luxembourg-latest.osm.pbf"; mkdir -p web
for g in a:$RUN_A b:$RUN_B; do
  n=data-${g%%:*} run=${g#*:}; mkdir -p "web/web/$n" web/repos/owner/map/releases/tags
  for p in layers routing search; do gh run download "$run" -R "$GH_REPO" -n "part-$p" -D "web/web/$n"; done
  python3 -I scripts/data/region-release.py seal "web/web/$n" "web/web/$n/generation.json" layers,routing,search generation="$n" \
    countries=lu bbox="$box" routing_inputs="$inputs" basemap_build="$BASEMAP" url="$RELEASE_URL/$n"
  jq -n --argjson s "$(stat -c %s "web/web/$n/generation.json")" '{assets:[{name:"generation.json",size:$s}]}' >"web/repos/owner/map/releases/tags/$n"
done
python3 -I -m http.server 9100 -d web >web.log 2>&1 & scripts/dev/wait-http.sh http://127.0.0.1:9100/web/data-a/generation.json

say "a serving host with the data of release a"
mkdir -p data/geocoder data/tiles/offline data/assets data/jobs
for p in layers:tiles routing:valhalla-next search:geocoder/index; do
  python3 -I scripts/data/region-release.py fetch web/web/data-a/generation.json "${p%%:*}" "first-${p%%:*}"
done
cat first-routing/valhalla-next/region.inputs; echo
cp -a first-layers/tiles/. data/tiles/; mv first-routing/valhalla-next data/valhalla; mv first-search/geocoder/index data/geocoder/index
sed -i 's/^PACK_GRAPH=.*//' infra/.env; echo PACK_GRAPH=0 >>infra/.env
export TILES_IMAGE="$OWM_IMAGES/tiles:$OWM_VERSION"
export REGION_COUNTRIES=lu; BASEMAP_BUILD=$BASEMAP SHIELDS_BUNDLE=$PWD/first-layers/tools/build-shield-tiles.bundle.mjs scripts/data/download.sh tiles 2>&1 | tr '\r' '\n' | grep -v '^fetching'
scripts/data/download-terrain.sh 2>&1 | tr '\r' '\n' | grep -v '^fetching' | tail -5; unset REGION_COUNTRIES
scripts/data/valhalla-limits.sh
C="docker compose -f infra/docker-compose.yml -f infra/compose.images.yml"
$C --profile apps pull -q valhalla geocoder gateway places; $C --profile apps up -d --no-build --no-deps valhalla geocoder gateway places
scripts/dev/wait-http.sh http://127.0.0.1:8002/status --timeout 200; scripts/dev/wait-http.sh http://127.0.0.1:2322/status; scripts/dev/wait-http.sh http://127.0.0.1:8080/coarser-tile.txt
GA=$(graph) IA=$(index) LA=$(layers) TA=$(id data/tiles/basemap.pmtiles) FA=$(stat -c %i data/tiles/basemap.pmtiles); echo "a: graph $GA index $IA layers $LA basemap $TA"; answers

say "start is refused"
! GENERATION=data-b $U start wait; [[ ! -e data/jobs/region-update/current ]]

way_b() {
  say "the update to b, as in the runbook ($1)"
  rm -rf data/keep; mkdir -p data/keep/tiles
  cp -alx data/valhalla data/keep/
  cp -al data/tiles/{basemap,shields,world-low}.pmtiles data/tiles/region.json data/keep/tiles/
  GENERATION=data-b $U wait; $U disk; $U search layers terrain; $U disk; $U map
}
way_b first
GB=$(graph) IB=$(index) LB=$(layers) FB=$(stat -c %i data/tiles/basemap.pmtiles); echo "b: graph $GB index $IB layers $LB"; answers
[[ $GB != "$GA" ]] || echo "(both builds made the same graph)"; [[ $LB != "$LA" ]] || echo "(layers of the same second)"; [[ $FB != "$FA" ]]
want "kept graph" "$(graph keep/valhalla)" "$GA"

say "back 1: search and layers from the release"
GENERATION=data-a ALLOW_SHRINK=1 $U wait search layers
want index "$(index)" "$IA"; want layers "$(layers)" "$LA"; want "graph stays" "$(graph)" "$GB"; answers

say "back 2: map and graph from data/keep"
gi=$(stat -c %i data/keep/valhalla/valhalla_tiles.tar)
cp -al data/keep/valhalla data/valhalla-old
scripts/data/build-routing.sh rollback
cp -alf data/keep/tiles/. data/tiles/
want "graph file" "$(stat -c %i data/valhalla/valhalla_tiles.tar)" "$gi"; want "the new one, set aside" "$(graph valhalla-next)" "$GB"; want "basemap file" "$(stat -c %i data/tiles/basemap.pmtiles)" "$FA"; answers
scripts/data/packed-files.sh drop data/valhalla-next; [[ ! -e data/valhalla-next ]]; ls data data/tiles | head -60

way_b again; want graph "$(graph)" "$GB"; answers; mt=$(stat -c %Y data/valhalla/valhalla_tiles.tar)
say "back 3: later, without data/keep, all from the release"
rm -rf data/keep
GENERATION=data-a ALLOW_SHRINK=1 $U wait layers map
want graph "$(graph)" "$GA"; want layers "$(layers)" "$LA"; answers; echo "graph's time: $mt -> $(stat -c %Y data/valhalla/valhalla_tiles.tar)"
say "all ways work"; docker ps --format '{{.Names}} {{.Status}}'; ls data
