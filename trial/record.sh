#!/usr/bin/env bash
# the questions, and Valhalla's answers to them
set -euo pipefail
(sudo apt-get install -y -qq libarchive-tools >/dev/null 2>&1
 id="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/51412351388/artifacts?name=part-routing" --jq '.artifacts[0].id')"
 mkdir -p "$RUNNER_TEMP/in"; gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$id/zip" | bsdtar -xf - -C "$RUNNER_TEMP/in"
 scripts/bench/stack/run.sh data "$RUNNER_TEMP/in") & graph=$!
node trial/run.ts questions
wait "$graph"
v=; for c in $(git rev-list --first-parent 14aec7ec5); do if docker manifest inspect "ghcr.io/jannikherter/openwebmap/valhalla:$c" >/dev/null 2>&1; then v=$c; break; fi; done
export UID; GID="$(id -g)"; export GID OWM_VERSION=$v OWM_IMAGES=ghcr.io/jannikherter/openwebmap; mkdir -p data/traffic data/tiles
docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml up -d --no-build --no-deps --quiet-pull valhalla 2>&1 | tail -3
scripts/dev/wait-http.sh http://127.0.0.1:8002/status --timeout 300 || { docker logs --tail 30 openwebmap-valhalla-1; exit 1; }
node trial/run.ts record
tar -cf kept.tar w/valhalla-answers out/questions.json
