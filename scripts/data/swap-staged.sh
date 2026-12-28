#!/usr/bin/env bash
# Serve-host half of remote-build.sh: swaps fetched results into service. remote-build.sh
# sends this file along (so the serve host's checkout may be older) and runs it detached;
# it can also be run by hand:
#
#   scripts/data/swap-staged.sh <checkout> [staged-tiles] [tiles] [search] [routing] [check-routing] [transit] [transit-repair]
#
#   staged-tiles  the files remote-build.sh's tiles phase downloaded on this host
#            (data/tiles/.next, listed in its .done once complete) → data/tiles, one
#            rename each; fails if nothing complete is staged, or (STAGED_TILES_REQUEST)
#            the stage was made for another request, and then nothing after it is swapped
#            (basemap and routing graph go live together). Running it again is a no-op
#   tiles    publish a serial fetch from data/tiles/.upload (a parallel fetch already
#            published its files) and check the map fonts/sprites (data/assets) are there
#   search   data/$SEARCH_DATA.next → data/$SEARCH_DATA, restart $SEARCH_SERVICE
#   routing  data/valhalla-next → data/valhalla with build-routing.sh swap (applies
#            valhalla-limits.sh, restarts Valhalla and the traffic container)
#   check-routing  only the routing graph's health check, changes nothing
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
# A restart that is still pending (X.restore: a rollback, or services that didn't run) is
# retried first, or left to the next swap's own restart when staged data is waiting.
# If docker compose can't say whether the service runs, nothing is swapped.
#
# Exit status: 0; 1 a part failed; 3 (only from transit-repair, run alone as
# refresh-transit.sh does) the directories are fine, only a restart is still pending
# (data/transit/live.restore). A part's 1 wins over another's 3.
#
# Environment: SEARCH_DATA (default photon/photon_data), SEARCH_SERVICE (photon),
# TRANSIT_DATA (transit/live), TRANSIT_SERVICE ("motis transit": those of them that run are
# restarted together; the first one decides "running" and is health-checked: through the
# gateway, or MOTIS alone at MOTIS_URL when the transit container doesn't run), TRANSIT_URL (plans for the check:
# http://127.0.0.1:8080/api/transit, the gateway), HEALTH_TIMEOUT (600),
# SEARCH_URL (http://127.0.0.1:2322 for the geocoder, :2323 for Photon), MOTIS_URL
# (http://127.0.0.1:8095), VALHALLA_URL (http://127.0.0.1:8002), HEALTH_QUERY (Berlin),
# WEB_URL (http://127.0.0.1:8080, the gateway: whether the web app can show tiles that were left out),
# HEALTH_FROM / HEALTH_TO (lat,lon; Berlin Hbf / Potsdam Hbf), DRY_RUN=1 (only print),
# TRANSIT_IMAGE (transit: go live with another MOTIS image, for timetables in another file
# format, which are refused without it; the previous data stays as X.before. Needs COMPOSE with
# all the files the stack runs with: scripts/data/transit-motis/README.md#switching-a-server),
# STAGED (the staged data's suffix: .next; import-transit.sh stages its own as .local,
# refresh-transit.sh an upload as .upload),
# KEEP_PREVIOUS_GRAPH=1 (routing: the previous graph stays, as data/valhalla-previous),
# VALHALLA_CLEAR_RESERVED_MEMORY (passed on to valhalla-limits.sh). For tests: ROUTING_SWAP,
# ROUTING_ROLLBACK and COMPOSE (default: docker compose -f <checkout>/infra/docker-compose.yml).
set -euo pipefail

[[ $# -ge 1 ]] || { echo "usage: $0 <checkout> [staged-tiles] [tiles] [search] [routing] [check-routing] [transit] [transit-repair]" >&2; exit 1; }
cd "$1"
shift
DATA="$PWD/data"
DRY_RUN="${DRY_RUN:-0}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-600}"
FROM="${HEALTH_FROM:-52.5251,13.3694}" TO="${HEALTH_TO:-52.3916,13.0670}"
compose_given="${COMPOSE:-}"
read -r -a COMPOSE <<<"${COMPOSE:-docker compose -f $PWD/infra/docker-compose.yml}"
log() { echo "==> $(date +%H:%M:%S) [$(hostname)] $*"; }
fail() { echo "ERROR: $*" >&2; return 1; }
run() {
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] $*"; else "$@"; fi
}
# A folder can have files packed in an image that is mounted in it (packed-files.sh, on hosts
# set up for it): it moves with the folder, and has to be unmounted before that is deleted.
PACKED=scripts/data/packed-files.sh
drop() {
  local dir packed=()
  for dir in "$@"; do if [[ -e $dir/packed.erofs ]]; then packed+=("$dir"); fi; done
  if ((${#packed[@]})); then "$PACKED" drop "${packed[@]}" || return 1; fi
  rm -rf "$@"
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

# Read the whole response. With pipefail, grep -q can make curl report a
# write error on a large successful response and trigger a needless rollback.
check_once() {
  case $1 in
    geocoder | photon)
      local url="${SEARCH_URL:-http://127.0.0.1:$([[ $1 == photon ]] && echo 2323 || echo 2322)}"
      curl -fsS --max-time 10 "$url/status" >/dev/null &&
        curl -fsS --max-time 10 "$url/api?q=${HEALTH_QUERY:-Berlin}&limit=1" | grep '"features":\[{' >/dev/null
      ;;
    motis)
      # a plan from coordinates as the app asks for it: through the gateway, which sends it
      # to the transit service (walks to the stops; MOTIS alone has no street graph). A
      # gateway still on an old Caddyfile sends it to MOTIS and gets no itinerary: fails.
      curl -fsS --max-time 30 "${TRANSIT_URL:-http://127.0.0.1:8080/api/transit}/v6/plan?fromPlace=$FROM&toPlace=$TO" |
        grep '"itineraries":\[{' >/dev/null
      ;;
    motis-only)
      # the transit container doesn't run (pnpm dev:transit, TRANSIT_STREET_GRAPH=1): the
      # gateway's plans would fail; MOTIS alone answers with the stops around the start
      curl -fsS --max-time 30 "${MOTIS_URL:-http://127.0.0.1:8095}/api/v1/map/stops?min=$(box "$FROM" -0.01)&max=$(box "$FROM" 0.01)" |
        grep '"stopId"' >/dev/null
      ;;
    valhalla)
      local url="${VALHALLA_URL:-http://127.0.0.1:8002}" body
      body="{\"locations\":[{\"lat\":${FROM%,*},\"lon\":${FROM#*,}},{\"lat\":${TO%,*},\"lon\":${TO#*,}}],\"costing\":\"auto\"}"
      curl -fsS --max-time 10 "$url/status" >/dev/null &&
        curl -fsS --max-time 30 -H 'content-type: application/json' -d "$body" "$url/route" | grep '"trip"' >/dev/null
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

# running_of <services> [live]: those of them that run (a stopped one stays stopped: e.g. transit
# while pnpm dev:transit has its port). Fails if compose can't tell. MOTIS counts as running
# after a switch to another image that didn't finish (X.image): its old container is gone, and
# the new one may never have started.
running_of() {
  local s state up=() live=${2:-}
  for s in $1; do
    state=0
    running "$s" || state=$?
    [[ $state == 2 ]] && return 1
    if [[ $s == motis && -n $live ]] && { note_is_for "$live" "$live" || note_is_for "$live" "$live.old"; }; then state=0; fi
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

# The first bytes of a timetable are a hash of the types in it (cista): MOTIS refuses a file with
# another one. Prints nothing if there is no such file.
timetable_format() { head -c 8 "$1/tt.bin" 2>/dev/null | od -An -tx1 | tr -d ' \n'; }

# check_image <live> <staged> <running services>: whether the staged timetable can go live: in
# the format of the live one, or with an image of its own (TRANSIT_IMAGE)
check_image() {
  local old new
  old="$(timetable_format "$1")" new="$(timetable_format "$2")"
  [[ ${#new} == 16 ]] ||
    { echo "not swapped: $2/tt.bin is missing or cut off" >&2; return 1; }
  if [[ -z ${TRANSIT_IMAGE:-} ]]; then
    [[ -n $old && -n $new && $old != "$new" ]] || return 0
    echo "not swapped: $2 has another file format ($new, live: $old). It needs the MOTIS image that" \
      "made it, together with it: scripts/data/transit-motis/README.md#switching-a-server" >&2
    return 1
  fi
  [[ -n $compose_given ]] || { echo "TRANSIT_IMAGE needs COMPOSE, with all the files the stack runs with" >&2; return 1; }
  [[ " $3 " == *" motis "* ]] || { echo "TRANSIT_IMAGE: motis must run, to check the new image" >&2; return 1; }
  [[ ! -e $1.before || $2 == "$1.before" ]] || { echo "$1.before is from an earlier switch: delete it first (packed-files.sh drop)" >&2; return 1; }
  [[ -n $old && -n $new && $old != "$new" ]] ||
    { echo "TRANSIT_IMAGE is for a timetable in another format, and $2 isn't (${new:-no tt.bin}, live: ${old:-no tt.bin})" >&2; return 1; }
  [[ $DRY_RUN == 1 ]] || docker image inspect "$TRANSIT_IMAGE" >/dev/null || return 1
}

# X.image ("format|image|compose command"): what MOTIS ran with before a switch to another image
# (TRANSIT_IMAGE), written before its first rename. Whoever goes back to the data in that format,
# also the next day's run after a cut, starts that image again. It counts only while data/X has
# that format, so one left over after a switch that worked does nothing.
PREVIOUS_IMAGE=localhost/openwebmap-motis:before-switch
note_is_for() { # <live> <folder>: whether X.image is for the timetable in that folder
  local format
  [[ -s $1.image ]] || return 1
  IFS='|' read -r format _ <"$1.image"
  [[ -n $format && $format == "$(timetable_format "$2")" ]]
}
remember_image() { # <live>
  local id
  # (from a switch that was cut off: MOTIS may run the new image by now, or not at all)
  ! note_is_for "$1" "$1" || return 0
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] $1.image: the image MOTIS runs"; return 0; fi
  id="$("${COMPOSE[@]}" ps -q motis)" && id="$(docker inspect -f '{{.Image}}' "$id")" && [[ -n $id ]] &&
    docker tag "$id" "$PREVIOUS_IMAGE" &&
    echo "$(timetable_format "$1")|$PREVIOUS_IMAGE|${COMPOSE[*]}" >"$1.image.tmp" && mv -T "$1.image.tmp" "$1.image"
}

# restart_on <live> <image> <services>: a restart keeps a container's image, so MOTIS gets a new
# container for <image>, or ("") for the one that X.image names. Otherwise a restart.
restart_on() {
  local live=$1 image=$2 compose=("${COMPOSE[@]}") others=() s
  shift 2
  if [[ -z $image ]] && note_is_for "$live" "$live"; then
    IFS='|' read -r _ image s <"$live.image"
    read -r -a compose <<<"$s"
  fi
  if [[ -z $image || " $* " != *" motis "* ]]; then run "${COMPOSE[@]}" restart "$@"; return; fi
  for s in "$@"; do [[ $s == motis ]] || others+=("$s"); done
  run env "MOTIS_IMAGE=$image" "${compose[@]}" up -d --no-deps --no-build --force-recreate motis || return 1
  ((${#others[@]} == 0)) || run "${COMPOSE[@]}" restart "${others[@]}"
}

# X.restore ("services|check"): the services that ran when a swap began and must be
# restarted (and checked; "none": not) on the data in data/X before the swap counts as
# finished. Written before the renames it follows, removed only after the restart (and check)
# passed; every later run retries it and fails while it fails, so the daily refresh doesn't
# take that state for a working one.
remember_restart() { # <path below data/> <services> <check>
  if [[ $DRY_RUN == 1 ]]; then echo "[dry-run] data/$1.restore: $2|$3"; else echo "$2|$3" >"$DATA/$1.restore"; fi
}

# restart_pending <path below data/>: does what X.restore says (nothing without it): 0 done,
# 3 not (yet), 2 compose can't tell what runs. Only those of its services that run now are
# restarted: one that doesn't run may have been stopped on purpose (pnpm dev:transit …) or
# have failed to start; this can't tell, so it doesn't start it and the note stays (status 3)
# until a swap with the services as they are then has passed.
restart_pending() {
  local live="$DATA/$1" listed up check
  [[ -f $live.restore ]] || return 0
  IFS='|' read -r listed check <"$live.restore"
  # without data there is nothing to restart on (a first swap that failed): a later swap
  # brings some
  if [[ ! -d $live || -z $listed ]]; then run rm -f "$live.restore"; return 0; fi
  up="$(running_of "$listed" "$live")" || return 2
  if [[ -n $up ]]; then
    # the check of the first service, if that runs (else, as a swap would: none)
    if [[ " $up " != *" ${listed%% *} "* ]]; then
      check=none
    elif [[ $check != none ]]; then
      check="$(check_for "${listed%% *}" "$up")"
    fi
    log "restarting $up on data/$1"
    # shellcheck disable=SC2086 # a list of services
    if ! restart_on "$live" "" $up || ! { [[ $check == none ]] || healthy "$check"; }; then
      echo "WARNING: $up not restarted (or not healthy) on data/$1: the next run retries" >&2
      return 3
    fi
  fi
  if [[ $up == "$listed" && " $up " == *" motis "* && $check != none ]]; then run rm -f "$live.image"; fi
  if [[ $up != "$listed" ]]; then
    echo "WARNING: data/$1.restore: of $listed only ${up:-none} run (stopped, or failed to" \
      "start?): not started; the next swap with the services as they are then ends this" >&2
    return 3
  fi
  run rm -f "$live.restore"
}

# move_out <path below data/> <where>: data/X → <where>, which must be free (never deletes
# what is there: a fetch may just have published it); X.failed if it isn't.
move_out() {
  local live="$DATA/$1" to=$2
  [[ -d $live ]] || return 0
  if [[ $to != "$live.failed" ]] && [[ ! -e $to.partial ]] && run mv -T "$live" "$to" 2>/dev/null; then
    log "data/$1 → data/$1${to#"$live"}"
    return 0
  fi
  run drop "$live.failed" || return 1
  run mv -T "$live" "$live.failed" || return 1
  log "data/$1 → data/$1.failed"
}

# back_to_previous <path below data/> <running services> <check> <where the new data goes>:
# the rollback's renames: X → <where> (move_out), X.old → X. The restart is remembered
# first (the caller does it: restart_pending), so an interruption anywhere is finished by the
# next run. Without X.old (a first swap) there is nothing to go back to and to restart.
back_to_previous() {
  local live="$DATA/$1" up=$2 check=$3 to=$4
  if [[ -d $live.old ]]; then
    remember_restart "$1" "$up" "$check" || return 1
  else
    log "data/$1: no previous data to go back to"
    run rm -f "$live.restore"
  fi
  move_out "$1" "$to" || return 1
  # the marker goes with the rejected data, before X.old comes back: an interruption after
  # this is "X missing, X.old present", never verified data under a marker that says it isn't
  run rm -f "$live.swapping"
  if [[ -d $live.old ]]; then run mv -T "$live.old" "$live" || return 1; fi
}

# staged_path <path below data/>: where X.swapping says the new data was staged
staged_path() {
  local staged
  staged="$(cat "$DATA/$1.swapping" 2>/dev/null)"
  [[ $staged =~ ^\.[a-z]+$ ]] || staged=.next
  echo "$DATA/$1$staged"
}

# keep_previous <live>: the end of a switch to another image: X.old → X.before, the way back
keep_previous() {
  if [[ -d $1.old ]]; then run mv -T "$1.old" "$1.before" || return 1; fi
  run rm -f "$1.image"
}

# repair_dir <path below data/> <compose services> [resume]: finishes what a swap interrupted
# (a crash, a reboot). Exit status 0, 1 (the directories couldn't be repaired, or compose
# can't tell what runs), 3 (only a restart is still pending: X.restore).
# - X.swapping with X.old: the new data wasn't verified: rollback (X.old back, the new data
#   back to where it was staged, so running the swap again resumes it; X.failed if that name
#   is taken or a fetch is filling it).
# - X.swapping without X.old (a first swap, or one whose service didn't run): the data in X
#   is checked now if its service runs, and moved out like above if that fails.
# - X missing, X.old present (interrupted between the renames): X.old back.
# Then the pending restart, unless [resume] — the staged path the caller swaps in next —
# exists: that swap restarts and checks anyway (once, not twice; X.restore stays until it
# passed).
repair_dir() {
  local live="$DATA/$1" services=$2 resume=${3:-} service=${2%% *} up back check
  if [[ -f $live.swapping ]]; then
    up="$(running_of "$services" "$live")" || return 1
    back="$(staged_path "$1")"
    check="$(check_for "$service" "$up")"
    if [[ -d $live.old ]]; then
      log "data/$1: a swap wasn't verified (interrupted): back to the previous data"
      back_to_previous "$1" "$up" "$check" "$back" || return 1
    elif [[ -d $live && " $up " == *" $service "* ]]; then
      log "data/$1: a swap without previous data wasn't verified (interrupted): checking it"
      remember_restart "$1" "$up" "$check" || return 1
      # shellcheck disable=SC2086 # a list of services
      if restart_on "$live" "" $up && healthy "$check"; then
        run rm -f "$live.swapping" "$live.restore"
      else
        back_to_previous "$1" "$up" "$check" "$back" || return 1
        return 1
      fi
    else
      # its service doesn't run: taken unchecked, as a swap would; the others that run
      # (transit: the feed lists) still need their restart, remembered before the marker goes
      if [[ -n $up && -d $live ]]; then remember_restart "$1" "$up" none || return 1; fi
      run rm -f "$live.swapping"
    fi
  elif [[ ! -e $live && -d $live.old ]]; then
    log "data/$1 missing, data/$1.old present: restoring it (interrupted swap)"
    run mv -T "$live.old" "$live" || return 1
  elif [[ -d $live.old && -s $live.image ]] && ! note_is_for "$live" "$live"; then
    # a switch to another image that had passed its check: its last steps
    keep_previous "$live" || return 1
  fi
  [[ -n $resume && -d $resume ]] && return 0
  local rc=0
  restart_pending "$1" || rc=$?
  [[ $rc == 2 ]] && return 1 # (compose can't tell: not "only the restart failed")
  return $rc
}

# back_from_old <path below data/>: X.old → X after a swap failed before its new data was in
# X. Only once the marker is gone: a cut before this is then "X missing, X.old present".
back_from_old() {
  [[ -d $DATA/$1.old ]] || return 0
  mv -T "$DATA/$1.old" "$DATA/$1"
}

# The import may have compared with another host's live index or run while
# ours was in index.old. Compare the totals again after repairing renames
# (the counts per country are check-search-index.py's, before staging).
check_search_size() {
  python3 -I - "$1/meta.json" "$2/meta.json" <<'PY'
import json, os, sys
new, live = sys.argv[1:]
docs = json.load(open(new))["docs"]
if not docs:
    sys.exit("empty staged search index")
if os.path.isfile(live) and os.getenv("GEOCODER_ALLOW_SHRINK") != "1":
    old = json.load(open(live))["docs"]
    if docs * 10 < old * 9:
        sys.exit(f"staged index has {docs} documents, the live one {old} (< 90%). "
                 "Only for an intentional reduction, set SWAP_ENV=GEOCODER_ALLOW_SHRINK=1 on remote-build.sh")
PY
}

# swap_dir <path below data/> <compose services>: data/X$STAGED (default X.next) → data/X
swap_dir() {
  local live="$DATA/$1" services=$2
  local service=${services%% *} next="$DATA/$1${STAGED:-.next}" up check image="" failed="$DATA/$1.failed"
  # (a way back that fails: that data is still the only one of its format)
  [[ ${STAGED:-} != .before ]] || failed="$DATA/$1.before"
  # with staged data, repair_dir leaves a pending restart (X.restore) to this swap: its own
  # restart and check end it (a broken previous version mustn't block the one that fixes it)
  repair_dir "$1" "$services" "$next" || return 1
  # A previous attempt can already have completed search. Check its actual
  # directory and request again after waiting for any offline job and repairs.
  if [[ ${REQUIRE_SEARCH:-0} == 1 && $service == geocoder && -n ${STAGED_SEARCH_REQUEST:-} &&
    -d $live && ! -f $live.restore && ! -f $live.swapping ]] &&
    grep -Fxq "$(stat -c %i "$live") $STAGED_SEARCH_REQUEST" "$DATA/jobs/search.staged"; then
    log "the requested search index is already live"
    healthy "$service"
    return
  fi
  if [[ ! -d $next ]]; then
    [[ -d "$next.partial" ]] && echo "data/$1${STAGED:-.next}.partial: the fetch didn't finish" >&2
    echo "no staged data/$1${STAGED:-.next}" >&2
    # a dry run before the fetch has nothing staged yet
    [[ $DRY_RUN == 1 ]] && return 0
    if [[ ${REQUIRE_SEARCH:-0} == 1 && $service == "${SEARCH_SERVICE:-photon}" ]]; then
      echo "If this index is already live, retry only the remaining steps (e.g. STEPS=routing for swap)" >&2
    fi
    return 1
  fi
  # An interrupted swap can move an older build back into .next during
  # repair. Check the directory we actually got before moving the live one.
  if [[ $DRY_RUN != 1 && $service == geocoder && -n ${STAGED_SEARCH_REQUEST:-} ]] &&
    ! grep -Fxq "$(stat -c %i "$next") $STAGED_SEARCH_REQUEST" "$DATA/jobs/search.staged"; then
    echo "staged search index is for another request — run the search phase again" >&2
    restart_pending "$1" || true
    return 1
  fi
  if [[ $DRY_RUN != 1 && $service == geocoder && -n ${STAGED_SEARCH_ON:-} ]]; then
    # A serve-side import may have replaced an upload since the fetch.
    if [[ $STAGED_SEARCH_ON == build && -f $DATA/jobs/search.staged ]] &&
      grep -Eq "^$(stat -c %i "$next")( |$)" "$DATA/jobs/search.staged"; then
      echo "staged search index was built on the serving host — fetch the requested build again" >&2
      restart_pending "$1" || true
      return 1
    fi
    check_search_size "$next" "$live" || { restart_pending "$1" || true; return 1; }
  fi
  up="$(running_of "$services" "$live")" || { echo "not swapped: can't tell whether $services run" >&2; return 1; }
  if [[ ${REQUIRE_SEARCH:-0} == 1 && $service == "${SEARCH_SERVICE:-photon}" && " $up " != *" $service "* ]]; then
    echo "cannot check the new index with $service stopped. Start it before the serial swap" >&2
    return 1
  fi
  if [[ $service == motis ]] && ! check_image "$live" "$next" "$up"; then
    restart_pending "$1" || true
    return 1
  fi
  check="$(check_for "$service" "$up")"
  log "data/$1${STAGED:-.next} → data/$1 ($(du -shx "$next" | cut -f1))"
  # MOTIS maps its files into memory, like Valhalla the graph (build-routing.sh packs that one)
  if [[ $service == motis && -x $PACKED ]]; then
    # shellcheck disable=SC2046 # a list of files
    run "$PACKED" pack "$next" $(cd "$next" && ls -- *.bin 2>/dev/null) || echo "WARNING: the timetables stay unpacked" >&2
  fi
  if [[ $service == motis && -n ${TRANSIT_IMAGE:-} ]]; then
    remember_image "$live" || { echo "not swapped: can't tell which image motis runs" >&2; return 1; }
  fi
  run drop "$live.old" || return 1
  # X → X.old before the marker: a marker without X.old must mean a first swap (no previous
  # data), never verified data that only hadn't been moved yet
  if [[ -d $live ]]; then run mv -T "$live" "$live.old" || return 1; fi
  if [[ $DRY_RUN == 1 ]]; then
    echo "[dry-run] mark data/$1.swapping"
  else
    # written whole or not at all (an empty marker would send the data back to X.next)
    { echo "${STAGED:-.next}" >"$live.swapping.tmp" && mv -T "$live.swapping.tmp" "$live.swapping"; } ||
      { rm -f "$live.swapping.tmp" && back_from_old "$1"; return 1; }
  fi
  run mv -T "$next" "$live" || { rm -f "$live.swapping" && back_from_old "$1"; return 1; }
  if [[ " $up " != *" $service "* ]]; then
    log "$service is not running — not checked"
    # the others that run still read the old data (transit: the feed lists) until restarted:
    # remembered before the marker goes, retried until it works; the data stays either way
    if [[ -n $up ]]; then remember_restart "$1" "$up" none || return 1; else run rm -f "$live.restore"; fi
    # the marker first: a cut while X.old is deleted must not roll back to half of it
    run rm -f "$live.swapping"
    run drop "$live.old"
    restart_pending "$1" || return 1
    return 0
  fi
  # a running service still has the old (moved) files open: restart it on the new ones
  # (only those that run)
  log "restarting $up"
  [[ $service != motis ]] || image="${TRANSIT_IMAGE:-}"
  # shellcheck disable=SC2086 # a list of services
  if restart_on "$live" "$image" $up && healthy "$check"; then
    run rm -f "$live.swapping" "$live.restore"
    if [[ -n $image ]]; then keep_previous "$live" || return 1; fi
    run rm -f "$live.image"
    run drop "$live.old" "$live.failed"
    return 0
  fi
  log "rolling back data/$1"
  back_to_previous "$1" "$up" "$check" "$failed" || return 1
  restart_pending "$1" || true
  return 1
}

checked_graph=""
prepare_routing() {
  read -r -a routing_swap <<<"${ROUTING_SWAP:-scripts/data/build-routing.sh swap}"
  read -r -a routing_rollback <<<"${ROUTING_ROLLBACK:-scripts/data/build-routing.sh rollback}"
  run drop "$DATA/valhalla-old.deleted"
  # (Docker can make an empty one at a reboot between a swap's renames, for the traffic container)
  run rmdir "$DATA/valhalla" 2>/dev/null || true
  if [[ ! -e $DATA/valhalla && -d $DATA/valhalla-old ]]; then
    log "data/valhalla missing, data/valhalla-old present: rolling back (interrupted swap)"
    run "${routing_rollback[@]}" || return 1
  fi
  if [[ ! -s "$DATA/valhalla-next/valhalla_tiles.tar" ]]; then
    [[ -d "$DATA/valhalla-next.partial" ]] && echo "data/valhalla-next.partial: the fetch didn't finish" >&2
    echo "no complete data/valhalla-next/valhalla_tiles.tar. Fetch the graph before swapping" >&2
    [[ $DRY_RUN == 1 ]] || echo "If this graph is already live, retry only the remaining steps (e.g. STEPS=search or STEPS=transit)" >&2
    return 1
  fi
  if [[ $DRY_RUN != 1 && -n ${STAGED_ROUTING_INPUTS:-} ]]; then
    # An upload started by an older checkout may predate the staging lock.
    # Moving the directory aside and back for rsync changes its ctime even
    # if the same inode and mtime return.
    checked_graph=$(stat -c '%d:%i:%z' "$DATA/valhalla-next") || return 1
    if [[ ! -s $DATA/valhalla-next/region.inputs || $(<"$DATA/valhalla-next/region.inputs") != "$STAGED_ROUTING_INPUTS" ]]; then
      echo "staged routing graph was built for different extracts or has no region.inputs — rebuild and fetch it" >&2
      return 1
    fi
    [[ -s $DATA/valhalla-next/traffic.tar ]] || { echo "staged routing graph has no traffic.tar" >&2; return 1; }
    # build-routing.sh looks at this too, but then the other parts are live already
    # (this checkout may be from before CLOSED_STAMP: then it can't say)
    local closed; closed="$(cat "$DATA/valhalla-next/region.closed-ferries" 2>/dev/null || true)"
    if ! (source scripts/data/regions.sh && [[ $closed == "${CLOSED_STAMP-$closed}" ]]); then
      echo "staged routing graph was built with \"$closed\" closed, regions.sh here has something else (CLOSED_FERRIES, CLOSED_AREAS, CLOSED_BORDERS): build it again" >&2
      return 1
    fi
  fi
}

swap_routing() {
  # A dry run can run before the fetch.
  [[ $DRY_RUN == 1 && ! -s $DATA/valhalla-next/valhalla_tiles.tar ]] && return 0
  if [[ -n ${checked_graph:-} && $(stat -c '%d:%i:%z' "$DATA/valhalla-next") != "$checked_graph" ]]; then
    echo "staged routing graph changed after validation — check the upload and retry" >&2
    return 1
  fi
  log "routing graph: ${routing_swap[*]}"
  if run "${routing_swap[@]}" && healthy valhalla; then
    if [[ ${KEEP_PREVIOUS_GRAPH:-0} == 1 && -d $DATA/valhalla-old ]]; then
      # (its new name says that the graph after it passed the check)
      run mv -T "$DATA/valhalla-old" "$DATA/valhalla-previous"
      return
    fi
    # the previous graph (~10 GB) is only needed until the new one has proved itself (renamed
    # first: a cut must not leave half of it under the name a rollback takes)
    [[ ! -d $DATA/valhalla-old ]] || run mv -T "$DATA/valhalla-old" "$DATA/valhalla-old.deleted" || return 1
    run drop "$DATA/valhalla-old.deleted"
    return 0
  fi
  # A failed compose stop can leave all three directories untouched. Rolling
  # back then would delete the new stage and revive an unrelated old graph.
  if [[ -d $DATA/valhalla && -d $DATA/valhalla-next ]]; then
    echo "routing swap failed before moving the graph. Check Valhalla and retry" >&2
    return 1
  fi
  log "rolling back the routing graph (the new one stays in data/valhalla-next)"
  if ! run "${routing_rollback[@]}" || ! healthy valhalla; then
    echo "routing rollback failed or the restored graph is unhealthy. Check Valhalla" >&2
  fi
  return 1
}

# An archive with tiles left out (docs/map-style.md#tiles-left-out) must not go into service while
# the web app that runs is older than what it needs to show one (apps/web/public/coarser-tile.txt).
marked_archive() {
  python3 -I - "$1" <<'PY'
import gzip, sys
with open(sys.argv[1], "rb") as f:
    h = f.read(127)
    if len(h) != 127 or h[:7] != b"PMTiles":
        sys.exit(1)
    f.seek(int.from_bytes(h[24:32], "little"))
    meta = f.read(int.from_bytes(h[32:40], "little"))
sys.exit(b'"owm:coarser_tiles"' not in (gzip.decompress(meta) if meta and h[97] == 2 else meta))
PY
}
web_app_shows() {
  local web="${WEB_URL:-http://127.0.0.1:8080}"
  marked_archive "$1" || return 0
  [[ $(curl -fsS --max-time 20 "$web/coarser-tile.txt" || true) != owm:coarser ]] || return 0
  echo "$1 has tiles left out, and the web app at $web doesn't say that it can show that: start it, deploy a newer version first, or name the right one (WEB_URL; docs/map-style.md#tiles-left-out)" >&2
  return 1
}

# Check an entire stage before the first rename. An interrupted swap can have
# moved some of these files already. Only accept the very same file there.
swap_staged_tiles() {
  local next="$DATA/tiles/$1" want=$2 stage f identity file
  stage="$(cat "$next/.request" 2>/dev/null)" || true
  # a dry run never ran the tiles job: the stage there may be last month's
  if [[ $DRY_RUN == 1 && (! -f $next/.done || (-n $want && $stage != "$want")) ]]; then
    echo "[dry-run] the tiles phase would stage the files in data/tiles/$1; renamed into data/tiles here"
    return 0
  fi
  if [[ -n $want && $stage != "$want" ]]; then
    echo "data/tiles/$1 was staged for another request. Repeat the tiles and fetch phases." >&2
    return 1
  fi
  if [[ ! -s $next/.done ]]; then
    echo "no complete download in data/tiles/$1 (no .done): the tiles or fetch phase didn't finish" >&2
    return 1
  fi
  while read -r f identity; do
    [[ $f =~ ^([a-z-]+\.(pmtiles|geojson|json)|lez\.geojson\.br|junctions/[a-z0-9-]+\.json)$ ]] || return 1
    file="$next/$f"
    [[ -f $file ]] || file="$DATA/tiles/$f"
    if [[ ! -s $file || $(stat -c '%i %s' "$file") != "$identity" ]]; then
      echo "missing or changed staged tile: $f. Repeat the tiles and fetch phases." >&2
      return 1
    fi
    if [[ ${3:-} == check && $f == *.pmtiles ]]; then web_app_shows "$file" || return 1; fi
    [[ ${3:-} != check && -f $next/$f ]] || continue
    # (over a thousand small junction cells: not a line each)
    if [[ $f == junctions/* ]]; then [[ -d $DATA/tiles/junctions ]] || run mkdir "$DATA/tiles/junctions" || return 1
    else log "data/tiles/$1/$f → data/tiles/$f ($(du -h "$next/$f" | cut -f1))"; fi
    # The zones' Brotli copy goes with the old file. Its own, if any, comes later in .done.
    if [[ $f == lez.geojson ]]; then run rm -f "$DATA/tiles/lez.geojson.br" || return 1; fi
    run mv -fT "$next/$f" "$DATA/tiles/$f" || return 1
  done <"$next/.done"
  # The build writes the junction cells after the full files. Older ones are from a build
  # before, without its new junctions. Without a cell the apps load the full file.
  if [[ ${3:-} != check && -d $DATA/tiles/junctions ]] && grep -q '^junctions-hiking.json ' "$next/.done"; then
    run find "$DATA/tiles/junctions" -name '*.json' ! -newer "$DATA/tiles/junctions-hiking.json" -delete || return 1
  fi
  # .done stays: a swap run again (routing failed) has nothing left to move; the next tiles
  # job removes it first
}

# The offline job may run for hours. It opens the search index for each
# region, so keep the previous generation live until the last cut finishes.
if [[ $DRY_RUN != 1 && " $* " =~ " "(staged-tiles|tiles|search|routing)" " ]]; then
  mkdir -p "$DATA/tiles/offline"
  exec 7>"$DATA/tiles/offline/.build.lock"
  if ! flock -n 7; then
    log "waiting for the running offline build before swapping the region"
    flock 7
  fi
  # A search restart may take minutes between checking and consuming the
  # routing stage. Keep all validated stages stable through the whole swap.
  exec 6>>"$DATA/.region-stage.lock"
  if ! flock -n 6; then
    log "waiting for the region staging job before swapping"
    flock 6
  fi
fi

# A fetch or swap can be resumed from an earlier checkout. Repair interrupted
# renames and reject missing or stale graphs before publishing tiles or search.
if [[ " $* " == *" routing "* ]]; then
  prepare_routing || [[ $DRY_RUN == 1 ]] || exit 1
fi
# A serial update puts search first. Refuse an incomplete or stale map
# before restarting search, then keep the stages locked through publication.
if [[ $DRY_RUN != 1 ]]; then
  if [[ " $* " == *" staged-tiles "* ]]; then swap_staged_tiles .next "${STAGED_TILES_REQUEST:-}" check || exit 1; fi
  if [[ -n ${STAGED_UPLOAD_REQUEST:-} ]]; then swap_staged_tiles .upload "$STAGED_UPLOAD_REQUEST" check || exit 1; fi
fi

status=0
for part in "$@"; do
  case $part in
    # nothing else either: the basemap and the routing graph go live together
    staged-tiles) swap_staged_tiles .next "${STAGED_TILES_REQUEST:-}" || exit 1 ;;
    tiles)
      if [[ -n ${STAGED_UPLOAD_REQUEST:-} ]]; then swap_staged_tiles .upload "$STAGED_UPLOAD_REQUEST" || exit 1; fi
      log "tiles: in place (data/tiles)"
      [[ -d "$DATA/assets" ]] ||
        echo "WARNING: no data/assets (map fonts and sprites): run scripts/data/download.sh assets once" >&2
      ;;
    search)
      if ! swap_dir "${SEARCH_DATA:-photon/photon_data}" "${SEARCH_SERVICE:-photon}"; then
        [[ ${REQUIRE_SEARCH:-0} != 1 ]] || exit 1
        status=1
      fi ;;
    routing) swap_routing || status=1 ;;
    check-routing) healthy valhalla || status=1 ;;
    transit) { transit_lock && swap_dir "${TRANSIT_DATA:-transit/live}" "${TRANSIT_SERVICE:-motis transit}"; } || status=1 ;;
    # only the repair (refresh-transit.sh, before it decides whether to import)
    transit-repair)
      rc=0
      { transit_lock && repair_dir "${TRANSIT_DATA:-transit/live}" "${TRANSIT_SERVICE:-motis transit}"; } || rc=$?
      if ((rc == 3 && status == 0)); then status=3; elif ((rc != 0 && rc != 3)); then status=1; fi
      ;;
    *) fail "unknown part: $part" || status=1 ;;
  esac
done
exit $status
