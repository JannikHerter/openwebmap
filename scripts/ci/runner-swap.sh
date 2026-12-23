#!/usr/bin/env bash
# Gives a GitHub runner (16 GB RAM) swap for a job that needs more, like the transit import
# (docs/data-sources/transit.md#import-memory): a swap file, and in front of it zswap, which
# keeps swapped pages compressed in RAM. The runner's disk only writes ~150 MB/s.
#
#   scripts/ci/runner-swap.sh [GB]     (default 32)
#
# For the job's throw-away machine only: it changes kernel settings and doesn't undo them.
set -euo pipefail

[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] ||
  { echo "only for a GitHub-hosted runner: this changes the machine's swap and kernel settings" >&2; exit 1; }

gb="${1:-32}"
file=/owm-swap.img
sudo fallocate -l "${gb}G" "$file"
sudo chmod 600 "$file"
sudo mkswap "$file" >/dev/null
sudo swapon --priority 10 "$file"

# (built into the runner's kernel, but off. Without it the import still works, only slower)
zswap=/sys/module/zswap/parameters
if [[ -d $zswap ]]; then
  echo zstd | sudo tee "$zswap/compressor" >/dev/null || echo "::warning::zswap without zstd"
  echo 45 | sudo tee "$zswap/max_pool_percent" >/dev/null
  echo 1 | sudo tee "$zswap/enabled" >/dev/null
else
  echo "::warning::no zswap in this kernel: swapping goes straight to the disk"
fi
# swap one page at a time, and rather swap finished parts of the timetable than drop the
# files the import is reading
sudo sysctl -q vm.page-cluster=0 vm.swappiness=150
free -m
