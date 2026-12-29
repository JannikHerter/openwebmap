#!/usr/bin/env bash
# The whole of OpenWebMap for one country on this machine, with one command: checks the machine,
# says what it will take, downloads and builds the country's data, starts the stack and checks
# that map, search, routing, traffic and place cards answer (docs/development.md#one-country).
#
#   scripts/quickstart.sh lu              Luxembourg, the smallest useful one
#   scripts/quickstart.sh lu --dry-run    only the checks and the sizes
#
#   --yes     don't ask before the download
#   --build   build our services' images from this checkout. Otherwise it takes the ones CI built
#             of the same code, and builds only when there are none (you changed a service)
#   --force   go on with too little disk or memory
#
# Countries: the ISO codes in scripts/data/regions.sh. Run it again after an error or a reboot: it
# goes on where it stopped, and only starts and checks the stack when everything is there. The
# data then stays as it is. For newer data: rm -r data/quickstart, and run it again.
#
# It stops before it changes anything when data/ holds another region, or belongs to another
# checkout (a git worktree's links), or when another checkout's stack runs on this machine.
#
# Left out to keep it small: timetables, hiking and cycling routes, Overture's places, address
# registers, the Android app's offline regions. Each has a script of its own, see the guide.
#
# Env: OWM_IMAGES (where CI's images are, default ghcr.io/jannikherter/openwebmap), QUICKSTART_RETRY_S
# (how long to wait before a failed step's second try, default 30)
set -euo pipefail
export LC_ALL=C

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
DATA="$ROOT/data"
STATE="$DATA/quickstart"
LOGS="$DATA/logs"
IMAGES="${OWM_IMAGES:-ghcr.io/jannikherter/openwebmap}"
# our services in the stack, without public transport (it needs timetables)
OURS=(valhalla geocoder traffic places)
COMPOSE=(docker compose -f "$ROOT/infra/docker-compose.yml")
GB=1000000000

usage() {
  sed -n '2,/^set -/{/^set -/d;s/^# \{0,1\}//;p}' "$0"
  exit "${1:-0}"
}
log() { echo "==> $*"; }
die() { printf 'quickstart: %s\n' "$@" >&2; exit 1; }

country="" dry=0 yes=0 build=0 force=0
for arg in "$@"; do
  case $arg in
    --dry-run) dry=1 ;;
    --yes) yes=1 ;;
    --build) build=1 ;;
    --force) force=1 ;;
    -h | --help) usage ;;
    -*) die "unknown option $arg (--help)" ;;
    *) [[ -z $country ]] || die "one country at a time (several: docs/development.md#first-time-setup)"
      country=${arg,,} ;;
  esac
done
[[ -n $country ]] || usage 64 >&2
[[ $country =~ ^[a-z]{2}$ ]] || die "$country isn't a country code like lu, si or be (scripts/data/regions.sh)"

# ---- what has to be installed ----
[[ "$(uname -sm)" == "Linux x86_64" ]] ||
  die "this needs Linux on x86-64 (here: $(uname -sm))." \
    "To work on the web app you need none of it: OWM_GATEWAY=https://openwebmap.org pnpm dev:web"
missing=()
for tool in docker node pnpm python3 curl git tar gzip; do
  command -v "$tool" >/dev/null || missing+=("$tool")
done
((${#missing[@]} == 0)) || die "not installed: ${missing[*]} (docs/development.md#prerequisites)"
(($(node -p 'process.versions.node.split(".")[0]') >= 24)) || die "Node $(node -v) is too old: 24 or newer"
docker compose version >/dev/null 2>&1 || die "Docker's Compose plugin is missing (docker compose version)"
docker_root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" ||
  die "Docker doesn't answer: is it running, and may you use it? (docker info)"

export OWM_COUNTRIES="$country"
# shellcheck source=data/regions.sh
source "$ROOT/scripts/data/regions.sh"

# ---- what must not be touched ----
problems=()
for d in "$DATA" "$DATA"/{osm,photon,tiles,geocoder,valhalla,valhalla-elevation}; do
  [[ ! -L $d ]] || problems+=("${d#"$ROOT/"} is a link to $(readlink "$d"): the data belongs to another checkout. Use a clone of its own")
done
if [[ -s $DATA/tiles/region.json ]] && ! grep -qF "\"countries\":[\"$country\"]" "$DATA/tiles/region.json"; then
  problems+=("data/ holds the map of other countries ($(sed 's/.*"countries":\[\([^]]*\)\].*/\1/; s/"//g' "$DATA/tiles/region.json")): move data/ away, or use a clone of its own")
elif [[ -s $DATA/valhalla/region.inputs ]]; then
  # (fewer files than the country has now are from before its islands came: only the steps run again)
  for file in $(<"$DATA/valhalla/region.inputs"); do
    [[ " ${GEOFABRIK_EXTRACTS[*]##*/} " != *" ${file%-latest.osm.pbf} "* ]] || continue
    problems+=("data/ holds the roads of other countries ($(<"$DATA/valhalla/region.inputs")): move data/ away, or use a clone of its own")
    break
  done
fi
mine=0
while IFS= read -r dir; do
  [[ -n $dir ]] || continue
  if [[ $dir -ef $ROOT/infra ]]; then mine=1; else
    problems+=("another checkout's stack is on this machine ($dir). Remove its containers first: docker compose -f $dir/docker-compose.yml down")
  fi
done < <(docker ps -a --filter label=com.docker.compose.project=openwebmap \
  --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)
if ((mine == 0)); then
  for port in 2322 8002 8080 8090 8091; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      problems+=("port $port is taken: stop what listens there")
    fi
  done
fi

((${#problems[@]} == 0)) || die "${problems[@]}"

# ---- which programs ----
osm_file="$DATA/valhalla/region.osm.pbf" ready=0
# what the roads and the maps are made for (islands far from the country came to some later)
roads_of="$country" map_of="$country${TILES_ISLANDS:+ $TILES_ISLANDS}"
((${#GEOFABRIK_EXTRACTS[@]} == 1)) || roads_of+=" ${GEOFABRIK_EXTRACTS[*]:1}"
# everything was built before, for the same area: this run starts it again
if [[ -s $STATE/routing && -s $osm_file && -s $STATE/terrain && $(<"$STATE/terrain") == "$map_of" ]]; then ready=1; fi

# shellcheck source=dev/lib/stack.sh
source "$ROOT/scripts/dev/lib/stack.sh"
# whether a commit's images are what this checkout would build
same_services() { git diff --quiet "$1" -- "${STACK_PATHS[@]}" apps/tiles 2>/dev/null; }
# The newest commit with such images. Nothing, when a service was changed here or CI has none (yet)
image_commit() {
  local commit out
  for commit in $(git rev-list --first-parent -n 40 HEAD); do
    same_services "$commit" || return 0
    # When Docker asks for a manifest list, it can print the single OCI image manifest
    # it got as an error. The tag exists. Leave the pull until after the disk check and confirmation.
    if out="$(docker manifest inspect "$IMAGES/tiles:$commit" 2>&1 >/dev/null)" ||
      [[ $out == "unsupported manifest format: "*"application/vnd.oci.image.manifest.v1+json"* ]]; then
      echo "$commit"
      return
    fi
    # (compiling them because the registry didn't answer would surprise)
    [[ $out =~ "manifest unknown"|"not found"|denied ]] ||
      die "can't ask for CI's images: ${out##*$'\n'}" "Try again later, or build them here: --build"
  done
}
# there, pull (CI's of $commit), kept (older than the checkout: they build no data, so that newer ones
# will) or compile
programs=compile commit=""
# (tiles is the last one that is pulled or built: when it is there, all are. Without a commit: built here)
have="$(docker image inspect --format "{{index .Config.Labels \"$STACK_LABEL\"}}" openwebmap/tiles:local 2>/dev/null || true)"
if ((build == 0)); then
  if [[ -n $have ]] && same_services "$have"; then
    programs=there
  else
    commit="$(image_commit)"
    if [[ -n $commit ]]; then
      programs=pull
    elif ((ready)) && docker image inspect openwebmap/{valhalla,geocoder,traffic,places,tiles}:local >/dev/null 2>&1; then
      programs=kept
    else
      log "no images of these services from CI: they are built here (10 to 30 min the first time)"
    fi
  fi
fi

# ---- how much ----
# the last answer's length (there are redirects before it)
remote_size() {
  curl -fsSIL --retry 3 --max-time 60 "$1" | tr -d '\r' |
    awk 'tolower($1) == "content-length:" { n = $2 } END { if (!n) exit 1; print n }'
}
gb() { awk -v b="$1" 'BEGIN { printf (b < 1e8 ? "%.2f" : "%.1f"), b / 1e9 }'; }
row() { printf '  %-42s %6s GB\n' "$1" "$(gb "$2")"; }

dump=${PHOTON_COUNTRIES[0]}
if ((ready)); then
  osm="$(stat -c %s "$osm_file")"
else
  log "sizes for ${country^^}"
  scripts/data/download.sh pmtiles
  osm=0
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do # (Spain has the Canaries in one of its own)
    size="$(remote_size "https://download.geofabrik.de/$extract-latest.osm.pbf" ||
      remote_size "https://download.openstreetmap.fr/extracts/$extract-latest.osm.pbf")" ||
      die "neither download.geofabrik.de nor its mirror answers: try again later"
    osm=$((osm + size))
  done
  photon="$(remote_size "https://download1.graphhopper.com/public/$dump/photon-dump-${dump##*/}-1.0-latest.jsonl.zst")" ||
    die "download1.graphhopper.com doesn't answer: try again later"
  area="$(tiles_area)"
  planet="https://build.protomaps.com/$(scripts/data/download.sh basemap-build)" &&
    basemap="$(extract_size "$planet" /dev/null "$area")" &&
    world="$(extract_size "$planet" /dev/null --maxzoom=8)" ||
    die "build.protomaps.com doesn't answer: try again later"
  terrain="$(extract_size https://download.mapterhorn.com/planet.pmtiles /dev/null "$area" --maxzoom=12)" ||
    die "download.mapterhorn.com doesn't answer: try again later"
  basemap="$(si_bytes "$basemap")" world="$(si_bytes "$world")" terrain="$(si_bytes "$terrain")"
  # Heights for the router: 26 MB per degree tile, less than half of that to download, wherever its
  # file has roads. That is more than the country when the file is a neighbour's too (Gibraltar: Spain's)
  elevation="$(awk -v extracts=" ${GEOFABRIK_EXTRACTS[*]##*/} " -v size=25934402 '
  function floor(x) { return x < int(x) ? int(x) - 1 : int(x) }
  { many = split($3, names, ","); sub(".*/", "", names[1]) } # (asia/armenia)
  NF == 5 && index(extracts, " " names[1] " ") {
    # (without the islands for Gibraltar: it only takes the first file of Spain)
    for (i = many < split(extracts, all, " ") + 1 ? split($5, boxes, ";") : split($5, boxes, ";") > 0; i; i--) {
      split(boxes[i], box, ",")
      for (x = floor(box[1]); x <= floor(box[3]); x++)
        for (y = floor(box[2]); y <= floor(box[4]); y++) tiles[x, y]
    }
  }
  END { for (t in tiles) n++; print n * size }' <<<"$EUROPE_TABLE")"
  images=$GB # (about, compressed)
  row "roads and places (OpenStreetMap)" "$osm"
  row "addresses for the search" "$photon"
  row "map" "$basemap"
  row "map of the world, less detailed" "$world"
  row "terrain" "$terrain"
  row "heights for the router" $((elevation * 4 / 10))
  row "programs (Docker images, packages)" "$images"
  row "to download" $((osm + photon + basemap + world + terrain + elevation * 4 / 10 + images))
fi

# Measured in .github/workflows/quickstart.yml (docs/development.md#one-country)
memory=$((4 * GB + osm * 2))
# the builds stay within that, less what the rest of the stack uses
build_memory=$(((memory - GB) / 1000000))m
threads=$(($(nproc) > 4 ? 4 : $(nproc)))
case $programs in
  pull) disk_images=$((3 * GB)) ;;
  compile) disk_images=$((8 * GB)) ;;
  *) disk_images=$GB ;;
esac
# (compiled by an earlier run, which stopped later on)
if [[ $programs == compile && -z $have ]] && docker image inspect openwebmap/tiles:local >/dev/null 2>&1; then disk_images=$GB; fi
if ((ready)); then
  disk_data=$GB memory=$GB
else
  # (the most is needed while the routing graph is built: its files and the roads were 7.7 times the
  # roads for Spain's file, when the second copy the map takes for a while is gone again)
  disk_data=$((osm * 8 + photon * 3 + basemap + world + terrain * 2 + elevation + GB / 2))
  # what an earlier run has done already needs no room again (all of it does for newer data)
  [[ ! -d $STATE ]] || disk_data=$((disk_data - $(du -sB1 "$DATA" | cut -f1)))
  ((disk_data > GB)) || disk_data=$GB
fi
avail() { df -B1 --output=avail "$1" 2>/dev/null | tail -n 1; }
short=()
fits() { # what, needed, where
  local free
  free="$(avail "$3")" || return 0 # (Docker's folder can be out of sight, in a virtual machine)
  row "disk for $1, $(gb "$free") GB free" "$2"
  ((free >= $2)) || short+=("not enough disk in $3: $(gb "$2") GB needed, $(gb "$free") GB free")
}
if [[ "$(df --output=source "$docker_root" 2>/dev/null)" == "$(df --output=source "$ROOT")" ]]; then
  fits "data and programs" $((disk_data + disk_images)) "$ROOT"
else
  fits data "$disk_data" "$ROOT"
  fits programs "$disk_images" "$docker_root"
fi
read -r total free < <(awk '/^MemTotal/ { t = $2 } /^MemAvailable/ { a = $2 } END { print t * 1024, a * 1024 }' /proc/meminfo)
row "memory, $(gb "$free") of $(gb "$total") GB free" "$memory"
if ((free < memory)); then
  short+=("not enough free memory: $(gb "$memory") GB needed, $(gb "$free") GB free$( ((total < memory)) || echo " (close other programs)")")
fi

if ((force)); then
  for s in "${short[@]}"; do echo "WARNING: $s"; done
else
  ((${#short[@]} == 0)) || die "${short[@]}" "(--force goes on anyway)"
fi
((dry == 0)) || exit 0
if ((yes == 0 && ready == 0)) && [[ -t 0 ]]; then
  read -r -p "Go on? [Y/n] " answer
  [[ ${answer,,} != n* ]] || exit 0
fi

# ---- the steps ----
# (Docker would make missing folders as root)
mkdir -p "$STATE" "$LOGS" "$DATA"/{osm,photon,tiles,geocoder,valhalla,valhalla-elevation,traffic,places-cache}
summary=()
run() { # name, command …
  local name=$1 started=$SECONDS code=0
  shift
  log "$(date +%H:%M:%S) $name (log: data/logs/quickstart-$name.log)"
  "$@" >"$LOGS/quickstart-$name.log" 2>&1 || code=$?
  if ((code)); then
    # many servers of others are asked, and one of them is often busy just then
    echo "    failed, trying once more in ${QUICKSTART_RETRY_S:-30} s"
    sleep "${QUICKSTART_RETRY_S:-30}"
    code=0
    "$@" >>"$LOGS/quickstart-$name.log" 2>&1 || code=$?
  fi
  if ((code)); then
    tail -n 25 "$LOGS/quickstart-$name.log" >&2
    die "$name failed ($code). The whole log: data/logs/quickstart-$name.log" \
      "Run the same command again to go on from here."
  fi
  summary+=("$(printf '%-9s %d:%02d min' "$name" $(((SECONDS - started) / 60)) $(((SECONDS - started) % 60)))")
}
# step <name> <key> <output> <command …>: not again while its key is the same and its output there
step() {
  local name=$1 key=$2 output=$3
  shift 3
  if [[ -e $output && -f $STATE/$name ]] && { [[ $programs == kept ]] || [[ $(<"$STATE/$name") == "$key" ]]; }; then
    log "$name: done already"
    return
  fi
  run "$name" "$@"
  echo "$key" >"$STATE/$name"
}
# what a step's result depends on: these files of the checkout, and when these inputs were made
key() { # paths … -- inputs …
  local paths=()
  while [[ $1 != -- ]]; do paths+=("$1"); shift; done
  shift
  { git ls-tree HEAD -- "${paths[@]}"; (($# == 0)) || stat -c '%Y %s' "$@"; } | cksum
}

pull_images() {
  local service
  for service in "${OURS[@]}" tiles; do
    docker pull -q "$IMAGES/$service:$1" || return 1
    # the names docker-compose.yml and the data scripts know. `docker compose build <service>`
    # replaces one by your own
    docker tag "$IMAGES/$service:$1" "openwebmap/$service:local"
  done
}
build_images() {
  local service
  # one after the other: two compilers at once take twice the memory
  for service in "${OURS[@]}"; do "${COMPOSE[@]}" build "$service" || return 1; done
  scripts/data/convert-tiles.sh --check
}
case $programs in
  there) log "programs: done already" ;;
  pull) run programs pull_images "$commit" ;;
  kept) log "programs: kept, although the services' code is another now. To build all, and their data: --build." \
    "Only traffic or places: docker compose -f infra/docker-compose.yml up -d --build <service>" ;;
  compile) run programs build_images ;;
esac

# Settings of the stack: compose reads them from infra/.env for every later command too
env_file="$ROOT/infra/.env"
setting() { # name, value: only when it isn't set yet
  grep -qs "^$1=" "$env_file" || echo "$1=$2" >>"$env_file"
}
if [[ ! -s $env_file ]]; then echo "# written by scripts/quickstart.sh" >"$env_file"; fi
[[ -z $(tail -c 1 "$env_file") ]] || echo >>"$env_file"
setting UID "$(id -u)"
setting GID "$(id -g)"
# traffic and places in containers too, instead of pnpm dev:traffic and dev:places
setting COMPOSE_PROFILES traffic,apps
setting TRAFFIC_UPSTREAM traffic:8090
setting PLACES_UPSTREAM places:8091

run packages pnpm install --frozen-lockfile
step fonts 1 "$DATA/assets/fonts" scripts/data/download.sh assets
step roads "$roads_of${CLOSED_STAMP:+ $CLOSED_STAMP}" "$osm_file" scripts/data/download.sh osm
step addresses "$country" "$DATA/photon/${dump##*/}.jsonl.zst" scripts/data/download.sh photon
# (a warning only: nobody's quickstart should wait for a publisher's server)
((ready)) && [[ -s $DATA/tiles/lez.geojson ]] || scripts/data/download.sh lez >"$LOGS/quickstart-zones.log" 2>&1 ||
  echo "WARNING: no low-emission zones (data/logs/quickstart-zones.log)"

export TILES_IMAGE=openwebmap/tiles:local
step map "$map_of $(key apps/tiles/keep.json apps/web/scripts/build-shield-tiles.ts --)" "$DATA/tiles/region.json" \
  scripts/data/download.sh tiles
step terrain "$map_of" "$DATA/tiles/terrain.pmtiles" scripts/data/download-terrain.sh

# Towns of the country to try search and routes with
photon_file="$DATA/photon/${dump##*/}.jsonl.zst"
find_towns() {
  # Only the lines with towns leave the container, and Docker keeps no log of them: the whole dump
  # as a container's output fills the disk (Belgium's took 15 GB)
  docker run --rm --log-driver none -v "$DATA/photon:/dumps:ro" --entrypoint bash openwebmap/geocoder:local \
    -c 'set -o pipefail; zstd -dc "$1" | grep "\"osm_key\":\"place\""' bash "/dumps/${photon_file##*/}" |
    python3 -I scripts/data/health-places.py "$country" >"$DATA/quickstart/towns.tsv" && [[ -s $DATA/quickstart/towns.tsv ]]
}
step towns "$country $(key scripts/data/health-places.py -- "$photon_file")" "$DATA/quickstart/towns.tsv" find_towns
mapfile -t towns <"$DATA/quickstart/towns.tsv"
export HEALTH_QUERY="${towns[0]%%$'\t'*}" HEALTH_FROM="${towns[0]#*$'\t'}"
export HEALTH_REVERSE="lat=${HEALTH_FROM%,*}&lon=${HEALTH_FROM#*,}"

facilities="$DATA/facilities/places.jsonl"
step facilities "$country $(key scripts/data/{build-facilities.sh,facilities.ts,extra-pois.ts,filter-layer.sh} -- "$osm_file")" "$facilities" \
  scripts/data/build-facilities.sh
step search "$country $(key apps/geocoder engine scripts/data/import-geocoder.sh -- "$photon_file" "$facilities")" "$DATA/geocoder/index" \
  env GEOCODER_IMAGE=openwebmap/geocoder:local GEOCODER_MEM_MB=1000 GEOCODER_THREADS="$threads" \
  GEOCODER_BUILD_MEMORY="$build_memory" scripts/data/import-geocoder.sh
# (upstream's builder: ours is for graphs larger than the memory, and takes minutes to compile)
step routing "$country $(key infra/valhalla scripts/data/build-routing.sh -- "$osm_file")" "$DATA/valhalla/valhalla_tiles.tar" \
  env VALHALLA_BUILD_IMAGE=upstream VALHALLA_IMAGE=openwebmap/valhalla:local VALHALLA_BUILD_THREADS="$threads" \
  VALHALLA_BUILD_MEMORY="$build_memory" scripts/data/build-routing.sh
run web pnpm --filter @openwebmap/web build

# ---- start ----
# All services but public transport's: also ones that are new in the compose file
mapfile -t services < <("${COMPOSE[@]}" --profile traffic --profile apps config --services | grep -vxE 'motis|transit|photon')
run start "${COMPOSE[@]}" --profile traffic --profile apps up -d "${services[@]}"

# ---- check ----
gateway=http://127.0.0.1:8080
# The second town: the first one there is a road to (not on another island), else a place 300 m on
scripts/dev/wait-http.sh http://127.0.0.1:8002/status --timeout 300 >/dev/null || die "the router doesn't start: docker logs openwebmap-valhalla-1"
HEALTH_TO="$(awk -F, '{ printf "%.5f,%s", $1 + 0.003, $2 }' <<<"$HEALTH_FROM")"
for town in "${towns[@]:1}"; do
  to=${town#*$'\t'}
  body="{\"locations\":[{\"lat\":${HEALTH_FROM%,*},\"lon\":${HEALTH_FROM#*,}},{\"lat\":${to%,*},\"lon\":${to#*,}}],\"costing\":\"auto\"}"
  if curl -fsS --max-time 20 -H 'content-type: application/json' -d "$body" http://127.0.0.1:8002/route 2>/dev/null | grep '"trip"' >/dev/null; then
    HEALTH_TO=$to
    break
  fi
done
export HEALTH_TO
log "checking the stack: a route, a search, traffic and place cards, as the web app asks for them"
OWM_STACK_NOTICE=0 OWM_GATEWAY_URL="$gateway" scripts/dev/wait-stack.sh "${services[@]}" --timeout 300 ||
  die "the stack doesn't answer as it should"
failed=()
check() { # what, regex, curl arguments …
  local answer
  if answer="$(curl -fsS --max-time 20 "${@:3}" 2>&1 | tr -d '\0')" && grep -qE -- "$2" <<<"$answer"; then
    echo "  ok    $1"
  else
    echo "  FAIL  $1"
    failed+=("$1")
  fi
}
check "the web app" '<title>' "$gateway/"
check "the map covers ${country^^}" "\"countries\":\\[\"$country\"\\]" "$gateway/tiles/region.json"
for f in basemap shields world-low terrain; do check "$f.pmtiles" '^PMTiles' -r 0-6 "$gateway/tiles/$f.pmtiles"; done
check "the map's font" . -r 0-99 "$gateway/map-assets/fonts/Noto%20Sans%20Regular/0-255.pbf"
((${#failed[@]} == 0)) || die "not everything works: ${failed[*]}"

echo
printf '  %s\n' "${summary[@]}"
cat <<END

OpenWebMap for ${country^^} runs:  http://localhost:8080/#map=12/${HEALTH_FROM/,//}

  work on the web app    pnpm dev:web      (with this stack behind it)
  stop, start again      pnpm infra:down   scripts/quickstart.sh $country
  before a data script   export OWM_COUNTRIES=$country
                         (without it they take all $(wc -w <<<"$SERVED") countries)

It doesn't have public transport. That and more: docs/development.md#one-country
END
