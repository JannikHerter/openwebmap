#!/usr/bin/env bash
# Downloads the public transport timetables (GTFS) listed in scripts/data/transit-feeds.sh
# into data/transit/feeds/<id>.gtfs.zip. Then run scripts/data/import-transit.sh.
#
#   scripts/data/download-transit.sh          all feeds
#   scripts/data/download-transit.sh nl lu    only these feeds
#
# Feeds are only downloaded again when the server has a newer file (If-Modified-Since),
# so running this daily is cheap. ~1.1–1.3 GB for DE + NL + LU + CH (DELFI alone is ~590 MB,
# the Swiss feed 130–350 MB: in December 2026 the new year's first file had 130 MB,
# the old year's last 346 MB).
# Exit 1 if a feed failed (its older file, if any, is kept). TRANSIT_FAILED_FILE=<file>: also
# writes the ids of the feeds that failed there, one per line (empty if none did).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/data/transit/feeds"
source "$ROOT/scripts/data/transit-feeds.sh"
mkdir -p "$OUT"
source "$ROOT/scripts/data/transit-lock.sh"
transit_lock "$ROOT/data/transit" 7200 || exit 1
UA="OpenWebMap-data-scripts"

# The Swiss timetable year runs from the day after the second Saturday of December (00:00)
# to the second Saturday of the next December: its GTFS is a new dataset each year, and the
# year's file holds only that year (MOTIS imports from today on, so the year running today).
# Today is Swiss time (the change is at midnight there); OWM_TODAY (YYYY-MM-DD) overrides it for
# tests.
swiss_timetable_year() {
  python3 -I -c '
import datetime, sys
today = datetime.date.fromisoformat(sys.argv[1])
first = datetime.date(today.year, 12, 1)
second_saturday = first + datetime.timedelta(days=(5 - first.weekday()) % 7 + 7)
print(today.year + 1 if today > second_saturday else today.year)' "${OWM_TODAY:-$(TZ=Europe/Zurich date +%F)}"
}

# The address of a feed's file: opentransportdata.swiss: and data.public.lu: names resolved
resolve_url() {
  local url=$1
  if [[ $url == opentransportdata.swiss:* ]]; then
    # the dataset's permalink redirects to its newest file
    url=${url#opentransportdata.swiss:}
    local year
    year="$(swiss_timetable_year)" || return 1
    echo "https://data.opentransportdata.swiss/dataset/${url//\{year\}/$year}/permalink"
  elif [[ $url == data.public.lu:* ]]; then
    # the dataset API lists resources newest first
    curl -fsS --retry 3 --connect-timeout 30 --max-time 60 -A "$UA" "https://data.public.lu/api/1/datasets/${url#data.public.lu:}/" |
      python3 -I -c '
import json, sys
res = [r for r in json.load(sys.stdin)["resources"] if r.get("format", "").lower() in ("zip", "gtfs") or r["url"].endswith(".zip")]
res.sort(key=lambda r: r.get("last_modified") or r.get("created_at") or "", reverse=True)
print(res[0]["url"])'
  else
    echo "$url"
  fi
}

# a GTFS zip must at least contain these
valid_gtfs() {
  python3 -I -c '
import sys, zipfile
names = set(zipfile.ZipFile(sys.argv[1]).namelist())
missing = {"stops.txt", "routes.txt", "trips.txt", "stop_times.txt"} - names
sys.exit(f"missing {sorted(missing)}" if missing else 0)' "$1"
}

# Whether to ask only for a newer file (If-Modified-Since): only for the address the file came
# from. A new one (the next Swiss timetable year, a newer LU resource) is a new file, whatever
# its date: it can be older (on 10 December 2026, 2027's first file was older than 2026's last).
if_modified_since() { # file, its .source, the address now
  [[ -s $1 && ${FORCE:-0} != 1 && "$(cat "$2" 2>/dev/null)" == "$3" ]]
}

failed=0
failed_ids=()
for line in "${TRANSIT_FEEDS[@]}"; do
  IFS='|' read -r id url licence publisher <<<"$line"
  if [[ $# -gt 0 && " $* " != *" $id "* ]]; then continue; fi
  file="$OUT/$id.gtfs.zip"
  echo "==> $id: $publisher ($licence)"
  if ! real="$(resolve_url "$url")"; then
    echo "    could not resolve $url" >&2
    failed=1 failed_ids+=("$id")
    continue
  fi
  # (a server that stops sending fails the feed after 2 min, so its older file is used)
  args=(-fsSL --retry 3 --retry-delay 10 --connect-timeout 30 --speed-limit 1000 --speed-time 120
    -A "$UA" -o "$file.part" --remote-time)
  if if_modified_since "$file" "$OUT/$id.source" "$real"; then args+=(-z "$file"); fi
  if ! curl "${args[@]}" -w '    HTTP %{http_code}, %{size_download} bytes\n' "$real"; then
    echo "    download failed (an older file is kept)" >&2
    rm -f "$file.part"
    failed=1 failed_ids+=("$id")
    continue
  fi
  if [[ ! -s "$file.part" ]]; then
    echo "    not modified since $(date -r "$file" +%F), kept"
    rm -f "$file.part"
    continue
  fi
  if ! err="$(valid_gtfs "$file.part" 2>&1)"; then
    echo "    not a valid GTFS feed ($err) — keeping the old file" >&2
    rm -f "$file.part"
    failed=1 failed_ids+=("$id")
    continue
  fi
  mv "$file.part" "$file"
  echo "$real" >"$OUT/$id.source"
done
ls -la "$OUT"
[[ -z ${TRANSIT_FAILED_FILE:-} ]] || printf '%s\n' "${failed_ids[@]}" | sed '/^$/d' >"$TRANSIT_FAILED_FILE"
exit $failed
