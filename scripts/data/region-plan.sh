#!/usr/bin/env bash
# What a run of .github/workflows/region-data.yml builds, as "key=value" lines for
# $GITHUB_OUTPUT: the day of the OSM data, the Protomaps build, and the countries in groups of
# about the same size, one job each.
#
#   scripts/data/region-plan.sh [groups]     (default 6)
#
# All jobs take the data of one day (OSM_DATE, download.sh), or a road could end at a border in
# the graph that the map shows closed. The newest day Geofabrik has all the countries of: it
# publishes them one after the other during the night. OSM_DATE=yymmdd asks for that day.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/scripts/data/regions.sh"
groups="${1:-6}"

# size of every country's file of that day, one "bytes extract" a line; fails if one is missing
sizes() {
  local extract size
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do
    size="$(curl -fsSIL --retry 5 --retry-delay 20 --connect-timeout 30 \
      "https://download.geofabrik.de/$extract-$1.osm.pbf" 2>/dev/null |
      tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: //p' | tail -n 1)" || return 1
    [[ $size =~ ^[0-9]{5,}$ ]] || return 1
    echo "$size $extract"
  done
}

if [[ -n ${OSM_DATE:-} ]]; then days=("$OSM_DATE")
else mapfile -t days < <(for i in 0 1 2 3 4; do date -u -d "$i days ago" +%y%m%d; done); fi
found=""
for day in "${days[@]}"; do
  if list="$(sizes "$day")"; then found=$day; break; fi
  echo "Geofabrik doesn't have every country of $day" >&2
done
[[ -n $found ]] || { echo "no day with all of: ${GEOFABRIK_EXTRACTS[*]}" >&2; exit 1; }

echo "osm_date=$found"
echo "basemap_build=$("$ROOT/scripts/data/download.sh" basemap-build)"
# the biggest first, each into the group that has least so far
printf 'groups=%s\n' "$(python3 -I -c '
import json, sys
groups = [[0, []] for _ in range(int(sys.argv[1]))]
for size, extract in sorted((line.split() for line in sys.stdin), key=lambda e: -int(e[0])):
    group = min(groups, key=lambda g: g[0])
    group[0] += int(size)
    group[1].append(extract)
groups = [g for g in groups if g[1]]
print(json.dumps([{"id": i, "extracts": " ".join(g[1])} for i, g in enumerate(groups)]))
' "$groups" <<<"$list")"
awk '{ n += $1 } END { printf "osm_bytes=%.0f\n", n }' <<<"$list"
