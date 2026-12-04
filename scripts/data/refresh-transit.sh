#!/usr/bin/env bash
# Daily refresh of the public transport timetables: downloads the feeds that changed
# (download-transit.sh), then imports and swaps them in (import-transit.sh), which restarts
# motis and transit. Run by the systemd timer from install-transit-timer.sh.
#
# Why daily: OpenOV rebuilds the Dutch timetable every night with new trip ids. With a copy a
# few days old, MOTIS matches only ~40 % of the Dutch realtime updates instead of ~95 %
# (docs/data-sources/transit.md, "Keep the static timetables fresh").
#
# Skips the import when the feed files are the ones the live data was built from and that
# build is less than TRANSIT_MAX_IMPORT_AGE_DAYS (default 6) days old: an import's 60 days
# start on its own day.
#   FORCE_IMPORT=1   import even so
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$ROOT/data/transit"
mkdir -p "$T"

# one transit data job at a time; download and import below run under this lock
source "$ROOT/scripts/data/transit-lock.sh"
lock=0
transit_lock "$T" now || lock=$?
if [[ $lock == 1 ]]; then
  echo "another transit data job is running (download, import or refresh): skipped"
  exit 0
fi
[[ $lock == 0 ]] || exit 1

echo "==> $(date -Is) refreshing the public transport timetables"
# first (not after the downloads, which can take ~25 min): an import whose swap a reboot
# interrupted before the check, or whose rollback's restart failed — its unverified data
# mustn't count as live (swap-staged.sh puts the previous data back and restarts). Exit 3:
# only the restart on that data failed (data/transit/live.restore) — then import anyway: the
# new data's own checked swap ends it.
repair=0
"$ROOT/scripts/data/swap-staged.sh" "$ROOT" transit-repair || repair=$?
[[ $repair == 0 || $repair == 3 ]] || exit 1
download_ok=1
"$ROOT/scripts/data/download-transit.sh" || download_ok=0
[[ $download_ok == 1 ]] || echo "    some downloads failed: importing with the older files of those" >&2

# the feed files the live data was built from (import-transit.sh writes .feeds)
done_file="$T/live/.import-done"
max_age="${TRANSIT_MAX_IMPORT_AGE_DAYS:-6}"
if [[ "${FORCE_IMPORT:-0}" != 1 && $repair == 0 && -f $done_file && -f "$T/live/.feeds" ]]; then
  now_feeds="$(cd "$T/feeds" && stat -c '%n %s %Y' -- *.gtfs.zip 2>/dev/null || true)"
  old=$(find "$done_file" -mtime "+$((max_age - 1))" | wc -l)
  if [[ $now_feeds == "$(cat "$T/live/.feeds")" && $old == 0 ]]; then
    echo "==> no feed changed since the last import ($(cat "$done_file")): nothing to do"
    exit $((1 - download_ok))
  fi
fi

if [[ -t 1 ]]; then
  "$ROOT/scripts/data/import-transit.sh"
else
  # in the journal: without MOTIS' progress bars ("  tt: [■■■   ]  3% | …", \r-separated,
  # behind cursor escapes)
  "$ROOT/scripts/data/import-transit.sh" 2>&1 | stdbuf -oL tr '\r' '\n' | sed -u 's/\x1b\[[0-9;]*[A-Za-z]//g; /^ *[a-z_]*: \[/d; /^$/d'
fi
echo "==> $(date -Is) done"
exit $((1 - download_ok))
