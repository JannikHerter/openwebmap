#!/usr/bin/env bash
# Builds the Valhalla routing graph from data/valhalla/region.osm.pbf in a separate
# directory (data/valhalla-next) while the current graph keeps serving, then swaps it in.
#
#   scripts/data/build-routing.sh            build + swap (≈ 1 min without routing)
#   SWAP=0 scripts/data/build-routing.sh     build only; swap later with: ... swap
#   scripts/data/build-routing.sh swap       swap a finished build in
#   scripts/data/build-routing.sh rollback   go back to data/valhalla-old
#
# Env: VALHALLA_BUILD_THREADS (default: all cores). ~20 min for DE + NL + BE + LU with
# 8 threads (incl. admins.sqlite); peak RAM ~10–12 GB.
#
# Reused instead of rebuilt (each saves minutes):
#   - timezones.sqlite — global, independent of the region
#   - admins.sqlite    — only if the list of OSM extracts is unchanged (stamp file)
# The live traffic service notices the swap (new traffic.tar, new tileset build) and
# re-matches all feeds by itself.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"
COMPOSE=(docker compose -f "$ROOT/infra/docker-compose.yml")
IMAGE="ghcr.io/valhalla/valhalla-scripted:3.9.3"
CUR="$DATA/valhalla" NEXT="$DATA/valhalla-next" OLD="$DATA/valhalla-old"
REGION_STAMP="$(printf '%s\n' "${GEOFABRIK_EXTRACTS[@]}")"

log() { echo "==> $(date +%H:%M:%S) $*"; }

build() {
  [[ -s "$CUR/region.osm.pbf" ]] || { echo "no $CUR/region.osm.pbf — run download.sh osm" >&2; exit 1; }
  rm -rf "$NEXT"
  mkdir -p "$NEXT"
  # no copy-on-write on btrfs for the tile build (lots of rewrites)
  chattr +C "$NEXT" 2>/dev/null || true
  ln "$CUR/region.osm.pbf" "$NEXT/region.osm.pbf" 2>/dev/null || cp "$CUR/region.osm.pbf" "$NEXT/"
  # the merge stamp of download.sh belongs to the pbf: without it the next update re-merges
  [[ -f "$CUR/region.inputs" ]] && cp -p "$CUR/region.inputs" "$NEXT/"

  [[ -s "$CUR/timezones.sqlite" ]] && cp "$CUR/timezones.sqlite" "$NEXT/" && log "reusing timezones.sqlite"
  if [[ -s "$CUR/admins.sqlite" && -f "$CUR/admins.regions" && "$(cat "$CUR/admins.regions")" == "$REGION_STAMP" ]]; then
    cp "$CUR/admins.sqlite" "$NEXT/" && log "reusing admins.sqlite (same extracts)"
  else
    log "building admins.sqlite (extracts changed)"
  fi

  local threads="${VALHALLA_BUILD_THREADS:-$(nproc)}"
  log "building the routing graph with $threads threads"
  local started=$SECONDS
  docker rm -f owm-valhalla-build >/dev/null 2>&1 || true
  # serve_tiles=False: the container exits after the build instead of starting the service
  docker run --name owm-valhalla-build --user "$(id -u):$(id -g)" \
    -e use_tiles_ignore_pbf=False -e build_admins=True -e build_time_zones=True \
    -e build_elevation=False -e traffic_name=traffic -e server_threads="$threads" \
    -e serve_tiles=False -v "$NEXT:/custom_files" "$IMAGE"
  local code
  code="$(docker inspect -f '{{.State.ExitCode}}' owm-valhalla-build)"
  docker rm owm-valhalla-build >/dev/null
  if [[ "$code" != 0 || ! -s "$NEXT/valhalla_tiles.tar" || ! -s "$NEXT/traffic.tar" ]]; then
    echo "routing graph build failed (exit $code); the current graph is untouched" >&2
    exit 1
  fi
  echo "$REGION_STAMP" >"$NEXT/admins.regions"
  log "graph built in $(((SECONDS - started) / 60)) min"
}

wait_for_valhalla() {
  for _ in $(seq 1 120); do
    curl -fsS localhost:8002/status >/dev/null 2>&1 && return 0
    sleep 5
  done
  echo "Valhalla did not come up within 10 min — check: docker compose logs valhalla" >&2
  return 1
}

swap() {
  [[ -s "$NEXT/valhalla_tiles.tar" ]] || { echo "no finished build in $NEXT" >&2; exit 1; }
  log "swapping the new graph in"
  "${COMPOSE[@]}" stop valhalla
  rm -rf "$OLD"
  mv "$CUR" "$OLD"
  mv "$NEXT" "$CUR"
  # Valhalla's config of the new build has default limits: apply ours
  "$ROOT/scripts/data/valhalla-limits.sh"
  "${COMPOSE[@]}" up -d valhalla
  wait_for_valhalla
  log "new graph is live (previous one kept in data/valhalla-old for '$0 rollback')"
}

rollback() {
  [[ -d "$OLD" ]] || { echo "no $OLD" >&2; exit 1; }
  "${COMPOSE[@]}" stop valhalla
  rm -rf "$NEXT"
  mv "$CUR" "$NEXT"
  mv "$OLD" "$CUR"
  "${COMPOSE[@]}" up -d valhalla
  wait_for_valhalla
  log "rolled back; the newer graph is in data/valhalla-next"
}

case "${1:-build}" in
  build)
    build
    [[ "${SWAP:-1}" == 1 ]] && swap
    ;;
  swap) swap ;;
  rollback) rollback ;;
  *) echo "usage: $0 [build|swap|rollback]" >&2; exit 1 ;;
esac
