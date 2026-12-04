#!/usr/bin/env bash
# Serve-host half of remote-build.sh: swaps fetched results into service. remote-build.sh
# sends this file along (so the serve host's checkout may be older) and runs it detached;
# it can also be run by hand:
#
#   scripts/data/swap-staged.sh <checkout> [tiles] [search] [routing] [transit] [transit-repair]
#
#   tiles    nothing to swap (the fetch renamed the files into data/tiles); checks the
#            map fonts/sprites (data/assets) are there
#   search   data/$SEARCH_DATA.next → data/$SEARCH_DATA, restart $SEARCH_SERVICE
#   routing  data/valhalla-next → data/valhalla with build-routing.sh swap (applies
#            valhalla-limits.sh, restarts Valhalla and the traffic container)
#   transit  data/$TRANSIT_DATA.next → data/$TRANSIT_DATA, restart $TRANSIT_SERVICE (under
#            data/transit/.lock, like download-transit.sh and import-transit.sh)
#   transit-repair  only repair an interrupted transit swap (refresh-transit.sh)
#
# Only complete fetches are swapped: remote-build.sh copies into X.next.partial and renames
# it to X.next when rsync succeeded. Each swap is two renames on the same file system. The
# restarted service must pass a health check (a real query, up to HEALTH_TIMEOUT s) before
# the previous version is deleted; otherwise the previous version is put back and restarted
# (the new one stays as X.failed / data/valhalla-next). An interrupted swap is repaired on the
# next run: X.old back to X if X is missing, or if X.swapping says the new X wasn't verified
# (that one goes back to X.next, or wherever it was staged: running the swap again resumes).
# A rollback whose restart or check failed is retried first (X.restore).
# If docker compose can't say whether the service runs, nothing is swapped.
#
# Environment: SEARCH_DATA (default photon/photon_data), SEARCH_SERVICE (photon),
# TRANSIT_DATA (transit/live), TRANSIT_SERVICE ("motis transit": those of them that run are
# restarted together; the first one decides "running" and is health-checked: through the
# gateway, or MOTIS alone at MOTIS_URL when the transit container doesn't run), TRANSIT_URL (plans for the check:
# http://127.0.0.1:8080/api/transit, the gateway), HEALTH_TIMEOUT (600),
# SEARCH_URL (http://127.0.0.1:2322 for the geocoder, :2323 for Photon), MOTIS_URL
# (http://127.0.0.1:8095), VALHALLA_URL (http://127.0.0.1:8002), HEALTH_QUERY (Berlin),
# HEALTH_FROM / HEALTH_TO (lat,lon; Berlin Hbf / Potsdam Hbf), DRY_RUN=1 (only print),
# STAGED (the staged data's suffix: .next; import-transit.sh stages its own as .local),
# VALHALLA_CLEAR_RESERVED_MEMORY (passed on to valhalla-limits.sh). For tests: ROUTING_SWAP,
# ROUTING_ROLLBACK and COMPOSE (default: docker compose -f <checkout>/infra/docker-compose.yml).
set -euo pipefail

[[ $# -ge 1 ]] || { echo "usage: $0 <checkout> [tiles] [search] [routing] [transit] [transit-repair]" >&2; exit 1; }
cd "$1"
shift
DATA="$PWD/data"
DRY_RUN="${DRY_RUN:-0}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-600}"
FROM="${HEALTH_FROM:-52.5251,13.3694}" TO="${HEALTH_TO:-52.3916,13.0670}"
read -r -a COMPOSE <<<"${COMPOSE:-docker compose -f $PWD/infra/docker-compose.yml}"
log() { echo "==> $(date +%H:%M:%S) [$(hostname)] $*"; }
fail() { echo "ERROR: $*" >&2; return 1; }
run() {
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] $*"; else "$@"; fi
}
# running <service>: 0 running, 1 not running, 2 compose couldn't tell (Docker down …): then
# nothing is swapped, or a running service would keep the old files without a check
running() {
  local out
  out="$("${COMPOSE[@]}" ps -q "$1")" || { echo "docker compose ps $1 failed" >&2; return 2; }
  [[ -n $out ]]
}

# box <lat,lon> <delta>: the point moved by delta degrees in both directions
box() { awk -F, -v d="$2" '{ printf "%.4f,%.4f", $1 + d, $2 + d }' <<<"$1"; }

# health <name>: one real query against the service, retried until HEALTH_TIMEOUT
check_once() {
  case $1 in
    geocoder | photon)
      local url="${SEARCH_URL:-http://127.0.0.1:$([[ $1 == photon ]] && echo 2323 || echo 2322)}"
      curl -fsS --max-time 10 "$url/status" >/dev/null &&
        curl -fsS --max-time 10 "$url/api?q=${HEALTH_QUERY:-Berlin}&limit=1" | grep -q '"features":\[{'
      ;;
    motis)
      # a plan from coordinates as the app asks for it: through the gateway, which sends it
      # to the transit service (walks to the stops; MOTIS alone has no street graph). A
      # gateway still on an old Caddyfile sends it to MOTIS and gets no itinerary: fails.
      curl -fsS --max-time 30 "${TRANSIT_URL:-http://127.0.0.1:8080/api/transit}/v6/plan?fromPlace=$FROM&toPlace=$TO" |
        grep -q '"itineraries":\[{'
      ;;
    motis-only)
      # the transit container doesn't run (pnpm dev:transit, TRANSIT_STREET_GRAPH=1): the
      # gateway's plans would fail; MOTIS alone answers with the stops around the start
      curl -fsS --max-time 30 "${MOTIS_URL:-http://127.0.0.1:8095}/api/v1/map/stops?min=$(box "$FROM" -0.01)&max=$(box "$FROM" 0.01)" |
        grep -q '"stopId"'
      ;;
    valhalla)
      local url="${VALHALLA_URL:-http://127.0.0.1:8002}" body
      body="{\"locations\":[{\"lat\":${FROM%,*},\"lon\":${FROM#*,}},{\"lat\":${TO%,*},\"lon\":${TO#*,}}],\"costing\":\"auto\"}"
      curl -fsS --max-time 10 "$url/status" >/dev/null &&
        curl -fsS --max-time 30 -H 'content-type: application/json' -d "$body" "$url/route" | grep -q '"trip"'
      ;;
    *) return 0 ;; # no check known: trust the restart
  esac
}
healthy() {
  [[ $DRY_RUN == 1 ]] && { echo "[dry-run] health check $1"; return 0; }
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  until check_once "$1"; do
    ((SECONDS < deadline)) || { echo "$1 failed its health check for ${HEALTH_TIMEOUT}s" >&2; return 1; }
    sleep 5
  done
  log "$1 is healthy"
}

# running_of <services>: those of them that run (a stopped one stays stopped: e.g. transit
# while pnpm dev:transit has its port). Fails if compose can't tell.
running_of() {
  local s state up=()
  for s in $1; do
    state=0
    running "$s" || state=$?
    [[ $state == 2 ]] && return 1
    [[ $state == 0 ]] && up+=("$s")
  done
  echo "${up[*]}"
}

# One transit data job at a time (scripts/data/transit-lock.sh, inlined: this file is sent to
# serve hosts whose checkout may be older): a swap waits for the daily refresh's import, and
# that import's own swap (OWM_TRANSIT_LOCKED=1) doesn't wait for itself.
transit_lock() {
  [[ ${OWM_TRANSIT_LOCKED:-} == 1 || $DRY_RUN == 1 ]] && return 0
  local lock
  lock="$DATA/$(dirname "${TRANSIT_DATA:-transit/live}")/.lock"
  exec 8>"$lock" || return 1
  if ! flock -n 8; then
    log "waiting for another transit data job ($lock)"
    flock -w 7200 8 || { echo "another transit data job is still running" >&2; return 1; }
  fi
  export OWM_TRANSIT_LOCKED=1
}

# check_for <service> <running services>: the health check for a swap of <service>'s data
check_for() {
  if [[ $1 == motis && " $2 " != *" transit "* ]]; then echo motis-only; else echo "$1"; fi
}

# X.restore ("services|check"): services that must be restarted (and checked, "none": not)
# on the data in data/X before the swap counts as finished. Written before the renames it
# follows, removed only after the restart (and check) passed; every later run retries it
# and fails while it fails, so the daily refresh doesn't take that state for a working one.
remember_restart() { # <path below data/> <services> <check>
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] data/$1.restore: $2|$3"; else echo "$2|$3" >"$DATA/$1.restore"; fi
}
# restart_pending <path below data/>: does what X.restore says (nothing without it), for those
# of its services that run now: one stopped since was stopped on purpose (they all have
# `restart: unless-stopped`) and stays stopped; with none running the note stays for later.
restart_pending() {
  local live="$DATA/$1" listed up check
  [[ -f $live.restore ]] || return 0
  IFS='|' read -r listed check <"$live.restore"
  # without data there is nothing to restart on (a first swap that failed): a later swap
  # brings some
  if [[ ! -d $live || -z $listed ]]; then run rm -f "$live.restore"; return 0; fi
  up="$(running_of "$listed")" || return 1
  if [[ -z $up ]]; then
    log "data/$1.restore: $listed don't run now, not started (they read data/$1 when they start)"
    return 0
  fi
  [[ $check == none ]] || check="$(check_for "${listed%% *}" "$up")"
  log "restarting $up on data/$1"
  # shellcheck disable=SC2086 # a list of services
  if run "${COMPOSE[@]}" restart $up && { [[ $check == none ]] || healthy "$check"; }; then
    run rm -f "$live.restore"
    return 0
  fi
  echo "WARNING: $up not restarted (or not healthy) on data/$1: the next run retries" >&2
  return 1
}

# back_to_previous <path below data/> <running services> <check> <where the new data goes>
# [later]: the rollback: X → <where>, X.old → X, then the restart (with "later": only
# remembered, the caller swaps <where> in right away). The restart is remembered first, so
# an interruption anywhere in here is finished by the next run.
back_to_previous() {
  local live="$DATA/$1" up=$2 check=$3 to=$4 later=${5:-}
  if [[ -d $live.old ]]; then
    remember_restart "$1" "$up" "$check" || return 1
  else
    log "data/$1: no previous data to go back to"
  fi
  if [[ -d $live ]]; then
    run rm -rf "$to" || return 1
    run mv -T "$live" "$to" || return 1
  fi
  if [[ -d $live.old ]]; then run mv -T "$live.old" "$live" || return 1; fi
  run rm -f "$live.swapping"
  [[ -n $later ]] || restart_pending "$1"
}

# repair_dir <path below data/> <compose services>: finishes what a swap interrupted (a crash,
# a reboot). X.swapping marks a swap whose new data isn't verified yet: if X.old (the
# previous, verified data) is still there, it goes back (rollback) and the unverified data
# goes back to where it was staged (the marker names it: .next for a fetch, .local for
# import-transit.sh), so running the swap again resumes it; unless that name is taken (or a
# fetch is filling it: X.next.partial), then X.failed. X missing with X.old present: X.old
# back. Then a pending restart (X.restore): exit status 3 if only that failed.
# [resume]: the staged path the caller swaps in next; data going back there isn't restarted
# on first (the swap restarts anyway: one restart, not two).
repair_dir() {
  local live="$DATA/$1" services=$2 resume=${3:-} up staged back later=""
  if [[ -f $live.swapping && -d $live.old ]]; then
    up="$(running_of "$services")" || return 1
    staged="$(cat "$live.swapping")"
    [[ $staged =~ ^\.[a-z]+$ ]] || staged=.next
    back="$live$staged"
    [[ -e $back || -e $back.partial ]] && back="$live.failed"
    log "data/$1: a swap wasn't verified (interrupted): back to the previous data, the new" \
      "one to data/$1${back#"$live"}"
    [[ $back == "$resume" ]] && later=1
    back_to_previous "$1" "$up" "$(check_for "${services%% *}" "$up")" "$back" "$later" || return 1
  elif [[ ! -e $live && -d $live.old ]]; then
    log "data/$1 missing, data/$1.old present: restoring it (interrupted swap)"
    run mv -T "$live.old" "$live" || return 1
  fi
  run rm -f "$live.swapping"
  [[ -n $later ]] && return 0
  restart_pending "$1" || return 3
}

# swap_dir <path below data/> <compose services>: data/X$STAGED (default X.next) → data/X
swap_dir() {
  local live="$DATA/$1" services=$2
  local service=${services%% *} next="$DATA/$1${STAGED:-.next}" up check rc=0
  repair_dir "$1" "$services" "$next" || rc=$?
  # only the restart on the previous data failed: the staged data gets its own check, and
  # passing it ends that (a broken previous version mustn't block the one that fixes it)
  if [[ $rc == 3 && -d $next ]]; then
    log "data/$1: trying the staged data anyway"
  elif [[ $rc != 0 ]]; then
    return 1
  fi
  if [[ ! -d $next ]]; then
    [[ -d "$next.partial" ]] && echo "data/$1${STAGED:-.next}.partial: the fetch didn't finish" >&2
    echo "no staged data/$1${STAGED:-.next} — skipped" >&2
    # a dry run before the fetch has nothing staged yet
    [[ $DRY_RUN == 1 ]] && return 0
    return 1
  fi
  up="$(running_of "$services")" || { echo "not swapped: can't tell whether $services run" >&2; return 1; }
  log "data/$1${STAGED:-.next} → data/$1 ($(du -sh "$next" | cut -f1))"
  run rm -rf "$live.old" || return 1
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] mark data/$1.swapping"; else echo "${STAGED:-.next}" >"$live.swapping" || return 1; fi
  if [[ -d $live ]]; then run mv -T "$live" "$live.old" || return 1; fi
  run mv -T "$next" "$live" || { [[ -d $live.old ]] && mv -T "$live.old" "$live"; rm -f "$live.swapping"; return 1; }
  if [[ " $up " != *" $service "* ]]; then
    log "$service is not running — not checked"
    # the others that run still read the old data (transit: the feed lists) until restarted;
    # the data stays either way, the restart is retried until it works
    run rm -rf "$live.old"
    run rm -f "$live.swapping"
    [[ -n $up ]] || return 0
    remember_restart "$1" "$up" none || return 1
    restart_pending "$1"
    return
  fi
  # a running service still has the old (moved) files open: restart it on the new ones
  # (only those that run)
  check="$(check_for "$service" "$up")"
  log "restarting $up"
  # shellcheck disable=SC2086 # a list of services
  if run "${COMPOSE[@]}" restart $up && healthy "$check"; then
    run rm -f "$live.swapping" "$live.restore"
    run rm -rf "$live.old" "$live.failed"
    return 0
  fi
  log "rolling back data/$1 (the new version stays in data/$1.failed)"
  back_to_previous "$1" "$up" "$check" "$live.failed" || true
  return 1
}

swap_routing() {
  read -r -a routing_swap <<<"${ROUTING_SWAP:-scripts/data/build-routing.sh swap}"
  read -r -a routing_rollback <<<"${ROUTING_ROLLBACK:-scripts/data/build-routing.sh rollback}"
  if [[ ! -e $DATA/valhalla && -d $DATA/valhalla-old ]]; then
    log "data/valhalla missing, data/valhalla-old present: rolling back (interrupted swap)"
    run "${routing_rollback[@]}" || return 1
  fi
  if [[ ! -s "$DATA/valhalla-next/valhalla_tiles.tar" ]]; then
    [[ -d "$DATA/valhalla-next.partial" ]] && echo "data/valhalla-next.partial: the fetch didn't finish" >&2
    echo "no staged data/valhalla-next/valhalla_tiles.tar — skipped" >&2
    [[ $DRY_RUN == 1 ]] && return 0
    return 1
  fi
  log "routing graph: ${routing_swap[*]}"
  if run "${routing_swap[@]}" && healthy valhalla; then
    # the previous graph (~10 GB) is only needed until the new one has proved itself
    run rm -rf "$DATA/valhalla-old"
    return 0
  fi
  log "rolling back the routing graph (the new one stays in data/valhalla-next)"
  run "${routing_rollback[@]}" || true
  return 1
}

status=0
for part in "$@"; do
  case $part in
    tiles)
      log "tiles: in place (data/tiles)"
      [[ -d "$DATA/assets" ]] ||
        echo "WARNING: no data/assets (map fonts and sprites): run scripts/data/download.sh assets once" >&2
      ;;
    search) swap_dir "${SEARCH_DATA:-photon/photon_data}" "${SEARCH_SERVICE:-photon}" || status=1 ;;
    routing) swap_routing || status=1 ;;
    transit) { transit_lock && swap_dir "${TRANSIT_DATA:-transit/live}" "${TRANSIT_SERVICE:-motis transit}"; } || status=1 ;;
    # only the repair (refresh-transit.sh, before it decides whether to import)
    transit-repair) { transit_lock && repair_dir "${TRANSIT_DATA:-transit/live}" "${TRANSIT_SERVICE:-motis transit}"; } || status=$? ;;
    *) fail "unknown part: $part" || status=1 ;;
  esac
done
exit $status
