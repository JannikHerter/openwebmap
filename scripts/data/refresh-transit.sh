#!/usr/bin/env bash
# Daily refresh of the public transport timetables, in one of two ways (TRANSIT_REFRESH; the
# service gets it from install-transit-timer.sh):
#   import  (default) downloads the feeds that changed (download-transit.sh), then imports
#           and swaps them in (import-transit.sh), which restarts motis and transit. Run by
#           the daily systemd timer from install-transit-timer.sh.
#   upload  the import ran elsewhere (the daily GitHub Actions run, upload-transit.sh) and
#           left data/transit/upload/{data,manifest.sha256}: takes the manifest, copies the
#           data, checks every file against the manifest (and that it names only feeds
#           this checkout lists) and swaps the copy in like an import (swap-staged.sh: a
#           plan as the health check, else the previous data back). Run by
#           owm-transit-upload.path whenever a manifest arrives. Without one: nothing to do.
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

# (the service has it from install-transit-timer.sh, which wrote it into the unit; a run by
# hand reads infra/.env, where the installer took it from)
MODE="${TRANSIT_REFRESH:-}"
if [[ -z $MODE && -f "$ROOT/infra/.env" ]]; then
  MODE="$(sed -n 's/^TRANSIT_REFRESH=//p' "$ROOT/infra/.env" | tail -n 1 | tr -d "\"'")"
fi
MODE="${MODE:-import}"
[[ $MODE == import || $MODE == upload ]] || { echo "TRANSIT_REFRESH must be import or upload, not $MODE" >&2; exit 1; }

# An upload's manifest is taken out of the upload directory before anything else (whatever
# is at that path, so nothing there survives this run): this run then decides about that
# upload whatever happens below, and the path unit (PathExists) doesn't start it again and
# again
U="$T/upload"
taken=0
if [[ $MODE == upload ]] && [[ -e $U/manifest.sha256 || -L $U/manifest.sha256 ]]; then
  rm -rf "$T/upload.sha256"
  mv -fT "$U/manifest.sha256" "$T/upload.sha256" && taken=1
fi

# one transit data job at a time; download and import below run under this lock
source "$ROOT/scripts/data/transit-lock.sh"
lock=0
# (an upload waits, but less than the service's 2 h timeout: its swap must fit after it)
if [[ $MODE == upload ]]; then transit_lock "$T" 3600 || lock=$?; else transit_lock "$T" now || lock=$?; fi
if [[ $lock == 1 ]]; then
  echo "another transit data job is running (download, import or refresh): skipped"
  exit $taken # (an upload skipped is an upload lost: a failure)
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

# check_urls <data dir>: every address the services will fetch from is one this checkout
# lists (transit-feeds.sh): MOTIS' config.yml only the transit service's realtime relay (which
# asks each publisher one feed at a time), the transit service's lists only their own feeds.
# The uploader decides about timetables, not about where the box connects to. config.yml as
# MOTIS writes it is plain "key: value" lines: anything else (quotes, escapes, flow style) is
# refused, so no address can hide in it.
check_urls() {
  source "$ROOT/scripts/data/transit-feeds.sh"
  { printf 'rt %s\n' "${TRANSIT_RT_FEEDS[@]}"; printf 'gbfs %s\n' "${TRANSIT_GBFS_FEEDS[@]}"; } | cut -d'|' -f1,2 |
    python3 -I -c '
import json, re, sys
d, relay = sys.argv[1], re.escape(sys.argv[2])
allowed = {"rt": set(), "gbfs": set()}
for line in sys.stdin:
    kind, url = line.split(" ", 1)[0], line.split("|")[1].strip()
    allowed[kind].add(url)
def relay_ok(u):
    return re.fullmatch(relay + r"/internal/gtfs-rt/[a-z]+-[0-9]+", u)
for n, line in enumerate(open(f"{d}/config.yml", encoding="utf-8"), 1):
    if not line.strip():
        continue
    m = re.fullmatch(r" *(?:- )?([A-Za-z_-]+):(?: ([A-Za-z0-9_./:-]+))?\n?", line)
    if not m:
        sys.exit(f"config.yml:{n}: not a plain key: value line")
    if (m[1] == "url" or "//" in (m[2] or "")) and not relay_ok(m[2] or ""):
        sys.exit(f"config.yml:{n}: {m[2]} is not the realtime relay")
for name, kind in (("gbfs-feeds.json", "gbfs"), ("gtfsrt-feeds.json", "rt")):
    for f in json.load(open(f"{d}/{name}", encoding="utf-8")):
        if set(f) != {"id", "url"} or not isinstance(f["id"], str) or f["url"] not in allowed[kind]:
            sys.exit(f"{name}: {json.dumps(f)} is not a feed this box lists")
' "$1" "${TRANSIT_RT_RELAY_URL:-http://transit:8096}"
}

if [[ $MODE == upload ]]; then
  [[ $taken == 1 ]] || { echo "==> no upload waiting ($U/manifest.sha256)"; exit 0; }
  staged="$T/live.upload"
  reject() { echo "the upload $*: rejected" >&2; exit 1; }
  [[ -f $T/upload.sha256 && ! -L $T/upload.sha256 ]] || reject "has a manifest that isn't a file"
  rm -rf "$staged" "$staged.partial"
  trap 'rm -rf "$staged.partial"' EXIT # (a rejected copy, 2 GB)
  # a copy, not a rename: an uploader still (or already again) writing into upload/data
  # changes neither this copy nor what the checks below saw
  cp -a --reflink=auto "$U/data" "$staged.partial"
  # only regular files (no links pointing out of the data), exactly those the manifest lists
  # ("<sha256>  ./<path>" lines, upload-transit.sh), each with its listed contents
  [[ -z "$(find "$staged.partial" ! -type f ! -type d -print -quit)" ]] || reject "has something other than files and directories"
  diff <(cut -c67- "$T/upload.sha256" | sort) <(cd "$staged.partial" && find . -type f | sort) >/dev/null ||
    reject "has other files than its manifest lists (cut short, or a newer upload under way)"
  (cd "$staged.partial" && sha256sum --quiet --strict -c "$T/upload.sha256") || reject "differs from its manifest"
  [[ -f "$staged.partial/.import-done" ]] || reject "has no .import-done"
  check_urls "$staged.partial" || reject "names feeds this box doesn't list"
  # never back to older data (an upload that waited while the box imported itself)
  if [[ -f $T/live/.import-done ]] &&
    (($(date -d "$(cat "$staged.partial/.import-done")" +%s) <= $(date -d "$(cat "$T/live/.import-done")" +%s))); then
    reject "is not newer than the live data ($(cat "$T/live/.import-done"))"
  fi
  mv -T "$staged.partial" "$staged"
  echo "==> upload checked: import of $(cat "$staged/.import-done"), from $(cat "$staged/.built-by" 2>/dev/null || echo "?")"
  STAGED=.upload "$ROOT/scripts/data/swap-staged.sh" "$ROOT" transit
  echo "==> $(date -Is) done"
  exit 0
fi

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
