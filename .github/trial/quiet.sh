#!/usr/bin/env bash
# Trial: the update's steps as a service of the user with a memory limit, with a real release of Europe, on a host that serves Luxembourg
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

say "a service of the user with a memory limit works here"
export XDG_RUNTIME_DIR=/run/user/$UID; sudo loginctl enable-linger "$USER"; sudo systemctl start "user@$UID"
ok=; for _ in {1..30}; do timeout 20 systemd-run --user --wait --collect -q -p MemoryMax=100M true 2>last.txt && { ok=1; break; }; sleep 1; done
echo "user's systemd: $(systemctl --user is-system-running 2>&1 || true), controllers: $(cat "/sys/fs/cgroup/user.slice/user-$UID.slice/user@$UID.service/cgroup.controllers" 2>&1 || true)"
[[ -n $ok ]] || { cat last.txt; systemctl --user list-jobs 2>&1 || true; systemctl status "user@$UID" --no-pager 2>&1 | head -30 || true; echo "::error::no service of the user"; exit 1; }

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

GEN=${GEN:-data-europe48-20261224} LIMIT=${LIMIT:-2G} STEPS=${STEPS:-search layers graph}
# as in the runbook
quiet() { # <unit> <env …> -- <steps …>
  local unit=$1 e=(); shift
  while [[ $1 != -- ]]; do e+=("--setenv=$1"); shift; done; shift
  systemd-run --user --unit="$unit" --same-dir "${e[@]}" -p MemoryMax="$LIMIT" -p MemorySwapMax=0 --remain-after-exit scripts/data/region-update.sh "$@"
}
health=("HEALTH_QUERY=$HEALTH_QUERY" "HEALTH_FROM=$HEALTH_FROM" "HEALTH_TO=$HEALTH_TO" "TILES_IMAGE=$TILES_IMAGE" ALLOW_SHRINK=1)
state() { systemctl --user show "$1" -p SubState --value; }
# done <unit>: waits, then its log and what it used
finished() {
  local g; while [[ $(state "$1") == running ]]; do
    g=/sys/fs/cgroup$(systemctl --user show "$1" -p ControlGroup --value)
    cat "$g/memory.peak" >"peak-$1" 2>/dev/null || true; cat "$g/memory.events" >"events-$1" 2>/dev/null || true
    awk '/^(anon|file) /{printf "%s %.0f MB  ", $1, $2/1e6}' "$g/memory.stat" 2>/dev/null >>"stat-$1" && echo >>"stat-$1" || true
    sleep 2
  done
  { sudo journalctl "_SYSTEMD_USER_UNIT=$1.service" --no-pager -o cat || true; } | tr '\r' '\n' | grep -v '^fetching' | tail -${2:-60}
  echo "== $1: $(systemctl --user show "$1" -p Result -p ExecMainStatus -p MemoryPeak | tr '\n' ' ')"
  echo "   last look: peak $(cat "peak-$1" 2>/dev/null), $(tr '\n' ' ' <"events-$1" 2>/dev/null)"
  echo "   most memory of the programs themselves: $(sort -t' ' -k2 -n "stat-$1" | tail -1)"
}

say "stopped in the middle: Luxembourg's terrain, then started again"
touch -d '100 days ago' data/tiles/terrain.pmtiles; TI=$(stat -c %i data/tiles/terrain.pmtiles)
lux=(GENERATION=data-a "REGION_UPDATE_REPO=$REGION_UPDATE_REPO" "GITHUB_API=$GITHUB_API" "RELEASE_URL=$RELEASE_URL")
quiet lux1 "${lux[@]}" "${health[@]}" -- wait terrain
until [[ -n $(docker ps -q --filter name=owm-tiles) || $(state lux1) != running ]]; do sleep 0.05; done
docker ps --format '{{.Names}} {{.Status}}'; time systemctl --user stop lux1; echo "after the stop:"; docker ps --format '{{.Names}} {{.Status}}'
want "converters left" "$(docker ps -q --filter name=owm-tiles | wc -l)" 0; want "terrain stays" "$(stat -c %i data/tiles/terrain.pmtiles)" "$TI"; ls -la data/tiles/.next; answers
quiet lux2 "${lux[@]}" "${health[@]}" -- terrain; finished lux2 20
[[ $(stat -c %i data/tiles/terrain.pmtiles) != "$TI" ]]; want result "$(systemctl --user show lux2 -p ExecMainStatus --value)" 0

say "$GEN: $STEPS"
df -h . | tail -1
quiet first "GENERATION=$GEN" REGION_UPDATE_REPO=JannikHerter/openwebmap "${health[@]}" -- wait; finished first 20
want result "$(systemctl --user show first -p ExecMainStatus --value)" 0
env -u GITHUB_API -u RELEASE_URL GENERATION="$GEN" REGION_UPDATE_REPO=JannikHerter/openwebmap scripts/data/region-update.sh disk || echo "disk: exit $?"
quiet big "GENERATION=$GEN" REGION_UPDATE_REPO=JannikHerter/openwebmap "${health[@]}" -- $STEPS
finished big 150; df -h . | tail -1
want result "$(systemctl --user show big -p ExecMainStatus --value)" 0
du -sh data/geocoder/index data/valhalla data/tiles/*.pmtiles 2>/dev/null; answers; free -m
if [[ $STEPS == *graph* ]]; then .github/trial/bounds.sh 38.72,-9.14 39.93,32.86; fi # Lisbon to Ankara
say "done"
