# shellcheck shell=bash
# Region shared by the data scripts. One row per country, in import order.
# To expand, add a row, widen TILES_BBOX and regenerate the clients. See
# docs/research/2026-12-expansion-audit.md#how-to-add-a-country for the checklist.
#
# country <ISO code> <OSM admin_level=2 relation> <Geofabrik path> [Photon path]
# Use the complete country relation for Valhalla's admins.sqlite (e.g. NL 2323309,
# not the European part 47796). Photon sometimes spells a name differently or
# shares one dump between neighbours. Never import a shared dump twice.
#
# REGION_COUNTRIES="be lu" takes only these rows and REGION_BBOX=w,s,e,n another box, without
# an edit: a trial, or a run of .github/workflows/region-data.yml for part of the region.
COUNTRY_CODES=() COUNTRY_RELATIONS=() GEOFABRIK_EXTRACTS=() PHOTON_COUNTRIES=()
country() {
  local photon=${4:-$3}
  [[ -z ${REGION_COUNTRIES:-} || " $REGION_COUNTRIES " == *" $1 "* ]] || return 0
  COUNTRY_CODES+=("$1")
  COUNTRY_RELATIONS+=("$2")
  [[ " ${GEOFABRIK_EXTRACTS[*]} " == *" $3 "* ]] || GEOFABRIK_EXTRACTS+=("$3")
  [[ " ${PHOTON_COUNTRIES[*]} " == *" $photon "* ]] || PHOTON_COUNTRIES+=("$photon")
}
country de 51477   europe/germany
country nl 2323309 europe/netherlands
country be 52411   europe/belgium
country lu 2171347 europe/luxembourg   europe/luxemburg
country at 16239   europe/austria
country ch 51701   europe/switzerland  europe/switzerland-liechtenstein
country li 1155955 europe/liechtenstein europe/switzerland-liechtenstein
unset -f country
for code in ${REGION_COUNTRIES:-}; do
  [[ " ${COUNTRY_CODES[*]} " == *" $code "* ]] || { echo "REGION_COUNTRIES: no $code in regions.sh" >&2; return 1; }
done
unset code

# The Overture places use the same list of ISO codes, in upper case.
# shellcheck disable=SC2034 # read by build-overture.sh after sourcing this file
OVERTURE_COUNTRIES=("${COUNTRY_CODES[@]^^}")
# After changing the list or either value, run node scripts/data/region-clients.ts
# (pass the new graph's admins.sqlite for additional countries) and export-native-style.
# west,south,east,north — full detail rectangle, including the space between countries
TILES_BBOX="2.5,45.8,17.2,55.1"
TILES_BBOX="${REGION_BBOX:-$TILES_BBOX}"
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
# extract_fits <dir> <pmtiles extract arguments…>: only with EXTRACT_RESERVE_GB set
# (remote-build.sh's tiles phase on the serve host): a dry run of the extract (it reads only
# the archive's directories) says its size, which must fit into <dir>'s free disk with
# EXTRACT_RESERVE_GB left over (+5 %: the size is rounded and leaves out the archive's
# header and directories). Needs DATA (data/bin/pmtiles).
extract_fits() {
  [[ -n ${EXTRACT_RESERVE_GB:-} ]] || return 0
  local dir=$1 out size bytes avail
  shift
  out="$("$DATA/bin/pmtiles" extract "$@" --dry-run 2>&1)" || { echo "$out" >&2; return 1; }
  # "… for an archive size of 9.4 GB" (SI units)
  size="$(tr '\r' '\n' <<<"$out" | sed -n 's/.*for an archive size of \([0-9.]*\) \([kMGT]\{0,1\}B\).*/\1 \2/p' | tail -n 1)"
  [[ -n $size ]] || { echo "pmtiles extract --dry-run printed no archive size:" >&2; echo "$out" >&2; return 1; }
  bytes="$(awk -v n="${size% *}" -v u="${size#* }" 'BEGIN {
    m["B"] = 1; m["kB"] = 1e3; m["MB"] = 1e6; m["GB"] = 1e9; m["TB"] = 1e12; printf "%.0f", n * m[u] * 1.05 }')"
  avail="$(df -B1 --output=avail "$dir" | tail -n 1)"
  echo "==> disk: the extract is $size, $((avail / 1024 ** 3)) GB free in $dir (keeping $EXTRACT_RESERVE_GB GB)"
  if ((bytes + EXTRACT_RESERVE_GB * 1024 ** 3 > avail)); then
    echo "not enough disk for it: delete e.g. data/valhalla-old or an old *.failed, or lower EXTRACT_RESERVE_GB (DISK_MARGIN_GB)" >&2
    return 1
  fi
}
