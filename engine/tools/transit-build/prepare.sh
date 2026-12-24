#!/usr/bin/env bash
# prepare.sh <out folder> <first day, YYYY-MM-DD> <days> <feed id>…: downloads the feeds (scripts/data/download-transit.sh)
# and unpacks them as MOTIS gets them, one folder each.
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=$1 first=$2 days=$3
shift 3
source scripts/data/transit-feeds.sh
scripts/data/download-transit.sh "$@"
mkdir -p "$out"
for id in "$@"; do
  own=()
  for line in "${TRANSIT_PREPARE[@]}"; do
    rest=${line#*|}
    if [[ ${line%%|*} == "$id" ]]; then own+=("${rest%%|*}" "${rest#*|}"); fi
  done
  python3 -I scripts/data/transit-prepare-feed.py "data/transit/feeds/$id.gtfs.zip" "$out/$id" --first-day "$first" --days "$days" "${own[@]}"
  # the only copy that is needed from here on
  rm -f "data/transit/feeds/$id.gtfs.zip" "$out/$id/shapes.txt"
done
