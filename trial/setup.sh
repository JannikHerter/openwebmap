#!/usr/bin/env bash
# Runner setup: disk space, the product's swap script and the prepared feeds on a compressed btrfs.
set -euo pipefail
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift
scripts/ci/runner-swap.sh; swapon --show
mkdir -p "$W/dl" "$W/run"
gh run download "$FEEDS_RUN" -R "$GITHUB_REPOSITORY" -n prepared -D "$W/dl"
cp "$W/dl/feeds.tsv" "$W/run/"
sudo truncate -s 70G /feeds.img; sudo mkfs.btrfs -q -m single /feeds.img; sudo mkdir -p /feeds
sudo mount -o loop,compress=zstd:1,noatime /feeds.img /feeds; sudo chown "$(id -u)" /feeds
find "$W/dl" -name '*.tar.zst' -printf '%f\n' |
  xargs -P4 -I{} sh -c 'zstd -qdc "$1/$2" | tar -C /feeds -xf - && rm "$1/$2"' _ "$W/dl" {}
echo "$(ls /feeds | wc -l) feeds"; df -h / /feeds
