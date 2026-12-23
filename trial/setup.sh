#!/usr/bin/env bash
# Runner setup: disk space, a swap file (SWAP_GB) and the prepared feeds on a compressed btrfs.
set -euo pipefail
df -h / /mnt 2>/dev/null; swapon --show; free -m
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift &
sudo swapoff -a || true
sudo fallocate -l "${SWAP_GB}G" /swap.img && sudo chmod 600 /swap.img && sudo mkswap /swap.img >/dev/null && sudo swapon /swap.img
wait
mkdir -p "$W/dl" "$W/run"
gh run download "$FEEDS_RUN" -R "$GITHUB_REPOSITORY" -n prepared -D "$W/dl"
cp "$W/dl/feeds.tsv" "$W/run/"
sudo truncate -s 70G /feeds.img; sudo mkfs.btrfs -q -m single /feeds.img; sudo mkdir -p /feeds
sudo mount -o loop,compress=zstd:1,noatime /feeds.img /feeds; sudo chown "$(id -u)" /feeds
t=$SECONDS
find "$W/dl" -name '*.tar.zst' -printf '%f\n' | { if [[ -n ${FEEDS_RE:-} ]]; then grep -E "$FEEDS_RE"; else cat; fi; } |
  xargs -P4 -I{} sh -c 'zstd -qdc "$1/$2" | tar -C /feeds -xf - && rm "$1/$2"' _ "$W/dl" {}
echo "unpacked in $((SECONDS - t)) s: $(ls /feeds | wc -l) feeds, $(du -sh --apparent-size /feeds | cut -f1) of text"
cat /feeds/*/stop_times.txt | wc -lc
df -h / /feeds
