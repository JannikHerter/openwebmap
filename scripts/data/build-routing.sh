#!/usr/bin/env bash
# Builds the Valhalla routing graph from data/valhalla/region.osm.pbf in a separate
# directory (data/valhalla-next) while the current graph keeps serving, then swaps it in.
#
#   scripts/data/build-routing.sh            build + swap (≈ 1 min without routing)
#   SWAP=0 scripts/data/build-routing.sh     build only; swap later with: ... swap
#   scripts/data/build-routing.sh swap       swap a finished build in
#   scripts/data/build-routing.sh rollback   go back to data/valhalla-old
#
# Env: VALHALLA_BUILD_THREADS (default: all cores), BUILD_ELEVATION=0 to build without
# elevation, VALHALLA_BUILD_CACHE_MB (tile cache per thread, default 200),
# VALHALLA_BUILD_MEMORY (a memory limit for the build container, e.g. 8g; default none),
# VALHALLA_BUILD_CONTAINER (its name). 24 min for DE + NL + BE + LU with 6 threads (incl.
# the first elevation download); peak RAM ~10–12 GB with Valhalla's 1 GB tile cache.
#
# Memory (docs/research/2026-12-routing-build-scale.md): most of the build's peak is each
# thread's tile cache (mjolnir.max_cache_size, Valhalla's default 1 GB per thread) in the
# enhance and validate stages, not the input. With 200 MB per thread the graph is the same
# (same routes, checked) and Belgium built no slower; the setting only applies to the
# build, valhalla.json gets Valhalla's default back for serving. The rest of the peak is
# file-backed (the build's memory-mapped temporary files): a memory limit makes the kernel
# write those back instead of pushing the machine into swap. The container prints its peak
# at the end.
#
# Elevation (SRTM-based Skadi tiles, 1°×1°, from the public AWS "elevation-tiles-prod"
# bucket) is stored in data/valhalla-elevation, outside the graph directory, so it survives
# graph swaps and is downloaded only once: 94 tiles for DE + NL + BE + LU, 2.3 GB on disk
# (uncompressed .hgt, 25.9 MB each), ≈1 GB download, 9 min. The build mounts it at
# /custom_files/elevation_data and stores the heights in the graph: edge grades (bicycle and
# pedestrian use_hills) and the heights along each edge that route elevation_interval
# answers from. The running Valhalla needs no elevation tiles, so the serve host keeps none
# (ADR 0017).
#
# Reused instead of rebuilt (each saves minutes):
#   - timezones.sqlite — global, independent of the region
#   - admins.sqlite    — only if extracts, country relations and ADMINS_VERSION are
#                        unchanged (stamp file admins.regions)
#   - elevation tiles  — see above
# admins.sqlite is built here (not by the image) from data/osm/admin-boundaries.osm.pbf:
# the region's boundaries with complete country relations (download.sh boundaries).
# After a swap (or rollback) the traffic service re-matches all feeds against the new graph
# by itself (new traffic.tar, new tileset build). Its Docker container is restarted by swap
# and rollback: its bind mount of data/valhalla would otherwise keep pointing at the moved
# directory (data/valhalla-old) and write live speeds into the old traffic.tar. A traffic
# service on the host (`pnpm dev:traffic`) opens the path anew and needs nothing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"
COMPOSE=(docker compose -f "$ROOT/infra/docker-compose.yml")
# the upstream image builds the graph; the service runs it with jemalloc (infra/valhalla)
IMAGE="$(sed -n 's/^ARG BASE=//p' "$ROOT/infra/valhalla/Dockerfile")"
[[ -n $IMAGE ]] || { echo "no ARG BASE in infra/valhalla/Dockerfile" >&2; exit 1; }
CUR="$DATA/valhalla" NEXT="$DATA/valhalla-next" OLD="$DATA/valhalla-old"
ELEVATION="$DATA/valhalla-elevation"
# Bump when the way admins.sqlite is built changes, to force one rebuild
# (2: complete country relations from download.sh boundaries)
ADMINS_VERSION=2
REGION_STAMP="$(printf '%s\n' "admins v$ADMINS_VERSION" "${GEOFABRIK_EXTRACTS[@]}" "${COUNTRY_RELATIONS[@]}")"
HGT_SIZE=25934402 # 3601 × 3601 × 2 bytes
BUILD_CACHE_MB=200
BUILD_CONTAINER="${VALHALLA_BUILD_CONTAINER:-owm-valhalla-build}"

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
  local admins_stamp="$REGION_STAMP"
  if [[ -s "$CUR/admins.sqlite" && -f "$CUR/admins.regions" && "$(cat "$CUR/admins.regions")" == "$REGION_STAMP" ]]; then
    cp "$CUR/admins.sqlite" "$NEXT/" && log "reusing admins.sqlite (same extracts)"
  else
    build_admins || admins_stamp="incomplete" # retried by the next build
  fi

  local elevation=() elev_env=False
  if [[ "${BUILD_ELEVATION:-1}" == 1 ]]; then
    mkdir -p "$ELEVATION" "$NEXT/elevation_data"
    # an interrupted download leaves a short file that the downloader would skip from then on
    # ("$ELEVATION/": in a git worktree the folder is a link to the main checkout's,
    # setup-worktree.sh, which find doesn't enter without the slash)
    find "$ELEVATION/" -name '*.hgt' ! -size "${HGT_SIZE}c" -print -delete
    log "elevation tiles: $(find "$ELEVATION/" -name '*.hgt' | wc -l) present in data/valhalla-elevation, missing ones are downloaded"
    elevation=(-v "$ELEVATION:/custom_files/elevation_data")
    elev_env=True
  fi

  local threads="${VALHALLA_BUILD_THREADS:-$(nproc)}"
  local cache_mb="${VALHALLA_BUILD_CACHE_MB:-$BUILD_CACHE_MB}"
  log "building the routing graph with $threads threads (tile cache ${cache_mb} MB each${VALHALLA_BUILD_MEMORY:+, memory limit $VALHALLA_BUILD_MEMORY})"
  # The build's tile cache per thread (see the header): the image merges its defaults into
  # this file and keeps the value; it is set back to Valhalla's default for serving below
  printf '{"mjolnir": {"max_cache_size": %d}}\n' $((cache_mb * 1000 * 1000)) >"$NEXT/valhalla.json"
  local limit=()
  [[ -n ${VALHALLA_BUILD_MEMORY:-} ]] && limit=(--memory "$VALHALLA_BUILD_MEMORY" --memory-swap "$VALHALLA_BUILD_MEMORY")
  local started=$SECONDS
  docker rm -f "$BUILD_CONTAINER" >/dev/null 2>&1 || true
  # serve_tiles=False: the container exits after the build instead of starting the service.
  # build_admins=True with admins.sqlite present = use it (falls back to the pbf without).
  # Afterwards it prints its cgroup's memory peak (page cache included) and OOM kills.
  docker run --name "$BUILD_CONTAINER" --user "$(id -u):$(id -g)" "${limit[@]}" \
    -e use_tiles_ignore_pbf=False -e build_admins=True -e build_time_zones=True \
    -e build_elevation="$elev_env" -e traffic_name=traffic -e server_threads="$threads" \
    -e serve_tiles=False -v "$NEXT:/custom_files" "${elevation[@]}" --entrypoint bash "$IMAGE" -c '
      /valhalla/scripts/docker-entrypoint.sh build_tiles; code=$?
      cg=/sys/fs/cgroup
      echo "==> build container: memory peak $(($(cat $cg/memory.peak 2>/dev/null || echo 0) >> 20)) MB (page cache included)," \
        "$(awk "/^oom_kill /{print \$2}" $cg/memory.events 2>/dev/null || echo "?") OOM kills"
      exit $code' || true # (a failed build, e.g. killed at the memory limit: reported below)
  local code
  code="$(docker inspect -f '{{.State.ExitCode}}' "$BUILD_CONTAINER")"
  docker rm "$BUILD_CONTAINER" >/dev/null
  if [[ "$code" != 0 || ! -s "$NEXT/valhalla_tiles.tar" || ! -s "$NEXT/traffic.tar" ]]; then
    echo "routing graph build failed (exit $code); the current graph is untouched" >&2
    exit 1
  fi
  python3 -I - "$NEXT/valhalla.json" <<'PY'
import json, os, sys
c = json.load(open(sys.argv[1]))
c["mjolnir"]["max_cache_size"] = 1000000000  # Valhalla's default: serving as before
# (a new file renamed into place: a cut here leaves the whole old one, never half of one)
with open(sys.argv[1] + ".part", "w") as f:
    json.dump(c, f, indent=2)
os.replace(sys.argv[1] + ".part", sys.argv[1])
PY
  echo "$admins_stamp" >"$NEXT/admins.regions"
  check_admins "$NEXT/admins.sqlite"
  if [[ $elev_env == True ]]; then
    log "elevation: $(find "$ELEVATION/" -name '*.hgt' | wc -l) tiles, $(du -sh "$ELEVATION/" | cut -f1)"
  fi
  log "graph built in $(((SECONDS - started) / 60)) min"
}

# admins.sqlite from the region's boundaries + complete country relations (see header)
build_admins() {
  log "building admins.sqlite (extracts, country relations or ADMINS_VERSION changed)"
  if ! "$ROOT/scripts/data/download.sh" boundaries; then
    echo "WARNING: no complete country boundaries — the image builds admins.sqlite from" \
      "region.osm.pbf; countries cut by their extract (NL) will be missing" >&2
    return 1
  fi
  docker run --rm --user "$(id -u):$(id -g)" -v "$DATA/osm:/osm:ro" -v "$NEXT:/custom_files" \
    --entrypoint valhalla_build_admins "$IMAGE" \
    -i '{"mjolnir":{"admin":"/custom_files/admins.sqlite"}}' /osm/admin-boundaries.osm.pbf |
    grep -v -E "admin_access.admin_id|is missing way member" || true
  [[ -s "$NEXT/admins.sqlite" ]] || { echo "valhalla_build_admins failed" >&2; exit 1; }
}

# Warns if a country of the region is missing in admins.sqlite (wrong driving side,
# access defaults and no border crossings for its roads)
check_admins() {
  python3 -I - "$1" "${#COUNTRY_RELATIONS[@]}" <<'PY'
import sqlite3, sys
names = [r[0] for r in sqlite3.connect(sys.argv[1]).execute(
    "select coalesce(name_en, name) from admins where admin_level = 2 order by 1")]
print(f"==> admins.sqlite: {len(names)} countries ({', '.join(names)})")
if len(names) < int(sys.argv[2]):
    print(f"WARNING: expected {sys.argv[2]} countries (COUNTRY_RELATIONS in regions.sh)", file=sys.stderr)
PY
}

# Start Valhalla again. `start` keeps the container's settings (e.g. memory limits from an
# override file such as infra/compose.16gb.yml, which `up` with only the base file would drop);
# `up` only if there is no container yet.
start_valhalla() {
  if [[ -n "$("${COMPOSE[@]}" ps -aq valhalla 2>/dev/null)" ]]; then
    "${COMPOSE[@]}" start valhalla
  else
    "${COMPOSE[@]}" up -d valhalla
  fi
}

# The traffic container mounts data/valhalla: after a swap it must mount the new directory
restart_traffic() {
  if [[ -n "$("${COMPOSE[@]}" ps -q traffic 2>/dev/null)" ]]; then
    log "restarting the traffic container on the new data/valhalla"
    "${COMPOSE[@]}" restart traffic
  fi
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
  # Valhalla's config of the new build has default limits: apply ours (Valhalla must come
  # back up even if that fails)
  "$ROOT/scripts/data/valhalla-limits.sh" || echo "WARNING: valhalla-limits.sh failed — default limits" >&2
  start_valhalla
  wait_for_valhalla
  restart_traffic
  log "new graph is live (previous one kept in data/valhalla-old for '$0 rollback')"
}

rollback() {
  [[ -d "$OLD" ]] || { echo "no $OLD" >&2; exit 1; }
  "${COMPOSE[@]}" stop valhalla
  # (no data/valhalla after an interrupted swap: just bring the old one back and keep the
  # staged data/valhalla-next for the next try)
  if [[ -d "$CUR" ]]; then
    rm -rf "$NEXT"
    mv "$CUR" "$NEXT"
  fi
  mv "$OLD" "$CUR"
  start_valhalla
  wait_for_valhalla
  restart_traffic
  log "rolled back; the newer graph is in data/valhalla-next"
}

case "${1:-build}" in
  build)
    build
    # (an if, not `[[ … ]] && swap`: as the script's last command, a false test would be its
    # exit code, and SWAP=0 builds would fail)
    if [[ "${SWAP:-1}" == 1 ]]; then swap; fi
    ;;
  swap) swap ;;
  rollback) rollback ;;
  *) echo "usage: $0 [build|swap|rollback]" >&2; exit 1 ;;
esac
