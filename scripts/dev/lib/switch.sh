# shellcheck shell=bash
# Sourced after stack.sh by the two scripts that switch a stack to another version: update-stack.sh
# (the shared stack of a development machine) and scripts/deploy.sh (a server). What both ask
# before they change anything. A script defines say and fail (which exits) and sets ENV_FILE,
# the stack's infra/.env.

# this process and its ancestors' pids, " 1 2 3 "
ancestors() {
  local pid=$$ list=" "
  while [[ -n $pid ]] && ((pid > 1)); do
    list+="$pid "
    pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ') || break
  done
  echo "$list"
}

# env_get <key>: its value in infra/.env (empty if not there), without quotes or a comment after it
env_get() {
  [[ -f $ENV_FILE ]] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed 's/^"\([^"]*\)".*$/\1/; t; s/[[:space:]]\{1,\}#.*$//'
}
# env_set <key> <value> [comment]: replaces its line in infra/.env, or adds it
env_set() {
  local tmp="$ENV_FILE.update-stack"
  # (a copy first: the file keeps who may read it, it can hold tokens)
  [[ ! -f $ENV_FILE ]] || cp -p "$ENV_FILE" "$tmp"
  if [[ -f $ENV_FILE ]] && grep -q "^$1=" "$ENV_FILE"; then
    awk -v k="$1" -v v="$2" 'index($0, k "=") == 1 { print k "=" v; next } { print }' "$ENV_FILE" >"$tmp"
  else
    {
      if [[ -s $ENV_FILE ]]; then
        cat "$ENV_FILE"
        [[ $(tail -c 1 "$ENV_FILE") == "" ]] || echo # no newline at its end
      fi
      [[ -n ${3:-} ]] && echo "# $3"
      echo "$1=$2"
    } >"$tmp"
  fi
  mv "$tmp" "$ENV_FILE"
}

# data_script <checkout>: prints "pid <n>: <command>" of a data script of that checkout that runs
# (download, import, build …), which reads the checkout's files as it goes. Not the shell that
# started this script (`import-geocoder.sh && update-stack.sh`).
data_script() {
  local main=$1 mine p cmd argv
  mine=$(ancestors)
  for p in /proc/[0-9]*; do
    [[ $mine == *" ${p#/proc/} "* ]] && continue
    # Use shell builtins: forking tr and readlink for every process on a busy host
    # can take longer than the update itself. Only check cwd for a relative path.
    mapfile -d '' -t argv 2>/dev/null <"$p/cmdline" || continue
    cmd="${argv[*]}"
    if [[ $cmd == *"$main/scripts/data/"* || ($cmd == *" scripts/data/"* && $p/cwd -ef $main) ]]; then
      echo "pid ${p#/proc/}: ${cmd:0:100}"
      return 0
    fi
  done
}

# image_there <image>: 0 on this host · 1 in the registry · 2 in neither. Fails when the registry
# doesn't answer.
image_there() {
  local out
  docker image inspect "$1" >/dev/null 2>&1 && return 0
  out=$(timeout 60 docker manifest inspect "$1" 2>&1 >/dev/null) && return 1
  # (denied: a service's first image, its package doesn't exist yet)
  [[ $out == *"manifest unknown"* || $out == *"not found"* || $out == *denied* ]] && return 2
  fail "can't reach the registry for $1: ${out##*$'\n'} (nothing changed)"
}

# newest_images <git dir> <image prefix> <from> <to>: the newest commit after <from> up to <to> that CI
# pushed all images of; nothing when there is none. (Not every merge has some: CI builds only the
# newest of several in quick succession.) The gateway first: one question for a commit without any.
newest_images() {
  local commit svc
  for commit in $(git -C "$1" rev-list --first-parent -n 60 "$3..$4"); do
    for svc in gateway "${STACK_SERVICES[@]}"; do
      image_there "$2/$svc:$commit" || (($? == 1)) || continue 2
    done
    echo "$commit"
    return 0
  done
}

# update_steps <git dir> <commit>: the list in docs/server-updates.md as of that commit, a line per
# step: "- **2026-12-23, before the deploy:** …". Nothing where the page doesn't exist yet.
update_steps() {
  git -C "$1" show "$2:docs/server-updates.md" 2>/dev/null | awk '
    function out() { if (step != "") print step; step = "" }
    /^- \*\*[0-9]+-[0-9]+-[0-9]+, (before|after) the deploy:\*\*/ { out(); step = $0; next }
    /^  / && step != "" { sub(/^ +/, " "); step = step $0; next }
    { out() }
    END { out() }' || true
}
# new_steps <git dir> <from> <to>: those that <to> has and <from> doesn't. From a commit before the
# page began: those since its day.
new_steps() {
  local have since="" step
  have=$(update_steps "$1" "$2")
  git -C "$1" cat-file -e "$2:docs/server-updates.md" 2>/dev/null ||
    since=$(git -C "$1" log -1 --format=%cd --date=format:%Y-%m-%d "$2")
  update_steps "$1" "$3" | while IFS= read -r step; do
    [[ $'\n'$have$'\n' == *$'\n'"$step"$'\n'* || ${step:4:10} < $since ]] || printf '%s\n' "$step"
  done
}

# pull_images <image …>
pull_images() {
  local img out started=$SECONDS
  for img in "$@"; do
    out=$(timeout 1800 docker pull -q "$img" 2>&1) || fail "pulling $img failed: ${out##*$'\n'} (nothing changed)"
  done
  say "pulled $# images in $((SECONDS - started)) s"
}

# drop_images <image prefix> <tag to keep …>: removes our images of other versions, so that they
# don't pile up. (docker refuses to remove one that a container uses.)
drop_images() {
  local prefix=$1 ref
  shift
  while read -r ref; do
    [[ " $* " == *" ${ref##*:} "* ]] || docker rmi "$ref" >/dev/null 2>&1 || true
  done < <(docker images --filter "reference=$prefix/*" --format '{{.Repository}}:{{.Tag}}')
}

need() {
  if [[ $1 == required ]]; then required+=("$2 → $3"); else recommended+=("$2 → $3"); fi
}
# tiles_lack <file> <region box>: prints the file's box when it doesn't cover the region's. Both are
# west,south,east,north; a PMTiles v3 header has its own as four int32 (degrees × 10^7) at byte
# 102. Anything else (no such file, another format) prints nothing: the checks before are for that.
tiles_lack() {
  [[ -n $2 && -s $1 && $(head -c 8 "$1" | od -An -t x1 | tr -d ' \n') == 504d54696c657303 ]] || return 0
  od -An -v -t d4 -j 102 -N 16 "$1" | LC_ALL=C awk -v box="$2" '
    { split(box, r, ","); e = 0.001 # (rounding)
      for (i = 1; i <= 4; i++) b[i] = $i / 1e7
      if (b[1] > r[1] + e || b[2] > r[2] + e || b[3] < r[3] - e || b[4] < r[4] - e)
        printf "%g,%g,%g,%g", b[1], b[2], b[3], b[4] }'
}

# data_needs <data> <the new version's scripts/data> <geocoder image> <images …>: compares the data
# with what the new version needs, <images> being all that its compose files name. Sets
#   required     a service fails without it: don't switch
#   recommended  a feature is missing without it: switch, and say what to run
# Add a check here when a service starts to need new data (or data in a new format).
data_needs() {
  local DATA=$1 scripts=$2 geocoder=$3 img out region_box box overture names
  shift 3
  required=() recommended=()
  [[ -s $DATA/valhalla/valhalla_tiles.tar && -s $DATA/valhalla/traffic.tar ]] ||
    need required "the routing graph (data/valhalla/valhalla_tiles.tar, traffic.tar)" "scripts/data/update-region.sh"
  [[ -s $DATA/tiles/basemap.pmtiles ]] || need required "the basemap (data/tiles/basemap.pmtiles)" "scripts/data/download.sh tiles"
  [[ -d $DATA/transit/live ]] || need required "the timetables (data/transit/live)" "scripts/data/refresh-transit.sh"
  if [[ ! -f $DATA/geocoder/index/meta.json ]]; then
    need required "the search index (data/geocoder/index)" "scripts/data/import-geocoder.sh"
  # the new geocoder opens the index and searches it: a format it can't read shows here
  elif ! out=$(timeout 120 docker run --rm --network none --user "$(id -u):$(id -g)" --memory 3g \
    -v "$DATA/geocoder:/data:ro" "$geocoder" query --index /data/index "q=${HEALTH_QUERY:-Berlin}&limit=1" 2>&1) ||
    [[ $out != *'"features":[{'* ]]; then
    need required "a search index the new geocoder can read (it says: $(tail -n 1 <<<"$out"))" "scripts/data/import-geocoder.sh"
  fi
  # images only this host builds (MOTIS_IMAGE=localhost/…): no registry has them
  for img in "$@"; do
    [[ $img == localhost/* ]] || continue
    docker image inspect "$img" >/dev/null 2>&1 || need required "the image $img" "scripts/data/build-transit-motis.sh"
  done
  [[ -s $DATA/tiles/shields.pmtiles ]] ||
    need recommended "the road shields (data/tiles/shields.pmtiles; the map has none without)" "scripts/data/build-shields.sh"
  [[ -s $DATA/tiles/terrain.pmtiles ]] ||
    need recommended "the terrain (data/tiles/terrain.pmtiles: hillshade, heights)" "scripts/data/download.sh terrain"
  # The basemap and the terrain are cut to the region's box (regions.sh): files from before a
  # country was added still exist, but the map lacks its streets or hills.
  # With TILES_REGION the files follow an outline, not the box: not checked.
  region_box=$(
    # shellcheck source=/dev/null
    source "$scripts/regions.sh" 2>/dev/null && [[ -z ${TILES_REGION:-} ]] && echo "${TILES_BBOX:-}"
  ) || region_box=""
  box=$(tiles_lack "$DATA/tiles/basemap.pmtiles" "$region_box")
  [[ -z $box ]] ||
    need recommended "the basemap of the whole region (data/tiles/basemap.pmtiles covers $box, the region is $region_box)" "scripts/data/download.sh tiles"
  box=$(tiles_lack "$DATA/tiles/terrain.pmtiles" "$region_box")
  # (FORCE=1: the script keeps a file younger than 90 days, whatever it covers)
  [[ -z $box ]] ||
    need recommended "the terrain of the whole region (data/tiles/terrain.pmtiles covers $box, the region is $region_box)" "FORCE=1 scripts/data/download.sh terrain"
  [[ -s $DATA/tiles/carparks.json && -s $DATA/tiles/hiking-routes.json ]] ||
    need recommended "park-and-ride car parks and hiking routes (data/tiles/carparks.json, hiking-routes.json)" "scripts/data/build-overlays.sh"
  overture="$DATA/overture/search/places.jsonl"
  if [[ ! -s $overture ]]; then
    need recommended "the Overture places for search (data/overture/search/places.jsonl)" "scripts/data/build-overture.sh, then scripts/data/import-geocoder.sh"
  elif [[ $overture -nt $DATA/geocoder/index/meta.json ]]; then
    need recommended "the Overture places in the search index (places.jsonl is newer than the index)" "scripts/data/import-geocoder.sh"
  fi
  names="$DATA/worship/names/names.jsonl"
  if [[ ! -s $names ]]; then
    need recommended "the names for churches without one, for the map and search (data/worship/names/names.jsonl)" "scripts/data/build-worship-names.sh, then scripts/data/build-overlays.sh and scripts/data/import-geocoder.sh"
  elif [[ $names -nt $DATA/geocoder/index/meta.json ]]; then
    need recommended "the church names in the search index (names.jsonl is newer than the index)" "scripts/data/import-geocoder.sh"
  fi
}
