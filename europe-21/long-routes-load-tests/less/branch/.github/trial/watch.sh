#!/usr/bin/env bash
# watch.sh <out>: once a minute what is in memory, until Valhalla's container is gone (in the background)
box=openwebmap-valhalla-1
id="$(docker inspect -f '{{.Id}}' $box)"
while docker inspect "$id" >/dev/null 2>&1; do
  date +%T
  sudo python3 -I .github/trial/cached.py data/valhalla
  grep -E '^(anon|file|workingset_refault_file) ' "/sys/fs/cgroup/system.slice/docker-$id.scope/memory.stat" | xargs
  sleep 60
done >>"$1/cached.txt" 2>&1 </dev/null
