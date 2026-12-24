#!/usr/bin/env bash
# prepare.sh <out folder> <first day, YYYY-MM-DD> <days> <feed id>…: downloads the feeds (scripts/data/download-transit.sh)
# and unpacks them as MOTIS gets them, one folder each. HAVE=1: they are downloaded already.
set -euo pipefail
out=$(realpath -m "$1")
cd "$(dirname "$0")/../../.."
first=$2 days=$3
shift 3
source scripts/data/transit-feeds.sh
[[ -n ${HAVE:-} ]] || scripts/data/download-transit.sh "$@"
mkdir -p "$out"
for id in "$@"; do
  own=()
  for line in "${TRANSIT_PREPARE[@]}"; do
    rest=${line#*|}
    if [[ ${line%%|*} == "$id" ]]; then own+=("${rest%%|*}" "${rest#*|}"); fi
  done
  python3 -I scripts/data/transit-prepare-feed.py "data/transit/feeds/$id.gtfs.zip" "$out/$id" --first-day "$first" --days "$days" "${own[@]}"
  rm -f "$out/$id/shapes.txt"
done
