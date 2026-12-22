#!/usr/bin/env bash
# The monthly data update of a serving box, run from your own machine
# (docs/hosting.md#the-monthly-update):
#   1. remote-build.sh local <serve-host>: overlays (with the Overture places and the church
#      names OSM lacks) and the routing graph are built here and pushed to the box (~8 GB);
#      meanwhile the box
#      downloads the basemap, the world overview and the terrain itself (its tiles phase) and
#      builds the search index from the Photon dumps (and the last run's Overture places) at
#      low priority (its search phase, ~30 min, ≤ 6 GB). Then all are swapped in
#      there (each service checked with a real query, the previous version put back if that
#      fails). TILES_ON=build / SEARCH_ON=build build those here and push them too (~25 GB
#      with both), as before. The timetables are left to the box's daily refresh
#      (install-transit-timer.sh).
#   2. build-offline.sh on the box, detached: the Android app's offline regions from the new
#      map, graph and search index, after their swap (1–3 h; log in
#      data/logs/build-offline.log there)
#
#   scripts/data/monthly-update.sh owm@maps.example.org
#   scripts/data/monthly-update.sh owm@maps.example.org offline   # only step 2
#
# Interrupted (a reboot here)? Run it again: remote-build.sh picks up its detached jobs and
# rsync resumes. After a finished build, `scripts/data/remote-build.sh local <serve-host>
# fetch swap` continues at the upload, then `... offline` here.
#
# Env: MIN_FREE_GB (the build's peak: 12, 18 with SEARCH_ON=build; stop the local stack if
#      short, docker compose -f infra/docker-compose.yml stop), STEPS (default: download tiles
#      terrain overture worship search routing overlays), TILES_ON and SEARCH_ON (serve, the default, or
#      build), FORCE=1 (everything downloaded again here, and the box's terrain, otherwise
#      kept for 90 days; the box keeps what it downloaded in the last 7 days),
#      SERVE_DIR (the box's checkout, default openwebmap), WIKI_USER_AGENT (how Wikimedia
#      reaches the operator; default names https://<OWM_SITE> from the box's infra/.env),
#      and remote-build.sh's options (RSYNC_OPTS="--bwlimit=3m", DRY_RUN=1, …).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ $# -ge 1 ]] || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1; }
SERVE=$1
ONLY="${2:-}"
SERVE_DIR="${SERVE_DIR:-openwebmap}"
SSH=(ssh -o BatchMode=yes)
log() { echo "==> $(date +%H:%M:%S) $*"; }

if [[ $ONLY != offline ]]; then
  [[ -z $ONLY ]] || { echo "unknown step: $ONLY (only \"offline\")" >&2; exit 1; }
  free_gb=$(( $(awk '/MemAvailable/ {print $2}' /proc/meminfo) / 1024 / 1024 ))
  # the routing graph's build (~10–12 GB), with the search import next to it ~18 GB
  peak=12
  [[ ${SEARCH_ON:-serve} == build ]] && peak=18
  if (( free_gb < ${MIN_FREE_GB:-$peak} )) && [[ ${DRY_RUN:-0} != 1 ]]; then
    echo "only $free_gb GB of RAM free here; the build needs ~$peak GB. Close something, or stop" \
      "the local stack (docker compose -f infra/docker-compose.yml stop); MIN_FREE_GB=0 to try anyway" >&2
    exit 1
  fi
  log "step 1: build here, upload to $SERVE and swap in"
  STEPS="${STEPS:-download tiles terrain overture worship search routing overlays}" \
    "$ROOT/scripts/data/remote-build.sh" local "$SERVE"
fi

log "step 2: the offline regions, on $SERVE"
ua=""
[[ -n ${WIKI_USER_AGENT:-} ]] && ua="WIKI_USER_AGENT=$(printf '%q' "$WIKI_USER_AGENT")"
run_box=("${SSH[@]}" "$SERVE")
[[ ${DRY_RUN:-0} == 1 ]] && run_box=(echo "[dry-run] on $SERVE:")
# shellcheck disable=SC2016 # expanded on the box
"${run_box[@]}" "cd $(printf '%q' "$SERVE_DIR") && mkdir -p data/logs &&
  if [ -e data/tiles/offline/.build.lock ] && ! flock -n data/tiles/offline/.build.lock true; then
    echo 'build-offline.sh is already running there:'; tail -n 3 data/logs/build-offline.log; exit 0
  fi
  site=\$(sed -n 's/^OWM_SITE=//p' infra/.env | tail -n 1)
  export WIKI_USER_AGENT=\"OpenWebMap offline-region-builder (https://\${site:-openwebmap})\"
  $ua setsid nohup nice -n 10 scripts/data/build-offline.sh >data/logs/build-offline.log 2>&1 </dev/null &
  echo started"
echo "    follow: ${SSH[*]} $SERVE tail -f $SERVE_DIR/data/logs/build-offline.log"
echo "    the app lists the new builds once each region is done (regions.json is written last)"
