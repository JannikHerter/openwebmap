#!/usr/bin/env bash
# Daily refresh of the public transport timetables, in one of two ways (TRANSIT_REFRESH; the
# service gets it from install-transit-timer.sh):
#   import  (default) downloads the feeds that changed (download-transit.sh), then imports
#           and swaps them in (import-transit.sh), which restarts motis and transit. Run by
#           the daily systemd timer from install-transit-timer.sh.
#   upload  the import ran elsewhere (the daily GitHub Actions run, upload-transit.sh) and
#           left data/transit/upload/{data,manifest.sha256}: takes the manifest, copies the
#           data, checks every file against the manifest (and that it names only realtime
#           feeds this checkout lists), writes the shared vehicles' feed lists itself and swaps
#           the copy in like an import (swap-staged.sh: a plan as the health check, else the
#           previous data back). Run by owm-transit-upload.path whenever a manifest arrives
#           (without one: an error).
#
# A feed that couldn't be downloaded or imported is in the data with its older file, or left
# out: that alone doesn't fail the run. It does once a watched feed's file is too old or runs out, many
# feeds fail at once, or realtime names trips of a feed that shouldn't (.stale-feeds in the data, transit-feeds.py report): the data goes live all
# the same, then the run fails and the monitor alerts, with the report at the end of the log.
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

# check_urls <data dir>: every address the services will fetch from is one this checkout
# lists (transit-feeds.sh): MOTIS' config.yml only the transit service's realtime relay (which
# asks each publisher one feed at a time), the relay's list only its own feeds.
# The uploader decides about timetables, not about where the box connects to. config.yml as
# MOTIS writes it is plain "key: value" lines: anything else (quotes, escapes, flow style) is
# refused, so no address can hide in it.
check_urls() {
  source "$ROOT/scripts/data/transit-feeds.sh"
  # (a region can have no realtime feed: then no "rt" line, not an empty one)
  { [[ ${#TRANSIT_RT_FEEDS[@]} == 0 ]] || printf '%s\n' "${TRANSIT_RT_FEEDS[@]}"; } | cut -d'|' -f1,2,4 |
    python3 -I -c '
import json, re, sys
d, relay = sys.argv[1], re.escape(sys.argv[2])
# (id, url) of each feed, the ids as import-transit.sh writes them ("<feed>-<n>" for realtime)
allowed, count = set(), {}
for line in sys.stdin:
    name, url, *adapter = line.rstrip("\n").split("|")
    count[name] = count.get(name, 0) + 1
    allowed.add((f"{name}-{count[name]}", url, *adapter))
def relay_ok(u):
    return re.fullmatch(relay + r"/internal/gtfs-rt/[a-z0-9]+(-[a-z0-9]+)*-[0-9]+", u)
for n, line in enumerate(open(f"{d}/config.yml", encoding="utf-8"), 1):
    if not line.strip():
        continue
    m = re.fullmatch(r" *(?:- )?([A-Za-z0-9_-]+):(?: ([A-Za-z0-9_./:-]+))?\n?", line)
    if not m:
        sys.exit(f"config.yml:{n}: not a plain key: value line")
    if (m[1] == "url" or "//" in (m[2] or "")) and not relay_ok(m[2] or ""):
        sys.exit(f"config.yml:{n}: {m[2]} is not the realtime relay")
name = "gtfsrt-feeds.json"
feeds = json.load(open(f"{d}/{name}", encoding="utf-8"))
if not isinstance(feeds, list):
    sys.exit(f"{name}: not a list")
for f in feeds:
    if (not isinstance(f, dict) or set(f) not in ({"id", "url"}, {"id", "url", "adapter"})
            or tuple(f[k] for k in ("id", "url", "adapter") if k in f) not in allowed):
        sys.exit(f"{name}: {json.dumps(f)} is not a feed this box lists")
if len({f["id"] for f in feeds}) != len(feeds):
    sys.exit(f"{name}: an id twice")
' "$1" "${TRANSIT_RT_RELAY_URL:-http://transit:8096}"
}

# "refresh-transit.sh check <data dir>": only these checks, on an import made elsewhere (the
# workflow runs it on every import, also for pull requests: a change that the box would refuse
# shows there, not as the next morning's alert)
if [[ ${1:-} == check ]]; then
  check_urls "${2:?usage: refresh-transit.sh check <data dir>}"
  echo "==> $2: only feeds this checkout lists"
  exit 0
fi

# An upload's manifest is taken out of the upload directory before anything else (whatever
# is at that path, so nothing there survives this run): this run then decides about that
# upload whatever happens below, and the path unit (PathExists) doesn't start it again and
# again
U="$T/upload"
taken=0
if [[ $MODE == upload ]] && [[ -e $U/manifest.sha256 || -L $U/manifest.sha256 ]]; then
  rm -rf "$T/upload.sha256"
  mv -fT "$U/manifest.sha256" "$T/upload.sha256" && taken=1
  # (now, not when the manifest was made, before the data was sent: what is written later in
  # upload/data belongs to the next upload, see the end)
  touch --no-dereference "$T/upload.sha256"
fi

# one transit data job at a time; download and import below run under this lock
source "$ROOT/scripts/data/transit-lock.sh"
lock=0
# (an upload waits, but less than the service's 2 h timeout: its swap must fit after it. An
# import only waits for scripts/monitor/restart.py, which holds the lock while it restarts a service)
if [[ $MODE == upload ]]; then transit_lock "$T" 3600 || lock=$?; else transit_lock "$T" 90 || lock=$?; fi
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


if [[ $MODE == upload ]]; then
  # (an error: a run that starts without one, e.g. by hand, mustn't count as the day's run)
  [[ $taken == 1 ]] || { echo "no upload waiting ($U/manifest.sha256)" >&2; exit 1; }
  staged="$T/live.upload"
  reject() { echo "the upload $*: rejected" >&2; exit 1; }
  [[ -f $T/upload.sha256 && ! -L $T/upload.sha256 ]] || reject "has a manifest that isn't a file"
  # (an upload that a rollback moved back there can be packed)
  "$ROOT/scripts/data/packed-files.sh" drop "$staged"
  # Not live.*: root mounts images in those folders, also at boot (setup-packed-files.sh), and
  # this copy isn't checked yet. Cut off here, it must not lie under such a name.
  copy="$T/upload.partial"
  rm -rf "$copy"
  trap 'rm -rf "$copy"' EXIT # (a rejected copy, 2 GB)
  # a copy, not a rename: an uploader still (or already again) writing into upload/data
  # changes neither this copy nor what the checks below saw
  cp -a --reflink=auto "$U/data" "$copy"
  # only regular files (no links pointing out of the data), and the copy's own manifest, made
  # as upload-transit.sh makes it, must be the uploaded one byte for byte: exactly these
  # files with these contents (no path from the upload is opened)
  [[ -z "$(find "$copy" ! -type f ! -type d -print -quit)" ]] || reject "has something other than files and directories"
  # (an image this box didn't make is never mounted: packed-files.sh)
  [[ ! -e $copy/packed.erofs && ! -e $copy/packed ]] || reject "has a packed image"
  (cd "$copy" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0r sha256sum) | cmp -s - "$T/upload.sha256" ||
    reject "differs from its manifest (cut short, or a newer upload under way)"
  [[ -f "$copy/.import-done" ]] || reject "has no .import-done"
  check_urls "$copy" || reject "names feeds this box doesn't list"
  # the shared vehicles from this checkout's list, whatever the upload says about them: no
  # address, header or credit comes from outside, and the two lists may differ
  # (new files: the copy keeps hard links, and writing into one would change the other file too)
  rm -rf -- "$copy/gbfs-feeds.json" "$copy/gbfs-header-feeds.json"
  python3 -I "$ROOT/scripts/data/sharing-feeds.py" json >"$copy/gbfs-feeds.json"
  python3 -I "$ROOT/scripts/data/sharing-feeds.py" json-header >"$copy/gbfs-header-feeds.json"
  # never back to older data (an upload that waited while the box imported itself), nor to a
  # date that would hold off the next days' uploads
  # (the uploader's small files read capped: the journal and the monitor show them)
  done_at="$(head -c 64 "$copy/.import-done")"
  new="$(date -d "$done_at" +%s)" || reject "has an unreadable .import-done"
  ((new <= $(date +%s) + 3600)) || reject "is from the future ($done_at)"
  if [[ -f $T/live/.import-done ]] && old="$(date -d "$(cat "$T/live/.import-done")" +%s)"; then
    ((new > old)) || reject "is not newer than the live data ($(cat "$T/live/.import-done"))"
  fi
  # feed ids (a-z, 0-9, -) on lines of their own, or no file (hundreds of feeds: 64 KB)
  stale=""
  if [[ -e $copy/.stale-feeds ]]; then
    stale="$(head -c 65536 "$copy/.stale-feeds" | paste -sd ' ')"
    [[ $stale =~ ^[a-z0-9-]+( [a-z0-9-]+)*$ ]] || reject "has an unreadable .stale-feeds"
  fi
  # the import's report for this log, and so for the monitor, which gets its last 40 lines
  # (text from outside: capped, and nothing but printable characters)
  report=""
  if [[ -f $copy/report.md ]]; then
    report="$(head -c 4000 "$copy/report.md" | LC_ALL=C tr -cd '\n -~' | head -n 25)"
  fi
  mv -T "$copy" "$staged"
  echo "==> upload checked: import of $done_at, from $(head -c 200 "$staged/.built-by" 2>/dev/null || echo "?")"
  STAGED=.upload "$ROOT/scripts/data/swap-staged.sh" "$ROOT" transit
  # Live now (and packed there, packed-files.sh): the upload itself goes, unpacked it would be
  # the largest thing here. The next one is sent whole, compressed (upload-transit.sh). Not
  # when somebody has begun to write that already.
  if [[ -d $U/data && ! -e $U/manifest.sha256 && -z "$(find "$U/data" -cnewer "$T/upload.sha256" -print -quit)" ]]; then
    rm -rf "$U/data"
  fi
  [[ -z $report ]] || printf '%s\n' "$report"
  echo "==> $(date -Is) done"
  if [[ -n $stale ]]; then
    # (the monitor gets the last 40 lines)
    echo "    but these feeds need a look (too old, many failed at once, realtime against rt_trips, or many stops in a wrong place, see the report): ${stale:0:1500}" >&2
    exit 1
  fi
  exit 0
fi

"$ROOT/scripts/data/download-transit.sh"

# the feed files the live data was built from (import-transit.sh writes .feeds)
done_file="$T/live/.import-done"
max_age="${TRANSIT_MAX_IMPORT_AGE_DAYS:-6}"
if [[ "${FORCE_IMPORT:-0}" != 1 && $repair == 0 && -f $done_file && -f "$T/live/.feeds" ]]; then
  now_feeds="$(cd "$T/feeds" && stat -c '%n %s %Y' -- *.gtfs.zip 2>/dev/null || true)"
  old=$(find "$done_file" -mtime "+$((max_age - 1))" | wc -l)
  if [[ $now_feeds == "$(cat "$T/live/.feeds")" && $old == 0 ]]; then
    echo "==> no feed changed since the last import ($(cat "$done_file")): nothing to do"
    # (exit 1 when somebody should look)
    python3 -I "$ROOT/scripts/data/transit-feeds.py" report || exit 1
    exit 0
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
python3 -I "$ROOT/scripts/data/transit-feeds.py" report || exit 1
