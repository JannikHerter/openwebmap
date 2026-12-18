#!/usr/bin/env bash
# Size the proposed region in scripts/data/regions.sh without downloading the
# archives or touching data/. Prints --scenario arguments for footprint.py.
# Sizing needs the pmtiles tool from download.sh tiles, or OWM_DATA/bin/pmtiles.
# --suggest only needs curl and Python, with no data files.
#
#   scripts/bench/measure-region.sh
#   scripts/bench/measure-region.sh --bbox auto --add europe/slovakia
#   scripts/bench/measure-region.sh --suggest --add europe/france --add europe/poland
#   scripts/bench/measure-region.sh --bbox -5.2,41.3,17.2,55.1 \
#     --add europe/france=europe/france-monacco --add europe/monaco=europe/france-monacco
#
# --add GEOFABRIK[=PHOTON] adds paths for one country to this estimate only.
# Use the full box for the existing and proposed countries, west,south,east,north.
# --bbox auto includes the current map and all Geofabrik extract outlines, rounded
# out to tenths of a degree. Inspect it for overseas territories or islands.
# --suggest lists additional country extracts whose entire outlines fit in that
# rectangle, then exits. It implies --bbox auto unless given an explicit box.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
source "$ROOT/scripts/data/regions.sh"
export LC_ALL=C
box="" added=0 suggest=0
path='[a-zA-Z0-9][a-zA-Z0-9_-]*(/[a-zA-Z0-9][a-zA-Z0-9_-]*)*'
while (( $# )); do
  case "$1" in
    --help|-h) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    --suggest) suggest=1; shift ;;
    --bbox) box=${2:?--bbox needs west,south,east,north}; shift 2 ;;
    --add)
      [[ ${2:-} =~ ^$path(=$path)?$ ]] || { echo "expected --add GEOFABRIK[=PHOTON]" >&2; exit 1; }
      region_sources "${2%%=*}" "${2#*=}"
      added=1
      shift 2 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 1 ;;
  esac
done
if [[ $suggest == 1 ]]; then box=${box:-auto}; fi
if [[ -n $box ]]; then
  [[ -z $TILES_REGION ]] || { echo "choose --bbox or TILES_REGION" >&2; exit 1; }
  if [[ $box == auto || $suggest == 1 ]]; then
    # One small GeoJSON index covers all extracts. Match by path, since the
    # last part alone can name different regions on different continents.
    outlines="$(curl -fsSL --max-time 60 https://download.geofabrik.de/index-v1.json | python3 -I -c '
import json, math, sys
from urllib.parse import urlsplit

w, s, e, n = map(float, sys.argv[1].split(","))
box = sys.argv[2]
selected = set(sys.argv[3:])
areas = {}
for f in json.load(sys.stdin)["features"]:
    props = f["properties"]
    url = props.get("urls", {}).get("pbf", "")
    path = urlsplit(url).path.lstrip("/").removesuffix("-latest.osm.pbf")
    # New URLs repeat the final name: europe/andorra/andorra-latest.osm.pbf.
    parent, _, name = path.rpartition("/")
    if parent.rsplit("/", 1)[-1] == name:
        path = parent
    codes = props.get("iso3166-1:alpha2")
    if not path or (path not in selected and not codes):
        continue
    g = f.get("geometry") or {}
    if g.get("type") not in ("Polygon", "MultiPolygon"):
        continue
    polys = g["coordinates"]
    points = [p for polygon in ([polys] if g["type"] == "Polygon" else polys) if polygon for p in polygon[0]]
    if points:
        xs, ys = zip(*points)
        areas[path] = min(xs), min(ys), max(xs), max(ys), codes
if box == "auto":
    missing = selected - areas.keys()
    if missing:
        sys.exit("No Geofabrik outline for " + ", ".join(sorted(missing)) + ". Supply --bbox explicitly.")
    for path in selected:
        a, b, c, d, _ = areas[path]
        w, s, e, n = min(w, a), min(s, b), max(e, c), max(n, d)
    w, s, e, n = math.floor(w*10)/10, math.floor(s*10)/10, math.ceil(e*10)/10, math.ceil(n*10)/10
else:
    try:
        w, s, e, n = map(float, box.split(","))
    except ValueError:
        sys.exit("expected --bbox west,south,east,north in degrees")
print(w, s, e, n, sep=",")
for path in sorted(areas.keys() - selected):
    a, b, c, d, codes = areas[path]
    if w <= a and s <= b and c <= e and d <= n:
        print(",".join(codes), path)
' "$TILES_BBOX" "$box" "${GEOFABRIK_EXTRACTS[@]}")"
    box=${outlines%%$'\n'*}
    echo "Selected map bounds: $box" >&2
  fi
  python3 -I - "$TILES_BBOX" "$box" <<'PY'
import sys
try:
    w, s, e, n = map(float, sys.argv[1].split(","))
    west, south, east, north = map(float, sys.argv[2].split(","))
except ValueError:
    sys.exit("expected --bbox west,south,east,north in degrees")
if not (-180 <= west <= w < e <= east <= 180 and -90 <= south <= s < n <= north <= 90):
    sys.exit(f"the proposed --bbox must include the current map ({sys.argv[1]})")
PY
  if [[ $suggest == 1 ]]; then
    echo "Other Geofabrik country extracts inside the box (check Photon paths separately):" >&2
    tail -n +2 <<<"$outlines"
    exit 0
  fi
  TILES_BBOX=$box
elif [[ $added == 1 && -z $TILES_REGION ]]; then
  echo "--add needs --bbox for the combined region" >&2
  exit 1
fi
[[ -x $DATA/bin/pmtiles ]] || { echo "missing $DATA/bin/pmtiles (see scripts/data/download.sh tiles)" >&2; exit 1; }

# Redirects can have their own Content-Length. Only trust the final response.
content_length() {
  local bytes
  bytes=$(curl -fsSIL --max-time 60 "$1" | awk '
    /^HTTP\// { bytes = "" }
    tolower($1) == "content-length:" { sub(/\r$/, "", $2); bytes = $2 }
    END { print bytes }') || return 1
  [[ $bytes =~ ^[1-9][0-9]*$ ]] || { echo "missing Content-Length for $1" >&2; return 1; }
  echo "$bytes"
}

osm=0 photon=0
for country in "${GEOFABRIK_EXTRACTS[@]}"; do
  bytes="$(content_length "$(geofabrik_url "$country")")"
  printf '%12d  OSM %s\n' "$bytes" "$country" >&2
  osm=$((osm + bytes))
done
for country in "${PHOTON_COUNTRIES[@]}"; do
  bytes="$(content_length "$(photon_url "$country")")"
  printf '%12d  Photon %s\n' "$bytes" "$country" >&2
  photon=$((photon + bytes))
done

build="$(protomaps_build)"
area="$(tiles_area)"
echo "Reading PMTiles directories for $area (Protomaps $build, Mapterhorn z0–12)" >&2
export GOMAXPROCS=${GOMAXPROCS:-2} GOMEMLIMIT=${GOMEMLIMIT:-800MiB}
map="$(extract_bytes "https://build.protomaps.com/$build" basemap.pmtiles "$area" --download-threads=2)"
terrain="$(extract_bytes "https://download.mapterhorn.com/planet.pmtiles" terrain.pmtiles "$area" --maxzoom=12 --download-threads=2)"
awk -v osm="$osm" -v photon="$photon" -v map="$map" -v terrain="$terrain" 'BEGIN {
  printf "--scenario candidate %.9g %.9g %.9g %.9g\n", osm / 1e9, photon / 1e9, map / 1e9, terrain / 1e9
}'
