#!/usr/bin/env bash
# How many of 100 live feeds the transit service has right after a restart. $1: checkout, $2: label
set -euo pipefail
cd "$1"; L=$2
mkdir -p data/transit/live data/tiles
node -e 'console.log(JSON.stringify(Array.from({length:100},(_,i)=>({id:`x-${i}`,url:`http://pub:9000/f${i}`}))))' >data/transit/live/gtfsrt-feeds.json
echo '{}' >data/transit/live/gtfsrt-hosts.json
printf 'UID=1001\nGID=1001\n' >infra/.env
dc() { docker compose -f infra/docker-compose.yml "$@"; }
served() { local n=0; for i in $(seq 0 99); do [[ $(curl -s -o /dev/null -w '%{http_code}' localhost:8096/internal/gtfs-rt/x-$i) == 200 ]] && n=$((n+1)); done; echo $n; }
ready() { for _ in $(seq 600); do curl -sf localhost:8096/health >/dev/null && return; sleep 0.1; done; dc logs transit | tail -20; return 1; }
full() { for _ in $(seq 30); do [[ $(served) == 100 ]] && return; sleep 5; done; echo "never all"; }
asked() { docker exec pub node -e 'fetch("http://localhost:9000/asked").then(r=>r.text()).then(t=>console.log(t))'; }
dc build -q transit
docker network inspect openwebmap_default >/dev/null 2>&1 || docker network create --label com.docker.compose.project=openwebmap --label com.docker.compose.network=default openwebmap_default >/dev/null
docker inspect pub >/dev/null 2>&1 || docker run -d --name pub --network openwebmap_default -v "$GITHUB_WORKSPACE/trial/pub.mjs:/pub.mjs:ro" node:24-slim node /pub.mjs >/dev/null
step() { # label, command
  local s=$1; shift; "$@" >/dev/null 2>&1; ready; local a; a=$(served); full; echo "$L | $s | $a of 100 at once" | tee -a "$GITHUB_STEP_SUMMARY"; echo >>"$GITHUB_STEP_SUMMARY"; }
step "container of this version, first start" dc up -d --no-deps --force-recreate transit
step "docker compose restart" dc restart transit
step "new container" dc up -d --no-deps --force-recreate transit
printf 'UID=1002\nGID=1002\n' >infra/.env
step "new container, other user" dc up -d --no-deps --force-recreate transit
dc logs transit | grep GTFS-RT | tail -5
docker exec openwebmap-transit-1 sh -c 'id -u; ls -ld /realtime 2>/dev/null; ls /realtime 2>/dev/null | wc -l' || true
dc stop -t 1 transit >/dev/null 2>&1; b=$(asked); echo "stopped for 5.5 min"; sleep 330
dc start transit >/dev/null 2>&1; ready; echo "$L | after a stop of 5.5 min | $(served) of 100 at once" | tee -a "$GITHUB_STEP_SUMMARY"
