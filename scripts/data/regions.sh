# Region definition shared by the data scripts.
# A region is a list of Geofabrik extracts + Photon country dumps + country boundary
# relations + a bounding box for tiles.
# To add a country: append it to the four lists and widen the bbox; the apps, the places
# service and more have copies of the region too: the checklist in
# docs/research/2026-12-expansion-audit.md#how-to-add-a-country names every file.
# The two download sites name some countries differently (Photon: "luxemburg",
# "switzerland-liechtenstein", "france-monacco"; Geofabrik has Liechtenstein and Monaco on
# their own): check both folders.

GEOFABRIK_EXTRACTS=(
  "europe/germany"
  "europe/netherlands"
  "europe/belgium"
  "europe/luxembourg"
  "europe/austria"
  "europe/switzerland"
  "europe/liechtenstein"
)
# GraphHopper's download folder spells it "luxemburg", and has one dump for Switzerland and
# Liechtenstein together
PHOTON_COUNTRIES=(
  "europe/germany"
  "europe/netherlands"
  "europe/belgium"
  "europe/luxemburg"
  "europe/austria"
  "europe/switzerland-liechtenstein"
)
# OSM relation ids of the countries' boundaries (admin_level=2), fetched complete for
# Valhalla's admins.sqlite (see download_boundaries in download.sh). Look them up on
# openstreetmap.org (search the country, "boundary=administrative, admin_level=2"); for a
# kingdom/overseas country use the admin_level=2 relation, not the mainland one.
COUNTRY_RELATIONS=(
  51477   # Deutschland
  2323309 # Nederland (Koninkrijk der Nederlanden; 47796 is only the European part, level 3)
  52411   # België / Belgique / Belgien
  2171347 # Lëtzebuerg
  16239   # Österreich
  51701   # Schweiz / Suisse / Svizzera / Svizra
  1155955 # Liechtenstein
)
# ISO codes of the countries, for the Overture places (build-overture.sh)
OVERTURE_COUNTRIES=(DE NL BE LU AT CH LI)
# west,south,east,north — also update REGION_BOUNDS in apps/web/src/config.ts and
# apps/android/.../core/geo/Region.kt (Android refuses routes outside its copy), REGION in
# apps/places/src/region.ts, then export-native-style (the Android styles carry the box)
TILES_BBOX="2.5,45.8,17.2,55.1"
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
