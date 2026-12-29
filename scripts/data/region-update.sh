#!/usr/bin/env bash
# The monthly data update, run on the serve host itself: GitHub's runners build the map layers,
# the routing graph and the search index (.github/workflows/region-data.yml), this fetches them
# from the release they end in, downloads the basemap and the terrain, and swaps everything
# into service with swap-staged.sh (health checks, and back to the previous data if one fails).
# docs/hosting.md#region-data-from-github-actions
#
#   scripts/data/region-update.sh             start a run, or go on with the one under way
#   scripts/data/region-update.sh <step …>    only these steps of the one under way
#   scripts/data/region-update.sh disk        what each step needs, and what is free
#   GENERATION=data-… scripts/data/region-update.sh wait <step …>
#                                             these steps with that release, to go back to it
#                                             for example. (Without steps: all but start)
#
# Steps, in this order. Each fetches right before its swap and frees the disk after it, so only
# one part is there twice at any time:
#   start    start the workflow on GitHub. Refused with GENERATION=data-… (that one is built) and
#            while there is an update under way
#   wait     until its release is published; failed jobs are started again there, twice
#   search   the search index (first: its health check must pass before the map changes)
#   layers   our own map layers and the car park, route and zone lists
#   terrain  only when the served one is older than 90 days or doesn't cover the region
#   graph    the routing graph. The previous one stays in data/valhalla-previous, to go back to
#   basemap  deletes that previous graph, once the new one has answered a route again and the
#            basemap then fits; after that the basemap with its road shields. The two would not
#            fit next to each other, so a run without a step stops before this one (exit 10): look
#            at the new graph for some hours, then run it again with the step's name
#            (DROP_PREVIOUS_GRAPH=1: doesn't stop)
#   offline  the Android app's regions of them (build-offline.sh; it also frees the previous
#            basemap and graph, which the recipes of the old regions hold)
#   packs    the files our own engine reads on the user's device, if the release has them
#            (publish-packs.py: a release of its own, next to the one before)
#
# Only by name: graph-back goes back to the graph in data/valhalla-previous, in a minute. After
# basemap has deleted it: GENERATION=<the release before> scripts/data/region-update.sh wait graph
#
# Interrupted (a reboot, a full disk, a failed check)? Run it again: finished steps are kept.
# A part whose download was cut comes again (its unpacked chunks are gone: disk is scarcer than
# traffic), a dropped connection only resumes. A run on GitHub that failed for good is
# forgotten: the next call starts another.
#
# Settings: ~/.config/openwebmap/region-update.env (mode 600; REGION_UPDATE_CONF: another path):
#   REGION_UPDATE_TOKEN=github_pat_…  fine-grained, this repository only, Actions: read and
#                                     write (without: only GENERATION=… works)
#   REGION_UPDATE_REPO=owner/repo     default: the checkout's origin
#   REGION_UPDATE_COUNTRIES="de nl"   default: all of regions.sh
#   REGION_UPDATE_PARTS="…"           what GitHub builds; default: layers routing search
# Env: DISK_MARGIN_GB (10: kept free by every step), ALLOW_SHRINK=1 (accept much smaller layers
#      or fewer search documents than the live ones: after taking a country out, or going back),
#      OFFLINE_SEARCH (where the offline regions' search files are; default: the release
#      offline-<the live search index's generation> of offline-search.yml; empty: cut here, slow and at
#      the live search's cost),
#      TERRAIN_DAYS (90), REGION_BBOX, WIKI_USER_AGENT and OFFLINE_WIKI (build-offline.sh; =cached: the
#      offline regions of many new countries in hours, not days), OFFLINE_LIMIT_SPEEDS=1 (from 25 January 2027 on:
#      the step offline refuses the first graphs with speeds from the limits without it), WORKFLOW_REF (main),
#      swap-staged.sh's (HEALTH_QUERY, HEALTH_FROM, HEALTH_TO, COMPOSE, …)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPTS="$ROOT/scripts/data"
DATA="$ROOT/data"
STATE="$DATA/jobs/region-update"
GB=$((1000 ** 3))
log() { echo "==> $(date +%H:%M:%S) $*"; }
# a graph's folder can have the graph packed and mounted in it: rm -rf stops there
drop() { "$SCRIPTS/packed-files.sh" drop "$@"; }
fail() { echo "ERROR: $*" >&2; exit 1; }

STEPS=(start wait search layers terrain graph basemap offline packs)
case "${1:-}" in -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit ;; esac
for s in "$@"; do
  [[ " ${STEPS[*]} graph-back disk " == *" $s "* ]] || fail "unknown step: $s (${STEPS[*]}, graph-back, disk)"
done

CONF="${REGION_UPDATE_CONF:-$HOME/.config/openwebmap/region-update.env}"
# shellcheck disable=SC1090
if [[ -f $CONF ]]; then source "$CONF"; fi
# (its step is the last one: a slip would show only hours later)
[[ ${OFFLINE_WIKI:-1} == [01] || $OFFLINE_WIKI == cached ]] || fail "OFFLINE_WIKI is 1, cached or 0, not $OFFLINE_WIKI"
repo="${REGION_UPDATE_REPO:-}"
if [[ -z $repo ]]; then
  origin="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
  repo="$(sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' <<<"$origin")"
  repo="${repo%.git}"
fi
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "no repository (REGION_UPDATE_REPO=owner/repo in $CONF)"

# (a build that nobody wants takes hours, and the place of a kept release)
[[ -z ${GENERATION:-} || " $* " != *" start "* ]] ||
  fail "$GENERATION is a release to take, there is nothing to start: name the steps from wait on (wait search …)"

mkdir -p "$STATE"
if [[ ${1:-} != disk ]]; then
  exec 4>>"$DATA/.region-update.lock"
  flock -n 4 || fail "an update is already running on this host"
fi

# the live services first (ionice only works with the bfq I/O scheduler)
low=(nice -n 19 ionice -c 2 -n 7)
release() { GITHUB_TOKEN="${REGION_UPDATE_TOKEN:-}" "${low[@]}" python3 -I "$SCRIPTS/region-release.py" "$@"; }

# the run under way: data/jobs/region-update/current names its folder, which has
# state.json (the workflow run), generation.json (once published), <step>.done
generation="$(cat "$STATE/current" 2>/dev/null || true)"
if [[ -n ${GENERATION:-} && $GENERATION != "$generation" ]]; then
  [[ $GENERATION =~ ^data-[a-z0-9-]{1,80}$ ]] || fail "not a generation: $GENERATION"
  generation=$GENERATION
  # (fetched before, a month ago perhaps: all steps again)
  rm -rf "${STATE:?}/$generation"
  mkdir -p "$STATE/$generation"
  touch "$STATE/$generation/start.done"
  echo "$generation" >"$STATE/current"
fi
RUN="$STATE/$generation"

field() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2]) or "")' "$RUN/generation.json" "$1"; }
has_part() { python3 -I -c 'import json, sys; sys.exit(sys.argv[2] not in json.load(open(sys.argv[1]))["parts"])' "$RUN/generation.json" "$1"; }
free() { df -B1 --output=avail "$DATA" | tail -n 1; }
size() { if [[ -e $1 ]]; then du -sbL "$1" | cut -f1; else echo 0; fi; }
gb() { awk -v n="$1" 'BEGIN { printf "%.1f GB", n / 1e9 }'; }
need() { # <bytes> <what>
  local margin=$((${DISK_MARGIN_GB:-10} * GB)) free
  free="$(free)"
  log "disk: $2 needs $(gb "$1"), $(gb "$free") free (keeping $(gb "$margin"))"
  ((free >= $1 + margin)) || fail "not enough disk for $2: make room and run this again (docs/hosting.md#disk-during-an-update)"
}
setting() { sed -n "s/^$1=//p" "$ROOT/infra/.env" 2>/dev/null | tail -n 1 | tr -d "\"'" || true; }
compose() {
  local command
  read -r -a command <<<"${COMPOSE:-docker compose -f $ROOT/infra/docker-compose.yml}"
  "${command[@]}" "$@"
}
# the geocoder image that serves here: it has to read the index
serving_image() {
  local id
  id="$(compose ps -q geocoder 2>/dev/null || true)"
  [[ -z $id ]] || docker inspect --format '{{.Config.Image}}' "$id"
}

# fetch_part <part> [<folder in it> <file …>]: → $RUN/<part>, complete and checked, with these
# files packed on arrival (region-release.py fetch)
fetch_part() {
  local bytes code=0
  if [[ ! -d $RUN/$1 ]]; then
    bytes="$(release size "$RUN/generation.json" "$@")"
    # (what an interrupted fetch left is counted twice here: gone in a moment)
    rm -rf "$RUN/$1.partial"
    need "$bytes" "the $1 download"
  fi
  release fetch "$RUN/generation.json" "$1" "$RUN/$1" "${@:2}" || code=$?
  if [[ $code == 4 ]]; then
    touch "$RUN/$1.plain"
    fail "packing the $1 download failed. $(plain_next)"
  fi
  return "$code"
}

# What this script puts where swap-staged.sh takes it from is noted in $STATE/staged-*, by its
# inode, which a rename keeps, and its generation.
note() { echo "$STATE/staged-${1//\//-}"; }
# noted <the stage's name> <path below data/> [generation]: is that directory the noted one?
noted() {
  local note
  note="$(note "$1")"
  [[ -f $note && -e $DATA/$2 && $(<"$note") == "$(stat -c %i "$DATA/$2") ${3:-$generation}" ]]
}
# (with any generation)
ours() { noted "$1" "$2" "$(cut -d' ' -f2 "$(note "$1")" 2>/dev/null)"; }
# live_already <stage> <live path>: swapped in by a run that was cut right after it
live_already() { noted "$1" "$2" && [[ ! -e $DATA/$2.swapping ]]; }
# clear_stage <stage>: before a download. What an earlier generation left there (its health check
# failed) goes. What isn't from this script stays, and the update stops.
clear_stage() {
  [[ -e $DATA/$1 ]] || return 0
  ours "$1" "$1" || fail "data/$1 is there, and not from this script: swap it in or delete it first"
  log "data/$1: left from an update that failed, deleting it"
  drop "${DATA:?}/$1"
}
# stage <part> <path in it> <stage> [<file …>]: fetched and renamed to where swap-staged.sh wants
# it, with these files packed on arrival
stage() {
  local arriving=()
  (($# < 4)) || arriving=("$2" "${@:4}")
  noted "$3" "$3" && return 0
  clear_stage "$3"
  # (cut after the rename below, or its stage was deleted: from the start)
  [[ -e $RUN/$1/$2 ]] || rm -rf "${RUN:?}/$1"
  fetch_part "$1" "${arriving[@]}"
  mkdir -p "$(dirname "$DATA/$3")"
  # (noted first: a cut between the two must not leave a stage nobody knows)
  echo "$(stat -c %i "$RUN/$1/$2") $generation" >"$(note "$3")"
  mv -T "$RUN/$1/$2" "$DATA/$3"
  rm -rf "${RUN:?}/$1"
}
swap() { env "$@"; }

start() {
  local image inputs=() new
  if [[ -n $generation ]]; then
    [[ ! -s $RUN/state.json || -s $RUN/generation.json ]] ||
      fail "GitHub still builds $generation: wait for it (the step wait), or cancel it there and forget it: rm $STATE/current"
    fail "$generation is under way, not all of its steps are done: go on with it, or forget it: rm $STATE/current"
  fi
  [[ -n ${REGION_UPDATE_TOKEN:-} ]] || fail "no REGION_UPDATE_TOKEN in $CONF (docs/hosting.md#region-data-from-github-actions)"
  new="data-$(date -u +%Y%m%d-%H%M)"
  image="$(serving_image)"
  # (one built here can't be pulled there: the workflow then builds its commit's)
  [[ $image == ghcr.io/* ]] && inputs+=("geocoder_image=$image")
  [[ -z ${REGION_UPDATE_COUNTRIES:-} ]] || inputs+=("countries=$REGION_UPDATE_COUNTRIES")
  [[ -z ${REGION_BBOX:-} ]] || inputs+=("bbox=$REGION_BBOX")
  [[ -z ${REGION_UPDATE_PARTS:-} ]] || inputs+=("parts=$REGION_UPDATE_PARTS")
  mkdir -p "$STATE/$new"
  release start "$repo" "$new" "$STATE/$new/state.json" "${inputs[@]}"
  generation=$new RUN="$STATE/$new"
  touch "$RUN/start.done" # (before the next line: a cut between them must not start another)
  echo "$generation" >"$STATE/current"
}

wait_for_it() {
  local code=0
  [[ ! -s $RUN/generation.json ]] || return 0
  release wait "$repo" "$generation" "$RUN/state.json" "$RUN/generation.json" || code=$?
  # (the run is over without a release, or there is none of that name: the next call starts one)
  if [[ $code == 3 ]]; then rm -f "$STATE/current"; fi
  return "$code"
}

# Which generation the live index is from, still known when the next one is staged and refused
# (not one whose health check a cut left open: that one may go back out)
note_live_search() {
  if [[ ! -e $DATA/geocoder/index.swapping ]] && ours geocoder/index.next geocoder/index; then cp "$(note geocoder/index.next)" "$(note geocoder/index)"; fi
}

search() {
  has_part search || { log "search: not part of $generation"; return 0; }
  note_live_search
  if ! live_already geocoder/index.next geocoder/index; then
    # (cut before its health check passed: swap-staged.sh takes the index back out and swaps
    # it again, there is nothing to download)
    if ! noted geocoder/index.next geocoder/index; then
      # one that failed its health check: this generation's again (the check may have been the
      # server's fault), an earlier one's only takes room
      if noted geocoder/index.next geocoder/index.failed && [[ ! -e $DATA/geocoder/index.next ]]; then
        mv -T "$DATA/geocoder/index.failed" "$DATA/geocoder/index.next"
      elif ours geocoder/index.next geocoder/index.failed; then
        rm -rf "$DATA/geocoder/index.failed"
      fi
      stage search geocoder/index geocoder/index.next
      # fewer documents than 90 % of the live index's, in one country or in all: refused
      GEOCODER_ALLOW_SHRINK="${ALLOW_SHRINK:-0}" python3 -I "$SCRIPTS/check-search-index.py" \
        "$DATA/geocoder/index.next/meta.json" "$DATA/geocoder/index/meta.json" ${COUNTRIES} >/dev/null
    fi
    # (a leftover of remote-build.sh: which index the serve host built itself)
    rm -f "$DATA/jobs/search.staged"
    swap SEARCH_DATA=geocoder/index SEARCH_SERVICE=geocoder REQUIRE_SEARCH=1 STAGED_SEARCH_ON=build \
      GEOCODER_ALLOW_SHRINK="${ALLOW_SHRINK:-0}" bash "$SCRIPTS/swap-staged.sh" "$ROOT" search
  else
    rm -rf "$DATA/geocoder/index.old" # (cut while swap-staged.sh deleted it)
  fi
}

# A layer much smaller than the live one is a build gone wrong. (No runner knows the live ones.)
check_layers() {
  local f new old bad=()
  for f in "$1"/*.*; do
    [[ -s $f ]] || { bad+=("${f##*/} is empty"); continue; }
    [[ -s $DATA/tiles/${f##*/} ]] || continue
    new="$(size "$f")" old="$(size "$DATA/tiles/${f##*/}")"
    ((new * 100 >= old * 80)) || bad+=("${f##*/}: $new bytes, the live one $old")
  done
  ((${#bad[@]} == 0)) || {
    printf '  %s\n' "${bad[@]}" >&2
    [[ ${ALLOW_SHRINK:-0} == 1 ]] || fail "layers below 80 % of the live ones. Intended? ALLOW_SHRINK=1"
  }
}

# stage_whole <folder>: every file its .done lists is still there, or already in data/tiles
# (gone after somebody put back a copy of the files before)
stage_whole() {
  local name identity
  [[ -s $1/.done ]] || return 1
  while read -r name identity; do
    [[ $(stat -c '%i %s' "$1/$name" 2>/dev/null || stat -c '%i %s' "$DATA/tiles/$name" 2>/dev/null) == "$identity" ]] || return 1
  done <"$1/.done"
}

layers() {
  has_part layers || { log "layers: not part of $generation"; return 0; }
  local up="$DATA/tiles/.upload" f
  # (the builder is in $RUN, which another GENERATION in between deleted)
  if [[ $(cat "$up/.request" 2>/dev/null) != "$generation" || ! -s $RUN/tools/build-shield-tiles.bundle.mjs ]] || ! stage_whole "$up"; then
    # (cut after the rename below: from the start)
    [[ -d $RUN/layers/tiles ]] || rm -rf "${RUN:?}/layers"
    fetch_part layers
    # the shields' builder, for the step "basemap"
    mkdir -p "$RUN/tools"
    cp "$RUN/layers/tools/build-shield-tiles.bundle.mjs" "$RUN/tools/"
    check_layers "$RUN/layers/tiles"
    if [[ -d $up ]]; then
      # remote-build.sh's, or one of a cut run: files another update would need
      if [[ -f $up/.done && $(cat "$up/.request" 2>/dev/null) != data-* ]] && find "$up" -name '*.*' -type f ! -name '.*' | grep . >/dev/null; then
        fail "data/tiles/.upload has a stage that isn't from this script: swap it in or delete it first"
      fi
      rm -rf "$up"
    fi
    mv -T "$RUN/layers/tiles" "$up"
    # swap-staged.sh deletes the junction cells that are older than the full files (the
    # previous build's): the archive only has whole seconds
    if [[ -f $up/junctions-hiking.json ]]; then
      touch -d '5 seconds ago' "$up"/junctions-{cycling,hiking}.json
      [[ ! -d $up/junctions ]] || find "$up/junctions" -name '*.json' -exec touch {} +
    fi
    echo "$generation" >"$up/.request"
    # (lez.geojson before its Brotli copy: the swap deletes the old copy with the old file)
    (cd "$up" && { stat -c '%n %i %s' -- *.*; [[ ! -d junctions ]] || find junctions -name '*.json' -printf '%p %i %s\n'; } | sort >.done.tmp &&
      mv .done.tmp .done)
  fi
  swap STAGED_UPLOAD_REQUEST="$generation" bash "$SCRIPTS/swap-staged.sh" "$ROOT" tiles
  # inputs of a search index built here (import-geocoder.sh)
  for f in geocoder/venues.geojsonl facilities/places.jsonl worship/names/names.jsonl overture/search/places.jsonl overture/stats.csv; do
    [[ -s $RUN/layers/$f ]] || continue
    mkdir -p "$DATA/${f%/*}"
    mv -fT "$RUN/layers/$f" "$DATA/$f"
  done
  rm -rf "${RUN:?}/layers"
}

# tiles_stage <"terrain" | "basemap">: data/tiles/.next, swap-staged.sh's staged-tiles
STAGE="$DATA/tiles/.next"
# what the stage was made for (COARSE_AROUND: with or without the tiles around a country at the edge)
stage_request() { echo "$generation-$1${COARSE_AROUND+-around-${COARSE_AROUND:-none}}${REGION_ISLANDS:+-islands-$REGION_ISLANDS}"; }
# Is every file of the stage still there, or in service from it? (Not after going back with a copy
# of the previous map: then they have to come again.)
tiles_staged() { [[ $(cat "$STAGE/.request" 2>/dev/null) == "$(stage_request "$1")" ]] && stage_whole "$STAGE"; }
tiles_stage() {
  local what=$1 files=(terrain.pmtiles) keep=() build
  local -x OWM_DATA="$DATA" TILES_OUT="$STAGE" EXTRACT_RESERVE_GB="${DISK_MARGIN_GB:-10}"
  # the converter of the version that runs here: convert-tiles.sh would compile one in a checkout
  local -x TILES_IMAGE="${TILES_IMAGE:-}"
  if [[ -z $TILES_IMAGE && -n $(setting OWM_IMAGES) && -n $(setting OWM_VERSION) ]]; then
    TILES_IMAGE="$(setting OWM_IMAGES)/tiles:$(setting OWM_VERSION)"
  fi
  # a swap waits until the stage is complete
  exec 6>>"$DATA/.region-stage.lock"
  flock -s 6
  if ! tiles_staged "$what"; then
    mkdir -p "$STAGE"
    # (download.sh goes on with a basemap cut short, if it is this build and area)
    [[ $what != basemap ]] || keep=(! -name 'basemap.slim.pmtiles*')
    # (the road shields' tiles built from that basemap go with it)
    [[ $what == basemap ]] || (source "$SCRIPTS/regions.sh"; drop_built_shields "$STAGE")
    find "$STAGE" -maxdepth 1 -type f "${keep[@]}" -delete
    if [[ $what == basemap ]]; then
      # (region.json last: the apps open the map as far as it says)
      files=(basemap.pmtiles shields.pmtiles world-low.pmtiles region.json)
      # Protomaps deletes its daily builds after a while: then the newest
      build="$(BASEMAP_BUILD="$(field basemap_build)" bash "$SCRIPTS/download.sh" basemap-build || bash "$SCRIPTS/download.sh" basemap-build)"
      mkdir -p "$STAGE" "$DATA/transit"
      drop_previous_graph "$build"
      BASEMAP_BUILD="$build" SHIELDS_BUNDLE="$RUN/tools/build-shield-tiles.bundle.mjs" \
        SHIELDS_LOCK="$DATA/transit/.lock" "${low[@]}" bash "$SCRIPTS/download.sh" tiles
    else
      FORCE=1 "${low[@]}" bash "$SCRIPTS/download-terrain.sh"
    fi
    stage_request "$what" >"$STAGE/.request"
    (cd "$STAGE" && stat -c '%n %i %s' "${files[@]}" >.done.tmp && mv .done.tmp .done)
  fi
  exec 6>&-
}

terrain() {
  local live="$DATA/tiles/terrain.pmtiles"
  if [[ -s $live && -n $(find "$live" -mtime -"${TERRAIN_DAYS:-90}") ]] && bash "$SCRIPTS/download-terrain.sh" --check "$live"; then
    log "terrain: the served one is younger than ${TERRAIN_DAYS:-90} days (kept)"
    return 0
  fi
  tiles_stage terrain # (checks the disk itself, once the size is known)
  swap STAGED_TILES_REQUEST="$(stage_request terrain)" bash "$SCRIPTS/swap-staged.sh" "$ROOT" staged-tiles
}

# the graph's large files, in the order of a release (by name)
PACKED_GRAPH=('lower-bounds/*.bounds' valhalla_tiles.tar)
# Packing it on arrival failed once: this generation's arrives plain ($RUN/routing.plain)
plain_next() { echo "Run this again: the graph then arrives plain (to try packing again: rm $RUN/routing.plain)"; }
can_pack() { [[ ! -e $RUN/routing.plain ]] && "$SCRIPTS/packed-files.sh" can "$DATA/valhalla-next"; }
PREVIOUS="$DATA/valhalla-previous"
BACK="$STATE/graph-back"      # (going back is under way)
FORGET="A new update instead: rm $STATE/current, then a run without a step"
WENT_BACK="$STATE/went-back"  # (the generation under way then, and the one of the graph left: a run without a step must not go on)
# (between a swap's two renames Docker can make an empty one at a reboot, for the traffic container)
no_empty_graph() { rmdir "$DATA/valhalla" 2>/dev/null || true; }
graph() {
  local packing=()
  [[ ! -e $BACK ]] || fail "going back to the previous graph was cut: run the step graph-back again first"
  # (a swap cut while it deleted the previous graph, a run cut while it deleted a wrong one)
  drop "$DATA/valhalla-old.deleted" "$DATA/valhalla-next.deleted"
  no_empty_graph
  # A swap cut before the new graph's health check passed: swap-staged.sh deletes the previous
  # one only after it. Back to that (Valhalla may be stopped, or without our limits), then the
  # whole swap again.
  if ours valhalla-next valhalla && [[ -d $DATA/valhalla-old ]]; then
    log "the graph's swap was cut before its health check: back to the previous one, then again"
    bash "$SCRIPTS/build-routing.sh" rollback
  fi
  has_part routing || { log "routing: not part of $generation"; return 0; }
  # (the marker too: a run can be cut between the swap and deleting it)
  if live_already valhalla-next valhalla; then rm -f "$WENT_BACK"; return 0; fi
  [[ ! -e $PREVIOUS ]] ||
    fail "data/valhalla-previous is still there from an update before. Back to it: the step graph-back. Not needed any more: $SCRIPTS/packed-files.sh drop $PREVIOUS"
  # (packed while it downloads, where the host can: then it never lies there plain)
  if can_pack; then packing=("${PACKED_GRAPH[@]}"); fi
  stage routing valhalla-next valhalla-next "${packing[@]}"
  if ! "$SCRIPTS/packed-files.sh" adopt "$DATA/valhalla-next" || [[ ! -s $DATA/valhalla-next/valhalla_tiles.tar ]]; then
    touch "$RUN/routing.plain"
    # (renamed first: after a cut the next run must not take what is left of it for a graph)
    mv -T "$DATA/valhalla-next" "$DATA/valhalla-next.deleted"
    drop "$DATA/valhalla-next.deleted"
    fail "the packed graph can't be mounted or isn't the release's: deleted. $(plain_next)"
  fi
  swap STAGED_ROUTING_INPUTS="$(field routing_inputs)" KEEP_PREVIOUS_GRAPH=1 bash "$SCRIPTS/swap-staged.sh" "$ROOT" routing
  rm -f "$WENT_BACK"
}

# Back to data/valhalla-previous. A cut one goes on: $BACK is there until the old graph answers.
graph_back() {
  local left=$generation
  if [[ ! -e $BACK ]]; then
    [[ -d $PREVIOUS ]] ||
      fail "no data/valhalla-previous (the step basemap deletes it). From its release: GENERATION=<the one before> $0 wait graph"
    clear_stage valhalla-next
    if ours valhalla-next valhalla; then left="$(cut -d' ' -f2 "$(note valhalla-next)")"; fi
    echo "$generation $left" >"$WENT_BACK"
    touch "$BACK"
  fi
  no_empty_graph
  [[ ! -d $PREVIOUS ]] || mv -T "$PREVIOUS" "$DATA/valhalla-old"
  if [[ -d $DATA/valhalla-old ]]; then
    bash "$SCRIPTS/build-routing.sh" rollback
  else
    # (cut after its renames: the containers may be stopped, or on the other graph)
    compose restart valhalla
    [[ -z $(compose ps -q traffic) ]] || compose restart traffic
  fi
  rm -f "$RUN/graph.done"
  # (not $generation when steps of another release ran in between)
  if ours valhalla-next valhalla-next; then left="$(cut -d' ' -f2 "$(note valhalla-next)")"; fi
  bash "$SCRIPTS/swap-staged.sh" "$ROOT" check-routing || fail "the previous graph is back in data/valhalla, but Valhalla doesn't answer"
  rm -f "$BACK"
  log "the previous graph is live. The other one is in data/valhalla-next ($(gb "$(size "$DATA/valhalla-next")")): GENERATION=$left $0 wait graph puts it in again. $FORGET"
}

# The room that deleting it gives back: not that of files with another link (a copy in data/keep)
# (-xdev: not the files of a packed graph's mounted image, only the image)
freed_by() { find "$1" -xdev -type f -links 1 -printf '%b\n' | awk '{ n += $1 } END { printf "%.0f", n * 512 }'; }

# drop_previous_graph [<the Protomaps build that comes next>]
drop_previous_graph() {
  local freed
  [[ -d $PREVIOUS ]] || return 0
  bash "$SCRIPTS/swap-staged.sh" "$ROOT" check-routing ||
    fail "the new graph doesn't answer: the previous one stays (back to it: $0 graph-back)"
  freed="$(freed_by "$PREVIOUS")"
  # (its settings are tiles_stage's)
  [[ $# == 0 ]] || EXTRACT_FREED="$freed" BASEMAP_BUILD="$1" SHIELDS_BUNDLE="$RUN/tools/build-shield-tiles.bundle.mjs" "${low[@]}" bash "$SCRIPTS/download.sh" tiles-check ||
    fail "the basemap can't be downloaded (see above), or doesn't fit even without the previous graph ($(gb "$freed")): nothing deleted"
  log "the new graph answers. Deleting the previous one, data/valhalla-previous: $(gb "$freed"). From now on the way back is its release"
  mv -T "$PREVIOUS" "$PREVIOUS.deleted"
  drop "$PREVIOUS.deleted"
}

basemap() {
  if [[ ! -s $RUN/tools/build-shield-tiles.bundle.mjs ]] && ! command -v node >/dev/null; then
    fail "the road shields need the builder from the part \"layers\": run the step layers first"
  fi
  drop "$PREVIOUS.deleted" # (a run cut while it deleted that)
  if has_part routing && ! { live_already valhalla-next valhalla && [[ ! -d $DATA/valhalla-old && ! -e $BACK ]]; }; then
    fail "the routing graph of $generation isn't live: the step graph comes first"
  fi
  tiles_stage basemap
  swap STAGED_TILES_REQUEST="$(stage_request basemap)" bash "$SCRIPTS/swap-staged.sh" "$ROOT" staged-tiles
  drop_previous_graph # (still there if the basemap was staged before)
}

# The regions' search files are made on GitHub (offline-search.yml): cutting them here pushes the live
# search out of memory. They belong to the search index that is live. It can be of another generation
# than the map and the graph, and than the one under way: a release of the part "search" alone.
offline() {
  local site from=$generation
  site="$(setting OWM_SITE)"
  [[ ! -e $DATA/geocoder/index.swapping ]] ||
    fail "the search index's swap was cut before its health check: run the step search again first"
  # (after a way back that failed, the generation under way can have fewer countries than what is live:
  # their regions would go missing without a word. A newer one can have islands the live map lacks)
  python3 -I - "$DATA/tiles/region.json" "$COUNTRIES" "$REGION_ISLANDS" <<'PY' || fail "the live map isn't of $generation: name the one it is from (GENERATION=data-… $0 wait offline), or finish the way back first"
import json, os, sys
path, wanted = sys.argv[1], set(sys.argv[2].split())
islands = {tuple(map(float, box.split(","))) for box in sys.argv[3].split(";") if box}
if not os.path.exists(path):
    sys.exit()
region = json.load(open(path))
live = set(region["countries"])
if live != wanted:
    sys.exit(f"the live map has other countries than this generation: {' '.join(sorted(live ^ wanted))}")
if {tuple(map(float, box)) for box in region.get("islands", [])} != islands:
    sys.exit("the live map has other islands than this generation")
PY
  note_live_search
  if ours geocoder/index geocoder/index; then from="$(cut -d' ' -f2 "$(note geocoder/index)")"; fi
  OFFLINE_SEARCH="${OFFLINE_SEARCH-https://github.com/$repo/releases/download/offline-$from}" \
    WIKI_USER_AGENT="${WIKI_USER_AGENT:-OpenWebMap offline-region-builder (https://${site:-openwebmap})}" \
    OFFLINE_WIKI="${OFFLINE_WIKI:-1}" OFFLINE_LIMIT_SPEEDS="${OFFLINE_LIMIT_SPEEDS:-0}" DISK_MARGIN_GB="${DISK_MARGIN_GB:-10}" \
    "${low[@]}" bash "$SCRIPTS/build-offline.sh"
}

# The files that our own engine reads on the user's device: a new release of them, next to the one before
# (docs/hosting.md#the-engines-packs)
packs() {
  has_part packs || { log "packs: not part of $generation"; return 0; }
  local files file sets=()
  files="$(python3 -I -c 'import json, sys; print(*(f["path"] for f in json.load(open(sys.argv[1]))["parts"]["packs"]["files"]))' "$RUN/generation.json")"
  for file in $files; do
    # (cut while publish-packs.py took them: from the start)
    [[ -e $RUN/packs/$file ]] || rm -rf "${RUN:?}/packs"
    sets+=("$(basename "$file" .pack)=$RUN/packs/$file")
  done
  fetch_part packs
  "${low[@]}" python3 -I "$SCRIPTS/publish-packs.py" "$DATA/tiles/.engine" publish europe "${sets[@]}"
  rm -rf "${RUN:?}/packs"
}

# Steps that count as done: "packs" for a release without them (most), all the others for one that has nothing else
nothing_to_do() {
  [[ -s $RUN/generation.json ]] || return 0
  if ! has_part packs; then
    touch "$RUN/packs.done"
  elif ! has_part search && ! has_part layers && ! has_part routing; then
    touch "$RUN"/{search,layers,terrain,graph,basemap,offline}.done
  fi
}

disk() {
  local part old packing=()
  [[ -s $RUN/generation.json ]] || fail "no published generation under way (GENERATION=data-… for one)"
  echo "$generation, $(gb "$(free)") free, $(gb $((${DISK_MARGIN_GB:-10} * GB))) kept free by every step"
  for part in search layers packs routing; do
    has_part "$part" || continue
    if [[ $part == routing ]] && can_pack; then
      packing=(valhalla-next "${PACKED_GRAPH[@]}")
    fi
    echo "  $part: $(gb "$(release size "$RUN/generation.json" "$part" "${packing[@]}")") until its swap"
  done
  old="$(size "$DATA/tiles/basemap.pmtiles")"
  echo "  basemap, without the previous graph: about the served one's $(gb "$old") (measured before its download)"
}

if [[ ${1:-} == disk ]]; then disk; exit; fi

steps=("$@")
((${#steps[@]})) || steps=("${STEPS[@]}")
if [[ $# == 0 && -n $generation && -s $WENT_BACK && $(cut -d' ' -f1 "$WENT_BACK") == "$generation" ]]; then
  left="$(cut -d' ' -f2 "$WENT_BACK")"
  fail "you went back to the graph before $left. The newer one again: GENERATION=$left $0 wait graph. $FORGET"
fi
log "${generation:-a new generation}: ${steps[*]}"
for step in "${steps[@]}"; do
  nothing_to_do
  if [[ -n $generation && -f $RUN/$step.done && $# == 0 ]]; then continue; fi
  if [[ $step == basemap && $# == 0 && -d $PREVIOUS && ${DROP_PREVIOUS_GRAPH:-0} != 1 ]]; then
    log "The new routing graph is live. Look at it for some hours, then:"
    log "  $0 basemap offline$(has_part packs && echo " packs")   (deletes the previous graph, $(gb "$(freed_by "$PREVIOUS")"), for the new basemap)"
    log "  $0 graph-back        (back to the previous graph)"
    exit 10
  fi
  if [[ $step != start ]]; then
    [[ -n $generation ]] || fail "no update under way: run it without a step, or with GENERATION=data-…"
    if [[ $step != wait ]]; then
      [[ -s $RUN/generation.json ]] || fail "$generation isn't published yet (step wait)"
      # not next to remote-build.sh's fetch, which stages in the same places
      exec 5>>"$DATA/.region-fetch.lock"
      flock -n 5 || fail "another update is being staged on this host (data/.region-fetch.lock)"
      # the region the files were made for, whatever regions.sh says here now
      COUNTRIES="$(field countries)"
      export REGION_COUNTRIES="$COUNTRIES"
      REGION_BBOX="$(field bbox)"
      export REGION_BBOX
      # (none in a generation from before the islands came)
      REGION_ISLANDS="$(field islands)"
      export REGION_ISLANDS
      # A map that needs a newer web app than the one that runs: said before any part goes live
      if [[ $step != offline && $step != graph-back && $step != packs ]]; then
        (source "$SCRIPTS/regions.sh" && coarser_tiles_shown "${WEB_URL:-http://127.0.0.1:8080}") ||
          fail "nothing of the step $step was changed"
      fi
    fi
  fi
  log "$step"
  case $step in
    wait) wait_for_it ;;
    graph-back) graph_back; continue ;;
    *) "$step" ;;
  esac
  touch "$RUN/$step.done"
done
for s in "${STEPS[@]}"; do [[ -f $RUN/$s.done ]] || exit 0; done
log "$generation is in service"
# (its notes stay until the next one's)
find "$STATE" -mindepth 1 -maxdepth 1 -type d ! -name "$generation" -exec rm -rf {} +
rm -f "$STATE/current"
