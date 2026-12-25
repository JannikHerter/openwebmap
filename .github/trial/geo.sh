#!/usr/bin/env bash
# geo.sh <out>: every 5 s the geocoder's cached files and the machine's free memory, one line each, until the
# stack is gone for a minute (in the background; a deploy in between gives the container a new id)
exec >>"$1/geocoder.tsv" 2>/dev/null </dev/null
echo "time file_MB active_MB inactive_MB again_MB read_MB majfault evicted_by_the_machine_MB limit_hits free_MB outside_containers_MB locked_MB"
gone=0
while ((gone < 12)); do
  id="$(docker inspect -f '{{.Id}}' openwebmap-geocoder-1)" && gone=0 || { gone=$((gone + 1)); sleep 5; continue; }
  cg="/sys/fs/cgroup/system.slice/docker-$id.scope"
  running=0
  for c in $(docker ps -q --no-trunc); do
    running=$((running + $(awk '$1 == "file" {print int($2 / 1048576)}' "/sys/fs/cgroup/system.slice/docker-$c.scope/memory.stat")))
  done
  all="$(awk '$1 == "file" {print int($2 / 1048576)}' /sys/fs/cgroup/system.slice/memory.stat)"
  awk -v now="$(date +%T)" -v outside="$((all - running))" '
    FILENAME ~ /memory.stat/ { s[$1] = $2 }
    FILENAME ~ /io.stat/ { for (i = 2; i <= NF; i++) if (split($i, a, "=") == 2 && a[1] == "rbytes" && a[2] > r) r = a[2] }
    FILENAME ~ /memory.events/ { e[$1] = $2 }
    FILENAME ~ /meminfo/ && $1 == "MemFree:" { free = $2 / 1024 }
    END { M = 1048576; printf "%s %d %d %d %d %d %d %d %d %d %d %d\n", now, s["file"] / M, s["active_file"] / M, s["inactive_file"] / M,
      s["workingset_refault_file"] * 4096 / M, r / M, s["pgmajfault"], s["pgscan_kswapd"] * 4096 / M, e["max"], free, outside, s["unevictable"] / M }
  ' "$cg/memory.stat" "$cg/io.stat" "$cg/memory.events" /proc/meminfo
  sleep 5
done
