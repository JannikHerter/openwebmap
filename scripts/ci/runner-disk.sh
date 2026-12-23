#!/usr/bin/env bash
# Makes room for the unpacked timetables on a GitHub runner, before import-transit.sh and after
# the swap file (it counts what is free then). When the feeds in data/transit/feeds and the
# import's result fit on the disk as they are, it does nothing. Otherwise it deletes the
# runner's preinstalled SDKs and mounts a compressed disk (btrfs in a file) where the import
# unpacks the feeds: GTFS shrinks to about a seventh, and MOTIS reads it as fast
# (docs/data-sources/transit.md#import-memory). Fails when even that is too small.
#
#   scripts/ci/runner-disk.sh
#
# For the job's throw-away machine only: it deletes software and doesn't undo the mount.
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] ||
  { echo "only for a GitHub-hosted runner: this deletes the machine's SDKs" >&2; exit 1; }
cd "$(dirname "$0")/../.."
feeds=data/transit/feeds
unpacked=data/transit/build/feeds

# What to do for so many GB of text with so many GB free: "fits", the compressed disk's size in
# GB, or nothing when that is too small. The result is 0.36 times the text for all of Europe
# (58 and 21 GB, 2026-12-23), the text a seventh of its size on the compressed disk.
room() { # text, free
  local rest=$(($2 - $1 * 4 / 10 - 5)) # (5: the report, the archives of transit-store.py …)
  if ((rest >= $1)); then echo fits; elif ((rest > $1 / 6)); then echo "$rest"; fi
}
free() { df --output=avail -B1G . | tail -1 | tr -d ' '; }

# (all their trips: those outside the imported days are left out, so it is less in the end)
text="$(python3 -I - "$feeds" <<'PY'
import glob, sys, zipfile
size = 0
for path in glob.glob(f"{sys.argv[1]}/*.gtfs.zip"):
    try:
        with zipfile.ZipFile(path) as z:
            size += sum(f.file_size for f in z.infolist())
    except (OSError, zipfile.BadZipFile):
        pass  # (the import says so)
print(-(-size // 2**30))
PY
)"
echo "==> $text GB of timetables to unpack, $(free) GB free"
if [[ "$(room "$text" "$(free)")" == fits ]]; then exit; fi

sudo rm -rf /usr/local/lib/android /usr/share/dotnet /usr/share/swift /opt/ghc /usr/local/.ghcup \
  /opt/hostedtoolcache/CodeQL
size="$(room "$text" "$(free)")"
if [[ -z $size ]]; then
  echo "::error::the runner's disk is too small for $text GB of timetables and the import's result: $(free) GB free without the SDKs (docs/hosting.md#updating-data)"
  exit 1
fi
if [[ $size == fits ]]; then size=$text; fi
image=/owm-feeds.img
sudo truncate -s "${size}G" "$image"
sudo mkfs.btrfs -q -m single "$image"
mkdir -p "$unpacked"
sudo mount -o loop,compress=zstd:1,noatime "$image" "$unpacked"
sudo chown "$(id -u):$(id -g)" "$unpacked"
echo "==> the feeds are unpacked onto a compressed disk of $size GB, $(free) GB free without the SDKs"
