#!/usr/bin/env bash
# Monthly data update on a separate (temporary) build machine: only the results go to the
# serving box, which then never needs the build's RAM (~18 GB peak) or inputs (~30 GB).
#
#   scripts/data/remote-build.sh <build-host> <serve-host> [phase ...]
#
# Hosts are anything ssh accepts (user@host, an ~/.ssh/config alias). The normal parallel
# order is push seed tiles search build fetch swap. See UPDATE_SERIAL for expansions.
#   push    rsync this checkout to the build host (tracked and untracked files that git
#           doesn't ignore; never .env files or data/)
#   seed    the serve host copies its elevation tiles, if it still has some (from before
#           ADR 0017; else the build downloads them, ~1 GB for DE + NL + BE + LU), and with
#           TILES_ON=build its terrain extract (kept for 90 days) to the build host, so that
#           they are not downloaded again
#   tiles   (TILES_ON=serve, the default) the serve host downloads the basemap, the world
#           overview and the terrain itself (pure downloads: Protomaps and Mapterhorn
#           extracts) with this checkout's download.sh, download-terrain.sh and regions.sh,
#           sent along. Detached, at low CPU and I/O priority, each extract after a dry run
#           that checks its size against the free disk (DISK_MARGIN_GB left), into
#           data/tiles/.next (not served: the gateway hides dot paths); data/tiles/.next/.done
#           lists the files once complete. Runs alongside the build when build comes later;
#           fetch waits for it. Terrain covering the requested area and zooms is kept for
#           90 days (FORCE=1 refreshes it), staged files younger than 7 days are reused.
#           TERRAIN_MAXZOOM and TERRAIN_URL are passed on; TILES_REGION is refused.
#   search  (SEARCH_ON=serve, the default) the serve host builds the search index itself:
#           the Photon dumps (download.sh photon) and the address registers
#           (download-addresses.sh, in a Node container: the box has no Node) are downloaded
#           there, then import-geocoder.sh builds and checks the index with the geocoder
#           image the box serves (so the restarted geocoder reads its format) and stages it as
#           data/geocoder/index.next. This checkout's scripts are sent along. Detached, after
#           a disk and memory check, with a low CPU weight and idle I/O priority, under the
#           transit lock (the daily timetable refresh, ~8.4 GB, and the import, ~4 GB, don't
#           fit next to each other on a 16 GB box; a refresh skipped meanwhile is started
#           afterwards). Runs alongside the build when build comes later; swap waits for it.
#   build   update-region.sh on the build host with SWAP=0 (nothing is swapped in or started
#           there); runs detached, so a dropped ssh connection doesn't stop it
#   places  transfer only this build's Overture places and church names for search (those
#           in STEPS). The next search phase in the same command verifies their checksums
#           before importing them.
#   fetch   the serve host pulls the results from the build host (detached) into
#           X.next.partial and renames each to X.next once its rsync succeeded. Tiles
#           go live at the end of their transfer, or wait for swap in serial mode.
#           Checks the free disk space on the serve host first.
#           The receiver allows only one uploader at a time, including local pushes.
#           With venues in STEPS, also replace the venue outlines. The geocoder
#           loads them at its next restart (normally the search swap).
#   swap    after waiting for search, run swap-staged.sh on the serve host (detached).
#           The staged tiles are renamed into data/tiles (after search in serial mode).
#           search index, routing graph and MOTIS data are renamed into place and their
#           service restarted, health-checked and rolled back if unhealthy; the previous
#           version is deleted once healthy
#
# Re-running a phase follows an identical detached job. If another request is still
# running, wait for it to finish and retry. After a failed build, re-run phases with a narrower
# STEPS, e.g.  STEPS=routing scripts/data/remote-build.sh build-box serve-box fetch swap
#
# Building on this machine: pass "local" as <build-host>. The build then runs in this
# checkout (BUILD_DIR, default: this one) and fetch pushes the results from here to the
# serve host over your own ssh connection, so the serve host never has to reach this
# machine (which may sit behind a router). push and seed are skipped: the build uses this
# checkout and the terrain and elevation data already in its data/. Note what a build does
# to the local data/: the new search index and tiles are swapped in here (a running local
# geocoder is recreated), the routing graph stays in data/valhalla-next and the MOTIS build
# in data/transit/build (swap them in locally with build-routing.sh swap / import-transit.sh
# if wanted). The detached jobs survive a closed terminal, not a reboot: run the phase again
# to resume (rsync continues partial transfers).
#   scripts/data/remote-build.sh local owm@maps.example.org
#
# Access (no agent forwarding): you need ssh access to both hosts. For seed and fetch the
# serve host gets its own key (SERVE_KEY, created on first use), which this script adds to
# the build host's authorized_keys restricted to rsync in its data/ directory
# (restrict,command="rrsync <data>"; rrsync ships with rsync ≥ 3.2.4) and removes again
# after the fetch. The serve host checks the build host's key against the build host's own
# /etc/ssh/ssh_host_ed25519_key.pub, read here over your authenticated connection.
#
# The build host needs Docker with compose, rsync (with rrsync), python3, curl, unzip and
# Node >= 24.2, and should run the build as uid 1000 (the compose file runs containers as
# ${UID:-1000}); for DE + NL + BE + LU ~32 GB RAM (peak ~18 GB: Valhalla build + geocoder
# import in parallel, MOTIS import ~8 GB after them) and ~150 GB disk.
# hcloud-build-server.sh creates such a machine by the hour. The serve host runs the stack
# from its own checkout (SERVE_DIR), needs rsync, and must reach the build host over ssh.
#
# Environment:
#   STEPS        update-region.sh steps (default: download tiles terrain overture worship
#                facilities search routing overlays transit); only their results are fetched and swapped.
#                In parallel, search on the serve host starts before this build's Overture
#                places, facilities and church names (worship) arrive and takes the previous run's.
#                Use serial mode or SEARCH_ON=build for an expansion.
#   UPDATE_SERIAL=1  finish each job before starting the next. With the default phases,
#                finish search before downloading tiles on the serve host. With overture,
#                facilities or worship and search on the serve host the order is push seed build places
#                search tiles fetch swap. A failed overture, facilities or worship step stops the update.
#   TILES_ON     where the tiles and terrain steps run: serve (default: the tiles phase on
#                the serve host) or build (built with the rest and fetched, as before)
#   SEARCH_ON    where the search step runs: serve (default: the search phase on the serve
#                host) or build (imported on the build host and fetched, as before)
#   TILES_IMAGE  the image that makes the basemap smaller on the serve host (default:
#                OWM_IMAGES/tiles:OWM_VERSION from its infra/.env); SLIM_BASEMAP=0 keeps the
#                whole basemap (scripts/data/convert-tiles.sh)
#   SEARCH_KEEP_DUMPS=0  download into data/photon/.import on the serve host. Keep for a
#                retry on failure, release after a checked import. Existing caches stay.
#   SEARCH_BUILD_ENV  extra environment for import-geocoder.sh on the serve host, e.g.
#                "GEOCODER_THREADS=4 GEOCODER_BUILD_MEMORY=5g"; SEARCH_MIN_MEM_GB (7: the
#                RAM the serve host must have available before the import starts)
#   SEARCH_IMAGE the geocoder image the serve host builds with (default: the one its
#                geocoder runs, else OWM_IMAGES/geocoder:OWM_VERSION from its infra/.env)
#   ADDRESSES_IMAGE  the image download-addresses.sh runs in there (node:24-bookworm: Node,
#                curl, unzip)
#   SEARCH_OSM_ONLY=1  build the index without the address registers, OSM's house numbers
#                only (the phase refuses to start when the served geocoder can't add the
#                registers, `geocoder conflate`, unless this is set)
#   ADDRESSES_ALLOW_MISSING=1  build the index although a register failed and has no
#                previous conversion there (nor a copy in Overture), without its house numbers
#                (the job fails before the import otherwise: scripts/data/download-addresses.sh)
#   BUILD_DIR    checkout on the build host (default: openwebmap, relative to its home;
#                with "local": this checkout)
#   SERVE_DIR    checkout on the serve host (default: openwebmap, relative to its home)
#   BUILD_FROM_SERVE  the build host as the serve host reaches it, user@address (default:
#                the <build-host> argument; e.g. a private network address)
#   BUILD_KNOWN_HOSTS  known_hosts file for the build host (hcloud-build-server.sh
#                known-hosts prints the pinned one); default: your usual known_hosts
#   SERVE_KEY    the serve host's key for pulling (default: ~/.ssh/owm_build_pull there)
#   SEARCH_DATA, SEARCH_SERVICE  search index below data/ and its compose service
#                (default: geocoder/index and geocoder when scripts/data/import-geocoder.sh
#                exists, else photon/photon_data and photon)
#   TRANSIT_IMPORT_MEM  memory limit of the MOTIS import on the build host (default 20g)
#   BUILD_ENV    extra environment for update-region.sh, e.g. "GEOCODER_THREADS=6"
#   RSYNC_OPTS   extra rsync options for seed and fetch, e.g. "--bwlimit=50m"
#   RSYNC_COMPRESS  1: seed and fetch compress what they send (rsync -z, which negotiates zstd
#                level 3 between rsyncs >= 3.2: the routing graph travels at ~41 % of its size,
#                its traffic.tar, all zeros, at nearly nothing; ~65 MB/s per core). Default 1
#                with "local" (a home upload, ~5 MB/s, is the bottleneck), 0 with a build host
#                (data centre links, where one compressing core could be the slower part)
#   DISK_MARGIN_GB  free space to keep on the serve host after a fetch or a tiles extract
#                (default 5)
#   VALHALLA_CLEAR_RESERVED_MEMORY  passed on to the swap (valhalla-limits.sh)
#   SWAP_ENV     extra environment for swap-staged.sh, e.g. "HEALTH_TIMEOUT=900"
#   DRY_RUN=1    print what would run on which host (the scripts of the detached jobs
#                included) without changing anything; swap-staged.sh runs with DRY_RUN=1
#   SSH          ssh command used from here (default: ssh -o BatchMode=yes)
#   POLL_S       how often to look at a detached job (default 30)
#   For tests: PULL_SSH (ssh command of the serve host's rsync), BUILD_AUTH_KEYS (build host authorized_keys, default ~/.ssh/authorized_keys),
#   BUILD_HOST_KEY (default /etc/ssh/ssh_host_ed25519_key.pub)
#
# Example with a Hetzner hourly server (~2 h, < €1):
#   host=$(scripts/data/hcloud-build-server.sh create)
#   BUILD_KNOWN_HOSTS=$(scripts/data/hcloud-build-server.sh known-hosts) \
#     scripts/data/remote-build.sh "owm@$host" owm@maps.example.org
#   scripts/data/hcloud-build-server.sh delete
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
usage() {
  sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2
  exit 1
}
[[ $# -ge 2 ]] || usage
BUILD=$1 SERVE=$2
shift 2
PHASES=("$@")
serial=${UPDATE_SERIAL:-0}
[[ $serial == 0 || $serial == 1 ]] || { echo "UPDATE_SERIAL must be 0 or 1" >&2; exit 1; }
for p in "${PHASES[@]}"; do
  [[ $p =~ ^(push|seed|tiles|places|search|build|fetch|swap)$ ]] || { echo "unknown phase: $p" >&2; usage; }
done

STEPS=" ${STEPS:-download tiles terrain overture worship facilities search routing overlays transit} "
STEPS="${STEPS// photon / search }"
TILES_ON="${TILES_ON:-serve}"
[[ $TILES_ON =~ ^(serve|build)$ ]] || { echo "TILES_ON must be serve or build, not $TILES_ON" >&2; exit 1; }
# the steps the build host runs: with TILES_ON=serve without the pure downloads
BUILD_STEPS=$STEPS
if [[ $TILES_ON == serve ]]; then
  BUILD_STEPS="${BUILD_STEPS// tiles / }" BUILD_STEPS="${BUILD_STEPS// terrain / }"
  if [[ -n ${TILES_REGION:-} && $BUILD_STEPS != "$STEPS" ]]; then
    echo "TILES_REGION is not sent to the serve host: use TILES_ON=build with it" >&2
    exit 1
  fi
fi
SEARCH_ON="${SEARCH_ON:-serve}"
[[ $SEARCH_ON =~ ^(serve|build)$ ]] || { echo "SEARCH_ON must be serve or build, not $SEARCH_ON" >&2; exit 1; }
[[ ${SEARCH_KEEP_DUMPS:-1} =~ ^[01]$ ]] || { echo "SEARCH_KEEP_DUMPS must be 0 or 1" >&2; exit 1; }
[[ $SEARCH_ON == serve ]] && BUILD_STEPS="${BUILD_STEPS// search / }"
LOCAL=0
[[ $BUILD == local ]] && LOCAL=1
COMPRESS=()
[[ ${RSYNC_COMPRESS:-$LOCAL} == 1 ]] && COMPRESS=(-z)
if [[ $LOCAL == 1 ]]; then BUILD_DIR="${BUILD_DIR:-$ROOT}"; else BUILD_DIR="${BUILD_DIR:-openwebmap}"; fi
SERVE_DIR="${SERVE_DIR:-openwebmap}"
BUILD_FROM_SERVE="${BUILD_FROM_SERVE:-$BUILD}"
SERVE_KEY="${SERVE_KEY:-.ssh/owm_build_pull}"
BUILD_AUTH_KEYS="${BUILD_AUTH_KEYS:-.ssh/authorized_keys}"
BUILD_HOST_KEY="${BUILD_HOST_KEY:-/etc/ssh/ssh_host_ed25519_key.pub}"
DRY_RUN="${DRY_RUN:-0}"
POLL_S="${POLL_S:-30}"
read -r -a SSH <<<"${SSH:-ssh -o BatchMode=yes -o ServerAliveInterval=60}"
SSH_BUILD=("${SSH[@]}")
[[ -n "${BUILD_KNOWN_HOSTS:-}" ]] &&
  SSH_BUILD+=(-o "UserKnownHostsFile=$BUILD_KNOWN_HOSTS" -o StrictHostKeyChecking=yes)
# Same choice as update-region.sh, made from this checkout (which push copies there)
if [[ -x "$ROOT/scripts/data/import-geocoder.sh" ]]; then
  SEARCH_DATA="${SEARCH_DATA:-geocoder/index}" SEARCH_SERVICE="${SEARCH_SERVICE:-geocoder}"
else
  SEARCH_DATA="${SEARCH_DATA:-photon/photon_data}" SEARCH_SERVICE="${SEARCH_SERVICE:-photon}"
fi
TRANSIT_BUILD_DATA=transit/build/data TRANSIT_DATA=transit/live
if [[ $SEARCH_ON == serve && " $STEPS " == *" search "* && $SEARCH_DATA != geocoder/index ]]; then
  echo "SEARCH_ON=serve builds the geocoder's index, not $SEARCH_DATA: use SEARCH_ON=build" >&2
  exit 1
fi
# A reused builder can have files from another region. Count and transfer
# only outputs of the selected steps in update-region.sh.
TILE_FILES=() SERVE_TILES=()
[[ $STEPS == *" tiles "* ]] && SERVE_TILES+=(basemap.pmtiles shields.pmtiles world-low.pmtiles region.json)
[[ $STEPS == *" terrain "* ]] && SERVE_TILES+=(terrain.pmtiles)
if [[ $TILES_ON == build ]]; then
  TILE_FILES=("${SERVE_TILES[@]}")
  SERVE_TILES=()
fi
if [[ $BUILD_STEPS == *" overlays "* ]]; then
  TILE_FILES+=(overlays.pmtiles pois.pmtiles boundaries.pmtiles transit.pmtiles
    junctions-cycling.json junctions-hiking.json carparks.json subway-entrances.json hiking-routes.json)
fi
[[ $BUILD_STEPS == *" download "* ]] && TILE_FILES+=(lez.geojson)
PULL_TAG="owm-serve-pull"

has() { [[ "$STEPS" == *" $1 "* ]]; }
built() { [[ "$BUILD_STEPS" == *" $1 "* ]]; }
# the search phase builds the index on the serve host
serve_search() { has search && ! built search; }
# In a serial expansion use this build's extra places and church names in both
# products. Only they cross before the import, keeping the big fetch last.
PLACES=() places_sums=""
if built overture; then PLACES+=(overture/search/places.jsonl); fi
if built worship; then PLACES+=(worship/names/names.jsonl); fi
if built facilities; then PLACES+=(facilities/places.jsonl); fi
if ((${#PHASES[@]} == 0)); then
  if [[ $serial == 0 ]]; then PHASES=(push seed tiles search build fetch swap)
  elif ((${#PLACES[@]})) && serve_search; then PHASES=(push seed build places search tiles fetch swap)
  else PHASES=(push seed search tiles build fetch swap); fi
fi
if [[ $serial == 1 ]] && ((${#PLACES[@]})) && serve_search; then
  for p in "${PHASES[@]}"; do
    [[ $p == places ]] && break
    if [[ $p == search || $p == swap ]]; then
      echo "serial update: include places before $p in the same command to verify the search inputs" >&2
      exit 1
    fi
  done
fi
# tile files come from the build host
has_tiles() { ((${#TILE_FILES[@]})); }
log() { echo "==> $(date +%H:%M:%S) $*"; }
q() { printf '%q ' "$@"; } # quotes words for a remote shell
q1() { printf '%q' "$1"; }  # one word, no trailing space

# on build|serve <script>: runs a short script with bash on that host
on() {
  local which=$1 host ssh
  shift
  if [[ $which == build ]]; then host=$BUILD ssh=("${SSH_BUILD[@]}"); else host=$SERVE ssh=("${SSH[@]}"); fi
  if [[ $DRY_RUN == 1 && ${ON_READONLY:-0} != 1 ]]; then
    echo "[dry-run] on $which ($host): $*"
  elif [[ $which == build && $LOCAL == 1 ]]; then
    (cd && bash -c "$*") # in the home directory, like over ssh
  else
    "${ssh[@]}" "$host" "bash -c $(printf '%q' "$*")"
  fi
}
# read-only queries also run in a dry run
peek() { ON_READONLY=1 on "$@"; }

# job build|serve <name> <dir> <script>: runs the script detached (setsid nohup) in <dir>
# on the host, with its output in <dir>/data/jobs/<name>.log, and follows it until it ends.
# Follow a running job on reconnect only if the generated command still matches.
# In particular a swap waiting for an offline build may belong to another region.
# JOB_START_ONLY=1: only start it (or leave the running one), don't follow it.
job() {
  local which=$1 name=$2 dir=$3 script=$4
  local j="$dir/data/jobs"
  if [[ $DRY_RUN == 1 ]]; then
    printf '[dry-run] detached job %s on %s, script:\n%s\n' "$name" "$which" "$script" | sed 's/^/    /'
    return 0
  fi
  local digest
  digest=$(printf '%s\n' "$script" | sha256sum | cut -d' ' -f1)
  on "$which" "set -e; cd; mkdir -p $(q "$j"); J=\$(cd $(q "$j") && pwd)
    exec 8>>\"\$J/$name.start.lock\"; flock 8
    if [ ! -f \"\$J/$name.exit\" ] && [ -f \"\$J/$name.pid\" ] && kill -0 \"\$(cat \"\$J/$name.pid\")\" 2>/dev/null; then
      if ! (cd \"\$J\" && echo '$digest  $name.sh' | sha256sum --status -c -); then
        echo 'a different $name job is still running. Wait for it to finish and retry' >&2
        exit 1
      fi
      echo '==> job $name is still running there: following it'; exit 0
    fi
    rm -f \"\$J/$name.exit\"; : > \"\$J/$name.log\"
    printf '%s\n' $(q "$script") > \"\$J/$name.sh\"
    J=\"\$J\" setsid nohup bash -c 'cd; bash \"\$J/$name.sh\" >> \"\$J/$name.log\" 2>&1; echo \$? > \"\$J/$name.exit\"' 8>&- </dev/null >/dev/null 2>&1 &
    echo \$! > \"\$J/$name.pid\"" || return 1
  if [[ ${JOB_START_ONLY:-0} == 1 ]]; then
    log "job $name runs detached on the $which host (log: $j/$name.log)"
    return 0
  fi
  local offset=0 out size code text
  while :; do
    # exit code first, then the log up to its current size: nothing is missed at the end
    if out="$(on "$which" "cd; cd $(q "$j") || exit 1
        exec 8>>$name.start.lock; flock -s 8
        echo '$digest  $name.sh' | sha256sum --status -c - || { echo @@replaced; exit 0; }
        e=\$(cat $name.exit 2>/dev/null || true); n=\$(wc -c < $name.log)
        echo \"@@size \$n\"; tail -c +$((offset + 1)) $name.log | head -c \$((n - $offset)); echo; echo \"@@exit \$e\"")"; then
      if [[ $out == @@replaced ]]; then
        echo "$name job on the $which host was replaced by a different request. Check the log and retry" >&2
        return 1
      fi
      size="${out%%$'\n'*}" size="${size#@@size }"
      text="${out#*$'\n'}" text="${text%$'\n'@@exit*}"
      [[ -n $text ]] && printf '%s\n' "$text"
      [[ $size =~ ^[0-9]+$ ]] && offset=$size
      code="${out##*@@exit }"
      if [[ -n $code ]]; then
        log "job $name on the $which host ended with exit code $code"
        return "$code"
      fi
    else
      echo "(no connection to the $which host — retrying; the job keeps running there)" >&2
    fi
    sleep "$POLL_S"
  done
}

push() {
  if [[ $LOCAL == 1 ]]; then
    log "push: skipped, the build runs in $BUILD_DIR on this machine"
    return 0
  fi
  log "push: $ROOT → $BUILD:$BUILD_DIR"
  local list
  # what git would commit (tracked + untracked, not ignored), minus any .env file
  list="$(cd "$ROOT" && git ls-files -co --exclude-standard | grep -vE '(^|/)\.env($|\.)' || true)"
  [[ -n $list ]] || { echo "push: no file list from git (not a git checkout?)" >&2; return 1; }
  if [[ $DRY_RUN == 1 ]]; then
    echo "[dry-run] rsync $(wc -l <<<"$list") files to $BUILD:$BUILD_DIR/, e.g. $(head -3 <<<"$list" | tr '\n' ' ')"
    return 0
  fi
  # TILES_ON=build: download.sh tiles builds the road shields there, a host without this
  # checkout's node_modules with the bundled builder (build-shields.sh)
  if [[ $TILES_ON == build ]]; then
    (cd "$ROOT/apps/web" && node scripts/bundle-shield-builder.ts) >&2
    list+=$'\n'apps/web/scripts/build-shield-tiles.bundle.mjs
  fi
  on build "mkdir -p $(q "$BUILD_DIR")"
  # files that are gone here stay there; a build host is usually fresh
  rsync -a --files-from=- -e "${SSH_BUILD[*]}" "$ROOT/" "$BUILD:$BUILD_DIR/" <<<"$list"
}

# Lets the serve host's key rsync in the build host's data directory (and nothing else)
grant() {
  log "granting the serve host rsync access to $BUILD:$BUILD_DIR/data"
  local pub hostkey data
  pub="$(on serve "k=~/$(q1 "$SERVE_KEY"); mkdir -p \"\$(dirname \"\$k\")\"
    test -f \"\$k\" || ssh-keygen -q -t ed25519 -N '' -C $PULL_TAG -f \"\$k\"; cat \"\$k.pub\"")"
  hostkey="$(on build "cat $(q1 "$BUILD_HOST_KEY")")"
  data="$(on build "mkdir -p $(q1 "$BUILD_DIR/data") && cd $(q1 "$BUILD_DIR/data") && pwd")"
  [[ $DRY_RUN == 1 ]] && return 0
  [[ $pub == ssh-* && $hostkey == ssh-* ]] || { echo "could not read the serve key or the build host key" >&2; return 1; }
  on build "command -v rrsync >/dev/null || { echo 'rrsync is missing on the build host (rsync >= 3.2.4)' >&2; exit 1; }
    f=~/$(q1 "$BUILD_AUTH_KEYS"); mkdir -p \"\$(dirname \"\$f\")\"; chmod 700 \"\$(dirname \"\$f\")\"; touch \"\$f\"
    { grep -v $PULL_TAG \"\$f\" || true; printf '%s\n' $(q1 "restrict,command=\"rrsync $data\" $pub"); } > \"\$f.tmp\"
    mv \"\$f.tmp\" \"\$f\"; chmod 600 \"\$f\""
  # the build host's key, pinned under an alias (whatever address the serve host uses)
  on serve "printf '%s\n' $(q1 "owm-build $hostkey") > ~/$(q1 "$SERVE_KEY.known_hosts")"
}

revoke() {
  log "removing the serve host's key from the build host"
  on build "f=~/$(q1 "$BUILD_AUTH_KEYS"); [ -f \"\$f\" ] || exit 0
    { grep -v $PULL_TAG \"\$f\" || true; } > \"\$f.tmp\"; mv \"\$f.tmp\" \"\$f\""
}

# Header of the serve host's seed/fetch scripts: rsync from the build host (as restricted
# by rrsync, so paths are relative to the build host's data/). Defines what the transfer
# script below uses: RS (rsync), from <path> (source, below the build host's data/),
# to <path> (target, below the serve host's data/), at_target <shell code> (run in the serve
# host's data/) and TD (the serve host's data/, absolute).
pull_header() {
  cat <<EOF
set -euo pipefail
cd $(q "$SERVE_DIR"); D=\$PWD/data; TD=\$D
KEY=~/$(q "$SERVE_KEY")
RS=(rsync -a --partial --human-readable --info=stats1 ${COMPRESS[*]}
  -e "${PULL_SSH:-ssh} -i \$KEY -o IdentitiesOnly=yes -o BatchMode=yes -o HostKeyAlias=owm-build -o StrictHostKeyChecking=yes -o UserKnownHostsFile=\$KEY.known_hosts -o ServerAliveInterval=60"
  ${RSYNC_OPTS:-})
B=$(q "$BUILD_FROM_SERVE")
from() { printf '%s' "\$B:\$1"; }
to() { printf '%s' "\$D/\$1"; }
at_target() { (cd "\$D" && bash -c "\$1"); }
EOF
}

# The same for a local build: the script runs here and pushes to the serve host over the
# ssh connection this script uses (SSH)
push_header() {
  local td
  td="$(peek serve "realpath -m $(q "$SERVE_DIR/data")")" || return 1
  [[ -n $td ]] || { echo "could not find the serve host's data directory" >&2; return 1; }
  cat <<EOF
set -euo pipefail
cd $(q "$BUILD_DIR"); L=\$PWD/data
S=$(q "$SERVE") TD=$(q "$td")
SSH_S=($(q "${SSH[@]}"))
RS=(rsync -a --partial --human-readable --info=stats1 ${COMPRESS[*]} -e "\${SSH_S[*]}" ${RSYNC_OPTS:-})
from() { printf '%s' "\$L/\$1"; }
to() { printf '%s' "\$S:\$TD/\$1"; }
at_target() { "\${SSH_S[@]}" "\$S" "cd \$(printf '%q' "\$TD") && \$1"; }
EOF
}

seed() {
  local script terrain="" what="elevation"
  # (with TILES_ON=serve the serve host keeps its terrain itself: tiles phase)
  if built terrain; then
    terrain="if [ -s \$D/tiles/terrain.pmtiles ]; then \"\${RS[@]}\" \$D/tiles/terrain.pmtiles \"\$B:tiles/\"; fi"
    what="terrain + elevation"
  fi
  script="$(pull_header)
# terrain is kept for 90 days: give the build host ours (and elevation tiles of a serve host
# from before ADR 0017, which needs none)
$terrain
if [ -d \$D/valhalla-elevation ]; then \"\${RS[@]}\" --size-only \$D/valhalla-elevation/ \"\$B:valhalla-elevation/\"; fi
echo seeded"
  { built terrain || has routing; } || { log "seed: nothing to seed for these STEPS"; return 0; }
  if [[ $LOCAL == 1 ]]; then
    log "seed: skipped, the build uses this machine's terrain and elevation data"
    return 0
  fi
  log "seed: $what from $SERVE to $BUILD"
  grant
  # rrsync needs the target directories (it only writes below data/)
  on build "mkdir -p $(q "$BUILD_DIR/data/tiles" "$BUILD_DIR/data/valhalla-elevation")"
  job serve seed "$SERVE_DIR" "$script"
}

# send_scripts leaves a running job alone. If that job ended between the
# upload and job(), refuse to start with another checkout's files.
check_bundle() {
  local dir=$1
  shift
  (( $# )) || return 0
  cat <<EOF
if ! (cd $(q "$SERVE_DIR/data/jobs/$dir") && sha256sum --quiet -c - <<'BUNDLE_SUMS'
$(cd "$ROOT" && sha256sum "$@")
BUNDLE_SUMS
); then
  echo '$dir changed during upload: run the phase again' >&2
  exit 1
fi
EOF
}

# TILES_ON=serve: the serve host downloads the pure downloads itself, with this checkout's
# scripts (so the region and the tile schema are this checkout's, whatever its own checkout
# is), into data/tiles/.next. swap-staged.sh moves the files listed in .done into data/tiles.
TILES_STAGE=tiles/.next
TILE_SCRIPTS=(scripts/data/download.sh scripts/data/download-terrain.sh scripts/data/regions.sh
  scripts/data/convert-tiles.sh scripts/data/terrain-sources.json)
# the road shields are built there from the new basemap, by the builder bundled here: the serve
# host has no Node (build-shields.sh runs it in a container)
if [[ " ${SERVE_TILES[*]} " == *" shields.pmtiles "* ]]; then
  TILE_SCRIPTS+=(scripts/data/build-shields.sh apps/web/scripts/build-shield-tiles.bundle.mjs)
  (cd "$ROOT/apps/web" && node scripts/bundle-shield-builder.ts) >&2
fi
# and the basemap made smaller there, by this checkout's rules, with the tiles image of the
# version the serve host runs
if [[ " ${SERVE_TILES[*]} " == *" basemap.pmtiles "* ]]; then
  TILE_SCRIPTS+=(apps/tiles/keep.json)
fi
# what the stage is for: the scripts (region, tile schema), the files and the terrain settings.
# A stage of another request is never reused or swapped in (data/tiles/.next/.request)
tiles_request() {
  local f scripts=()
  # (the credits have no part in the tiles: bringing them up to date must not cost the stage)
  for f in "${TILE_SCRIPTS[@]}"; do [[ $f == */terrain-sources.json ]] || scripts+=("$f"); done
  { (cd "$ROOT" && cat "${scripts[@]}")
    echo "${SERVE_TILES[*]}|${TERRAIN_MAXZOOM:-}|${TERRAIN_URL:-}|${SLIM_BASEMAP:-1}|${COARSE_AROUND-default}|$*"; } | sha256sum | cut -c1-16
}
upload_request() { tiles_request "${TILE_FILES[*]}|$places_sums|${BUILD_ENV:-}|${TILES_REGION:-}"; }
tiles_script() {
  local basemap=0 terrain=0 v env=""
  [[ " ${SERVE_TILES[*]} " == *" basemap.pmtiles "* ]] && basemap=1
  [[ " ${SERVE_TILES[*]} " == *" terrain.pmtiles "* ]] && terrain=1
  for v in TERRAIN_MAXZOOM TERRAIN_URL TILES_IMAGE SLIM_BASEMAP WEB_URL; do
    [[ -n ${!v:-} ]] && env+=" $v=$(q1 "${!v}")"
  done
  # (empty says something too: the whole map)
  [[ -z ${COARSE_AROUND+set} ]] || env+=" COARSE_AROUND=$(q1 "$COARSE_AROUND")"
  cat <<EOF
set -euo pipefail
$(check_bundle tile-scripts "${TILE_SCRIPTS[@]}")
cd $(q "$SERVE_DIR"); D=\$PWD/data; S=\$D/$TILES_STAGE
X=\$D/jobs/tile-scripts/scripts/data
# Downloads and imports can overlap. A swap needs the stage to stay
# unchanged from its first validation through the last service restart.
exec 6>>"\$D/.region-stage.lock"; flock -s 6
# each extract first checks (a dry run) that it fits and leaves DISK_MARGIN_GB free
export OWM_DATA=\$D TILES_OUT=\$S EXTRACT_RESERVE_GB=$(q1 "${DISK_MARGIN_GB:-5}")$env
# complete only once listed in .done; pmtiles can't resume a cut-off .tmp
mkdir -p "\$S"; rm -f "\$S/.done" "\$S"/*.tmp
: > "\$S/.done.tmp"
if [ "\$(cat "\$S/.request" 2>/dev/null)" != $(tiles_request) ]; then
  (. "\$X/regions.sh"; drop_built_shields "\$S")
  rm -f "\$S"/*.pmtiles "\$S"/*.part "\$S"/*.journal "\$S"/*.from "\$S/region.json"; echo $(tiles_request) > "\$S/.request"
fi
fresh() { [ -s "\$1" ] && [ -n "\$(find "\$1" -mtime -"\$2" 2>/dev/null)" ]; }
basemap=$basemap terrain=$terrain files=()
if [ \$basemap = 1 ]; then
  files+=(basemap.pmtiles shields.pmtiles world-low.pmtiles region.json)
  if fresh "\$S/basemap.pmtiles" 7 && fresh "\$S/shields.pmtiles" 7 && fresh "\$S/world-low.pmtiles" 7 &&
    fresh "\$S/region.json" 7; then
    echo '==> basemap + road shields + world overview: downloaded in the last 7 days (kept)'; basemap=0
  else
    # all from one Protomaps build, and room for them (what a run left unfinished stays as
    # basemap.slim.pmtiles.*: download.sh goes on from there)
    rm -f "\$S/basemap.pmtiles" "\$S/shields.pmtiles" "\$S/world-low.pmtiles" "\$S/region.json"
  fi
fi
if [ \$terrain = 1 ]; then
  covers() { bash "\$X/download-terrain.sh" --check "\$1"; }
  if [ $(q1 "${FORCE:-0}") != 1 ] && fresh "\$D/tiles/terrain.pmtiles" 90 && covers "\$D/tiles/terrain.pmtiles"; then
    rm -f "\$S/terrain.pmtiles"
    (cd "\$D/tiles"; stat -c '%n %i %s' terrain.pmtiles) >> "\$S/.done.tmp"
    echo '==> terrain: the served one is younger than 90 days (kept; FORCE=1 refreshes it)'; terrain=0
  else
    files+=(terrain.pmtiles)
    if fresh "\$S/terrain.pmtiles" 7 && covers "\$S/terrain.pmtiles"; then
      echo '==> terrain: downloaded in the last 7 days (kept)'; terrain=0
    fi
  fi
fi
# the live services first (ionice only works with the bfq/cfq I/O schedulers)
low=(nice -n 19 ionice -c 2 -n 7)
# Share the import lock so the shield build, search and daily timetable
# refresh take turns using memory and disk bandwidth.
mkdir -p "\$D/transit"
[ \$basemap = 0 ] || SHIELDS_LOCK="\$D/transit/.lock" "\${low[@]}" bash "\$X/download.sh" tiles
[ \$terrain = 0 ] || FORCE=1 "\${low[@]}" bash "\$X/download-terrain.sh"
# The inode survives the rename. A retry can tell a moved file from a missing one.
(cd "\$S"; for f in "\${files[@]}"; do stat -c '%n %i %s' "\$f"; done) >> "\$S/.done.tmp"
mv "\$S/.done.tmp" "\$S/.done"
echo "==> staged in data/$TILES_STAGE: \${files[*]}"
EOF
}

# send_scripts <dir> <job> <file ...>: files of this checkout to the serve host's
# data/jobs/<dir>, at their paths below the checkout; not while <job> runs there (it still has
# to open some of them)
send_scripts() {
  local dir="$SERVE_DIR/data/jobs/$1" job="$SERVE_DIR/data/jobs/$2"
  shift 2
  local files=("$@")
  if [[ $DRY_RUN == 1 ]]; then
    echo "[dry-run] copy ${files[*]} to $SERVE:$dir/"
    return 0
  fi
  tar -C "$ROOT" -cf - "${files[@]}" | "${SSH[@]}" "$SERVE" "set -e; cd
    mkdir -p $(q "$SERVE_DIR/data/jobs")
    exec 8>>$(q1 "$job.start.lock"); flock 8
    if [ ! -f $(q "$job.exit") ] && [ -f $(q "$job.pid") ] && kill -0 \"\$(cat $(q "$job.pid"))\" 2>/dev/null; then cat >/dev/null; exit 0; fi
    rm -rf $(q "$dir.new"); mkdir -p $(q "$dir.new"); tar -xf - -C $(q "$dir.new")
    rm -rf $(q "$dir"); mv -T $(q "$dir.new" "$dir")"
}
send_tile_scripts() { send_scripts tile-scripts tiles "${TILE_SCRIPTS[@]}"; }

tiles() {
  if [[ ${#SERVE_TILES[@]} == 0 ]]; then
    log "tiles: nothing for the serve host to download (TILES_ON=$TILES_ON, STEPS:${STEPS% })"
    return 0
  fi
  # alongside the build if that comes later: fetch waits for it
  local start_only=0
  phase_before_build tiles && start_only=1
  log "tiles: $SERVE downloads ${SERVE_TILES[*]} into data/$TILES_STAGE"
  send_tile_scripts
  JOB_START_ONLY=$start_only job serve tiles "$SERVE_DIR" "$(tiles_script)"
}

# fetch first waits for the tiles phase's job, or runs it again: a finished one only checks
# its staged files (quick), so .done always lists what this run's STEPS ask for
wait_tiles() {
  [[ ${#SERVE_TILES[@]} -gt 0 ]] || return 0
  if [[ $DRY_RUN == 1 ]]; then
    echo "[dry-run] wait for the tiles job on serve (or run it again): data/$TILES_STAGE/.done"
    return 0
  fi
  log "tiles: waiting for $SERVE's download"
  send_tile_scripts
  job serve tiles "$SERVE_DIR" "$(tiles_script)"
}

# SEARCH_ON=serve: the serve host builds the search index itself, with this checkout's scripts
# (sent to data/jobs/search-scripts) and the geocoder image it serves with, and stages it as
# data/geocoder/index.next for swap-staged.sh
SEARCH_INPUTS=(scripts/data/import-geocoder.sh
  scripts/data/check-search-index.py scripts/data/download.sh scripts/data/download-addresses.sh
  scripts/data/regions.sh scripts/data/duckdb.sh scripts/data/overture-addresses.sql
  apps/geocoder/addresses/{convert,registers,overture}.ts)
SEARCH_FILES=("${SEARCH_INPUTS[@]}"
  apps/web/public/{,ar/,fr/,nl/,tr/}legal-notice.html apps/web/public/impressum.html
  apps/android/app/src/main/res/values{,-de,-fr,-nl}/strings.xml)
# The inode identifies a build. A recent stage can still predate the new
# region, address registers, import rules or explicitly chosen images.
search_request() {
  (cd "$ROOT" && sha256sum "${SEARCH_INPUTS[@]}" &&
   printf '%s\0' "${SEARCH_OSM_ONLY:-0}" "${ADDRESSES_ALLOW_MISSING:-0}" "${SEARCH_BUILD_ENV:-}" \
     "${SEARCH_IMAGE:-}" "${ADDRESSES_IMAGE:-node:24-bookworm}" "$places_sums") | sha256sum | cut -c1-16
}
search_script() {
  cat <<EOF
set -euo pipefail
$(check_bundle search-scripts "${SEARCH_FILES[@]}")
cd $(q "$SERVE_DIR"); D=\$PWD/data; X=\$D/jobs/search-scripts
export OWM_DATA=\$D
exec 7>>"\$D/.region-search.lock"
flock -n 7 || { echo 'a search index is already being staged on this host' >&2; exit 1; }
exec 6>>"\$D/.region-stage.lock"; flock -s 6
if [[ -n "$places_sums" ]]; then
  # Keep a concurrent fetch from replacing the input between this check and
  # the geocoder opening it, potentially hours later.
  exec 5>>"\$D/.region-fetch.lock"
  flock -sn 5 || { echo 'a fetch is still running' >&2; exit 1; }
  (cd "\$D" && echo '$places_sums' | sha256sum -c --status -) ||
    { echo 'search input (places, facilities or church names) differs from the build. Repeat the places and search phases.' >&2; exit 1; }
fi
G=\$((1024 ** 3))
# the image the geocoder serves with (the running container's, else infra/.env's as
# build-offline.sh picks it): the restarted geocoder then reads the new index's format
image=$(q1 "${SEARCH_IMAGE:-}")
if [ -z "\$image" ]; then
  cid=\$(docker compose -f infra/docker-compose.yml ps -q geocoder 2>/dev/null || true)
  [ -z "\$cid" ] || image=\$(docker inspect --format '{{.Image}}' "\$cid")
fi
if [ -z "\$image" ] && [ -f infra/.env ]; then
  images=\$(sed -n 's/^OWM_IMAGES=//p' infra/.env | tail -n 1 | tr -d "\"'")
  version=\$(sed -n 's/^OWM_VERSION=//p' infra/.env | tail -n 1 | tr -d "\"'")
  [ -z "\$images" ] || [ -z "\$version" ] || image=\$images/geocoder:\$version
fi
[ -n "\$image" ] || { echo 'no geocoder runs and infra/.env names no image: set SEARCH_IMAGE' >&2; exit 1; }
echo "==> search: the index is built with \$image"
# the registers' house numbers need \`geocoder conflate\` (the usage text lists the
# commands; --help exits with 2). Without it the index would silently lose them on the swap
osm_only=$(q1 "${SEARCH_OSM_ONLY:-0}")
usage=\$(docker run --rm --entrypoint geocoder "\$image" --help 2>&1 || true)
if [ "\$osm_only" != 1 ] && [[ \$usage != *conflate* ]]; then
  echo "the served geocoder (\$image) can't add the address registers (no geocoder conflate):" >&2
  echo 'deploy a newer version first, or set SEARCH_OSM_ONLY=1 for OSM house numbers only' >&2
  exit 1
fi
# an older one ignores the option without an error
if [ -s "\$D/worship/names/names.jsonl" ] && [[ \$usage != *--names* ]]; then
  echo "WARNING: the served geocoder (\$image) can't add the church names (no geocoder build --names): deploy a newer version first to find them" >&2
fi
if [[ \$usage != *--facilities* && -s "\$D/facilities/places.jsonl" && $(q1 " ${SEARCH_BUILD_ENV:-}") != *" GEOCODER_FACILITIES="* ]]; then
  echo "the served geocoder (\$image) lacks geocoder build --facilities. Deploy a newer version first." >&2
  exit 1
fi
# disk: temporary files, the new index, an OSM-only one to compare the registers with when the
# live one can't be read, the dumps and the registers. An index of format 3 (2026-12) is built
# with ~0.3x its size of temporary files; format 2's build (a box still serving an image from
# before it) needed ~2.8x (docs/research/2026-12-search-index-size.md). A box without an index
# yet (no folder: 6 GB assumed; no meta.json) counts as format 2. Sized from the live index,
# before any download; the dumps size it a second time below
idx=\$(du -sb "\$D/geocoder/index" 2>/dev/null | cut -f1 || true); [ -n "\$idx" ] || idx=\$((6 * G))
fmt=\$(sed -n 's/^  "version": \([0-9]*\),\$/\1/p' "\$D/geocoder/index/meta.json" 2>/dev/null | head -n 1 || true)
if [ "\${fmt:-2}" -ge 3 ]; then
  need=\$((2 * idx + 6 * G + ${DISK_MARGIN_GB:-5} * G))
else
  need=\$((5 * idx + 6 * G + ${DISK_MARGIN_GB:-5} * G))
fi
mkdir -p "\$D/geocoder" "\$D/addresses" "\$D/transit"
avail=\$(df -B1 --output=avail "\$D/geocoder" | tail -1)
echo "==> disk: the import needs \$((need / G)) GB (margin included), \$((avail / G)) GB free"
[ \$need -le \$avail ] || { echo 'not enough disk on the serve host (DISK_MARGIN_GB): delete e.g. data/valhalla-old or an old *.failed' >&2; exit 1; }
low=(nice -n 19 ionice -c 3)
source "\$X/scripts/data/regions.sh"
PHOTON_INPUTS=("\${PHOTON_COUNTRIES[@]##*/}")
PHOTON_INPUTS=("\${PHOTON_INPUTS[@]/%/.jsonl.zst}")
keep_dumps=${SEARCH_KEEP_DUMPS:-1}
export GEOCODER_DUMPS="\$D/photon"
if [ "\$keep_dumps" = 0 ]; then
  GEOCODER_DUMPS+=/.import
  [ ! -L "\$GEOCODER_DUMPS" ] || { echo "refusing to clean up a link: \$GEOCODER_DUMPS" >&2; exit 1; }
fi
"\${low[@]}" bash "\$X/scripts/data/download.sh" photon
# The same check again from the dumps, now that they are here: an import of many more
# countries than the live index holds is sized by them. On the four countries (3.4 GB of
# dumps) format 3's files peak at 1.3x the dumps with the index in them, plus 0.8x for an
# OSM-only index, for all of Europe (13.5 GB of dumps) at 1.7x and 1.1x: 3x asked for
# (docs/research/2026-12-search-index-europe.md); format 2's at 9x.
# Only the configured inputs are imported. Other caches already reduce df's available space.
dumps=\$(cd "\$GEOCODER_DUMPS" && du -scbl -- "\${PHOTON_INPUTS[@]}" | tail -n 1 | cut -f1)
if [ "\${fmt:-2}" -ge 3 ]; then
  need=\$((\${dumps:-0} * 3 + ${DISK_MARGIN_GB:-5} * G))
else
  need=\$((\${dumps:-0} * 9 + ${DISK_MARGIN_GB:-5} * G))
fi
avail=\$(df -B1 --output=avail "\$D/geocoder" | tail -1)
echo "==> disk: by the dumps (\$((\${dumps:-0} / G)) GB) the import needs \$((need / G)) GB, \$((avail / G)) GB free"
[ \$need -le \$avail ] || { echo 'not enough disk on the serve host for these dumps (DISK_MARGIN_GB): delete e.g. data/valhalla-old or an old *.failed' >&2; exit 1; }
# One memory-heavy job at a time (the register conversion and the import): the daily
# timetable refresh takes this lock too (and skips its run while it is held: caught up below)
exec 9>"\$D/transit/.lock"
if ! flock -n 9; then
  echo '==> waiting for a transit data job (data/transit/.lock): its import and this one do not fit next to each other'
  flock -w 7200 9 || { echo 'a transit data job still runs after 2 h' >&2; exit 1; }
fi
since=\$(date +%s)
avail=\$(awk '/MemAvailable/ { print int(\$2 / 1024 / 1024) }' /proc/meminfo)
echo "==> memory: \$avail GB available"
[ "\$avail" -ge ${SEARCH_MIN_MEM_GB:-7} ] || { echo "only \$avail GB of RAM available on the serve host, the import needs up to 6 (SEARCH_MIN_MEM_GB=${SEARCH_MIN_MEM_GB:-7})" >&2; exit 1; }
addresses=() rc=0
if [ "\$osm_only" = 1 ]; then
  echo '==> SEARCH_OSM_ONLY=1: OSM house numbers only, no address registers'
  addresses=(GEOCODER_ADDRESSES=)
else
  # Node and unzip in a container (the box has neither); a register that fails keeps its
  # previous conversion. Without one (and without Overture's copy, which German states have) the
  # job fails before the import (as update-region.sh):
  # the index would be staged without that register's house numbers and the swap would
  # quietly replace a live index that has them (ADDRESSES_ALLOW_MISSING=1 goes on without it)
  docker run --rm --cpu-shares 128 --memory 3g -e NODE_OPTIONS=--max-old-space-size=2560 \\
    --user "\$(id -u):\$(id -g)" -e HOME=/tmp \\
    -v "\$X:/owm:ro" -v "\$D/addresses:/addresses" -e ADDRESSES_DIR=/addresses \\
    -e ADDRESSES_ALLOW_MISSING=$(q1 "${ADDRESSES_ALLOW_MISSING:-0}") \\
    $(q1 "${ADDRESSES_IMAGE:-node:24-bookworm}") ionice -c 3 bash /owm/scripts/data/download-addresses.sh || rc=\$?
  [ \$rc = 0 ] || echo 'ERROR: address registers failed (see above): no index built, the live one stays' >&2
  # The disk a third time, with Overture's addresses: where OSM has few house numbers (Italy,
  # Spain) the dumps don't tell the index's size. Their part of the index, the conflated lines
  # and the temporary files take 3x the files (docs/data-sources/addresses.md#size-and-time)
  ov=\$(du -cbl -- "\$D"/addresses/jsonl/ov-*.jsonl.zst 2>/dev/null | tail -n 1 | cut -f1 || true)
  if [ \$rc = 0 ] && [ "\${ov:-0}" -gt 0 ]; then
    need=\$((need + ov * 3))
    avail=\$(df -B1 --output=avail "\$D/geocoder" | tail -1)
    echo "==> disk: with Overture's addresses the import needs \$((need / G)) GB, \$((avail / G)) GB free"
    [ \$need -le \$avail ] || { echo 'not enough disk on the serve host for these addresses (DISK_MARGIN_GB): no index built, the live one stays' >&2; rc=1; }
  fi
fi
[ \$rc != 0 ] || env GEOCODER_STAGE=1 GEOCODER_NICE=1 GEOCODER_IMAGE="\$image" "\${addresses[@]}" ${SEARCH_BUILD_ENV:-} \\
  "\${low[@]}" bash "\$X/scripts/data/import-geocoder.sh" || rc=\$?
# which build this job staged (a rename keeps the directory's inode): swap tells by it
# whether that build is live, staged or was rolled back
[ \$rc != 0 ] || stat -c '%i $(search_request)' "\$D/$SEARCH_DATA.next" > "\$D/jobs/search.staged"
exec 9>&-
if [ "\$rc" = 0 ] && [ "\$keep_dumps" = 0 ]; then
  echo '==> search: releasing the private Photon downloads'
  for f in "\${PHOTON_INPUTS[@]}"; do rm -f -- "\$GEOCODER_DUMPS/\$f" "\$GEOCODER_DUMPS/\$f.part"; done
fi
export XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/\$(id -u)}
last=\$(systemctl --user show owm-transit-refresh.timer -p LastTriggerUSec --value 2>/dev/null || true)
if [ -n "\$last" ] && [ "\$(date -d "\$last" +%s 2>/dev/null || echo 0)" -ge "\$since" ]; then
  echo '==> the daily transit refresh came while the import ran (and skipped): starting it now'
  systemctl --user start --no-block owm-transit-refresh.service || echo 'WARNING: could not start owm-transit-refresh' >&2
fi
exit \$rc
EOF
}

# phase_before_build <phase>: the build comes later in this run (the phase then only starts
# its job, which runs alongside)
phase_before_build() {
  [[ $serial == 0 ]] || return 1
  local p after=0
  for p in "${PHASES[@]}"; do
    [[ $p == "$1" ]] && after=1
    [[ $after == 1 && $p == build ]] && return 0
  done
  return 1
}

search() {
  if ! serve_search; then
    log "search: not on the serve host (SEARCH_ON=$SEARCH_ON, STEPS:${STEPS% })"
    return 0
  fi
  local start_only=0
  phase_before_build search && start_only=1
  log "search: $SERVE builds the search index into data/$SEARCH_DATA.next"
  start_search $start_only
}

# swap first waits for the search phase's job: once it ended well, its index.next (from the
# last 7 days) is swapped, or nothing if that is live already (a swap run again). A running
# job is followed; one that failed is not run again (run the search phase for that); without
# one (or with an older result) it runs now. Sets SEARCH_SWAP (1: swap the search index).
SEARCH_SWAP=1
wait_search() {
  serve_search || return 0
  if [[ $DRY_RUN == 1 ]]; then
    echo "[dry-run] wait for the search job on serve (or run it): data/$SEARCH_DATA.next"
    return 0
  fi
  local j="$SERVE_DIR/data/jobs" d="$SERVE_DIR/data/$SEARCH_DATA" state want
  want=$(search_request) || return 1
  # by the build the last good job staged (search.staged: its directory's inode)
  state="$(on serve "$(search_running_fn)
    ino() { stat -c %i \"\$1\" 2>/dev/null; }; read -r b request 2>/dev/null < $(q1 "$j/search.staged") || true
    if search_running; then echo running
    elif test ! -f $(q1 "$j/search.exit"); then echo again
    elif test \"\$(cat $(q1 "$j/search.exit"))\" != 0; then echo failed
    elif test -z \"\$b\"; then echo again
    elif test -f $(q1 "$d.swapping"); then echo staged
    elif test -f $(q1 "$d.restore") || { test ! -e $(q1 "$d") && test -d $(q1 "$d.old"); }; then echo repair
    elif test \"\$request\" != $want; then echo changed
    elif test \"\$(ino $(q1 "$d.next"))\" = \"\$b\" && test -n \"\$(find $(q1 "$d.next") -maxdepth 0 -mtime -7)\"; then echo staged
    elif test \"\$(ino $(q1 "$d"))\" = \"\$b\"; then echo live
    elif test \"\$(ino $(q1 "$d.failed"))\" = \"\$b\"; then echo rejected
    else echo again; fi")" || return 1
  case $state in
    failed) return 1 ;;
    # (an interrupted swap's marker: swap-staged.sh repairs it and swaps again)
    staged) log "search: staged on $SERVE (data/$SEARCH_DATA.next)"; return 0 ;;
    live)
      log "search: the index of the last import is live on $SERVE already"
      SEARCH_SWAP=0
      return 0 ;;
    # a swap or rollback cut off with no marker left: swap-staged.sh puts it right
    repair)
      log "search: an interrupted swap of the index on $SERVE: swap-staged.sh repairs it"
      return 0 ;;
    rejected)
      echo "search: the last import's index failed its check after the swap (data/$SEARCH_DATA.failed); run the search phase for a new one" >&2
      return 1 ;;
    running)
      log "search: waiting for $SERVE's import"
      job serve search "$SERVE_DIR" "$(search_script)" || return 1
      # This may have followed a job started by another checkout.
      if on serve "grep -q ' $want\$' $(q1 "$j/search.staged")"; then return 0; fi
      log "search: completed import was for another region, run the search phase again"
      return 1 ;;
    changed) log "search: previous import used different countries or address settings, scripts or images" ;;
  esac
  log "search: $SERVE builds the search index now"
  start_search
}

# search_running_fn: shell code (for the serve host) defining search_running: the search job
# runs (its scripts must then not be replaced under it)
search_running_fn() {
  local j="$SERVE_DIR/data/jobs"
  echo "search_running() { test ! -f $(q1 "$j/search.exit") && test -f $(q1 "$j/search.pid") && kill -0 \"\$(cat $(q1 "$j/search.pid"))\" 2>/dev/null; }"
}

# start_search [start-only]: sends the scripts (not under a running job: that one is
# followed) and starts or follows the job
start_search() {
  send_scripts search-scripts search "${SEARCH_FILES[@]}" || return 1
  JOB_START_ONLY=${1:-0} job serve search "$SERVE_DIR" "$(search_script)"
}

build() {
  [[ -n ${BUILD_STEPS// /} ]] || { log "build: nothing to build for these STEPS"; return 0; }
  log "build on $BUILD (STEPS:${BUILD_STEPS% }; logs in $BUILD_DIR/data/logs/)"
  # (COARSE_AROUND: the whole map. What this host makes goes live without swap-staged.sh's look at
  # whether the web app there can show one with tiles left out)
  job build build "$BUILD_DIR" "cd $(q "$BUILD_DIR") && env SWAP=0 COARSE_AROUND= UPDATE_SERIAL=$serial STEPS=$(q "${BUILD_STEPS# }") TRANSIT_IMPORT_MEM=$(q "${TRANSIT_IMPORT_MEM:-20g}") ${BUILD_ENV:-} scripts/data/update-region.sh"
}

# What fetch copies, as "kind source target" (below data/ on each host):
#   dir   directory → target.partial, renamed to target once complete (the staged name that
#         swap-staged.sh looks for)
#   files rarely changed files, updated in place at the end of their transfer (rsync
#         --delay-updates); a running service keeps reading its open copies
#   file  one file beside live data. Never copy the rest of that directory.
transfers() {
  # (not the elevation tiles: the graph has its heights built in, ADR 0017)
  if has routing; then echo "dir valhalla-next valhalla-next"; fi
  if built search; then echo "dir $SEARCH_DATA $SEARCH_DATA.next"; fi
  # the Overture places for the search import (build-overture.sh; the map's are in
  # overlays.pmtiles)
  if built places; then for src in "${PLACES[@]}"; do echo "file $src $src"; done; fi
  if built overture && [[ -z $places_sums ]]; then echo "files overture/search overture/search"; fi
  # the church names, for the same import (build-worship-names.sh)
  if built worship && [[ -z $places_sums ]]; then echo "files worship/names worship/names"; fi
  if built facilities && [[ -z $places_sums ]]; then echo "file facilities/places.jsonl facilities/places.jsonl"; fi
  if has transit; then
    echo "files transit/feeds transit/feeds"
    echo "dir $TRANSIT_BUILD_DATA $TRANSIT_DATA.next"
  fi
  if built venues; then echo "file geocoder/venues.geojsonl geocoder/venues.geojsonl"; fi
}

# Transfer only this run's extra search inputs before search. Reuse fetch's disk
# checks, transfer locks and remote credentials. The last fetch skips it.
places() {
  if ! ((${#PLACES[@]})) || ! serve_search; then
    echo "places requires STEPS with overture, worship or facilities and search, and SEARCH_ON=serve" >&2
    return 1
  fi
  if [[ $DRY_RUN == 1 ]]; then places_sums=from-build
  else
    places_sums="$(peek build "cd $(q "$BUILD_DIR/data") && for f in ${PLACES[*]}; do test -s \$f && sha256sum \$f || exit 1; done")" ||
      { echo "missing search input on the build host (${PLACES[*]})" >&2; return 1; }
    local f sums=$places_sums
    for f in "${PLACES[@]}"; do
      [[ $sums =~ ^[0-9a-f]{64}"  $f"($'\n'|$) ]] || { echo "invalid search input checksums" >&2; return 1; }
      sums=${sums#*$'\n'}
    done
    # A running import holds a shared fetch lock. On reconnect, reach that
    # job without asking for a write lock. The import verifies again under lock.
    peek serve "cd $(q "$SERVE_DIR/data") && echo '$places_sums' | sha256sum --status -c - 2>/dev/null" && return 0
  fi
  local STEPS=" places " BUILD_STEPS=" places "
  local -a TILE_FILES=() SERVE_TILES=()
  fetch
}

# A partial tar can be almost the size of the whole graph. rsync writes
# its replacement beside it, so credit only files its default quick check
# skips (same relative path, length and mtime to the second). Keep paths
# zero-terminated. Only do this extra work on a tight disk.
reused_bytes() {
  local LC_ALL=C kind src dst size scan resume cells bytes=0
  export LC_ALL
  while read -r kind src dst; do
    case $kind in
      dir)
        resume='[ ! -d "$dir.partial" ] || dir=$dir.partial'
        scan='find "$dir" -name valhalla_tiles -prune -o -type f ! -name region.osm.pbf -printf "%s %Ts %P\0"' ;;
      tiles)
        resume=: cells=""
        if built overlays; then cells=junctions; fi
        scan="(cd \"\$dir\" && find $(q "${TILE_FILES[@]}") $cells -maxdepth 1 -type f -printf '%s %Ts %p\\0' 2>/dev/null)" ;;
      *) continue ;;
    esac
    while IFS=' ' read -r -d '' size _; do
      [[ $size =~ ^[0-9]+$ ]] && bytes=$((bytes + size))
    done < <(comm -z -12 \
      <(peek build "dir=$(q1 "$BUILD_DIR/data/$src"); [ ! -d \"\$dir\" ] || $scan" </dev/null | sort -z) \
      <(peek serve "dir=$(q1 "$SERVE_DIR/data/$dst"); $resume
         [ ! -d \"\$dir\" ] || $scan" </dev/null | sort -z))
  done < <(transfers; if [[ $serial == 1 ]] && has_tiles; then echo "tiles tiles tiles/.upload"; fi)
  echo "$bytes"
}

# Serve-host disk: everything is staged next to the live data before the swap
check_disk() {
  local srcs=() kind src dst need avail staged=0 quiet="" cells=""
  while read -r kind src dst; do srcs+=("$src"); done < <(transfers)
  has_tiles && for f in "${TILE_FILES[@]}"; do srcs+=("tiles/$f"); done
  [[ ${#srcs[@]} -gt 0 ]] || return 0
  # (without the junction cells the apps load the full files: build-overlays.sh)
  if built overlays; then cells="\$(if test -d tiles/junctions; then echo tiles/junctions; fi)"; fi
  # A dry run may precede the build. A real transfer needs a complete inventory.
  [[ $DRY_RUN != 1 ]] || quiet="2>/dev/null"
  if ! need="$(peek build "set -o pipefail; cd $(q "$BUILD_DIR/data") && du -scbl --exclude=region.osm.pbf --exclude=valhalla_tiles $(q "${srcs[@]}") $cells $quiet | tail -1 | cut -f1")"; then
    if [[ $DRY_RUN == 1 ]]; then log "disk: check deferred until all outputs exist"; return 0; fi
    echo "disk: could not size all the selected build outputs" >&2
    return 1
  fi
  on serve "mkdir -p $(q "$SERVE_DIR/data")"
  avail="$(peek serve "set -o pipefail; df -B1 --output=avail $(q "$SERVE_DIR/data") | tail -1")" || avail=0
  local gb=$((1024 ** 3)) margin=$((${DISK_MARGIN_GB:-5} * 1024 ** 3))
  # Custom rsync options may force copies even on a quick-check match.
  if [[ -z ${RSYNC_OPTS:-} ]] && ((${need:-0} + margin > ${avail:-0})); then
    staged=$(reused_bytes)
  fi
  log "disk: fetch needs $((${need:-0} / gb)) GB, serve host has $((${avail:-0} / gb)) GB free (+ $((${staged:-0} / gb)) GB already staged)"
  if ((${need:-0} + margin > ${avail:-0} + ${staged:-0})); then
    echo "not enough disk on the serve host (keep DISK_MARGIN_GB=${DISK_MARGIN_GB:-5} free); delete e.g. data/valhalla-old or an old *.failed" >&2
    [[ $DRY_RUN == 1 ]] || return 1
  fi
}

fetch() {
  if [[ $LOCAL == 1 ]]; then
    log "fetch: this machine pushes the results to $SERVE"
  else
    log "fetch: $SERVE pulls from $BUILD (as $BUILD_FROM_SERVE)"
  fi
  ! has transit || peek build "test ! -d $(q "$BUILD_DIR/data/$TRANSIT_BUILD_DATA") || test -f $(q "$BUILD_DIR/data/$TRANSIT_BUILD_DATA/.import-done")" ||
    { echo "the MOTIS import on the build host didn't finish" >&2; return 1; }
  wait_tiles
  # With --include, rsync quietly ignores a missing input. After an interrupted
  # build that would leave the previous region in place for just that layer.
  if has_tiles; then
    on build "cd $(q "$BUILD_DIR/data/tiles") && for f in $(q "${TILE_FILES[@]}"); do
      test -f \"\$f\" && test -s \"\$f\" || { echo \"missing or empty tile file: \$f\" >&2; exit 1; }
    done" || return 1
  fi
  check_disk
  local script header kind src dst
  if [[ $LOCAL == 1 ]]; then
    header="$(push_header)"
  else
    grant
    header="$(pull_header)"
  fi
  # names below are fixed relative paths without spaces (transfers, TILE_FILES)
  script="$header
$(cat <<'FETCH'
# A local push runs on its own build host. Hold one writer lock on the
# receiver until the whole fetch finishes, including rsync. Run the renames
# through that same shell so a lost connection cannot publish a stage.
coproc WRITER { at_target 'flock -n .region-fetch.lock bash -ec "echo locked; exec bash -se"'; }
if [[ -z ${WRITER[0]:-} ]] || ! read -r reply <&"${WRITER[0]}" || [[ $reply != locked ]]; then
  echo 'cannot lock the receiver, another fetch may still be running' >&2
  exit 1
fi
writer=$WRITER_PID
target() {
  local ack
  printf '%s\necho ok\n' "$1" >&"${WRITER[1]}"
  read -r ack <&"${WRITER[0]}" && [[ $ack == ok ]] || { echo 'fetch lost the receiver' >&2; exit 1; }
}
# Reuse a finished but unswapped directory as the transfer's starting point.
pull_dir() {
  local src=$1 name=$2 invalidate=""; shift 2
  # rsync can replace the contents of a serve-built index without changing
  # the directory inode. Retire that request under the same locks as the move.
  if [[ $name == geocoder/index.next ]]; then invalidate="rm -f jobs/search.staged; "; fi
  # (a graph that a rollback moved back there can be packed: rsync can't go on from that)
  target "[ ! -e $name/packed.erofs ] || ../scripts/data/packed-files.sh drop $name"
  target "${invalidate}if [ -d $name ]; then if [ -d $name.partial ]; then rm -rf $name; else mv $name $name.partial; fi; fi; mkdir -p $name.partial; rm -f $name.partial/packed.*"
  echo "==> $src/ → data/$name"
  # (root mounts <folder>/packed.erofs: only ever one that this host made, ADR 0022)
  "${RS[@]}" --delete --exclude='/packed' --exclude='/packed.*' "$@" "$(from "$src")/" "$(to "$name.partial")/"
  target "mv -T $name.partial $name"
}
FETCH
)"
  if built search; then
    # Both SEARCH_ON modes write index.next.
    script+="
target 'exec 7>>.region-search.lock; flock -n 7 || { echo search import already running >&2; exit 1; }'"
  fi
  # Take locks in swap order. Only parallel fetches publish live map files.
  if has_tiles && [[ $serial == 0 ]]; then
    script+="
target 'mkdir -p tiles/offline; exec 5>>tiles/offline/.build.lock; flock 5'"
  fi
  script+="
target 'exec 6>>.region-stage.lock; flock -s 6'"
  if has_tiles; then
    local inc=() f dest=tiles
    for f in "${TILE_FILES[@]}"; do inc+=("--include=$f"); done
    if built overlays; then inc+=("--include=/junctions/" "--include=/junctions/*.json"); fi
    if built download; then inc+=("--include=lez.geojson.br"); fi
    if [[ $serial == 1 ]]; then
      dest=tiles/.upload
      script+="
target 'mkdir -p $dest; rm -f $dest/.done; echo $(upload_request) >$dest/.request'"
    fi
    # the zones' Brotli copy must be of the zones that arrive now, and a build from before it
    # brings none: without a copy the gateway compresses the file itself
    if built download; then
      script+="
target 'rm -f $dest/lez.geojson.br'"
    fi
    script+="
echo '==> tiles → data/$dest'
target 'mkdir -p tiles .incoming-tiles'
\"\${RS[@]}\" --delay-updates --partial-dir=\$TD/.incoming-tiles $(q "${inc[@]}") --exclude='*' \"\$(from tiles)/\" \"\$(to $dest)/\""
    # the build writes the junction cells after the full files: older ones are from a build
    # before (this one's failed, or the region shrank), and the apps would miss its new junctions
    if built overlays; then
      script+="
target 'if [ -d $dest/junctions ]; then find $dest/junctions -name \"*.json\" ! -newer $dest/junctions-hiking.json -delete; fi'"
    fi
  fi
  while read -r kind src dst; do
    case $kind in
      dir)
        local extra=()
        # without the input extract (7 GB) and Valhalla's loose tile directory
        [[ $src == valhalla-next ]] && extra=(--exclude=/region.osm.pbf --exclude=/valhalla_tiles/ --exclude=/file_hashes.txt)
        script+="
pull_dir $(q "$src" "$dst" "${extra[@]}")" ;;
      file)
        # A partial upload may have the new file's size and timestamp. Check
        # its contents before a retry can replace the last complete file.
        script+="
echo '==> $src → data/$dst'
target 'mkdir -p ${dst%/*}'
\"\${RS[@]}\" --checksum \"\$(from $src)\" \"\$(to $dst.partial)\"
target 'test -s $dst.partial; mv -fT $dst.partial $dst'" ;;
      # no --delete: files the build doesn't have stay
      files)
        script+="
echo '==> $src/ → data/$dst/'
target 'mkdir -p $dst'; \"\${RS[@]}\" --delay-updates \"\$(from $src)/\" \"\$(to $dst)/\"" ;;
    esac
  done < <(transfers)
  if has_tiles && [[ $serial == 1 ]]; then
    # (cells left by an abandoned upload are not this one's)
    local cells=: zones=:
    if built overlays; then cells='if [ -d junctions ]; then find junctions -name "*.json" -printf "%p %i %s\n" >>.done.tmp; fi'; fi
    if built download; then zones='if [ -f lez.geojson.br ]; then stat -c "%n %i %s" lez.geojson.br >>.done.tmp; fi'; fi
    script+="
target '(cd $dest; stat -c \"%n %i %s\" ${TILE_FILES[*]} >.done.tmp
  $cells; $zones; mv .done.tmp .done)'"
  fi
  script+="
echo exit >&\"\${WRITER[1]}\"
wait \"\$writer\"
echo fetched"
  local code=0
  if [[ $LOCAL == 1 ]]; then
    job build fetch "$BUILD_DIR" "$script"
    return
  fi
  job serve fetch "$SERVE_DIR" "$script" || code=$?
  [[ $DRY_RUN == 1 ]] || revoke
  return $code
}

swap() {
  local parts=() script request="" search_failed=0
  # Parallel refreshes can still update the rest after a failed import.
  if ! wait_search; then
    if [[ $serial == 1 || -n $places_sums ]]; then
      echo "search failed. Stopping before the swap." >&2
      return 1
    fi
    echo "search: the import on $SERVE failed (log: $SERVE_DIR/data/jobs/search.log): the live index stays" >&2
    search_failed=1
  fi
  log "swap on $SERVE"
  # the tiles phase's downloads only when this run asked for them, and only its own stage
  if [[ ${#SERVE_TILES[@]} -gt 0 ]]; then
    parts+=(staged-tiles)
    request="STAGED_TILES_REQUEST=$(tiles_request)"
  fi
  { has_tiles || [[ ${#SERVE_TILES[@]} -gt 0 ]]; } && parts+=(tiles)
  if has_tiles && [[ $serial == 1 ]]; then request+=" STAGED_UPLOAD_REQUEST=$(upload_request)"; fi
  if has search && [[ $search_failed == 0 && ($SEARCH_SWAP == 1 || $serial == 1 || -n $places_sums) ]]; then
    if [[ $serial == 1 || -n $places_sums ]]; then
      # Recheck even a live index once the swap has the locks.
      # The new index must pass its health check before the map goes live.
      parts=(search "${parts[@]}")
      request+=" REQUIRE_SEARCH=1"
    else
      parts+=(search)
    fi
    if serve_search; then
      request+=" STAGED_SEARCH_REQUEST=$(search_request)"
      if [[ " ${SEARCH_BUILD_ENV:-} " == *" GEOCODER_ALLOW_SHRINK=1 "* ]]; then
        request+=" GEOCODER_ALLOW_SHRINK=1"
      fi
    fi
    request+=" STAGED_SEARCH_ON=$SEARCH_ON"
  fi
  if has routing; then
    parts+=(routing)
    local inputs
    inputs=$(source "$ROOT/scripts/data/regions.sh"; names=("${GEOFABRIK_EXTRACTS[@]##*/}"); echo "${names[*]/%/-latest.osm.pbf}")
    request+=" STAGED_ROUTING_INPUTS=$(q1 "$inputs")"
  fi
  has transit && parts+=(transit)
  # swap-staged.sh is sent along, so the serve host's checkout may be older than this one
  script="set -e
cat > $(q "$SERVE_DIR/data/jobs/swap-staged.sh") <<'SWAP_STAGED_EOF'
$(cat "$ROOT/scripts/data/swap-staged.sh")
SWAP_STAGED_EOF
env DRY_RUN=$DRY_RUN SEARCH_DATA=$(q "$SEARCH_DATA") SEARCH_SERVICE=$(q "$SEARCH_SERVICE") TRANSIT_DATA=$TRANSIT_DATA $request \\
  ${VALHALLA_CLEAR_RESERVED_MEMORY:+VALHALLA_CLEAR_RESERVED_MEMORY=$VALHALLA_CLEAR_RESERVED_MEMORY} ${SWAP_ENV:-} \\
  bash $(q "$SERVE_DIR/data/jobs/swap-staged.sh" "$SERVE_DIR" "${parts[@]}")"
  if [[ $DRY_RUN == 1 ]]; then
    # a dry run of the swap itself: what it would do with what is staged now
    echo "[dry-run] swap-staged.sh on serve (DRY_RUN=1):"
    "${SSH[@]}" "$SERVE" "env DRY_RUN=1 SEARCH_DATA=$(q "$SEARCH_DATA") SEARCH_SERVICE=$(q "$SEARCH_SERVICE") TRANSIT_DATA=$TRANSIT_DATA $request ${SWAP_ENV:-} bash -s -- $(q "$SERVE_DIR" "${parts[@]}")" \
      <"$ROOT/scripts/data/swap-staged.sh"
    return
  fi
  job serve swap "$SERVE_DIR" "$script" || return
  return $search_failed
}

started=$SECONDS
for p in "${PHASES[@]}"; do "$p"; done
log "done after $(((SECONDS - started) / 60)) min: ${PHASES[*]}"
