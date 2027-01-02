#!/usr/bin/env bash
# Where do the speed limit signs in open street photos disagree with the map?
#   apps/signs/check-area.sh <west> <south> <east> <north> <findings.geojson>
# Reads the area's part of Panoramax' weekly dump (a city takes seconds) and asks the local Valhalla
# which road each sign stands at. It only writes the list (docs/data-sources/street-signs.md).
set -euo pipefail
[[ $# == 5 ]] || { sed -n '2,5s/^# \{0,1\}//p' "$0" >&2; exit 64; }
for v in "${@:1:4}"; do
  [[ $v =~ ^-?[0-9]+(\.[0-9]+)?$ ]] || { echo "not a coordinate: $v" >&2; exit 64; }
done
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../../scripts/data/duckdb.sh
source "$here/../../scripts/data/duckdb.sh"
install_duckdb "$here/../../data/bin"

changed="$(curl -fsSI https://api.panoramax.xyz/data/geoparquet/panoramax.parquet |
  sed -n 's/^last-modified: *//Ip' | tr -d '\r')"
[[ $changed ]] || { echo "the dump's date is unknown" >&2; exit 1; }
photos="$(mktemp "$here/../../data/signs.XXXXXX")" # (/tmp may be memory, a region is big)
trap 'rm -f "$photos"' EXIT
{
  echo "set threads = 2; set memory_limit = '1500MB';"
  echo "set variable west = $1; set variable south = $2; set variable east = $3; set variable north = $4;"
  cat "$here/extract.sql"
} | "$DUCKDB" -no-agent -bail >"$photos"
node "$here/src/main.ts" "$photos" "$5" --dump "$(date -ud "$changed" +%F)" \
  --valhalla "${VALHALLA_URL:-http://localhost:8002}"
