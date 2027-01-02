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
#   2. build-offline.sh on the box, detached: this checkout's builder and list of regions
#      with the box's new map, graph and search index, after their swap (1–3 h; log in
#      data/logs/build-offline.log there)
#
#   OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org
#   OFFLINE_SEARCH= scripts/data/monthly-update.sh owm@maps.example.org offline   # only step 2
#
# Interrupted (a reboot here)? Run it again: remote-build.sh picks up its detached jobs and
# rsync resumes. After a finished build, this continues at the upload, then `... offline` here:
#   STEPS='download tiles terrain overture worship facilities search routing overlays' \
#     scripts/data/remote-build.sh local <serve-host> fetch swap
# (With the STEPS: remote-build.sh's own default has `transit` too, and would put an old import
# from here over the box's daily timetables.) For a serial expansion, resume after the build
# with `places search tiles fetch swap` and the same STEPS.
#
# Env: OFFLINE_SEARCH (step 2: empty, the box cuts the regions' search files out of the index it built.
#      A box with CI's images refuses step 2 without it, build-offline.sh), MIN_FREE_GB (the build's peak: 12, 18 with parallel SEARCH_ON=build; stop the local stack if
#      short, docker compose -f infra/docker-compose.yml stop), STEPS (default: download tiles
#      terrain overture worship facilities search routing overlays), TILES_ON and SEARCH_ON (serve, the
#      default, or build), UPDATE_SERIAL=1 (one job at a time, with this build's places and
#      church names in search), SEARCH_KEEP_DUMPS=0 (release the serve host's new search
#      downloads after import), BUILD_ENV='OSM_KEEP_EXTRACTS=0' (release new extracts after
#      merging), FORCE=1 (everything downloaded again here, and the box's terrain, otherwise
#      kept for 90 days; the box keeps what it downloaded in the last 7 days),
#      SERVE_DIR (the box's checkout, default openwebmap), WIKI_USER_AGENT (how Wikimedia
#      reaches the operator; default names https://<OWM_SITE> from the box's infra/.env),
#      OFFLINE_LIMIT_SPEEDS (build-offline.sh),
#      and remote-build.sh's options (RSYNC_OPTS="--bwlimit=3m", DRY_RUN=1, …).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ $# -ge 1 ]] || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 1; }
SERVE=$1
ONLY="${2:-}"
SERVE_DIR="${SERVE_DIR:-openwebmap}"
read -r -a ssh_cmd <<<"${SSH:-ssh -o BatchMode=yes}"
log() { echo "==> $(date +%H:%M:%S) $*"; }

if [[ $ONLY != offline ]]; then
  [[ -z $ONLY ]] || { echo "unknown step: $ONLY (only \"offline\")" >&2; exit 1; }
  free_gb=$(( $(awk '/MemAvailable/ {print $2}' /proc/meminfo) / 1024 / 1024 ))
  # the routing graph's build (~10–12 GB), with the search import next to it ~18 GB
  peak=12
  [[ ${SEARCH_ON:-serve} == build && ${UPDATE_SERIAL:-0} != 1 ]] && peak=18
  if (( free_gb < ${MIN_FREE_GB:-$peak} )) && [[ ${DRY_RUN:-0} != 1 ]]; then
    echo "only $free_gb GB of RAM free here; the build needs ~$peak GB. Close something, or stop" \
      "the local stack (docker compose -f infra/docker-compose.yml stop); MIN_FREE_GB=0 to try anyway" >&2
    exit 1
  fi
  log "step 1: build here, upload to $SERVE and swap in"
  STEPS="${STEPS:-download tiles terrain overture worship facilities search routing overlays}" \
    "$ROOT/scripts/data/remote-build.sh" local "$SERVE"
fi

log "step 2: the offline regions, on $SERVE"
pass=""
[[ -n ${WIKI_USER_AGENT:-} ]] && pass="WIKI_USER_AGENT=$(printf '%q' "$WIKI_USER_AGENT")"
[[ -n ${OFFLINE_LIMIT_SPEEDS:-} ]] && pass+=" OFFLINE_LIMIT_SPEEDS=$(printf '%q' "$OFFLINE_LIMIT_SPEEDS")"
# (where the regions' search files come from: build-offline.sh asks for it on a box with CI's images)
[[ -z ${OFFLINE_SEARCH+set} ]] || pass+=" OFFLINE_SEARCH=$(printf '%q' "$OFFLINE_SEARCH")"
# As with the tiles and search jobs, the serve host's checkout can predate
# the expansion. Send only these files and leave its checkout untouched.
files=(build-offline.sh offline-regions.tsv offline-search-files.py offline-virtual.py offline-wiki-texts.py pack-routing.py regions.sh)
sums="$(cd "$ROOT/scripts/data" && sha256sum "${files[@]}")"
script="$(cat <<EOF
set -e
cd $(printf '%q' "$SERVE_DIR")
mkdir -p data/logs data/jobs
# Serialize launches that write this log. The worker inherits fd 8. Its own
# .build.lock also covers swaps, so a busy .build.lock means it should wait.
exec 8>>data/logs/build-offline.lock
if ! flock -n 8; then
  cat >/dev/null
  echo 'an offline update is already running on the host. Check data/logs/build-offline.log and retry' >&2
  exit 1
fi
dir=\$(mktemp -d data/jobs/offline.XXXXXXXX)
trap 'rm -rf -- "\$dir"' EXIT
# Keep the builder's checkout layout, with the host's data and image config.
mkdir -p "\$dir/scripts/data"
ln -s "\$PWD/data" "\$PWD/infra" "\$PWD/apps" "\$dir/"
tar -xf - -C "\$dir/scripts/data"
(cd "\$dir/scripts/data" && sha256sum --quiet -c - <<'OFFLINE_SUMS'
$sums
OFFLINE_SUMS
)
site=\$(sed -n 's/^OWM_SITE=//p' infra/.env | tail -n 1)
export WIKI_USER_AGENT="OpenWebMap offline-region-builder (https://\${site:-openwebmap})"
$pass setsid nohup nice -n 10 bash -c '
  bash "\$1/scripts/data/build-offline.sh"
  result=\$?
  rm -r -- "\$1"
  echo "build-offline.sh exited with \$result"
  exit "\$result"
' bash "\$dir" >data/logs/build-offline.log 2>&1 </dev/null &
trap - EXIT
echo started
EOF
)"
if [[ ${DRY_RUN:-0} == 1 ]]; then
  printf '[dry-run] send %s to %s and run:\n%s\n' "${files[*]}" "$SERVE" "$script"
else
  tar -C "$ROOT/scripts/data" -cf - "${files[@]}" | "${ssh_cmd[@]}" "$SERVE" "$script"
fi
echo "    follow: ${ssh_cmd[*]} $SERVE tail -f $SERVE_DIR/data/logs/build-offline.log"
echo "    check the log for the exit status and the new regions.json"
