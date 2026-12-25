#!/usr/bin/env bash
# Tries scripts/deploy.sh with the real Docker, on stacks of its own: Compose projects
# "owm-deploy-trial-…" of tiny services (Caddy that answers what wait-stack.sh asks), a repository of
# its own in a temporary folder, and versions that are good, hang, crash, or need other data. Never
# touches another stack. What deploy.test.ts can't show with a stub: that Compose starts exactly
# the containers from before again, also after a cut in the middle.
#
#   scripts/test/deploy-trial.sh            all cases, in groups side by side. After a change of deploy.sh
#   scripts/test/deploy-trial.sh <group>    one of them: versions, failures, cut, trouble
#   KEEP=1                                  leaves its stack and folder there to look at
#
# Not in CI. Needs Docker and the image caddy:2.11 (the gateway's own).
# shellcheck disable=SC2016,SC2034 # (check evaluates its second argument)
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
groups=(versions failures cut trouble)
group=${1:-}
if [[ -z $group ]]; then
  # each on a stack of its own, so they don't wait for each other
  out=$(mktemp -d) pids=() code=0
  for g in "${groups[@]}"; do
    "$0" "$g" >"$out/$g" 2>&1 &
    pids+=($!)
  done
  for i in "${!groups[@]}"; do
    wait "${pids[$i]}" || code=1
    echo "######## ${groups[$i]}"
    cat "$out/${groups[$i]}"
  done
  rm -rf "${out:?}"
  exit "$code"
fi
case $group in versions) port=18473 ;; cut) port=18474 ;; trouble) port=18475 ;; failures) port=18476 ;; *) echo "groups: ${groups[*]}" >&2; exit 64 ;; esac
export OWM_COMPOSE_PROJECT=owm-deploy-trial-$group
export OWM_GATEWAY_URL=http://127.0.0.1:$port
export OWM_DEPLOY_WAIT=12 OWM_DEPLOY_SOAK=3 OWM_DEPLOY_LOCK_WAIT=3 OWM_STACK_NOTICE=0
prefix=$OWM_COMPOSE_PROJECT.invalid/x
t=$(mktemp -d "${TMPDIR:-/tmp}/owm-deploy-trial.XXXXXX")
keep=${KEEP:-0}

clean() {
  docker ps -aq --filter "label=com.docker.compose.project=$OWM_COMPOSE_PROJECT" | xargs -r docker rm -f >/dev/null
  docker network rm "${OWM_COMPOSE_PROJECT}_default" >/dev/null 2>&1 || true
  docker images --filter "reference=$prefix/*" --format '{{.Repository}}:{{.Tag}}' | xargs -r docker rmi -f >/dev/null
}
trap 'code=$?; if ((keep)); then echo "left: $t"; else clean; rm -rf "${t:?}"; fi; exit $code' EXIT
trap 'exit 143' TERM INT
clean

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.org GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.org
dev=$t/dev box=$t/box
git init -q --bare -b main "$t/origin.git"
git init -q -b main "$dev"
git -C "$dev" remote add origin "$t/origin.git"
mkdir -p "$dev"/{infra,scripts/dev,scripts/data,docs,image}
cp "$repo/scripts/deploy.sh" "$dev/scripts/"
cp -r "$repo/scripts/dev/lib" "$repo/scripts/dev/wait-stack.sh" "$dev/scripts/dev/"
printf '/data/\n/infra/.env\n' >"$dev/.gitignore"
echo "# steps" >"$dev/docs/server-updates.md"

# one image for all services: MODE says how it behaves
cat >"$dev/image/run.sh" <<'SH'
#!/bin/sh
if [ "$1" = query ]; then
  [ "$(cat /data/index/format)" = "$FORMAT" ] || { echo "error: index format $(cat /data/index/format), expected $FORMAT"; exit 1; }
  echo '"features":[{'; exit
fi
[ "$SERVICE" != places ] || [ ! -e /data/broken ] || MODE=hang
case $SERVICE-$MODE in
  places-hang) exec sleep 1000 ;;
  places-crash) sleep 1; exit 1 ;;
esac
conf=service
[ "$SERVICE" != gateway ] || conf=gateway
exec caddy run --config /Caddyfile.$conf --adapter caddyfile
SH
cat >"$dev/image/Caddyfile.gateway" <<'CADDY'
:80 {
  handle /api/route/* {
    reverse_proxy valhalla:80
  }
  handle /api/search/* {
    reverse_proxy geocoder:80
  }
  handle /api/transit/* {
    reverse_proxy transit:80
  }
  handle /api/places/* {
    reverse_proxy places:80
  }
  handle /api/traffic/* {
    reverse_proxy traffic:80
  }
  handle {
    respond gateway
  }
}
CADDY
cat >"$dev/image/Caddyfile.service" <<'CADDY'
:80 {
  respond "\"ok\":true, \"trip\", \"features\":[\{, \"itineraries\":[\{, \"sources\""
}
CADDY
# (the label first: no group shares a layer that another one's cleaning deletes)
printf 'FROM caddy:2.11\nLABEL trial=%s\n' "$group" >"$dev/image/Dockerfile"
cat >>"$dev/image/Dockerfile" <<'DOCKER'
ARG MODE=good FORMAT=1
COPY run.sh Caddyfile.gateway Caddyfile.service /
ENV MODE=${MODE} FORMAT=${FORMAT}
ENTRYPOINT ["sh", "/run.sh"]
STOPSIGNAL SIGKILL
DOCKER

services=(geocoder traffic places transit valhalla)
compose_file() { # <a setting> [another service]
  echo "services:"
  for s in "${services[@]}" ${2:-}; do
    printf '  %s:\n    image: x\n    environment: {SERVICE: "%s", SETTING: "%s"}\n    restart: unless-stopped\n    volumes: ["../data/geocoder:/data:ro"]\n' "$s" "$s" "$1"
  done
  printf '  gateway:\n    image: x\n    restart: unless-stopped\n    environment: {SERVICE: gateway, EXTRA: "${EXTRA:-}"}\n    ports: ["127.0.0.1:%s:80"]\n' "$port"
}
images_file() {
  echo "services:"
  for s in "${services[@]}" gateway ${1:-}; do
    printf '  %s:\n    image: "${OWM_IMAGES:?}/%s:${OWM_VERSION:?}"\n' "$s" "$([[ $s == extra ]] && echo places || echo "$s")"
  done
}
# version <name> <mode of places> <index format> [another service]: a commit on main with its images
version() {
  compose_file "$1" "${4:-}" >"$dev/infra/docker-compose.yml"
  images_file "${4:-}" >"$dev/infra/compose.images.yml"
  git -C "$dev" add -A && git -C "$dev" commit -qm "$1" && git -C "$dev" push -q origin HEAD:main
  local c s
  c=$(git -C "$dev" rev-parse HEAD)
  docker build -q --label "org.opencontainers.image.revision=$c" -t "$prefix/gateway:$c" \
    --build-arg "MODE=$2" --build-arg "FORMAT=$3" "$dev/image" >/dev/null 2>&1
  for s in "${services[@]}"; do docker tag "$prefix/gateway:$c" "$prefix/$s:$c"; done
  echo "$c"
}
# what runs: each service, its image and the fingerprint of its settings
state() { docker ps -a --filter "label=com.docker.compose.project=$OWM_COMPOSE_PROJECT" --format '{{.Label "com.docker.compose.service"}} {{.Image}} {{.Label "com.docker.compose.config-hash"}} {{.State}}' | sort; }
all() { state; git -C "$box" rev-parse HEAD; cat "$box/infra/.env"; }
failed=0
check() { if eval "$2"; then echo "  ok: $1"; else echo "  NOT OK: $1"; failed=1; fi; }
deploy() { code=0; (cd "$box" && scripts/deploy.sh "$@") >"$t/out" 2>&1 || code=$?; sed 's/^/    | /' "$t/out"; }
said() { grep -qE -- "$1" "$t/out"; }
case_() { echo; echo "== $* ($SECONDS s)"; }
data() { find "$box/data" -path "$box/data/.*" -prune -o -path "$box/data/logs" -prune -o -name .lock -prune -o -type f -printf '%P %s %i %T@\n' | sort; }

A=$(version A good 1)
[[ $group == versions ]] || B=$(version B good 1 extra)
git clone -q "$t/origin.git" "$box"
mkdir -p "$box"/data/{logs,valhalla,tiles,transit/live,geocoder/index}
for f in valhalla/valhalla_tiles.tar valhalla/traffic.tar tiles/basemap.pmtiles geocoder/index/meta.json; do echo x >"$box/data/$f"; done
echo 1 >"$box/data/geocoder/index/format"
printf 'OWM_IMAGES=%s\nOWM_VERSION=%s\n' "$prefix" "${B:-$A}" >"$box/infra/.env"
(cd "$box" && docker compose -p "$OWM_COMPOSE_PROJECT" -f infra/docker-compose.yml -f infra/compose.images.yml up -d --quiet-pull 2>&1 | tail -n 1)
"$box/scripts/dev/wait-stack.sh" --timeout 15 || { echo "the trial's own stack doesn't answer"; exit 1; }
data_before=$(data)
good=$(all)
deploy_in_background() {
  : >"$box/data/logs/deploy.log"
  (cd "$box" && exec scripts/deploy.sh "$@") >"$t/background" 2>&1 &
  started=$!
  until grep -q "$waits_for" "$box/data/logs/deploy.log"; do sleep 0.1; done
}


if [[ $group == versions ]]; then
case_ "nothing new"
deploy
check "exit 0, nothing to do" '((code == 0)) && said "nothing to do"'

case_ "all well, with a new service"
B=$(version B good 1 extra)
deploy
check "exit 0" '((code == 0)) && said DEPLOYED'
check "all seven run B" '[[ $(state | grep -c ":$B .* running") == 7 ]]'
good=$(all)

case_ "back, and forward again"
deploy back
check "A runs, and the service it lacks is gone" '((code == 0)) && [[ $(state | grep -c .) == 6 && $(state | grep -c ":$A .* running") == 6 ]]'
deploy "$B"
check "B runs again" '((code == 0)) && [[ $(state | grep -c ":$B .* running") == 7 ]]'
fi

if [[ $group == failures ]]; then
case_ "a version that hangs: goes back by itself"
C=$(version C hang 1)
deploy
check "exit 2, went back" '((code == 2)) && said "WENT BACK"'
check "images, settings, checkout and infra/.env are exactly those from before" '[[ $(all) == "$good" ]]'

case_ "a version that crashes, with a service that B lacks"
D=$(version D crash 1 extra)
deploy
check "exit 2, went back" '((code == 2)) && said "WENT BACK" && [[ $(all) == "$good" ]]'

case_ "needs data that isn't there: refuses"
E=$(version E good 2 extra)
deploy
check "exit 3, says which" '((code == 3)) && said "index format 1, expected 2"'
check "nothing changed" '[[ $(all) == "$good" ]]'
fi

if [[ $group == cut ]]; then
C=$(version C hang 1)
case_ "killed in the middle, like by a power cut"
waits_for="switching to"
deploy_in_background "$C"
sleep 1
pkill -KILL -f "$box/data/.deploy/run/scripts/deploy.sh" || true
pkill -KILL -f -- "-p $OWM_COMPOSE_PROJECT " || true
wait "$started" || true
echo "    (cut: $(state | grep -c ":$C ") of the containers are the new version's)"
check "check says so and changes nothing" 'deploy check; ((code == 2)) && said "cut off"'
deploy
check "the next run goes back first" '((code == 2)) && said "WENT BACK" && [[ $(all) == "$good" ]]'

case_ "while one runs: a second one, the monitor, a lost connection, Ctrl+C"
deploy_in_background "$C"
deploy
check "a second deploy stops at once" '((code == 75)) && said "another deploy"'
check "the monitor's locks are held, and a data swap's" '! flock -n -s "$box/data/transit/.lock" true && ! flock -n "$box/data/.region-stage.lock" true'
kill -HUP "$started"
wait "$started" || true
check "the switch goes on without its terminal" '[[ -d $box/data/.deploy/switching ]] && ! flock -n "$box/data/.deploy/lock" true'
flock "$box/data/.deploy/lock" true
check "and went back by itself" '[[ $(all) == "$good" ]] && grep -q "WENT BACK" "$box/data/logs/deploy.log"'
deploy_in_background "$C"
kill -TERM "$started" # (INT is ignored in a script's background; both do the same)
code=0; wait "$started" || code=$?
sed 's/^/    | /' "$t/background"
check "stopped by hand: went back" '((code == 2)) && [[ $(all) == "$good" ]] && grep -q "stopped by hand" "$box/data/logs/deploy.log"'
fi

if [[ $group == trouble ]]; then
C=$(version C hang 1)
case_ "a data swap runs"
exec 5>>"$box/data/transit/.lock"; flock 5
deploy
check "waits, then nothing changed" '((code == 75)) && [[ $(all) == "$good" ]]'
exec 5>&-

case_ "going back fails too: the data is broken for the old version as well"
waits_for="switching to"
deploy_in_background "$C"
touch "$box/data/geocoder/broken"
code=0; wait "$started" || code=$?
sed 's/^/    | /' "$t/background"
check "exit 4, and it is said loudly" '((code == 4)) && grep -q "SO DID GOING BACK" "$t/background"'
rm "$box/data/geocoder/broken"
docker rm -f "$OWM_COMPOSE_PROJECT-places-1" >/dev/null # (it looks for the file only at its start)
deploy
check "repaired, the next run goes back" '((code == 2)) && said "WENT BACK" && [[ $(all) == "$good" ]]'

case_ "a setting changed by hand, then a deploy that fails"
echo "EXTRA=mine" >>"$box/infra/.env"
deploy "$C"
check "went back to the settings that ran, mine is kept" '((code == 2)) && [[ $(grep -c EXTRA "$box/infra/.env") == 0 ]] && grep -q EXTRA=mine "$box/data/.deploy/env.failed"'
fi

echo
check "no file in data/ was touched by all of this" '[[ $(data) == "$data_before" ]]'
((failed == 0)) || { echo "SOMETHING FAILED"; exit 1; }
echo "ALL OK"
