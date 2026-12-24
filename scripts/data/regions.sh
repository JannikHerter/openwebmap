# shellcheck shell=bash
# Region shared by the data scripts. One row per country, in import order.
# To expand, add a row, widen TILES_BBOX and add a local trip to check-coverage.py.
# See docs/research/2026-12-country-capacity.md for the client, feeds and build checks.
#
# country <ISO code> <OSM admin_level=2 relation> <Geofabrik path> [Photon path]
# Use the complete country relation for Valhalla's admins.sqlite (e.g. NL 2323309,
# not the European part 47796). Photon sometimes spells a name differently or
# shares one dump between neighbours. Never import a shared dump twice.
COUNTRY_CODES=() COUNTRY_RELATIONS=() GEOFABRIK_EXTRACTS=() OSM_INPUTS=()
PHOTON_COUNTRIES=() PHOTON_INPUTS=()
# Also used by measure-region.sh to try extra sources without changing this list.
region_sources() {
  local photon=${2:-$1} input=${1#europe/}
  # Cache names also identify the merge in region.inputs. Keep existing European
  # filenames and retain subdirectories elsewhere to distinguish e.g. two Georgias.
  if [[ " ${GEOFABRIK_EXTRACTS[*]} " != *" $1 "* ]]; then
    GEOFABRIK_EXTRACTS+=("$1")
    OSM_INPUTS+=("${input//\//__}-latest.osm.pbf")
  fi
  if [[ " ${PHOTON_COUNTRIES[*]} " != *" $photon "* ]]; then
    PHOTON_COUNTRIES+=("$photon")
    input=${photon#europe/}
    PHOTON_INPUTS+=("${input//\//__}.jsonl.zst")
  fi
}
country() {
  COUNTRY_CODES+=("$1")
  COUNTRY_RELATIONS+=("$2")
  region_sources "$3" "${4:-}"
}
country de 51477   europe/germany
country nl 2323309 europe/netherlands
country be 52411   europe/belgium
country lu 2171347 europe/luxembourg   europe/luxemburg
country at 16239   europe/austria
country ch 51701   europe/switzerland  europe/switzerland-liechtenstein
country li 1155955 europe/liechtenstein europe/switzerland-liechtenstein
unset -f country

# The Overture places use the same list of ISO codes, in upper case.
# shellcheck disable=SC2034 # read by build-overture.sh after sourcing this file
OVERTURE_COUNTRIES=("${COUNTRY_CODES[@]^^}")
# After changing the list or either value, run region-clients.ts and export-native-style.
# west,south,east,north — full detail rectangle, including the space between countries
TILES_BBOX="2.5,45.8,17.2,55.1"
# Sum of straight-line legs for cars, trucks and motorcycles. Benchmark the longest
# trips before raising this: ordinary far-apart endpoints can already take seconds.
# shellcheck disable=SC2034 # valhalla-limits.sh and region-clients.ts
ROAD_ROUTE_LIMIT_M=1500000
# Opt-in, off by default: TILES_REGION=<GeoJSON Polygon/MultiPolygon file> makes the basemap
# and terrain extracts (download.sh tiles, download-terrain.sh) follow that outline instead
# of the bbox, e.g. DE, NL, BE and LU + 10 km: basemap 9.4 → 7.6 GB, terrain 1.5 → 1.1 GB.
# Beyond the outline only the zoom 0–8 world overview remains (less detail across the
# border), so keep the bbox unless disk is really short.
TILES_REGION="${TILES_REGION:-}"
# pmtiles extract area arguments for the above
tiles_area() {
  if [[ -n $TILES_REGION ]]; then
    [[ -s $TILES_REGION ]] || { echo "TILES_REGION: no file $TILES_REGION" >&2; return 1; }
    echo "--region=$TILES_REGION"
  else
    echo "--bbox=$TILES_BBOX"
  fi
}
# Shared with scripts/bench/measure-region.sh, which sends HEAD requests only
# for the two country datasets and reads just the map directories.
geofabrik_url() { echo "https://download.geofabrik.de/$1-latest.osm.pbf"; }
photon_url() { echo "https://download1.graphhopper.com/public/$1/photon-dump-${1##*/}-1.0-latest.jsonl.zst"; }

# the Protomaps tile schema our map style is written for (apps/web/src/map/basemap, ADR 0015)
TILE_SCHEMA_MAJOR=4
protomaps_build() {
  # the newest build of the tile schema our map style is written for (ADR 0015,
  # docs/map-style.md): a new major version can rename layers or kinds, so it is not taken
  # unchecked. The list says each build's schema version.
  local build
  build="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | python3 -c '
import json, sys
builds = [b for b in json.load(sys.stdin) if str(b.get("version", "")).split(".")[0] == sys.argv[1]]
print(builds[-1]["key"] if builds else "")' "$TILE_SCHEMA_MAJOR")"
  if [[ -z "$build" ]]; then
    echo "No Protomaps build with tile schema v$TILE_SCHEMA_MAJOR: check docs/map-style.md" >&2
    return 1
  fi
  echo "$build"
}

# Builders need the converter for overlays and public transport lines even
# when the serving host downloads the basemap and terrain. A parallel first
# build can have several installers, so publish only a complete executable.
ensure_pmtiles() (
  local dir=$1 version=1.31.2 tmp
  [[ -x $dir/pmtiles ]] && return 0
  mkdir -p "$dir"
  tmp="$(mktemp -d "$dir/.pmtiles.XXXXXXXX")" || return 1
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${version}/go-pmtiles_${version}_Linux_x86_64.tar.gz" |
    tar -xz -C "$tmp" pmtiles || return 1
  [[ -x $tmp/pmtiles && -s $tmp/pmtiles ]] || return 1
  mv -fT "$tmp/pmtiles" "$dir/pmtiles"
)

# Print the rounded size in bytes, excluding headers and directories.
extract_bytes() {
  local out size
  out="$("$DATA/bin/pmtiles" extract "$@" --dry-run 2>&1)" || { echo "$out" >&2; return 1; }
  # "… for an archive size of 9.4 GB" (SI units)
  size="$(tr '\r' '\n' <<<"$out" | sed -n 's/.*for an archive size of \([0-9.]*\) \([kMGT]\{0,1\}B\).*/\1 \2/p' | tail -n 1)"
  [[ -n $size ]] || { echo "pmtiles extract --dry-run printed no archive size:" >&2; echo "$out" >&2; return 1; }
  awk -v n="${size% *}" -v u="${size#* }" 'BEGIN {
    m["B"] = 1; m["kB"] = 1e3; m["MB"] = 1e6; m["GB"] = 1e9; m["TB"] = 1e12; printf "%.0f", n * m[u] }'
}

# extract_fits <dir> <pmtiles extract arguments…>: only with EXTRACT_RESERVE_GB set
# (remote-build.sh's tiles phase on the serve host): a dry run of the extract (it reads only
# the archive's directories) says its size, which must fit into <dir>'s free disk with
# EXTRACT_RESERVE_GB left over (+5 %: the size is rounded and leaves out the archive's
# header and directories). Needs DATA (data/bin/pmtiles).
extract_fits() {
  [[ -n ${EXTRACT_RESERVE_GB:-} ]] || return 0
  local dir=$1 size bytes avail
  shift
  size="$(extract_bytes "$@")" || return 1
  bytes=$((size * 105 / 100))
  avail="$(df -B1 --output=avail "$dir" | tail -n 1)"
  echo "==> disk: the extract is ~$((size / 1000000)) MB, $((avail / 1024 ** 3)) GB free in $dir (keeping $EXTRACT_RESERVE_GB GB)"
  if ((bytes + EXTRACT_RESERVE_GB * 1024 ** 3 > avail)); then
    echo "not enough disk for it: delete e.g. data/valhalla-old or an old *.failed, or lower EXTRACT_RESERVE_GB (DISK_MARGIN_GB)" >&2
    return 1
  fi
}
