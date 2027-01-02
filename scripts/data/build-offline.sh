#!/usr/bin/env bash
# Builds the packages the Android app downloads for offline use, these files per region:
#
#   data/tiles/offline/<id>.<build>.pmtiles       the map of the region (cut from data/tiles/basemap.pmtiles)
#   data/tiles/offline/<id>.<build>.pois.pmtiles  the extra POIs of the region, the offices and
#                                                 healthcare places the basemap leaves out and the
#                                                 Overture places OSM lacks (cut from
#                                                 data/tiles/pois.pmtiles, build-overlays.sh)
#   data/tiles/offline/<id>.<build>.routing.tar.gz  Valhalla routing tiles (gzip members, ~42 %) that
#                                                 the app downloads and unpacks
#   data/tiles/offline/<id>.<build>.search.sqlite its search index (cut from data/geocoder/index
#                                                 by `geocoder offline`, with Wikipedia's short
#                                                 texts of its places; ADR 0014)
#   data/tiles/offline/<id>.<build>.json          what the build was cut with (name, box)
#   data/tiles/offline/regions.json               the list the app shows, with sizes and builds
#
# The maps and the routing files are recipes, not copies (ADR 0018, scripts/data/offline-virtual.py):
# `<file>.virtual` says which bytes of the main archives make the file, and the gateway has the
# places service assemble it on request, byte for byte the file. They cost a few hundred kB and
# a second or two per region. The archives they read are in data/tiles/offline/.sources: hard links
# to the maps, and the routing tiles, packed once per graph. After the monthly update renamed new
# archives into place, they stay for the builds still listed, until this script lists new builds
# and removes them. OFFLINE_FILES=1 writes the files
# themselves instead, as before (a gateway without the places service).
#
# <build> is the time of the build and a random part (20261128T130623Z3f9a1c0b: no two
# servers' builds share a name). A build's files never change: the app
# continues a download that was cut off by asking for the rest of the same file, which must
# not be another build's. A region's older builds are removed as soon as the list names its new
# one, right after it is built: a run that is cut leaves some regions new and the others as they were.
#
#   scripts/data/build-offline.sh              # all regions of offline-regions.tsv
#   scripts/data/build-offline.sh nederland    # only these
#   REGION="koeln	Köln	6.8,50.85,7.1,51.05" scripts/data/build-offline.sh koeln   # an extra one
#                                              # (it stays in the list on later runs; to
#                                              # drop a region, take it out of the tsv if it
#                                              # is there and delete its <id>.*.pmtiles*, the
#                                              # map or its recipe: the next run removes the rest)
#   SEARCH_ONLY=1 scripts/data/build-offline.sh   # only a search index for each listed build
#                                              # that has none (builds from before ADR 0014):
#                                              # cut with the build's own box and added to it,
#                                              # its map and routes stay; phones that have the
#                                              # region download only the index ("Update").
#                                              # Cut from today's search index: it can know
#                                              # places the build's older map doesn't show.
#                                              # A listed index is never cut again (its name
#                                              # is the build's): a new build replaces it
#   PACK_ONLY=1 scripts/data/build-offline.sh  # only the packed routing file of each listed
#                                              # build that has none (builds from before
#                                              # them), and the list names it: the app
#                                              # downloads that from then on; nothing else
#                                              # changes. A listed one is never packed again
#
# Run it after the map and the routing graph were (re)built: routing tiles belong to one
# build of the graph, and the app replaces a region whose build changed. The gateway
# serves them with the map, as /tiles/offline/ (data/tiles is its /tiles). Needs python3,
# Docker (the geocoder's image cuts the search index), the search index
# (scripts/data/import-geocoder.sh), and the routing graph as one archive
# (data/valhalla/valhalla_tiles.tar). The maps are on the file system of data/tiles/offline (for
# the hard links), the graph can be on another one (packed-files.sh).
#
# The Wikipedia texts are fetched through Wikimedia's APIs, one request at a time, and kept in
# data/offline-wiki/cache.sqlite: the first build of a large region takes hours (Baden-Württemberg:
# ~43,000 tagged places, ~2 h), later builds ask only for what is new or older than 90 days.
# Wikimedia asks for a User-Agent that says how to reach the operator: set WIKI_USER_AGENT
# (without one it allows 10 requests a minute, not 200, and the script keeps to that).
#
# Env: OFFLINE_SEARCH (the address of a release of .github/workflows/offline-search.yml,
#      https://github.com/<owner>/<repo>/releases/download/offline-data-…: takes the search files, texts
#      included, from there instead of cutting them, which reads most of the live search index here.
#      Empty: cuts them. On a box running CI's images it has to be set, to one or the other),
#      CUT_MEMORY (2g: what cutting a search file may use, its part of the page cache included),
#      GEOCODER_IMAGE (an image with the `geocoder offline` command; default: the one in
#      infra/.env (OWM_IMAGES/geocoder:OWM_VERSION) on a box running CI's images, else built
#      from infra/geocoder/Dockerfile as openwebmap/geocoder:local), OFFLINE_WIKI=cached (only the
#      texts the cache has, nothing is fetched: regions built before keep theirs, new ones may have
#      none yet) or 0 (search files without texts),
#      OFFLINE_OUT (another folder than data/tiles/offline, e.g. to try it), PACK_JOBS (processes
#      that pack the routing tiles; default half the processors), OFFLINE_FILES=1 (files, not
#      recipes), DISK_MARGIN_GB (free disk that has to stay: stops before a region that needs it),
#      VALHALLA_TILES_TAR, BASEMAP and POIS (other archives), MAP_MAXZOOM,
#      OFFLINE_LIMIT_SPEEDS=1 (a graph with speeds from the limits may go to the phones, valhalla-build/README.md).
set -euo pipefail
# OFFLINE_ROOT selects the checkout holding the data and the geocoder image
# settings. Always read the region list and helper scripts beside this script.
scripts="$(cd "$(dirname "$0")" && pwd)"
cd "${OFFLINE_ROOT:-$scripts/../..}"

OUT="${OFFLINE_OUT:-data/tiles/offline}"
BASEMAP="${BASEMAP:-data/tiles/basemap.pmtiles}"
# (without it, as on a server whose overlays are older than it: builds without their POIs)
POIS="${POIS:-data/tiles/pois.pmtiles}"
# Valhalla's routing tiles: the archive Valhalla serves from
TILES_TAR="${VALHALLA_TILES_TAR:-data/valhalla/valhalla_tiles.tar}"
OFFLINE_FILES="${OFFLINE_FILES:-0}"
OFFLINE_WIKI="${OFFLINE_WIKI:-1}"
[[ $OFFLINE_WIKI == [01] || $OFFLINE_WIKI == cached ]] || { echo "OFFLINE_WIKI is 1, cached or 0, not $OFFLINE_WIKI" >&2; exit 1; }
[[ $OFFLINE_WIKI != cached || -n ${OFFLINE_SEARCH:-} || -s data/offline-wiki/cache.sqlite ]] || { echo "OFFLINE_WIKI=cached: no data/offline-wiki/cache.sqlite" >&2; exit 1; }
# the map's detail offline: one zoom below the server's (MapLibre enlarges it), which
# roughly halves the download
MAP_MAXZOOM="${MAP_MAXZOOM:-14}"
# the extra POIs are only in z15 (build-overlays.sh), and small: 15.8 MB for Nordrhein-Westfalen
# (2.5 MB of them OSM's, the rest the Overture places)
POIS_MAXZOOM=15

SEARCH_ONLY="${SEARCH_ONLY:-0}"
if [[ -z ${OFFLINE_SEARCH+set} && $SEARCH_ONLY == 0 && ${PACK_ONLY:-0} == 0 ]] && grep -qs '^OWM_IMAGES=.' infra/.env; then
  echo "OFFLINE_SEARCH says where the search files come from: https://github.com/<owner>/<repo>/releases/download/offline-data-… (offline-search.yml makes them), or OFFLINE_SEARCH= cuts them on this server, which slows the live search down for hours" >&2
  exit 1
fi
OFFLINE_SEARCH="${OFFLINE_SEARCH:-}"
[[ -z $OFFLINE_SEARCH || $SEARCH_ONLY == 0 ]] || { echo "SEARCH_ONLY cuts the search files: not with OFFLINE_SEARCH" >&2; exit 1; }
PACK_ONLY="${PACK_ONLY:-0}"
# Serialize builds before checking the source files. A data swap can use
# the same lock to keep the inputs stable through publication.
mkdir -p "$OUT"
exec 9>"$OUT/.build.lock"
flock -n 9 || { echo "waiting for a running offline build or data swap in $OUT" >&2; flock 9; }
# packs a build's routing tiles beside them, at a low priority (on a serving box the live
# services come first)
pack_routing() { # tar output
  nice -n 10 python3 "$scripts/pack-routing.py" "$1" "$2.part"
  mv "$2.part" "$2"
}
if [[ $PACK_ONLY != 0 ]]; then
  [[ $SEARCH_ONLY == 0 ]] || { echo "PACK_ONLY and SEARCH_ONLY: one at a time" >&2; exit 1; }
  [[ -s $OUT/regions.json ]] || { echo "no $OUT/regions.json: build the regions first" >&2; exit 1; }
  rm -f "$OUT"/*.routing.tar.gz.part
  # each listed build (of the regions asked for) with its tar and without a packed one, that
  # never had one listed (a listed one's bytes are on phones and in their notes under its name)
  python3 - "$OUT" "$@" <<'PY' >"$OUT/.pack-only.part"
import json, os, sys
out, wanted = sys.argv[1], set(sys.argv[2:])
for r in json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]:
    files = f"{out}/{r['id']}.{r['built']}"
    if (not wanted or r["id"] in wanted) and "routingGzBytes" not in r and os.path.isfile(f"{files}.routing.tar") and not os.path.isfile(f"{files}.routing.tar.gz"):
        print(f"{r['id']}\t{r['built']}")
PY
  while IFS=$'\t' read -r id build; do
    [[ -z $id ]] && continue
    [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ && $build =~ ^[0-9A-Za-z]+$ ]] || { echo "not a region build: $id.$build" >&2; exit 1; }
    echo "==> $id, packed routing tiles for build $build"
    pack_routing "$OUT/$id.$build.routing.tar" "$OUT/$id.$build.routing.tar.gz"
  done <"$OUT/.pack-only.part"
  rm -f "$OUT/.pack-only.part"
  # Add newly packed files. A published download that disappeared needs a new build.
  python3 - "$OUT" <<'PY'
import json, os, sys
out = sys.argv[1]
listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))
def fsize(path):
    # a file, or its recipe (offline-virtual.py: the size is in its first line)
    if os.path.isfile(path):
        return os.path.getsize(path)
    if os.path.isfile(path + ".virtual"):
        with open(path + ".virtual", "rb") as f:
            return json.loads(f.readline())["size"]
    return None
for r in listed["regions"]:
    gz = fsize(f"{out}/{r['id']}.{r['built']}.routing.tar.gz")
    if gz is not None:
        r["routingGzBytes"] = gz
    elif "routingGzBytes" in r:
        sys.exit(f"{r['id']}: missing packed routing tiles — rebuild the region")
tmp = f"{out}/regions.json.part"
json.dump(listed, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
print(f"==> {sum('routingGzBytes' in r for r in listed['regions'])} of {len(listed['regions'])} region(s) with packed routing tiles in {out}/regions.json")
PY
  exit 0
fi
if [[ $SEARCH_ONLY == 0 ]]; then
  [[ -s $BASEMAP ]] || { echo "no $BASEMAP: build the map first (scripts/data/download.sh)" >&2; exit 1; }
  [[ -s $TILES_TAR ]] || { echo "no $TILES_TAR: build the routing graph first (scripts/data/build-routing.sh)" >&2; exit 1; }
  # Android apps up to 0.9.0 leave the motorway on eco trips without a connection once the graph has it faster
  # than 100 km/h (infra/valhalla/speed-penalty.patch), and they read the same list as newer ones.
  if [[ ${OFFLINE_LIMIT_SPEEDS:-0} != 1 ]] && grep -qs '"owm_limit_speeds": true' "$(dirname "$TILES_TAR")/valhalla.json"; then
    echo "This routing graph waits until version 0.10.0 of the Android app has been out for 30 days: older ones plan long detours with it. The regions stay as they are, with the graph before. Then: OFFLINE_LIMIT_SPEEDS=1 and the same command again" >&2
    exit 1
  fi
fi
[[ -s data/geocoder/index/meta.json ]] || { echo "no data/geocoder/index: build the search index first (scripts/data/import-geocoder.sh)" >&2; exit 1; }
# the tool that cuts the search index, unless one is given: on a box running CI's images
# (infra/.env: OWM_IMAGES, OWM_VERSION) the geocoder image it serves with, as compose picks it;
# otherwise the geocoder of this checkout (cached by Docker)
if [[ -z $OFFLINE_SEARCH && -z ${GEOCODER_IMAGE:-} && -f infra/.env ]]; then
  images="$(sed -n 's/^OWM_IMAGES=//p' infra/.env | tail -n 1 | tr -d "\"'")"
  version="$(sed -n 's/^OWM_VERSION=//p' infra/.env | tail -n 1 | tr -d "\"'")"
  [[ -n $images && -n $version ]] && GEOCODER_IMAGE="$images/geocoder:$version"
fi
if [[ -z $OFFLINE_SEARCH && -z ${GEOCODER_IMAGE:-} ]]; then
  GEOCODER_IMAGE=openwebmap/geocoder:local
  docker build -q -t "$GEOCODER_IMAGE" -f infra/geocoder/Dockerfile . >/dev/null
fi
# The map and graph get hard links below. The geocoder image opens the
# directory afresh for each region. Detect a swap even on an older host.
search_source() { stat -Lc '%d:%i:%s:%y' data/geocoder/index/meta.json; }
search_start=$(search_source)
check_search_source() {
  if [[ $(search_source) != "$search_start" ]]; then
    echo "the serving search index changed during the offline build — run it again" >&2
    exit 1
  fi
}
# what a run cut short left half written (no other run is writing now; a search-only run
# writes only search indexes)
clean_up() {
  if [[ $SEARCH_ONLY == 0 ]]; then
    rm -f "$OUT"/*.part "$OUT"/.sources/*.part
  else
    rm -f "$OUT"/*.search.sqlite.part
  fi
}
[[ $SEARCH_ONLY == 0 ]] || clean_up # (else below, once it is sure that there is something to do)

# the search index of a region's build: cut from the geocoder's, then the texts of its places added
cut_search() { # id build bbox
  local listed
  check_search_source
  # a low CPU weight: on a serving box the live services come first (only when CPU is short)
  docker run --rm --cpu-shares 256 --memory "${CUT_MEMORY:-2g}" --memory-swap "${CUT_MEMORY:-2g}" --user "$(id -u):$(id -g)" -v "$PWD/data/geocoder/index:/index:ro" -v "$(realpath "$OUT"):/out" \
    "$GEOCODER_IMAGE" offline --index /index --bbox "$3" --region "$1" --out "/out/$1.$2.search.sqlite.part"
  check_search_source
  # A newer region list can reach an older geocoder on the serve host. Fail
  # before fetching texts or publishing a build without all its search data.
  python3 -I "$scripts/offline-virtual.py" check-search "$OUT/$1.$2.search.sqlite.part" "$1" "$3"
  case "$OFFLINE_WIKI" in
    1) python3 "$scripts/offline-wiki-texts.py" "$OUT/$1.$2.search.sqlite.part" ;;
    cached)
      # (not with clearly fewer texts than the region people can download today)
      listed=$(python3 -I - "$OUT" "$1" <<'PY'
import json, os, sys
out, rid = sys.argv[1:]
if os.path.isfile(f"{out}/regions.json"):
    for r in json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]:
        f = f"{out}/{rid}.{r['built']}.search.sqlite"
        if r["id"] == rid and "searchBytes" in r and os.path.isfile(f):
            print(f)
PY
      )
      python3 "$scripts/offline-wiki-texts.py" "$OUT/$1.$2.search.sqlite.part" --cached-only ${listed:+--listed "$listed"}
      ;;
  esac
  mv "$OUT/$1.$2.search.sqlite.part" "$OUT/$1.$2.search.sqlite"
}

# the search file of a region's build out of the release OFFLINE_SEARCH, checked
take_search() { # id build bbox
  local file="$OUT/$1.$2.search.sqlite" size sum attempt
  read -r size sum < <(awk -F'\t' -v id="$1" '$1 == id { print $2, $3 }' <<<"$search_files")
  # (not curl's --retry: that begins at the start again. A dropped connection goes on where it was)
  for attempt in {1..8}; do
    nice -n 10 curl -fsSL --connect-timeout 30 --speed-limit 50000 --speed-time 60 -C - \
      -o "$file.part" "$OFFLINE_SEARCH/$1.search.sqlite" && break
    ((attempt < 8)) || { echo "$1: the search file can't be downloaded" >&2; exit 1; }
    sleep "${RETRY_S:-$((attempt * 5))}"
  done
  [[ $(stat -c %s "$file.part") == "$size" && $(sha256sum <"$file.part") == "$sum  -" ]] ||
    { echo "$1: the downloaded search file differs from its checksum" >&2; exit 1; }
  python3 -I "$scripts/offline-virtual.py" check-search "$file.part" "$1" "$3"
  sync "$file.part"
  check_search_source
  mv "$file.part" "$file"
}

# the regions of the countries we serve, on the map that is live here: one from before the islands
# came has none
if [[ -z ${REGION_ISLANDS+set} && -s data/tiles/region.json ]]; then
  REGION_ISLANDS="$(python3 -I -c 'import json, sys
print(";".join(",".join(map(str, box)) for box in json.load(open(sys.argv[1])).get("islands", [])))' data/tiles/region.json)"
fi
regions=$(
  # shellcheck source=regions.sh
  source "$scripts/regions.sh"
  offline_regions "$scripts/offline-regions.tsv"
)
if [[ -n ${REGION:-} ]]; then
  # one entry per region: a second one of an id would be built and listed twice
  if awk -F'\t' -v id="${REGION%%$'\t'*}" '$1 == id { found = 1 } END { exit !found }' <<<"$regions"; then
    echo "REGION: ${REGION%%$'\t'*} is in scripts/data/offline-regions.tsv already (build it by its id)" >&2
    exit 1
  fi
  regions+=$'\n'"$REGION"
fi

if [[ $SEARCH_ONLY != 0 ]]; then
  # each listed build (of the regions asked for) without its index, with the box it was cut with
  python3 -I - "$scripts/offline-virtual.py" "$OUT" "$@" <<'PY' >"$OUT/.search-only.part"
import json, os, runpy, sys
fmt = runpy.run_path(sys.argv[1])["search_format"]
out, wanted = sys.argv[2], set(sys.argv[3:])
try:
    listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]
except (OSError, ValueError, KeyError):
    sys.exit(f"no {out}/regions.json: build the regions first")
for r in listed:
    if wanted and r["id"] not in wanted:
        continue
    se = f"{out}/{r['id']}.{r['built']}.search.sqlite"
    # An interrupted build can leave an index the catalogue never offered.
    # Reuse a complete one and recut a damaged one under this unpublished name.
    if os.path.isfile(se) and ("searchBytes" in r or fmt(se, r["id"], r["bbox"]) == 2):
        continue
    # one the list advertised once is never cut again under its name: a phone resumes a cut-off
    # download with the rest of the same file, and one that has it would never get the new one
    if "searchBytes" in r:
        print(f"{r['id']}: its listed search index of build {r['built']} is gone; build the region anew", file=sys.stderr)
        continue
    try:
        bbox = json.load(open(f"{out}/{r['id']}.{r['built']}.json", encoding="utf-8"))["bbox"]
    except (OSError, ValueError, KeyError):
        bbox = r["bbox"]
    print("\t".join([r["id"], r["built"], ",".join(str(v) for v in bbox)]))
PY
  while IFS=$'\t' read -r id build bbox; do
    [[ -z $id ]] && continue
    [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ && $build =~ ^[0-9A-Za-z]+$ ]] || { echo "not a region build: $id.$build" >&2; exit 1; }
    echo "==> $id ($bbox), search index for build $build"
    cut_search "$id" "$build" "$bbox"
  done <"$OUT/.search-only.part"
  rm -f "$OUT/.search-only.part"
  # the list as it was, its builds' indexes added: no other build is published and nothing is
  # removed (a newer build on disk that a run cut short never listed stays unlisted)
  python3 -I - "$scripts/offline-virtual.py" "$OUT" <<'PY'
import json, os, runpy, sys
fmt = runpy.run_path(sys.argv[1])["search_format"]
out = sys.argv[2]
listed = json.load(open(f"{out}/regions.json", encoding="utf-8"))
added, gone, changed = 0, [], []
for r in listed["regions"]:
    se = f"{out}/{r['id']}.{r['built']}.search.sqlite"
    if "searchBytes" in r and not os.path.isfile(se):
        gone.append(r["id"])
    elif "searchBytes" in r and (os.path.getsize(se) != r["searchBytes"] or fmt(se) != r.get("searchFormat")):
        # another file under a listed name: a phone resuming its download would join the two
        changed.append(r["id"])
    if os.path.isfile(se) and "searchBytes" not in r:
        f = fmt(se, r["id"], r["bbox"])
        if f != 2:
            # no index: not listed
            changed.append(r["id"])
            continue
        r["searchBytes"], r["searchFormat"] = os.path.getsize(se), f
        added += 1
tmp = f"{out}/regions.json.part"
json.dump(listed, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
print(f"==> {added} search index(es) added to {out}/regions.json")
# a listed index that is gone: every download of its region fails until it is built anew
if gone or changed:
    sys.exit("listed search indexes missing or changed (build these regions anew): " + " ".join(gone + changed))
PY
  exit 0
fi

# DISK_MARGIN_GB: stops before what could leave less than that free
room_for() { # <bytes> <what>
  local free
  [[ -n ${DISK_MARGIN_GB:-} ]] || return 0
  free="$(df -B1 --output=avail "$OUT" | tail -n 1)"
  ((free >= $1 + DISK_MARGIN_GB * 1000000000)) || {
    echo "not enough disk for $2: about $(($1 / 1000000)) MB, $((free / 1000000)) MB free, of which $DISK_MARGIN_GB GB stay free. The regions listed so far stay" >&2
    exit 1
  }
}
# <region>: its files now, those that are no recipes (nearly all of it is the search file)
region_bytes() {
  find -H "$OUT" -maxdepth 1 -type f -name "$1.*" -printf '%s\n' | awk '{ n += $1 } END { printf "%.0f", n }'
}

# (before any work: are there files for all regions, cut from the index that is live here?)
search_files=""
if [[ -n $OFFLINE_SEARCH ]]; then
  for id in "$@"; do
    cut -f1 <<<"$regions" | grep -xF -- "$id" >/dev/null || { echo "no such region: $id" >&2; exit 1; }
  done
  wanted="$(awk -F'\t' -v asked=" $* " 'NF && (asked ~ /^ *$/ || index(asked, " " $1 " ")) { print $1 "\t" $3 }' <<<"$regions")"
  search_files="$(python3 -I "$scripts/offline-search-files.py" offered "$OFFLINE_SEARCH" data/geocoder/index/meta.json "$wanted")"
fi
clean_up

# the main archives the builds are cut from, named after their size and time (the same name for
# the same archive): the maps linked, the routing graph's tiles packed once
ROUTING_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 "$scripts/offline-virtual.py" source "$TILES_TAR" "$OUT/.sources" routing)
MAP_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 "$scripts/offline-virtual.py" source "$BASEMAP" "$OUT/.sources" map)
POIS_SRC=""
[[ -s $POIS ]] && POIS_SRC=$(OFFLINE_FILES=$OFFLINE_FILES python3 "$scripts/offline-virtual.py" source "$POIS" "$OUT/.sources" pois)
# (files, not recipes: each region's tar is packed by itself below, as before the recipes;
# packing the whole graph first would cost one region's build its 2.9 GB and 15 minutes)
if [[ $OFFLINE_FILES == 0 ]] && [[ ! -s $ROUTING_SRC.packed || ! -s $ROUTING_SRC.packed.idx ]]; then
  echo "==> packing the routing tiles of $(basename "$ROUTING_SRC") once for all regions"
  # (Europe's packed to 37 %)
  room_for $(($(stat -Lc %s "$TILES_TAR") * 40 / 100)) "the packed routing tiles"
  nice -n 10 python3 "$scripts/offline-virtual.py" store "$TILES_TAR" "$ROUTING_SRC"
fi
export ROUTING_SRC MAP_SRC POIS_SRC

# the list for the app: the newest complete build of each region, how large, and from when;
# then away with the builds it no longer names. With a region: only its entry and its older builds
# (each region as soon as it is built, so that its old and new search file are there twice, not
# those of all regions). Without: the whole list, and the archives no listed build reads.
# (the archives of this run stay, also when no build was made of them; with
# OFFLINE_FILES=1 nothing needs them)
keep_sources=("$ROUTING_SRC" "$MAP_SRC" ${POIS_SRC:+"$POIS_SRC"})
[[ $OFFLINE_FILES == 0 ]] || keep_sources=()
publish() { # <region or ""> <the builds of this run>
  python3 -I - "$scripts/offline-virtual.py" "$scripts/offline-regions.tsv" "$OUT" "$regions" "$1" "$2" "${keep_sources[@]}" <<'PY'
import glob, json, os, re, runpy, sys
fmt = runpy.run_path(sys.argv[1])["search_format"]
table, out, definitions, only, completed, *sources_now = sys.argv[2:]
current = dict(pair.split(".", 1) for pair in completed.split())
def fsize(path):
    # a file, or its recipe (offline-virtual.py: the size is in its first line)
    if os.path.isfile(path):
        return os.path.getsize(path)
    if os.path.isfile(path + ".virtual"):
        with open(path + ".virtual", "rb") as f:
            return json.loads(f.readline())["size"]
    return None
lines = definitions.splitlines()
# a region built with REGION=… on an earlier run stays in the list as long as its files do
try:
    before = json.load(open(f"{out}/regions.json", encoding="utf-8"))["regions"]
except (OSError, ValueError, KeyError):
    before = None
# (no list to add to: all regions from what is on the disk, as without a region)
alone = only and before is not None
before = before or []
named = {line.split("\t")[0] for line in lines}
# (one of the table's isn't such an extra: the map here has it no more, after going back to an older
# one. Its files read the newer map and graph, which would stay on the disk for them)
with open(table, encoding="utf-8") as f:
    named |= {line.split("\t")[0] for line in f}
# what the list said of each build: a build's box and name are those it was cut with, also
# when offline-regions.tsv has been edited since (only a new build takes the new box)
said = {(r["id"], r["built"]): r for r in before}
lines += ["\t".join([r["id"], r["name"], ",".join(str(v) for v in r["bbox"])]) for r in before if r["id"] not in named]
regions, keep, gone = [], {"regions.json"}, []
def refuse(problem):
    # (of another region than the one just built, when the list got lost: a build of its own comes)
    if not only or rid == only:
        sys.exit(f"{problem} — keeping the previous catalogue")
    print(f"{problem} — not listed", file=sys.stderr)
for line in lines:
    rid, name, bbox = line.split("\t")[:3]
    if alone and rid != only:
        regions += [r for r in before if r["id"] == rid]
        continue
    # Check the exact output from this run. A clock adjustment or a second
    # build in the same second can put a stale build last in filename order.
    builds = [current[rid]] if rid in current else sorted(
        {
            m.group(1)
            for m in (re.fullmatch(re.escape(rid) + r"\.([0-9A-Za-z]+)\.pmtiles(\.virtual)?", os.path.basename(p)) for p in glob.glob(f"{out}/{rid}.*.pmtiles*"))
            if m
        }
    )
    # the newest build that says what it was cut with (its own record, or an earlier list's
    # entry of it); one without either (of a run cut short) is not published
    def cut_with(build):
        try:
            meta = json.load(open(f"{out}/{rid}.{build}.json", encoding="utf-8"))
            if "name" in meta and "bbox" in meta:
                return meta
        except (OSError, ValueError):
            pass
        return said.get((rid, build))
    known = [(b, cut_with(b)) for b in builds]
    known = [(b, m) for b, m in known if m]
    if not known:
        if rid in current:
            sys.exit(f"{rid}: missing metadata for {current[rid]} — keeping the previous catalogue")
        continue
    build, meta = known[-1]
    pm, rt, se = f"{out}/{rid}.{build}.pmtiles", f"{out}/{rid}.{build}.routing.tar", f"{out}/{rid}.{build}.search.sqlite"
    po = f"{out}/{rid}.{build}.pois.pmtiles"
    for f in (pm, po, rt, rt + ".gz"):
        keep |= {os.path.basename(f), os.path.basename(f) + ".virtual"}
    keep |= {os.path.basename(se), f"{rid}.{build}.json"}
    entry = {
        "id": rid,
        "name": meta["name"],
        "bbox": meta["bbox"],
        "mapBytes": fsize(pm),
        # Previous builds record this size only in the plain tar or its recipe.
        "routingBytes": meta.get("routingBytes") or fsize(rt),
        "built": build,
    }
    if meta.get("country"):
        entry["country"] = meta["country"]
    # its extra POIs (a build from before them, or of a server without them, has none)
    poi_bytes = fsize(po)
    if poi_bytes is not None:
        entry["poisBytes"] = poi_bytes
    # Only a build from before packing can still offer a static tar alone.
    earlier = said.get((rid, build), {})
    gz = fsize(rt + ".gz")
    if not entry["routingBytes"] or ("routingGzBytes" in earlier and earlier["routingGzBytes"] != gz):
        refuse(f"{rid}: missing or changed routing tiles in {build}")
        continue
    if gz:
        entry["routingGzBytes"] = gz
    elif not os.path.isfile(rt):
        refuse(f"{rid}: missing packed routing tiles in {build}")
        continue
    # its search index (a build from before them has none): the app downloads it when it reads its format
    if (meta.get("pois") and not poi_bytes) or ("poisBytes" in earlier and earlier["poisBytes"] != poi_bytes):
        refuse(f"{rid}: missing or changed POI tiles in {build}")
        continue
    f = None
    if os.path.isfile(se):
        f = fmt(se) if "searchBytes" in earlier else fmt(se, rid, meta["bbox"])
    if not earlier and (f != 2 or not all(entry.get(k) for k in ("mapBytes", "routingBytes", "routingGzBytes"))):
        refuse(f"{rid}: incomplete offline build {build}")
        continue
    if "searchBytes" in earlier and (f is None or os.path.getsize(se) != earlier["searchBytes"] or f != earlier.get("searchFormat")):
        # listed once, gone or another file now: still listed as it was (a listed file never
        # changes under its name, see SEARCH_ONLY), and this run fails until the region is
        # built anew
        entry["searchBytes"], entry["searchFormat"] = earlier["searchBytes"], earlier["searchFormat"]
        gone.append(rid)
    elif os.path.isfile(se):
        if f is None:
            # no index: the build without one, and this run fails
            gone.append(rid)
        else:
            entry["searchBytes"], entry["searchFormat"] = os.path.getsize(se), f
    regions.append(entry)
tmp = f"{out}/regions.json.part"
json.dump({"regions": regions}, open(tmp, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
os.replace(tmp, f"{out}/regions.json")
removed = 0
ours = re.compile(r"[a-z0-9][a-z0-9-]*(\.[0-9A-Za-z]+)?\.(pmtiles|pois\.pmtiles|routing\.tar|routing\.tar\.gz|search\.sqlite|json)(\.virtual)?")
for path in glob.glob(f"{out}/*"):
    name = os.path.basename(path)
    if only and not name.startswith(only + "."):
        continue
    if os.path.isfile(path) and ours.fullmatch(name) and name not in keep:
        os.remove(path)
        removed += 1
if only:
    if gone:
        sys.exit(f"{only}: its new search index is missing or damaged")
    print(f"    listed, {removed} older file(s) removed")
    sys.exit()
# the main archives no listed build is cut from any more (an older graph or map, kept for the
# builds of before: they go now, and their space with them); those of this run stay
used = {os.path.abspath(p) for p in sources_now if p.endswith(".pmtiles")}
for name in keep:
    if name.endswith(".virtual") and os.path.isfile(f"{out}/{name}"):
        with open(f"{out}/{name}", "rb") as f:
            used |= {os.path.abspath(os.path.join(out, s["path"])) for s in json.loads(f.readline())["sources"]}
# (a store is the graph's name and .packed, with its index beside it. The graph itself is only
# needed by recipes from before they read the store: without them its hard link goes, which would
# keep the old graph on the disk after the next swap)
used |= {os.path.abspath(p) + ".packed" for p in sources_now if not p.endswith(".pmtiles")}
used |= {p + ".idx" for p in used}
for path in glob.glob(f"{out}/.sources/*"):
    if os.path.abspath(path) not in used:
        os.remove(path)
        removed += 1
print(f"==> {len(regions)} region(s) in {out}/regions.json" + (f", {removed} older file(s) removed" if removed else ""))
if gone:
    sys.exit("listed search indexes missing or changed (build these regions anew): " + " ".join(gone))
PY
}

completed=()
while IFS=$'\t' read -r id name bbox country; do
  [[ -z $id ]] && continue
  if (($# > 0)) && [[ ! " $* " == *" $id "* ]]; then continue; fi
  [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || { echo "not a region id: $id" >&2; exit 1; }
  # the time and a random part: two servers' builds of one second are never of one name (the
  # app takes files of the name it is downloading as that build's)
  # (what it has now stays until the new build is listed. Three times: adding the texts rewrites
  # the search file through a copy)
  # (OFFLINE_FILES=1: the map and routes are files too, about as large as those there now)
  if [[ -n $OFFLINE_SEARCH ]]; then
    size="$(awk -F'\t' -v id="$id" '$1 == id { print $2 }' <<<"$search_files")"
    [[ $OFFLINE_FILES == 0 ]] || size=$((size + $(region_bytes "$id")))
    room_for "$size" "$id"
  else room_for $(($(region_bytes "$id") * 3)) "$id"; fi
  build=$(date -u +%Y%m%dT%H%M%SZ)$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
  echo "==> $id ($name, $bbox), build $build"
  # the routing tiles first (as recipes, see above): the build counts once its map is there
  files="$OUT/$id.$build"
  if [[ $OFFLINE_FILES == 0 ]]; then
    routing_bytes=$(python3 "$scripts/offline-virtual.py" packed "$ROUTING_SRC" "$bbox" "$files.routing.tar.gz.virtual")
  else
    python3 "$scripts/offline-virtual.py" routing "$ROUTING_SRC" "$bbox" "$files.routing.tar.virtual.part"
    # The previous build no longer includes the temporary tar. Allow room for it and
    # the packed download together before writing either one.
    routing_bytes=$(python3 "$scripts/offline-virtual.py" size "$files.routing.tar.virtual.part")
    room_for $((2 * routing_bytes)) "$id"
    nice -n 10 python3 "$scripts/offline-virtual.py" write "$files.routing.tar.virtual.part" "$files.routing.tar.part"
    pack_routing "$files.routing.tar.part" "$files.routing.tar.gz"
    rm "$files.routing.tar.virtual.part" "$files.routing.tar.part"
  fi
  if [[ -n $OFFLINE_SEARCH ]]; then take_search "$id" "$build" "$bbox"; else cut_search "$id" "$build" "$bbox"; fi
  with_pois=0
  if [[ -n $POIS_SRC ]]; then
    python3 "$scripts/offline-virtual.py" pois "$POIS_SRC" "$bbox" "$POIS_MAXZOOM" "$files.pois.pmtiles.virtual"
    if [[ -s $files.pois.pmtiles.virtual ]]; then with_pois=1; fi
  fi
  python3 "$scripts/offline-virtual.py" map "$MAP_SRC" "$bbox" "$MAP_MAXZOOM" "$files.pmtiles.virtual.part"
  if [[ $OFFLINE_FILES != 0 ]]; then
    if [[ $with_pois == 1 ]]; then
      nice -n 10 python3 "$scripts/offline-virtual.py" write "$files.pois.pmtiles.virtual" "$files.pois.pmtiles"
      rm "$files.pois.pmtiles.virtual"
    fi
    # the files themselves, out of the recipes (the map still as .part: see below)
    nice -n 10 python3 "$scripts/offline-virtual.py" write "$files.pmtiles.virtual.part" "$files.pmtiles.part"
    rm "$files.pmtiles.virtual.part"
  fi
  # what this build was cut with, beside it: the list takes the box from here, never from a
  # line of offline-regions.tsv edited since
  python3 - "$name" "$bbox" "$with_pois" "$country" "$routing_bytes" "$OUT/$id.$build.json" <<'PY'
import json, sys
_, name, box, pois, country, routing, path = sys.argv
with open(path, "w", encoding="utf-8") as f:
    json.dump({"name": name, "bbox": list(map(float, box.split(","))), "pois": pois == "1",
               "routingBytes": int(routing), **({"country": country} if country else {})}, f, ensure_ascii=False)
PY
  if [[ $OFFLINE_FILES != 0 ]]; then
    mv "$files.pmtiles.part" "$files.pmtiles"
  else
    mv "$files.pmtiles.virtual.part" "$files.pmtiles.virtual"
  fi
  check_search_source
  publish "$id" "$id.$build"
  # (read to check it: out of the page cache, which the live services need)
  dd if="$files.search.sqlite" iflag=nocache count=0 status=none
  completed+=("$id.$build")
done <<<"$regions"
check_search_source

publish "" "${completed[*]}"
