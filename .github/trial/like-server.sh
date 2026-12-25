#!/usr/bin/env bash
# like-server.sh: the machine's memory as on the serve host (read there on 25 December, 11:00): the same way
# of choosing which cached files go, and as much memory taken by what isn't a container's process
set -euo pipefail
echo "kernel $(uname -r), lru_gen was $(cat /sys/kernel/mm/lru_gen/enabled)"
echo 7 | sudo tee /sys/kernel/mm/lru_gen/enabled >/dev/null
held=0
for c in $(docker ps -q --no-trunc); do
  held=$((held + $(awk '$1 == "anon" {print int($2 / 1048576)}' "/sys/fs/cgroup/system.slice/docker-$c.scope/memory.stat")))
done
used="$(awk '/^MemTotal/ {t = $2} /^MemFree/ {f = $2} /^Cached/ {c = $2} /^Buffers/ {b = $2} END {print int((t - f - c - b) / 1024)}' /proc/meminfo)"
missing=$((${HOST_OUTSIDE_MB:-1485} - (used - held)))
docker rm -f owm-ballast-host >/dev/null 2>&1 || true
if ((missing > 20)); then
  docker run -d --name owm-ballast-host --network none --entrypoint node "$OWM_IMAGES/places:$OWM_VERSION" --max-old-space-size=64 -e \
    "const held = Buffer.alloc($missing * 2 ** 20, 1); setInterval(() => held.length, 1e6)" >/dev/null
fi
echo "lru_gen now $(cat /sys/kernel/mm/lru_gen/enabled); outside the containers' processes $((used - held)) MB, on the serve host ${HOST_OUTSIDE_MB:-1485}, so $((missing > 20 ? missing : 0)) MB more held"
