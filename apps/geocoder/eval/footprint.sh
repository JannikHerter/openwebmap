#!/usr/bin/env bash
# Memory footprint of a Docker container from its cgroup (v2): current and peak usage, anonymous
# memory (heap) and file-backed memory (page cache, mmapped index files), plus swap.
#
#   apps/geocoder/eval/footprint.sh <container> [interval-seconds]
#
# With an interval it prints a line every N seconds until interrupted (e.g. during run.ts).
set -euo pipefail

name="${1:?usage: footprint.sh <container> [interval-seconds]}"
interval="${2:-}"
id="$(docker inspect -f '{{.Id}}' "$name")"
dir="/sys/fs/cgroup/system.slice/docker-${id}.scope"
[[ -d "$dir" ]] || dir="$(find /sys/fs/cgroup -maxdepth 4 -type d -name "*${id}*" | head -n1)"
[[ -d "$dir" ]] || { echo "no cgroup directory for $name ($id)" >&2; exit 1; }

mib() { awk -v b="$1" 'BEGIN { printf "%8.1f MiB", b / 1048576 }'; }
stat() { awk -v k="$1" '$1 == k { print $2 }' "$dir/memory.stat"; }

show() {
  local current peak swap
  current="$(cat "$dir/memory.current")"
  peak="$(cat "$dir/memory.peak" 2>/dev/null || echo 0)"
  swap="$(cat "$dir/memory.swap.current" 2>/dev/null || echo 0)"
  printf '%s  current %s  peak %s  anon %s  file %s  swap %s\n' "$(date +%T)" \
    "$(mib "$current")" "$(mib "$peak")" "$(mib "$(stat anon)")" "$(mib "$(stat file)")" \
    "$(mib "$swap")"
}

if [[ -n "$interval" ]]; then
  while true; do show; sleep "$interval"; done
else
  show
fi
