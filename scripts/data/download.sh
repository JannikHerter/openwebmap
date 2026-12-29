#!/usr/bin/env bash
# Downloads all map data for the configured region into ./data.
#
#   scripts/data/download.sh           download everything
#   scripts/data/download.sh osm       only OSM extracts (routing), merged into one file
#   scripts/data/download.sh merge     only re-merge already downloaded extracts
#   scripts/data/download.sh boundaries  only the admin boundaries for Valhalla's admins.sqlite
#   scripts/data/download.sh photon    only geocoder dumps
#   scripts/data/download.sh tiles     only the basemap (PMTiles extract)
#   scripts/data/download.sh tiles-check    whether "tiles" has what it needs, room included; downloads nothing
#   scripts/data/download.sh basemap-build  print which Protomaps build "tiles" would take
#   scripts/data/download.sh pmtiles   only install the PMTiles command
#   scripts/data/download.sh terrain   only the terrain (Mapterhorn extract, download-terrain.sh)
#   scripts/data/download.sh assets    only map fonts and sprites
#   scripts/data/download.sh lez       only low-emission zones (OSM + NDW) → data/tiles/lez.geojson
#   scripts/data/download.sh layers <extract …>   only what the map layers need of these
#                                      country extracts → data/layers/parts/, one after the
#                                      other, each extract deleted once filtered
#                                      (LAYERS_KEEP_EXTRACTS=1: kept in data/osm, for "merge")
#   scripts/data/download.sh layers-merge  those parts → data/layers/layers.osm.pbf and the admin
#                                      boundaries: the layer builds without the region's own
#                                      extract (.github/workflows/region-data.yml)
#
# Sizes for DE + NL + BE + LU: OSM ~7.2 GB, Photon dumps ~3 GB, tiles ~10 GB, terrain ~1.5 GB.
#
# Env: OWM_DATA (another data folder than this checkout's data/: remote-build.sh runs a copy
# of this script on the serve host), TILES_OUT (where the basemap and the world overview go,
# default data/tiles; remote-build.sh stages them in data/tiles/.next), EXTRACT_RESERVE_GB
# (check each extract's size first and keep that much disk free: extract_fits in regions.sh).
# SLIM_BASEMAP=0: keep the whole basemap, with what no app reads (docs/map-style.md#slim-tiles).
# WEB_URL: the web app that will show the tiles (default http://127.0.0.1:8080), asked before tiles
# are left out (COARSE_AROUND in regions.sh).
# OSM_DATE=yymmdd: Geofabrik's extracts of that day (it keeps the last seven, and the first of
# some months) instead of its latest: jobs on several machines get the same data.
# BASEMAP_BUILD=20261223.pmtiles: that Protomaps build instead of the newest.
# OSM_KEEP_EXTRACTS=0: release this run's country downloads after merging them. Keeps the
# merged file and any pre-existing cache. Re-run "osm" to resume an interrupted update.
# OSM_BOUNDARY_OVERPASS: complete the local country outlines with one historical query
# for missing members only. Set to a suitable HTTPS endpoint, or "offline" to forbid it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
TILES_OUT="${TILES_OUT:-$DATA/tiles}"
source "$ROOT/scripts/data/regions.sh"
PMTILES_VERSION="1.31.2"
# the Protomaps tile schema our map style is written for (apps/web/src/map/basemap, ADR 0015)
TILE_SCHEMA_MAJOR=4
what="${1:-all}"

# Overlay-only builders also need the converter. A parallel first build may
# have several installers, so publish only a complete executable.
ensure_pmtiles() (
  local tmp
  [[ -x $DATA/bin/pmtiles && -s $DATA/bin/pmtiles ]] && return 0
  mkdir -p "$DATA/bin"
  tmp="$(mktemp -d "$DATA/bin/.pmtiles.XXXXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/go-pmtiles_${PMTILES_VERSION}_Linux_x86_64.tar.gz" |
    tar -xz -C "$tmp" pmtiles
  [[ -x $tmp/pmtiles && -s $tmp/pmtiles ]] || return 1
  mv -fT "$tmp/pmtiles" "$DATA/bin/pmtiles"
)
if [[ $what == pmtiles ]]; then ensure_pmtiles; exit; fi

OSM_INPUTS=("${GEOFABRIK_EXTRACTS[@]##*/}")
OSM_INPUTS=("${OSM_INPUTS[@]/%/-latest.osm.pbf}")
walking_input=""
if [[ " ${OSM_INPUTS[*]} " == *" germany-latest.osm.pbf "* ]]; then
  walking_input=germany-latest.osm.pbf
fi

# valhalla-elevation is created here so that Docker doesn't create it (as root) on mount
mkdir -p "$DATA"/{osm,valhalla,valhalla-elevation,photon,tiles,bin,traffic}

# Files younger than this are kept (set FORCE=1 to download everything again)
MAX_AGE_DAYS="${MAX_AGE_DAYS:-7}"
fresh() {
  [[ "${FORCE:-0}" != "1" && -s "$1" && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]]
}

# The list alone isn't enough if a later download or a failed update left newer inputs.
region_current() {
  local dir=$1 out="$DATA/valhalla/region.osm.pbf" stamp="$DATA/valhalla/region.inputs" f
  [[ ${FORCE:-0} != 1 && -s $out && -f $stamp && $(<"$stamp") == "${OSM_INPUTS[*]}" ]] || return 1
  # (the ferries and roads it was made without: closed_ferries, closed_lines)
  [[ $(cat "$DATA/valhalla/region.closed-ferries" 2>/dev/null) == "$CLOSED_STAMP" ]] || return 1
  # A merge made before the walking exceptions were introduced or updated is stale.
  if [[ -n $walking_input ]]; then
    [[ $out -nt $ROOT/scripts/data/walking-access.ts ]] || return 1
  fi
  for f in "${OSM_INPUTS[@]}"; do [[ $dir/$f -nt $out ]] && return 1; done
  return 0
}

download_osm() {
  local dir="$DATA/osm" f
  case "${OSM_KEEP_EXTRACTS:-1}" in
    1) ;;
    0)
      # Use a separate directory so cleanup never removes a pre-existing country cache.
      # Its completed downloads survive errors (including a failed merge) for the next run.
      dir="$DATA/osm/.merge"
      [[ ! -L $dir ]] || { echo "refusing to clean up a link: $dir" >&2; return 1; }
      mkdir -p "$dir" ;;
    *) echo "OSM_KEEP_EXTRACTS must be 0 or 1" >&2; return 1 ;;
  esac
  # A stamp newer than its merge is from a version that may have mixed two snapshots.
  if [[ $dir != "$DATA/osm" && ! $DATA/valhalla/region.inputs -nt $DATA/valhalla/region.osm.pbf ]] &&
    fresh "$DATA/valhalla/region.inputs" && region_current "$dir" && region_current "$DATA/osm"; then
    echo "==> OSM region (fresh, kept)"
  else
    download_and_merge "$dir"
  fi
  if [[ $dir != "$DATA/osm" ]]; then
    for f in "${OSM_INPUTS[@]}"; do rm -f "$dir/$f" "$dir/$f.part"; done
  fi
  download_boundaries
}

download_and_merge() {
  local dir=$1 i f file cached=()
  for i in "${!GEOFABRIK_EXTRACTS[@]}"; do
    f=${OSM_INPUTS[i]}
    file="$dir/$f"
    # Reuse an up-to-date cache without copying the bytes. A new download replaces the link.
    if [[ $DATA/osm/$f -nt $file ]] && fresh "$DATA/osm/$f"; then ln -f "$DATA/osm/$f" "$file"; fi
    if fresh "$file"; then
      echo "==> OSM extract ${GEOFABRIK_EXTRACTS[i]} (fresh, kept)"
      cached+=("$i")
    else
      download_extract "$dir" "$i"
    fi
  done
  merge_osm "$dir" "${cached[@]}"
}

download_extract() {
  local extract=${GEOFABRIK_EXTRACTS[$2]} file="$1/${OSM_INPUTS[$2]}"
  if [[ -n ${OSM_DATE:-} ]]; then download_dated "$extract" "$file"; return; fi
  echo "==> OSM extract $extract"
  # Geofabrik first; the openstreetmap.fr mirror (same layout) if Geofabrik fails
  curl -fL --retry 3 --max-redirs 5 -o "$file.part" "https://download.geofabrik.de/$extract-latest.osm.pbf" ||
    curl -fL --retry 3 --max-redirs 5 -o "$file.part" "https://download.openstreetmap.fr/extracts/$extract-latest.osm.pbf"
  mv "$file.part" "$file"
}

# download_dated <extract> <file>: Geofabrik's file of OSM_DATE, checked against its MD5. No
# mirror: none has the dated files. Geofabrik refuses connections from some networks (AWS,
# where a part of GitHub's runners are): trying again from there is no use, so a second
# refusal ends it, and the job has to run again on another machine.
download_dated() {
  local url="https://download.geofabrik.de/$1-$OSM_DATE.osm.pbf" file=$2 try sum code=0 refused=0
  [[ $OSM_DATE =~ ^[0-9]{6}$ ]] || { echo "OSM_DATE must be yymmdd, not $OSM_DATE" >&2; return 1; }
  echo "==> OSM extract $1 of $OSM_DATE"
  for try in 1 2 3 4 5; do
    code=0
    sum="$(curl -fsSL --max-redirs 5 --connect-timeout 30 "$url.md5")" || code=$?
    sum=${sum%% *}
    if [[ $code == 7 ]] && ((++refused == 2)); then
      echo "download.geofabrik.de refuses connections from here: run this on another machine" >&2
      return 1
    fi
    if [[ $code == 0 ]]; then
      # (a complete one that wasn't checked yet: there is nothing to resume, the server refuses)
      if [[ -s $file.part && $(md5sum <"$file.part" | cut -d' ' -f1) == "$sum" ]]; then
        echo "    complete already"
        mv "$file.part" "$file"
        return 0
      fi
      # (resumes what the last try left)
      if curl -fL --max-redirs 5 --connect-timeout 30 --speed-limit 10000 --speed-time 60 \
        -C - -sS -o "$file.part" "$url"; then
        if [[ $(md5sum <"$file.part" | cut -d' ' -f1) == "$sum" ]]; then
          mv "$file.part" "$file"
          return 0
        fi
        echo "$url: wrong MD5, downloading it again" >&2
        rm -f "$file.part"
      elif [[ $? == 33 ]]; then
        # (longer than the file on the server, so it is of another one: every try would end here)
        echo "$url: can't go on from $file.part, downloading it again" >&2
        rm -f "$file.part"
      fi
    fi
    [[ $try == 5 ]] || sleep $((try * 30))
  done
  echo "$url: download failed" >&2
  return 1
}

# Only what the map layers need of the given extracts (LAYER_FILTERS): 47 countries' extracts
# are 36 GB, more than a machine that builds one layer wants to download or keep. An object on
# a border is in both countries' files, so filtering each and merging gives what filtering
# their merge does.
# LAYERS_KEEP_EXTRACTS=1: the extracts stay in data/osm under the names "merge" reads. One that is
# there already is only checked against its MD5, a cut one (.part) goes on. A damaged one or one of
# another day is downloaded again.
download_layers() {
  local extract name raw keep="${LAYERS_KEEP_EXTRACTS:-0}" dir="$DATA/layers/parts"
  source "$ROOT/scripts/data/filter-layer.sh"
  mkdir -p "$dir"
  for extract in "$@"; do
    [[ " ${GEOFABRIK_EXTRACTS[*]} " == *" $extract "* ]] || { echo "$extract isn't in regions.sh" >&2; return 1; }
    name=${extract##*/}
    raw="$dir/$name.raw"
    if [[ $keep == 1 ]]; then
      raw="$DATA/osm/$name-latest.osm.pbf"
      [[ ! -s $raw ]] || mv "$raw" "$raw.part"
      download_dated "$extract" "$raw"
    fi
    if [[ -s $dir/$name.osm.pbf && -s $dir/$name.timestamp ]]; then echo "==> $name: filtered already"; continue; fi
    [[ $keep == 1 ]] || download_dated "$extract" "$raw"
    echo "==> $(date +%H:%M:%S) $name: what the layers need"
    osmium_run -v "${raw%/*}:/raw:ro" -v "$dir:/parts" -- sh -ec '
      raw=$1 name=$2; shift 2
      osmium fileinfo -F pbf -g header.option.osmosis_replication_timestamp "$raw" >"$name.timestamp"
      osmium tags-filter -F pbf "$raw" "$@" -f pbf -o "$name.part" --overwrite
      mv "$name.part" "$name.osm.pbf"' sh "/raw/${raw##*/}" "/parts/$name" "${LAYER_FILTERS[@]}"
    ls -la "$raw" "$dir/$name.osm.pbf"
    [[ $keep == 1 ]] || rm -f "$raw"
  done
}

merge_layers() {
  local dir="$DATA/layers/parts" out="$DATA/layers/layers.osm.pbf" extract name names=() times
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do
    name=${extract##*/}
    names+=("$name")
    [[ -s $dir/$name.osm.pbf && -s $dir/$name.timestamp ]] || { echo "no $dir/$name.osm.pbf (download.sh layers $extract)" >&2; return 1; }
  done
  # two versions of one border object otherwise (check_snapshots)
  times=$(cd "$dir" && cat "${names[@]/%/.timestamp}" | sort -u)
  [[ $times == *Z && $times != *$'\n'* ]] || { echo "the extracts are of different times: $times" >&2; return 1; }
  echo "==> Merging ${#names[@]} countries' layer data of $times"
  names=("${names[@]/#//parts/}")
  osmium_run -v "$dir:/parts:ro" -v "$DATA/layers:/out" -- osmium merge "${names[@]/%/.osm.pbf}" \
    --output-header="osmosis_replication_timestamp=$times" -f pbf -o /out/.layers.osm.pbf --overwrite
  mv "$DATA/layers/.layers.osm.pbf" "$out"
  ls -la "$out"
  LAYERS_READY=1
  download_boundaries
}

# osmium-tool in a container (the host doesn't need it): osmium_run <docker args...> -- <osmium args...>
osmium_run() {
  local args=()
  while [[ $1 != -- ]]; do args+=("$1"); shift; done
  shift
  docker run --rm -u "$(id -u):$(id -g)" "${args[@]}" "$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)" "$@"
}

# An expansion or resumed download can mix yesterday's cached neighbours with
# today's roads. osmium merge would keep *both* versions of a changed border
# object. Read just the PBF headers, refreshing only older cached inputs once.
# The explicit merge command supplies no cache indices and never downloads.
check_snapshots() {
  local dir=$1 times newest i dates=() refresh=()
  shift
  times=$(osmium_run -v "$dir:/osm:ro" -- sh -ec '
    for file do
      t=$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$file")
      echo "${t:-unknown}"
    done' sh "${OSM_INPUTS[@]/#//osm/}")
  mapfile -t dates <<<"$times"
  [[ ${#dates[@]} == "${#OSM_INPUTS[@]}" ]] || { echo "missing OSM headers" >&2; return 1; }
  newest=$(sed '/^unknown$/d' <<<"$times" | LC_ALL=C sort | tail -1)
  for i in "${!dates[@]}"; do
    if [[ ${dates[i]} == unknown ]]; then
      echo "WARNING: ${OSM_INPUTS[i]} has no replication time, check its date before publishing" >&2
    elif [[ ${dates[i]} != "$newest" ]]; then
      if [[ " $* " != *" $i "* ]]; then
        echo "mixed OSM snapshots: ${OSM_INPUTS[i]} is at ${dates[i]}, newest $newest. Retry 'osm' when the extracts agree" >&2
        return 1
      fi
      refresh+=("$i")
    fi
  done
  if ((${#refresh[@]})); then
    echo "==> refreshing ${#refresh[@]} cached OSM extracts older than $newest"
    for i in "${refresh[@]}"; do download_extract "$dir" "$i"; done
    check_snapshots "$dir"
  elif [[ -n $newest && $times != *unknown* ]]; then
    # osmium merge drops this header. Only carry it over if all inputs agree.
    merge_options+=("--output-header=osmosis_replication_timestamp=$newest")
  fi
}

# closed_ferries <extracts> <out>: the ferries between two countries that no route may take
# (CLOSED_FERRIES in regions.sh), to <out>/ids, and the extracts that have them to <out>/names.
# A line in pieces may have one in each extract, so all are read before any is decided on. No other
# extract is: a line from one to the other touches no third country.
closed_ferries() {
  local dir=$1 out=$2 name names ids
  mapfile -t names < <(printf '%s-latest.osm.pbf\n' "${CLOSED_FERRY_EXTRACTS[@]##*/}" | sort -u)
  for name in "${names[@]}"; do
    osmium_run -v "$dir:/osm:ro" -v "$out:/out" -- sh -ec '
      osmium tags-filter "/osm/$1" w/route=ferry w/ferry -o /out/ferries.osm.pbf --overwrite
      osmium export /out/ferries.osm.pbf -a id --geometry-types=linestring -f geojsonseq \
        -x print_record_separator=false -o /out/ferries.geojsonl --overwrite' sh "$name"
    cat "$out/ferries.geojsonl" >>"$out/all.geojsonl"
  done
  node "$ROOT/scripts/data/closed-ferries.ts" "${CLOSED_FERRY_PAIRS[@]}" <"$out/all.geojsonl" >"$out/ferry-ids"
  mapfile -t ids <"$out/ferry-ids"
  # (the pair is listed because there are some: none means that the reading went wrong)
  ((${#ids[@]} > 0)) || { echo "no ferries of ${CLOSED_FERRY_PAIRS[*]} (CLOSED_FERRIES)" >&2; return 1; }
  echo "==> without ${#ids[@]} ferries (${CLOSED_FERRY_PAIRS[*]}): ${ids[*]}"
  cat "$out/ferry-ids" >>"$out/ids"
  printf '%s\n' "${names[@]}" >>"$out/names"
}

# closed_lines <extracts> <out>: the same for the roads and ferries over a line that no route may
# cross (CLOSED_AREAS and CLOSED_BORDERS), each found in the extract of its (first) country
closed_lines() {
  local dir=$1 out=$2 line name code neighbour
  local -A of=()
  for line in "${CLOSED_LINES[@]}"; do of[${line:0:2}]+="$line "; done
  for code in "${!of[@]}"; do
    name=$(country_extract "$code")
    name=${name##*/}-latest.osm.pbf
    osmium_run -v "$dir:/osm:ro" -v "$out:/out" -- sh -ec '
      osmium tags-filter -t "/osm/$1" w/highway w/route w/ferry w/man_made=pier w/public_transport \
        w/railway=platform r/ISO3166-1 r/status=partially_recognized_state -o /out/lines.osm.pbf --overwrite
      osmium cat /out/lines.osm.pbf -f opl,add_metadata=false -o /out/lines.opl --overwrite' sh "$name"
    echo "==> closed: ${of[$code]}"
    # shellcheck disable=SC2086 # the entries of one country
    node "$ROOT/scripts/data/closed-lines.ts" ${of[$code]} <"$out/lines.opl" >"$out/lines"
    rm "$out/lines.osm.pbf" "$out/lines.opl"
    sed -n 's/^way /w/p' "$out/lines" >>"$out/ids"
    # (the neighbours' extracts have the roads across the border too)
    for neighbour in $(sed -n 's/^country //p' "$out/lines"); do
      name=$(country_extract "$neighbour")
      [[ -z $name ]] || echo "${name##*/}-latest.osm.pbf" >>"$out/names"
    done
  done
}

# Copies the extracts that have something closed to <out>, without it.
without_closed() {
  local dir=$1 out=$2 name
  mkdir -p "$out"
  ((${#CLOSED_FERRY_PAIRS[@]} == 0)) || closed_ferries "$dir" "$out"
  ((${#CLOSED_LINES[@]} == 0)) || closed_lines "$dir" "$out"
  while read -r name; do
    osmium_run -v "$dir:/osm:ro" -v "$out:/out" -- osmium removeid "/osm/$name" -i /out/ids -o "/out/$name" --overwrite </dev/null
  done < <(sort -u "$out/names")
}

# Derive foot exceptions from this snapshot, including any closures applied above.
# Only read nodes for supported ways, not the entire country's hiking network.
walking_access() {
  local file=$1 work=$2 script="$ROOT/scripts/data/walking-access.ts"
  mkdir -p "$work"
  osmium_run -v "$file:/in.osm.pbf:ro" -v "$work:/out" -- \
    osmium tags-filter -R /in.osm.pbf r/route=hiking,foot \
      'w/access=agricultural,forestry,agricultural;forestry,forestry;agricultural' -o /out/ways.opl
  node "$script" "$work/ways.opl" --ids "$work/nodes.ids"
  [[ -s $work/nodes.ids ]] || return 0
  osmium_run -v "$file:/in.osm.pbf:ro" -v "$work:/out" -- \
    osmium getid -i /out/nodes.ids /in.osm.pbf -o /out/nodes.opl
  node "$script" "$work/ways.opl" "$work/nodes.opl" "$work/walking.opl"
}

# Valhalla should be built from a single extract (separate extracts break routing across
# their borders), so the region's extracts are merged with osmium (run in a container).
merge_osm() {
  local dir="${1:-$DATA/osm}" out="$DATA/valhalla/region.osm.pbf" stamp="$DATA/valhalla/region.inputs" merge_options=() f
  local ferries="$DATA/valhalla/.closed-ferries" inputs=("${OSM_INPUTS[@]/#//osm/}")
  rm -rf "$ferries" # (a run that failed)
  for f in "${OSM_INPUTS[@]}"; do
    [[ -s $dir/$f ]] || { echo "no $dir/$f — run: $0 osm" >&2; return 1; }
  done
  # Older merges have the same input stamp even if they mixed two snapshots.
  # Check first so a refreshed neighbour also participates in the mtime test.
  if [[ -n $walking_input ]] || ((${#OSM_INPUTS[@]} > 1)); then check_snapshots "$dir" "${@:2}"; fi
  if region_current "$dir"; then echo "==> region.osm.pbf is up to date (kept)"; return; fi
  echo "==> Merging OSM extracts into data/valhalla/region.osm.pbf"
  rm -f "$out.part"
  if [[ -n $CLOSED_STAMP ]]; then
    without_closed "$dir" "$ferries"
    for f in "${!OSM_INPUTS[@]}"; do
      [[ ! -s $ferries/${OSM_INPUTS[f]} ]] || inputs[f]="/out/${ferries##*/}/${OSM_INPUTS[f]}"
    done
  fi
  if [[ -n $walking_input ]]; then
    f="$ferries/$walking_input"
    [[ -s $f ]] || f="$dir/$walking_input"
    walking_access "$f" "$ferries"
  fi
  if [[ -s $ferries/walking.opl ]]; then
    # Change each way once, after merging duplicates from neighbouring extracts.
    # Stream the intermediate PBF uncompressed rather than store another copy of Europe.
    osmium_run -v "$dir:/osm:ro" -v "$DATA/valhalla:/out" -- bash -eo pipefail -c '
      change=$1 header=$2
      shift 2
      osmium merge -f pbf,compression=none "$@" |
        osmium apply-changes -F pbf - "$change" ${header:+"$header"} -o /out/region.osm.pbf.part -f pbf
    ' bash "/out/${ferries##*/}/walking.opl" "${merge_options[0]:-}" "${inputs[@]}"
  elif [[ ${#OSM_INPUTS[@]} -eq 1 ]]; then
    f="$ferries/${OSM_INPUTS[0]}"
    [[ -s $f ]] || f="$dir/${OSM_INPUTS[0]}"
    ln "$f" "$out.part"
  else
    osmium_run -v "$dir:/osm:ro" -v "$DATA/valhalla:/out" -- \
      osmium merge "${merge_options[@]}" "${inputs[@]}" -o /out/region.osm.pbf.part -f pbf --overwrite
  fi
  [[ -s $out.part ]] || { echo "no merged OSM extract" >&2; return 1; }
  # With no downloads left, freshness is measured from the oldest input.
  local oldest="$dir/${OSM_INPUTS[0]}"
  for f in "${OSM_INPUTS[@]}"; do [[ $dir/$f -ot $oldest ]] && oldest="$dir/$f"; done
  echo "${OSM_INPUTS[*]}" >"$stamp.part"
  touch -r "$oldest" "$stamp.part"
  # Replace, don't overwrite in place: a running graph build may hold a hard link to it.
  # A cut between the two renames must force a re-merge, never accept the old stamp.
  rm -rf "$stamp" "$ferries" "$DATA/valhalla/region.closed-ferries"
  [[ -z $CLOSED_STAMP ]] || echo "$CLOSED_STAMP" >"$DATA/valhalla/region.closed-ferries"
  if [[ $out.part -ef $out ]]; then rm "$out.part"; else mv "$out.part" "$out"; fi
  mv "$stamp.part" "$stamp"
}

# Input for Valhalla's admins.sqlite (country/state polygons → driving side, country access
# defaults, border crossings): the boundary relations of region.osm.pbf, with the country
# relations of regions.sh replaced by complete copies from the OSM API. Geofabrik extracts
# cut relations at their edge, and Valhalla drops a country whose outline doesn't close —
# the Netherlands (2323309, incl. the Caribbean islands) was missing that way.
# The relations are re-fetched after 30 days (FORCE=1: now); ~1 min, ~55 MB XML.
download_boundaries() {
  local dir="$DATA/osm/boundaries" out="$DATA/osm/admin-boundaries.osm.pbf"
  local region="$DATA/valhalla/region.osm.pbf"
  # (the layers' extract has all of them)
  [[ ${LAYERS_READY:-0} != 1 ]] || region="$DATA/layers/layers.osm.pbf"
  [[ -s "$region" ]] || { echo "no $region — run: $0 osm" >&2; exit 1; }
  if [[ -n ${OSM_BOUNDARY_OVERPASS:-} ]]; then
    complete_boundaries "$region" "$out"
    return
  fi
  mkdir -p "$dir"
  local rebuild=0 files=() id f
  for id in "${COUNTRY_RELATIONS[@]}"; do
    f="$dir/relation-$id.osm"
    files+=("/boundaries/relation-$id.osm")
    if MAX_AGE_DAYS=30 fresh "$f"; then continue; fi
    echo "==> OSM boundary relation $id (complete, from the OSM API)"
    if curl -fsS --retry 3 --max-time 900 -A "OpenWebMap-data-scripts" -o "$f.part" \
      "https://api.openstreetmap.org/api/0.6/relation/$id/full" &&
      grep -q "<relation id=\"$id\"" "$f.part"; then
      mv "$f.part" "$f"
    elif [[ -s "$f" ]]; then
      echo "    download failed — keeping the copy from $(date -r "$f" +%F)" >&2
      rm -f "$f.part"
    else
      rm -f "$f.part"
      echo "download of boundary relation $id failed" >&2
      return 1
    fi
  done
  if [[ "${FORCE:-0}" != 1 && -s "$out" && ! -e $out.local && "$out" -nt "$region" ]]; then
    for f in "${files[@]}"; do [[ "$DATA/osm$f" -nt "$out" ]] && rebuild=1; done
    [[ $rebuild == 0 ]] && { echo "==> admin-boundaries.osm.pbf is up to date (kept)"; return; }
  fi
  echo "==> Building data/osm/admin-boundaries.osm.pbf"
  # apply-changes: the newer version of each object wins (the API copy is newer)
  osmium_run -v "${region%/*}:/in:ro" -v "$DATA/osm:/osm" -v "$dir:/boundaries:ro" -- sh -c '
    set -e
    in=$1; shift
    osmium tags-filter "$in" r/boundary=administrative,political \
      -o /osm/.admin-extract.osm.pbf --overwrite
    osmium apply-changes /osm/.admin-extract.osm.pbf "$@" -o /osm/admin-boundaries.osm.pbf.part \
      -f pbf --overwrite
    rm /osm/.admin-extract.osm.pbf' sh "/in/${region##*/}" "${files[@]}"
  mv "$out.part" "$out"
  rm -f "$out.local"
}

# Start with the small administrative extract we need anyway. Selecting just
# direct ways and nodes avoids following subarea relations into whole provinces.
complete_boundaries() (
  local region=$1 out=$2 stamp="$2.local" helper="$ROOT/scripts/data/complete-boundaries.py"
  local tmp i countries=()
  for i in "${!COUNTRY_RELATIONS[@]}"; do countries+=("${OVERTURE_COUNTRIES[i]}:${COUNTRY_RELATIONS[i]}"); done
  inputs() { echo "v2 ${countries[*]}"; stat -Lc '%d %i %s %y' "$region"; }
  local before
  before=$(inputs)
  if [[ ${FORCE:-0} != 1 && -s $out && -f $stamp && $(<"$stamp") == "$before"$'\n'"$(stat -Lc '%d %i %s %y' "$out")" ]]; then
    echo "==> Local admin boundaries are up to date (kept)"
    return
  fi
  tmp=$(mktemp -d "$DATA/osm/.admin.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  echo "==> Checking ${#countries[@]} country outlines in region.osm.pbf"
  osmium_run -v "$DATA/valhalla:/in:ro" -v "$tmp:/osm" -- sh -ec '
    osmium fileinfo -g header.option.osmosis_replication_timestamp /in/region.osm.pbf >/osm/date
    osmium tags-filter /in/region.osm.pbf r/boundary=administrative,political -o /osm/local.osm.pbf
    osmium getid /osm/local.osm.pbf "$@" -o /osm/roots.osm' sh "${COUNTRY_RELATIONS[@]/#/r}"
  python3 -I "$helper" members "$tmp" "${countries[@]}"
  # With --with-history getid succeeds for a subset. The checker below accounts
  # for every missing ID, including any missing nodes of the ways we do have.
  osmium_run -v "$tmp:/osm" -- osmium getid -H -r --id-file /osm/members.ids \
    /osm/local.osm.pbf -o /osm/geometry.osm
  python3 -I "$helper" complete "$tmp" "${countries[@]}"
  if [[ -s $tmp/patch.osm ]]; then
    osmium_run -v "$tmp:/osm" -- osmium apply-changes /osm/local.osm.pbf /osm/patch.osm -o /osm/complete.osm.pbf
  else
    mv "$tmp/local.osm.pbf" "$tmp/complete.osm.pbf"
  fi
  [[ -s $tmp/complete.osm.pbf && $before == "$(inputs)" ]] || { echo "missing or changed boundary inputs" >&2; return 1; }
  mv "$tmp/complete.osm.pbf" "$out"
  { echo "$before"; stat -Lc '%d %i %s %y' "$out"; } >"$tmp/stamp"
  mv "$tmp/stamp" "$stamp"
)

download_photon() {
  local dir=${GEOCODER_DUMPS:-$DATA/photon} country name file
  mkdir -p "$dir"
  for country in "${PHOTON_COUNTRIES[@]}"; do
    name=${country##*/}.jsonl.zst
    file="$dir/$name"
    # A private import can use a fresh existing cache without copying its bytes.
    # New downloads replace the link, leaving the original untouched.
    if [[ $DATA/photon/$name -nt $file ]] && fresh "$DATA/photon/$name"; then ln -f "$DATA/photon/$name" "$file"; fi
    if fresh "$file"; then echo "==> Photon dump $country (fresh, kept)"; continue; fi
    echo "==> Photon dump $country"
    curl -fL --retry 5 -o "$file.part" "https://download1.graphhopper.com/public/$country/photon-dump-${country##*/}-1.0-latest.jsonl.zst"
    mv "$file.part" "$file"
  done
}

# the Protomaps build to take: BASEMAP_BUILD if it is still there, else the newest
basemap_build() {
  local build
  build="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | python3 -c '
import json, sys
builds = [b for b in json.load(sys.stdin) if str(b.get("version", "")).split(".")[0] == sys.argv[1]]
builds = [b for b in builds if sys.argv[2] in ("", b["key"])]
print(builds[-1]["key"] if builds else "")' "$TILE_SCHEMA_MAJOR" "${BASEMAP_BUILD:-}")"
  if [[ -z "$build" ]]; then
    echo "No Protomaps build ${BASEMAP_BUILD:-} with tile schema v$TILE_SCHEMA_MAJOR: check docs/map-style.md" >&2
    return 1
  fi
  echo "$build"
}

# What download_tiles needs, asked before it (and before something is deleted for it): $build, $area
prepare_tiles() {
  ensure_pmtiles
  # the newest build of the tile schema our map style is written for (ADR 0015,
  # docs/map-style.md): a new major version can rename layers or kinds, so it is not taken
  # unchecked. The list says each build's schema version.
  build="$(basemap_build)"
  area="$(tiles_area)"
  mkdir -p "$TILES_OUT"
  # what is needed after the download: fail now rather than then
  COARSE_OUTSIDE="$COARSE_OUTSIDE" "$ROOT/scripts/data/build-shields.sh" --check
  if [[ ${SLIM_BASEMAP:-1} != 0 ]]; then
    coarser_tiles_shown "${WEB_URL:-http://127.0.0.1:8080}"
    if ! "$ROOT/scripts/data/convert-tiles.sh" --check; then
      echo "nothing here makes the basemap smaller: deploy a version that has it first, name an image (TILES_IMAGE), or keep the whole basemap (SLIM_BASEMAP=0)" >&2
      exit 1
    fi
  fi
}

# "tiles-check": would "tiles" work, and fit?
check_tiles() {
  prepare_tiles
  # (as slim_basemap: an outline's extract lies next to its smaller copy for a while)
  if [[ -n $TILES_REGION && ${SLIM_BASEMAP:-1} != 0 ]]; then local EXTRACT_COPY_PERCENT=90; fi
  extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$TILES_OUT/basemap.pmtiles.tmp" "$area"
}

download_tiles() {
  prepare_tiles
  local tmp="$TILES_OUT/basemap.pmtiles.tmp" slim="$TILES_OUT/basemap.slim.pmtiles"
  if [[ ${SLIM_BASEMAP:-1} == 0 ]]; then
    extract_basemap
  else
    slim_basemap
    tmp="$slim"
  fi
  # the road shields' own tiles, from this basemap: they sit on its road pieces
  echo "==> Road shields (build-shields.sh)"
  "$ROOT/scripts/data/build-shields.sh" "$tmp" "$TILES_OUT/shields.pmtiles.tmp"
  mv "$TILES_OUT/shields.pmtiles.tmp" "$TILES_OUT/shields.pmtiles"
  mv "$tmp" "$TILES_OUT/basemap.pmtiles"
  rm -f "$slim" "$slim".*
  # the whole world at zoom 0–8 (~560 MB: towns, main roads, rivers): drawn beyond the region
  # and on the globe. Zoom 9 would be 1.6 GB, 7 190 MB; the browser only loads tiles in view.
  echo "==> World overview (zoom 0–8)"
  extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$TILES_OUT/world-low.pmtiles.tmp" --maxzoom=8
  lean_pmtiles extract "https://build.protomaps.com/$build" "$TILES_OUT/world-low.pmtiles.tmp" \
    --maxzoom=8 --download-threads=4
  mv "$TILES_OUT/world-low.pmtiles.tmp" "$TILES_OUT/world-low.pmtiles"
  # last: the apps open the map this far once it says so
  region_json "${build%.pmtiles}" >"$TILES_OUT/region.json.tmp"
  mv "$TILES_OUT/region.json.tmp" "$TILES_OUT/region.json"
}

# download_tiles' $build of $area as $slim, without what no app reads. The tiles are rewritten as
# they come in: the whole extract never lies on the disk. Cut short, the next run goes on from
# there, with the same build as long as Protomaps has it (<slim>.from).
slim_basemap() {
  local old
  old="$(head -n 1 "$slim.from" 2>/dev/null || true)"
  if fresh "$slim.from" && [[ $(sed 1d "$slim.from") == "$(tiles_area_name)${COARSE_OUTSIDE:+ $COARSE_OUTSIDE}" ]] &&
    [[ -z ${BASEMAP_BUILD:-} || $old == "$build" ]] && BASEMAP_BUILD="$old" basemap_build >/dev/null 2>&1; then
    build="$old"
    echo "==> Basemap from Protomaps build $build: goes on where a run was cut short"
  else
    drop_built_shields "$TILES_OUT"
    rm -f "$slim" "$slim".*
    printf '%s\n' "$build" "$(tiles_area_name)${COARSE_OUTSIDE:+ $COARSE_OUTSIDE}" >"$slim.from"
    echo "==> Basemap from Protomaps build $build ($(tiles_area_name)), without what no app reads"
  fi
  [[ -z $COARSE_OUTSIDE ]] || echo "==> tiles left out, whole zoom and areas: $COARSE_OUTSIDE"
  if [[ -s $slim ]]; then
    : # only what follows was cut short
  elif [[ -n $TILES_REGION ]]; then
    # an outline: only pmtiles can cut that, so the whole extract first
    EXTRACT_COPY_PERCENT=90 extract_basemap
    "$ROOT/scripts/data/convert-tiles.sh" slim "$tmp" "$slim"
    rm -f "$tmp"
  else
    # (asks for room for the whole extract: a sixth more than the slim one takes, and the tiles that
    # are left out)
    EXTRACT_HAVE="$slim.part" extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$tmp" "$area"
    COARSE_OUTSIDE="$COARSE_OUTSIDE" "$ROOT/scripts/data/convert-tiles.sh" slim "https://build.protomaps.com/$build" "$slim" "$TILES_BOXES"
  fi
  lean_pmtiles verify "$slim" || { drop_built_shields "$TILES_OUT" && rm -f "$slim"; exit 1; }
  check_schema "$slim"
}

# download_tiles' $build of $area as $tmp, whole
extract_basemap() {
  echo "==> Basemap extract from Protomaps build $build ($(tiles_area_name))"
  drop_built_shields "$TILES_OUT" # (from an extract before this one)
  extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$tmp" "$area"
  lean_pmtiles extract "https://build.protomaps.com/$build" "$tmp" \
    "$area" --download-threads=8
  check_schema "$tmp"
}

# what the archive says itself, in case the list was wrong
check_schema() {
  schema="$("$DATA/bin/pmtiles" show "$1" | awk '$1 == "version" { print $2 }')"
  if [[ "${schema%%.*}" != "$TILE_SCHEMA_MAJOR" ]]; then
    drop_built_shields "$TILES_OUT" && rm -f "$1"
    echo "Protomaps build $build has tile schema ${schema:-unknown}, the map style is written for v$TILE_SCHEMA_MAJOR: check docs/map-style.md first" >&2
    exit 1
  fi
}

# Low-emission zones for route warnings: OSM boundary=low_emission_zone (DE/BE/LU, ODbL) from
# the merged region extract, plus the official NDW emission zones API for NL (CC0). ~1 min.
download_lez() {
  mkdir -p "$DATA/lez"
  source "$ROOT/scripts/data/filter-layer.sh"
  run() { osmium_run -v "$DATA:/data" -- "$@"; }
  layers_input
  echo "==> Low-emission zones from OSM"
  osmium_run -v "$DATA/${LAYERS_PBF%/*}:/in:ro" -v "$DATA/lez:/out" -- sh -c '
    osmium tags-filter /in/layers.osm.pbf r/boundary=low_emission_zone w/boundary=low_emission_zone \
      -o /out/osm-lez.osm.pbf --overwrite &&
    osmium export /out/osm-lez.osm.pbf -o /out/osm-lez.geojson -f geojson --overwrite --geometry-types=polygon \
      --attributes=timestamp'
  echo "==> Emission zones from NDW (NL)"
  curl -fsS --retry 3 -A "OpenWebMap data pipeline" -o "$DATA/lez/ndw.json.part" \
    "https://data.ndw.nu/api/rest/static-road-data/emission-zones/v1/map"
  mv "$DATA/lez/ndw.json.part" "$DATA/lez/ndw.json"
  node "$ROOT/scripts/data/build-lez.ts" "$DATA/lez/osm-lez.geojson" "$DATA/lez/ndw.json" "$DATA/tiles/lez.geojson"
}

download_assets() {
  echo "==> Map fonts and sprites"
  if [[ -d "$DATA/assets/.git" ]]; then
    git -C "$DATA/assets" pull -q
  else
    git clone -q --depth 1 https://github.com/protomaps/basemaps-assets.git "$DATA/assets"
  fi
}

case "$what" in
  osm) download_osm ;;
  merge) merge_osm ;;
  boundaries) download_boundaries ;;
  photon) download_photon ;;
  tiles) download_tiles ;;
  assets) download_assets ;;
  lez) download_lez ;;
  layers) download_layers "${@:2}" ;;
  layers-merge) merge_layers ;;
  tiles-check) check_tiles; exit ;;
  basemap-build) basemap_build; exit ;;
  terrain) "$ROOT/scripts/data/download-terrain.sh" ;;
  all) download_assets; download_osm; download_photon; download_tiles; download_lez; "$ROOT/scripts/data/download-terrain.sh" ;;
  *) echo "unknown target: $what" >&2; exit 1 ;;
esac
echo "Done."
