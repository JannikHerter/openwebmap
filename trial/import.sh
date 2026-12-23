#!/usr/bin/env bash
# One import of FEEDS_DIR (folders) with IMAGE at MEM + swap, heap (anon + swapped) per phase.
#   NAME MEM SWAP(total mem+swap) IMAGE FEEDS_DIR OUT; ORDER=file with feed ids (default: config order)
set -euo pipefail
W=$OUT; mkdir -p "$W/data"
{
  cat <<YAML
server: { port: 8080, web_folder: /nonexistent }
logging: { log_level: info }
street_routing: false
osr_footpath: false
geocoding: false
reverse_geocoding: false
elevators: false
limits: { stoptimes_max_results: 200, plan_max_results: 32, plan_max_search_window_minutes: 720, stops_max_results: 2000, onetomany_max_many: 32, onetoall_max_results: 250000, onetoall_max_travel_minutes: 180, routing_max_timeout_seconds: ${TIMEOUT:-20} }
timetable:
  first_day: 2026-12-23
  num_days: 60
  railviz: false
  with_shapes: ${SHAPES:-true}
  adjust_footpaths: true
  merge_dupes_inter_src: true
  link_stop_distance: 100
  max_footpath_length: 15
  datasets:
YAML
  for d in "$FEEDS_DIR"/*/; do
    id=$(basename "$d")
    [[ -s $d/trips.txt && -s $d/stop_times.txt ]] || { echo "skip $id" >&2; continue; }
    printf '    %s:\n      path: /feeds/%s\n      clasz_bikes_allowed: { REGIONAL: true, SUBURBAN: true, SUBWAY: true, TRAM: true, SHIP: true }\n' "$id" "$id"
  done
} >"$W/config.yml"
c=owm-imp-$NAME
docker rm -f "$c" >/dev/null 2>&1 || true
start=$(date +%s%N)
# shellcheck disable=SC2086
docker run -d --name "$c" -u "$(id -u):$(id -g)" --memory "$MEM" --memory-swap "$SWAP" ${DOCKER_ARGS:-} \
  -v "$W:/w" -v "$FEEDS_DIR:/feeds:ro" -w /w "$IMAGE" /motis import -c config.yml -d data ${IMPORT_ARGS:-} >/dev/null
cg=/sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' "$c").scope
(
  echo -e "t\theap\tanon\tswap\tfile\tdirty\twriteback\tzswap" >"$W/mem.tsv"
  while [[ -r $cg/memory.stat ]]; do
    s=$(cat "$cg/memory.swap.current" 2>/dev/null || echo 0)
    awk -v t="$((($(date +%s%N) - start) / 100000000))" -v s="$s" '{v[$1]=$2/1048576}
      END{printf "%.1f\t%d\t%d\t%d\t%d\t%d\t%d\t%d\n", t/10, v["anon"]+s/1048576, v["anon"], s/1048576, v["file"], v["file_dirty"], v["file_writeback"], v["zswap"]}' "$cg/memory.stat" >>"$W/mem.tsv" 2>/dev/null || break
    cp "$cg/memory.events" "$W/.events" 2>/dev/null || true
    sleep 1
  done
) &
code=$(docker wait "$c")
secs=$((($(date +%s%N) - start) / 1000000000))
docker logs -t "$c" 2>&1 | tr '\r' '\n' | sed 's/\x1b\[[0-9;]*[A-Za-z]//g' | grep -v '^\S* *$' >"$W/log.txt" || true
echo "== $NAME exit=$code oom=$(docker inspect -f '{{.State.OOMKilled}}' "$c") secs=$secs mem=$MEM swap=$SWAP" | tee "$W/summary.txt"
docker rm "$c" >/dev/null; wait || true
[[ $code == 0 ]] || sudo dmesg | tail -60 >"$W/dmesg.txt" || true
awk -F'\t' 'NR>1&&NF>4{if($2>h){h=$2;t=$1} if($3>a)a=$3; if($4>s)s=$4} END{printf "heap max %d MiB at %ss (resident anon max %d, swap max %d)\n",h,t,a,s}' "$W/mem.tsv" | tee -a "$W/summary.txt"
find "$W/data" -maxdepth 1 -type f -size +1M -printf '%s %f\n' | sort -rn | tee -a "$W/summary.txt"
grep -aiE 'error|what|terminate|exception|verif' "$W/log.txt" | cut -c1-300 | sort | uniq -c | sort -rn | head -20 || true
exit "$code"
