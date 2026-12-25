#!/usr/bin/env bash
# deploy.sh <out> <set of requests>: run.sh's hook after the first load. Asks what people wait for, puts new containers in place
# as a deploy does (nothing leaves the file cache, MOTIS stays), and asks again; then the wide load again
set -euo pipefail
out=$1
ask() { # name rounds
  echo "== $(date +%T) $1"
  node scripts/bench/waits.ts --to "$1=http://127.0.0.1:8080" --only search,route,transit,tiles --rounds "$2" --out "$out/waits-$1.json" 2>&1 | tee "$out/waits-$1.txt" | tail -60 || [[ ${SMOKE:-} == true ]]
}
ask before-deploy 2
echo "== $(date +%T) deploy"
docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml -f scripts/bench/stack/compose.yml ${EXTRA_COMPOSE:+-f "$EXTRA_COMPOSE"} \
  --profile traffic --profile apps up -d --no-build --quiet-pull --no-deps --force-recreate valhalla geocoder transit traffic places gateway limits 2>&1 | tail -2
for url in 8002/status 2322/status 8096/health 8090/health 8091/health 8080/; do
  scripts/dev/wait-http.sh "http://127.0.0.1:$url" --timeout 300 --interval 1 >/dev/null
done
ask after-deploy 3
echo "== $(date +%T) the wide load again, with ten times the trips"
node scripts/bench/stack/load.ts rate --set "$out/$2.json" --label "1×, plans 10×, after a deploy" --out "$out/$2.jsonl" --factor 1 --plans 10 --seconds "${AGAIN_SECONDS:-300}" | grep -E 'typing|reverse|geocoder|failed' || true
echo "== $(date +%T) done"
