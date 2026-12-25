#!/usr/bin/env bash
# Trial: the runbook's update and every way back in it, with the real scripts and services, on Luxembourg's data of two builds
set -euo pipefail
trap 'echo "::error::line $LINENO: $BASH_COMMAND"' ERR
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
  curl -fsS http://127.0.0.1:8080/tiles/region.json; [[ $(docker ps -q | wc -l) -ge 5 ]]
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
# (Caddy, as GitHub: a download that was cut goes on where it was)
docker run -d --name releases -p 127.0.0.1:9100:9100 -v "$PWD/web:/releases:ro" --entrypoint caddy "$OWM_IMAGES/gateway:$OWM_VERSION" file-server --root /releases --listen :9100
scripts/dev/wait-http.sh http://127.0.0.1:9100/web/data-a/generation.json
curl -fsS http://127.0.0.1:9100/repos/owner/map/releases/tags/data-a; [[ $(curl -s -o /dev/null -w '%{http_code}' -r 5-9 http://127.0.0.1:9100/web/data-a/generation.json) == 206 ]]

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

U_B="env GENERATION=data-b $U"
before_b() { rm -rf data/keep; mkdir -p data/keep/tiles; cp -al data/tiles/{basemap,shields,world-low}.pmtiles data/tiles/region.json data/keep/tiles/; }
ino() { stat -c %i "$1"; }
# cut <condition> <step>: the step killed the moment the condition holds, everything it started here with it
cut_step() {
  local pid
  echo "-- the step $2, killed when: $1"
  setsid "$U" "$2" >cut.txt 2>&1 & pid=$!
  until eval "$1"; do kill -0 "$pid" 2>/dev/null || { cat cut.txt; echo "::error::$2 ended before it was cut"; exit 1; }; sleep 0.01; done
  kill -9 -- "-$pid"; wait "$pid" 2>/dev/null || true; tail -4 cut.txt; { ls -d data/valhalla* data/tiles/.next/* 2>/dev/null || true; } | tr '\n' ' '; echo
}
R=data/jobs/region-update/data-b

say "the update to b, as in the runbook"
before_b; $U_B wait; $U disk; $U search layers terrain
IB=$(index) LB=$(layers); GI=$(ino data/valhalla/valhalla_tiles.tar)
say "graph: cut during the download, cut during the swap, then through"
cut_step "[[ -e $R/routing.partial || -e $R/routing.chunks ]]" graph; want "graph stays" "$(ino data/valhalla/valhalla_tiles.tar)" "$GI"; answers
cut_step "[[ -d data/valhalla-old ]]" graph
$U graph
GB=$(graph); want "previous graph" "$(ino data/valhalla-previous/valhalla_tiles.tar)" "$GI"; want "basemap stays" "$(ino data/tiles/basemap.pmtiles)" "$FA"
echo "b: graph $GB index $IB layers $LB"; [[ $GB != "$GA" ]] || echo "(both builds made the same graph)"; [[ $LB != "$LA" ]]; answers

say "in the pause: back to the previous graph, and forward again"
time $U graph-back; want "graph file" "$(ino data/valhalla/valhalla_tiles.tar)" "$GI"; answers
$U graph; want graph "$(graph)" "$GB"; want "previous graph" "$(ino data/valhalla-previous/valhalla_tiles.tar)" "$GI"; answers

say "basemap: doesn't delete the previous graph while the new one gives no answer"
C2="docker compose -f infra/docker-compose.yml"; $C2 stop valhalla
! HEALTH_TIMEOUT=5 $U basemap; [[ -d data/valhalla-previous ]]; $C2 start valhalla; scripts/dev/wait-http.sh http://127.0.0.1:8002/status --timeout 200
say "basemap: cut while the previous graph goes, cut during the download, then through"
cut_step "[[ ! -d data/valhalla-previous ]]" basemap; want "basemap stays" "$(ino data/tiles/basemap.pmtiles)" "$FA"; answers
cut_step "[[ -n \$(find data/tiles/.next -name 'basemap.slim.pmtiles*' -size +0 2>/dev/null) || -e data/tiles/.next/shields.pmtiles.tmp ]]" basemap; answers
$U basemap
[[ $(ino data/tiles/basemap.pmtiles) != "$FA" ]]; want "graph" "$(graph)" "$GB"; answers; ls -d data/valhalla*; [[ ! -e data/valhalla-previous && ! -e data/valhalla-previous.deleted ]]

say "back: search and layers from the release"
time GENERATION=data-a ALLOW_SHRINK=1 $U wait search layers
want index "$(index)" "$IA"; want layers "$(layers)" "$LA"; want "graph stays" "$(graph)" "$GB"; answers
say "back: the graph from the release"
time GENERATION=data-a $U wait graph; want graph "$(graph)" "$GA"; answers
say "back: the map from data/keep"
cp -alf data/keep/tiles/. data/tiles/; want "basemap file" "$(ino data/tiles/basemap.pmtiles)" "$FA"; answers

say "and the update once more, over all that: the graph of the step back is still there as the previous one"
scripts/data/packed-files.sh drop data/valhalla-previous; before_b
$U_B wait search layers terrain graph basemap; want graph "$(graph)" "$GB"; want index "$(index)" "$IB"; want layers "$(layers)" "$LB"; answers
say "back to a once more, then b without its map; in the pause a's search, a's graph, and forward to b again"
GENERATION=data-a ALLOW_SHRINK=1 $U wait search layers graph; want graph "$(graph)" "$GA"
cp -alf data/keep/tiles/. data/tiles/; scripts/data/packed-files.sh drop data/valhalla-previous; before_b
FK=$(ino data/tiles/basemap.pmtiles)
$U_B wait search layers terrain graph; want graph "$(graph)" "$GB"
O=$($U start 2>&1 || true); grep "data-b is under way" <<<"$O"; want "still under way" "$(cat data/jobs/region-update/current)" data-b
GENERATION=data-a $U wait search; want index "$(index)" "$IA"; [[ ! -e $R ]]
$U graph-back 2>&1 | tee back.txt; grep -q 'GENERATION=data-b ' back.txt; want graph "$(graph)" "$GA"; answers
$U_B wait search layers terrain graph; [[ -s $R/tools/build-shield-tiles.bundle.mjs ]]; want "basemap stays" "$(ino data/tiles/basemap.pmtiles)" "$FK"
$U basemap; [[ $(ino data/tiles/basemap.pmtiles) != "$FK" && ! -e data/valhalla-previous ]]
want graph "$(graph)" "$GB"; want index "$(index)" "$IB"; want layers "$(layers)" "$LB"; answers

say "a release of the search index alone, and back to b's"
mkdir -p web/web/data-s; cp web/web/data-a/search* web/web/data-s/
python3 -I scripts/data/region-release.py seal web/web/data-s web/web/data-s/generation.json search generation=data-s countries=lu bbox="$box" \
  routing_inputs="$inputs" basemap_build="$BASEMAP" url="$RELEASE_URL/data-s"
jq -n --argjson s "$(stat -c %s web/web/data-s/generation.json)" '{assets:[{name:"generation.json",size:$s}]}' >web/repos/owner/map/releases/tags/data-s
now() { ino data/tiles/basemap.pmtiles; ino data/tiles/overlays.pmtiles; ino data/tiles/terrain.pmtiles; ino data/valhalla/valhalla_tiles.tar; }
N=$(now); GENERATION=data-s $U wait search; want index "$(index)" "$IA"; want "the rest" "$(now)" "$N"; answers
$U_B wait search; want index "$(index)" "$IB"; want "the rest" "$(now)" "$N"; answers
say "all ways work"; docker ps --format '{{.Names}} {{.Status}}'; ls data
