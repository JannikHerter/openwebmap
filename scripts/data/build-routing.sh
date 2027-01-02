#!/usr/bin/env bash
# Builds the Valhalla routing graph from data/valhalla/region.osm.pbf in a separate
# directory while the current graph keeps serving. Publishes a checked build as
# data/valhalla-next, then optionally swaps it in.
#
#   scripts/data/build-routing.sh            build + swap (≈ 1 min without routing)
#   SWAP=0 scripts/data/build-routing.sh     build only; swap later with: ... swap
#   scripts/data/build-routing.sh swap       swap a finished build in
#   scripts/data/build-routing.sh rollback   go back to data/valhalla-old
#   scripts/data/build-routing.sh bounds     (re)build only the lower bounds: for the finished
#                                            build if there is one, else for the current graph
#
# Env: VALHALLA_BUILD_THREADS (default: all cores), BUILD_ELEVATION=0 to build without
# elevation, VALHALLA_BUILD_CACHE_MB (tile cache per thread, default 200),
# VALHALLA_BUILD_HARD_CACHE=1 (evict on each insert, each tile must fit in the cache),
# VALHALLA_BUILD_MEMORY (a memory limit for the build container, e.g. 8g; default none),
# VALHALLA_BUILD_STORAGE=btrfs-zstd (compress only temporary files and loose tiles on
# Btrfs, then keep just the archives; docs/research/2026-12-routing-build-capacity.md),
# VALHALLA_BUILD_IMAGE=upstream (build with the unpatched image, see below),
# VALHALLA_BUILD_RELEASE_OSM=1 (empties region.osm.pbf once it is parsed, for a disposable
# machine with a small disk; nothing else may need it, run download.sh osm before the next build),
# VALHALLA_SEASON (the day whose winter limits count, MMDD, default in 15 days: the middle of the
# month the graph is used; 0: without them),
# VALHALLA_BUILD_CONTAINER (its name), VALHALLA_IMAGE (our Valhalla image with the program for
# the lower bounds, default: built from this checkout). 24 min for DE + NL + BE + LU with 6 threads (incl.
# the first elevation download); peak RAM ~10–12 GB with Valhalla's 1 GB tile cache.
#
# Memory (docs/research/2026-12-routing-build-scale.md): most of the build's peak is each
# thread's tile cache (mjolnir.max_cache_size, Valhalla's default 1 GB per thread) in the
# enhance and validate stages, not the input. With 200 MB per thread the graph is the same
# (same routes, checked) and Belgium built no slower; the setting only applies to the
# build, valhalla.json gets Valhalla's default back for serving. By default Valhalla
# checks the limit between tiles in some passes and never in others. On large regions
# the last pass over complex restrictions can hold several GB in a single reader.
# The hard LRU option limits each reader's cache. Allow extra space for working
# memory and tiles in active use. A container memory limit also makes the kernel
# write back memory-mapped temporary files under pressure. The container prints its
# peak at the end.
#
# The graph is built by our patched valhalla_build_tiles (build-routing-valhalla.sh compiles its
# image once, scripts/data/valhalla-build/README.md): it reads its
# temporary files in map order instead of at random, keeps no second copy of them and deletes
# the large ones as soon as nothing reads them any more. It matters once the graph is larger
# than the memory. Customs posts stay out of shortcuts, so long routes count the wait there.
#
# Lower bounds (infra/valhalla/lower-bounds, ADR 0023): files next to the graph that let the
# router find long routes quickly. They belong to exactly this graph, so they are built with
# it and swapped with it. Without them the router works as before, and refuses the routes that
# would take it minutes (valhalla-limits.sh). So a failure here is only a warning: fix it, then
# run `build-routing.sh bounds`. LOWER_BOUNDS=0 leaves them for that command.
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
# default_speeds.json (speeds per country and road class) is downloaded before the build: the
# image would do it halfway through, with a single try. If it can't be had, the copy in
# scripts/data/default-speeds is used (MIT, the publisher's last version, of February 2022).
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
CUR="$DATA/valhalla" READY="$DATA/valhalla-next" OLD="$DATA/valhalla-old"
NEXT="$READY.building"
ELEVATION="$DATA/valhalla-elevation"
# Bump when the way admins.sqlite is built changes, to force one rebuild
# (2: complete country relations from download.sh boundaries)
ADMINS_VERSION=2
REGION_STAMP="$(printf '%s\n' "admins v$ADMINS_VERSION" "${GEOFABRIK_EXTRACTS[@]}" "${COUNTRY_RELATIONS[@]}")"
OSM_INPUTS=()
for extract in "${GEOFABRIK_EXTRACTS[@]}"; do OSM_INPUTS+=("${extract##*/}-latest.osm.pbf"); done
# (the image's own address, its default_speeds_config_url)
SPEEDS_URL=https://raw.githubusercontent.com/OpenStreetMapSpeeds/schema/master/default_speeds.json
HGT_SIZE=25934402 # 3601 × 3601 × 2 bytes
BUILD_CACHE_MB=200
BUILD_CONTAINER="${VALHALLA_BUILD_CONTAINER:-owm-valhalla-build}"

log() { echo "==> $(date +%H:%M:%S) $*"; }
# a graph's folder can have the graph packed and mounted in it (packed-files.sh)
packed() { "$ROOT/scripts/data/packed-files.sh" "$@"; }

build() {
  [[ -s "$CUR/region.osm.pbf" ]] || { echo "no $CUR/region.osm.pbf — run download.sh osm" >&2; exit 1; }
  # A separate download may have been skipped after editing regions.sh. Complete admin
  # boundaries can hide a missing road extract, so check the merge itself as well.
  if [[ ! -s "$CUR/region.inputs" || $(<"$CUR/region.inputs") != "${OSM_INPUTS[*]}" ]]; then
    echo "region.inputs is missing or disagrees with regions.sh — run scripts/data/download.sh osm" >&2
    exit 1
  fi
  if [[ $(cat "$CUR/region.closed-ferries" 2>/dev/null) != "$CLOSED_STAMP" ]]; then
    echo "region.osm.pbf was made with other CLOSED_FERRIES, CLOSED_AREAS or CLOSED_BORDERS than regions.sh has — run scripts/data/download.sh osm" >&2
    exit 1
  fi
  local variant="${VALHALLA_BUILD_IMAGE:-patched}" build_image="$IMAGE"
  case "$variant" in
    patched | upstream) ;;
    *) echo "VALHALLA_BUILD_IMAGE must be patched or upstream" >&2; exit 1 ;;
  esac
  local release_osm="${VALHALLA_BUILD_RELEASE_OSM:-0}"
  [[ $release_osm == [01] ]] || { echo "VALHALLA_BUILD_RELEASE_OSM must be 0 or 1" >&2; exit 1; }
  [[ $release_osm == 0 || $variant == patched ]] ||
    { echo "VALHALLA_BUILD_RELEASE_OSM needs the patched image" >&2; exit 1; }
  local cache_mb="${VALHALLA_BUILD_CACHE_MB:-$BUILD_CACHE_MB}"
  local hard_cache="${VALHALLA_BUILD_HARD_CACHE:-0}" cache_options=""
  [[ $cache_mb =~ ^(0|[1-9][0-9]{0,11})$ ]] || { echo "VALHALLA_BUILD_CACHE_MB must be a whole number of MB" >&2; exit 1; }
  case "$hard_cache" in
    0) ;;
    1)
      [[ $cache_mb != 0 ]] || { echo "VALHALLA_BUILD_HARD_CACHE requires a nonzero cache" >&2; exit 1; }
      cache_options=', "use_lru_mem_cache": true, "lru_mem_cache_hard_control": true' ;;
    *) echo "VALHALLA_BUILD_HARD_CACHE must be 0 or 1" >&2; exit 1 ;;
  esac
  local season="${VALHALLA_SEASON:-$(date -d '+15 days' +%m%d)}"
  # (a leap year: 29 February is a day)
  [[ $season == 0 ]] || { [[ $season =~ ^[0-9]{4}$ ]] && date -d "2028$season" >/dev/null 2>&1; } ||
    { echo "VALHALLA_SEASON must be a day as MMDD, or 0" >&2; exit 1; }
  local storage=${VALHALLA_BUILD_STORAGE:-plain}
  case "$storage" in
    plain) ;;
    btrfs-zstd)
      if [[ $(stat -f -c %T "$DATA") != btrfs ]] || ! command -v btrfs >/dev/null || ! command -v chattr >/dev/null; then
        echo "VALHALLA_BUILD_STORAGE=btrfs-zstd requires data/ on Btrfs, btrfs-progs and chattr" >&2
        exit 1
      fi ;;
    *) echo "VALHALLA_BUILD_STORAGE must be plain or btrfs-zstd" >&2; exit 1 ;;
  esac
  [[ $variant == upstream ]] || build_image="$("$ROOT/scripts/data/build-routing-valhalla.sh")"
  # A failed or interrupted build can leave both tars behind. Keep them out
  # of the directory accepted by swaps and by remote-build.sh's fetch.
  packed drop "$READY" "$NEXT"
  mkdir -p "$NEXT"
  # no copy-on-write on btrfs for the tile build (lots of rewrites)
  chattr +C "$NEXT" 2>/dev/null || true
  if [[ $storage == btrfs-zstd ]]; then
    # Compression needs copy-on-write. Override it only in the image's tile directory,
    # where Valhalla also writes its large temporary .bin files. Leave both tars alone.
    mkdir "$NEXT/valhalla_tiles"
    chattr -C "$NEXT/valhalla_tiles"
    btrfs property set "$NEXT/valhalla_tiles" compression zstd
    log "using Btrfs zstd compression for the routing build's temporary files"
  fi
  ln "$CUR/region.osm.pbf" "$NEXT/region.osm.pbf" 2>/dev/null || cp "$CUR/region.osm.pbf" "$NEXT/"
  cp -p "$CUR/region.inputs" "$NEXT/"
  [[ ! -s $CUR/region.closed-ferries ]] || cp -p "$CUR/region.closed-ferries" "$NEXT/"

  [[ -s "$CUR/timezones.sqlite" ]] && cp "$CUR/timezones.sqlite" "$NEXT/" && log "reusing timezones.sqlite"
  fetch_default_speeds
  local admins_stamp="$REGION_STAMP"
  # With local outlines, use this extract's versions of the borders too.
  if [[ -z ${OSM_BOUNDARY_OVERPASS:-} && -s "$CUR/admins.sqlite" && -f "$CUR/admins.regions" && "$(<"$CUR/admins.regions")" == "$REGION_STAMP" ]] &&
    check_admins "$CUR/admins.sqlite"; then
    cp "$CUR/admins.sqlite" "$NEXT/" && log "reusing admins.sqlite (same extracts)"
  else
    build_admins
    [[ -z ${OSM_BOUNDARY_OVERPASS:-} ]] || admins_stamp="local $REGION_STAMP"
    check_admins "$NEXT/admins.sqlite"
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
  log "winter limits: those of $season (MMDD, 0: none)"
  log "building the routing graph with $threads threads (tile cache ${cache_mb} MB each${cache_options:+, hard LRU}${VALHALLA_BUILD_MEMORY:+, memory limit $VALHALLA_BUILD_MEMORY})"
  # The build's tile cache per thread (see the header): the image merges its defaults into
  # this file and keeps the value; it is set back to Valhalla's default for serving below
  printf '{"mjolnir": {"max_cache_size": %d%s}}\n' "$((cache_mb * 1000 * 1000))" "$cache_options" >"$NEXT/valhalla.json"
  local limit=()
  [[ -n ${VALHALLA_BUILD_MEMORY:-} ]] && limit=(--memory "$VALHALLA_BUILD_MEMORY" --memory-swap "$VALHALLA_BUILD_MEMORY")
  local started=$SECONDS
  docker rm -f "$BUILD_CONTAINER" >/dev/null 2>&1 || true
  # serve_tiles=False: the container exits after the build instead of starting the service.
  # build_admins=True with admins.sqlite present = use it.
  # Afterwards it prints its cgroup's memory peak (page cache included) and OOM kills.
  docker run --name "$BUILD_CONTAINER" --user "$(id -u):$(id -g)" "${limit[@]}" \
    -e use_tiles_ignore_pbf=False -e build_admins=True -e build_time_zones=True \
    -e build_elevation="$elev_env" -e traffic_name=traffic -e server_threads="$threads" \
    -e serve_tiles=False -e VALHALLA_EXTRACT_MOVE=1 -e VALHALLA_RELEASE_INPUT="$release_osm" \
    -e VALHALLA_SEASON="$season" \
    -v "$NEXT:/custom_files" "${elevation[@]}" --entrypoint bash "$build_image" -c '
      /valhalla/scripts/docker-entrypoint.sh build_tiles; code=$?
      cg=/sys/fs/cgroup
      echo "==> build container: memory peak $(($(cat $cg/memory.peak 2>/dev/null || echo 0) >> 20)) MB (page cache included)," \
        "$(awk "/^oom_kill /{print \$2}" $cg/memory.events 2>/dev/null || echo "?") OOM kills"
      exit $code' || true # (a failed build, e.g. killed at the memory limit: reported below)
  local code
  code="$(docker inspect -f '{{.State.ExitCode}}' "$BUILD_CONTAINER")"
  docker rm "$BUILD_CONTAINER" >/dev/null
  if [[ "$code" != 0 || ! -s "$NEXT/valhalla_tiles.tar" || ! -s "$NEXT/traffic.tar" ]]; then
    echo "routing graph build failed (exit $code); expected both archives, the current graph is untouched" >&2
    exit 1
  fi
  check_admins "$NEXT/admins.sqlite"
  python3 -I - "$NEXT/valhalla.json" "$hard_cache" "$cache_mb" "$variant" <<'PY'
import json, os, sys
c = json.load(open(sys.argv[1]))
m = c["mjolnir"]
if sys.argv[2] == "1":
    options = ("use_lru_mem_cache", "lru_mem_cache_hard_control")
    if m.get("max_cache_size") != int(sys.argv[3]) * 1000000 or not all(m.get(k) is True for k in options):
        sys.exit("Valhalla did not keep the requested hard tile cache limit")
    for k in options:
        m[k] = False
m["max_cache_size"] = 1000000000  # Valhalla's default: serving as before
# speeds that follow the limits (valhalla-build/speed-limits.patch): build-offline.sh asks for it
if sys.argv[4] == "patched":
    m["owm_limit_speeds"] = True
# (a new file renamed into place: a cut here leaves the whole old one, never half of one)
with open(sys.argv[1] + ".part", "w") as f:
    json.dump(c, f, indent=2)
os.replace(sys.argv[1] + ".part", sys.argv[1])
PY
  echo "$admins_stamp" >"$NEXT/admins.regions"
  # The router uses the tar. The patched build moved the tiles into it, upstream's copied them.
  rm -rf "$NEXT/valhalla_tiles"
  if [[ $elev_env == True ]]; then
    log "elevation: $(find "$ELEVATION/" -name '*.hgt' | wc -l) tiles, $(du -sh "$ELEVATION/" | cut -f1)"
  fi
  [[ ${LOWER_BOUNDS:-1} == 0 ]] || build_bounds "$NEXT" || echo "WARNING: no lower bounds, long routes won't work — fix it, then run $0 bounds" >&2
  mv -T "$NEXT" "$READY"
  log "graph built in $(((SECONDS - started) / 60)) min"
}

# <graph directory>/lower-bounds, whole or not at all. The files that are there stay in use
# until the new ones are complete.
build_bounds() {
  local graph=$1 image=${VALHALLA_IMAGE:-} started=$SECONDS
  if [[ -z $image ]]; then
    # always: an image from before the last change would write bounds the router refuses
    log "building the Valhalla image (about ten minutes, seconds if nothing changed)"
    "${COMPOSE[@]}" build valhalla || return 1
    image="$("${COMPOSE[@]}" config --images valhalla)" || return 1
  fi
  local threads="${VALHALLA_BUILD_THREADS:-$(nproc)}" limit=()
  [[ -n ${VALHALLA_BUILD_MEMORY:-} ]] && limit=(--memory "$VALHALLA_BUILD_MEMORY" --memory-swap "$VALHALLA_BUILD_MEMORY")
  log "computing the lower bounds for long routes"
  rm -rf "$graph/lower-bounds.building"
  mkdir "$graph/lower-bounds.building" || return 1
  docker run --rm --user "$(id -u):$(id -g)" "${limit[@]}" -v "$graph:/custom_files" \
    --entrypoint valhalla_build_lower_bounds "$image" \
    /custom_files/valhalla.json /custom_files/lower-bounds.building "$threads" ||
    { rm -rf "$graph/lower-bounds.building"; return 1; }
  # LOWER_BOUNDS_PACKED=1: a third smaller (ADR 0023). Only for servers whose Valhalla image reads them (it
  # has valhalla_pack_lower_bounds): an older one says "is no file of this version" and refuses long routes.
  if [[ ${LOWER_BOUNDS_PACKED:-0} == 1 ]]; then
    local file code
    for file in "$graph"/lower-bounds.building/*.bounds; do
      docker run --rm --user "$(id -u):$(id -g)" "${limit[@]}" -v "$graph/lower-bounds.building:/bounds" \
        --entrypoint valhalla_pack_lower_bounds "$image" "/bounds/${file##*/}" "/bounds/${file##*/}" && continue
      code=$?
      # (3: the plain file itself is damaged)
      if [[ $code == 3 ]]; then rm -rf "$graph/lower-bounds.building"; return 1; fi
      # (the router reads both kinds, side by side too)
      echo "WARNING: ${file##*/} stays plain" >&2
      rm -f "$file.part"
    done
  fi
  rm -rf "$graph/lower-bounds"
  mv "$graph/lower-bounds.building" "$graph/lower-bounds" || return 1
  log "lower bounds: $(du -sh "$graph/lower-bounds" | cut -f1) in $(((SECONDS - started) / 60)) min"
}

# For a graph that is there already.
bounds() {
  if [[ -s "$READY/valhalla_tiles.tar" ]]; then
    build_bounds "$READY"
    return
  fi
  [[ -s "$CUR/valhalla_tiles.tar" ]] || { echo "no graph in $CUR" >&2; exit 1; }
  build_bounds "$CUR"
  "$ROOT/scripts/data/valhalla-limits.sh"
  if [[ -n "$("${COMPOSE[@]}" ps -q valhalla 2>/dev/null)" ]]; then
    "${COMPOSE[@]}" restart valhalla
    wait_for_valhalla
  fi
}

# default_speeds.json into $NEXT, where the image finds it and downloads nothing (see header).
# Checked, because Valhalla would only log a broken one and build without it.
fetch_default_speeds() {
  local file="$NEXT/default_speeds.json"
  if curl -fsSL --retry 5 --retry-max-time 300 --retry-all-errors --connect-timeout 30 --max-time 120 -o "$file" "$SPEEDS_URL" &&
    python3 -I -c 'import json, sys
speeds = json.load(open(sys.argv[1]))
sys.exit(not (isinstance(speeds, list) and speeds))' "$file" 2>/dev/null; then
    log "downloaded default_speeds.json"
  else
    echo "WARNING: couldn't download $SPEEDS_URL, using the copy in scripts/data/default-speeds" >&2
    gzip -dc "$ROOT/scripts/data/default-speeds/default_speeds.json.gz" >"$file"
  fi
}

# admins.sqlite from the region's boundaries + complete country relations (see header)
build_admins() {
  log "building admins.sqlite (extracts, country relations or ADMINS_VERSION changed)"
  if ! OWM_DATA="$DATA" "$ROOT/scripts/data/download.sh" boundaries; then
    echo "could not prepare country outlines — retry scripts/data/download.sh boundaries" >&2
    exit 1
  fi
  if ! docker run --rm --user "$(id -u):$(id -g)" -v "$DATA/osm:/osm:ro" -v "$NEXT:/custom_files" \
    --entrypoint valhalla_build_admins "$IMAGE" \
    -i '{"mjolnir":{"admin":"/custom_files/admins.sqlite"}}' /osm/admin-boundaries.osm.pbf |
    sed -E '/admin_access.admin_id|is missing way member/d'; then
    echo "valhalla_build_admins failed" >&2
    exit 1
  fi
  [[ -s "$NEXT/admins.sqlite" ]] || { echo "valhalla_build_admins failed" >&2; exit 1; }
}

# Missing countries get the wrong driving side, access defaults and border crossings.
# Neighbours can be present too, so counting country polygons isn't sufficient.
check_admins() {
  python3 -I - "$1" "${COUNTRY_RELATIONS[*]}" "${OVERTURE_COUNTRIES[@]}" <<'PY'
import sqlite3, sys
from pathlib import Path

path, relations, *expected = sys.argv[1:]
if not expected or len(set(expected)) != len(relations.split()):
    sys.exit("check country codes and relations in regions.sh")
try:
    db = sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)
    codes = {code for code, in db.execute("select iso_code from admins where admin_level = 2") if code}
except sqlite3.Error as error:
    sys.exit(f"cannot check admins.sqlite: {error}")
print(f"==> admins.sqlite: {len(codes)} countries ({', '.join(sorted(codes))})")
missing = set(expected) - codes
if missing:
    sys.exit(f"admins.sqlite missing countries: {', '.join(sorted(missing))} — check regions.sh")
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
  [[ -s "$READY/valhalla_tiles.tar" && -s "$READY/traffic.tar" && -s "$READY/region.inputs" ]] ||
    { echo "no finished build in $READY" >&2; exit 1; }
  # (a published graph says itself what it was built from: regions.sh can have another list since)
  [[ $(<"$READY/region.inputs") == "${STAGED_ROUTING_INPUTS:-${OSM_INPUTS[*]}}" ]] ||
    { echo "staged routing graph was built for different extracts" >&2; exit 1; }
  # (a graph brings the list it was built with; none when nothing is closed)
  local closed; closed="$(cat "$READY/region.closed-ferries" 2>/dev/null || true)"
  [[ $closed == "$CLOSED_STAMP" ]] || {
    echo "staged routing graph was built with \"$closed\" closed, but regions.sh has \"$CLOSED_STAMP\" (CLOSED_FERRIES, CLOSED_AREAS, CLOSED_BORDERS): build it again" >&2
    exit 1
  }
  check_admins "$READY/admins.sqlite"
  [[ -d $CUR ]] || { echo "no $CUR — check for an interrupted swap" >&2; exit 1; }
  # Zeros except where live speeds were written: only those blocks need the disk (the file's
  # size and what reads and maps it stay the same). Not on every file system.
  fallocate --dig-holes "$READY/traffic.tar" 2>/dev/null || true
  # (links already if they were packed while they were downloaded: nothing to do)
  local bounds=("$READY"/lower-bounds/*.bounds)
  packed pack "$READY" valhalla_tiles.tar "${bounds[@]#"$READY/"}" || echo "WARNING: the graph stays unpacked" >&2
  log "swapping the new graph in"
  packed drop "$OLD"
  "${COMPOSE[@]}" stop valhalla
  if ! mv "$CUR" "$OLD" || ! mv "$READY" "$CUR"; then
    # Leave the rejected stage in place and bring the original graph back up.
    [[ -d $CUR ]] || mv "$OLD" "$CUR"
    start_valhalla
    return 1
  fi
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
  # (no data/valhalla after an interrupted swap: just bring the old one back and keep the
  # staged data/valhalla-next for the next try)
  if [[ -d "$CUR" ]]; then packed drop "$READY"; fi
  "${COMPOSE[@]}" stop valhalla
  if [[ -d "$CUR" ]]; then mv "$CUR" "$READY"; fi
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
  bounds) bounds ;;
  *) echo "usage: $0 [build|swap|rollback|bounds]" >&2; exit 1 ;;
esac
