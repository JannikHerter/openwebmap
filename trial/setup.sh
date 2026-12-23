#!/usr/bin/env bash
# Runner setup: disk space, a swap file (SWAP_GB) and the prepared feeds on a compressed btrfs.
set -euo pipefail
df -h / /mnt 2>/dev/null; swapon --show; free -m
sudo rm -rf /usr/local/lib/android /usr/share/dotnet /opt/ghc /usr/local/.ghcup /opt/hostedtoolcache/CodeQL /usr/share/swift &
sudo swapoff -a || true
sudo fallocate -l "${SWAP_GB}G" /swap.img && sudo chmod 600 /swap.img && sudo mkswap /swap.img >/dev/null && sudo swapon /swap.img
# write mapped files (shapes) out early: dirty pages can't be dropped at the memory limit
sudo sysctl -q vm.dirty_background_bytes=67108864 vm.dirty_bytes=268435456 vm.page-cluster=0
# compress swapped pages in RAM first, the disk is slow
z=/sys/module/zswap/parameters
if [[ -d $z ]]; then
  for c in zstd lz4 lzo; do echo "$c" | sudo tee $z/compressor >/dev/null 2>&1 && break; done
  echo "${ZSWAP_POOL:-45}" | sudo tee $z/max_pool_percent >/dev/null; echo 1 | sudo tee $z/enabled >/dev/null
  grep . $z/* || true
else echo "no zswap"; fi
sudo modprobe zram 2>&1 && echo "zram is there" || true
(dd if=/dev/zero of=$RUNNER_TEMP/speed bs=1M count=3000 oflag=direct 2>&1 | tail -1; rm $RUNNER_TEMP/speed)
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
