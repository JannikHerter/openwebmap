#!/usr/bin/env bash
# Serving load test: can one machine serve these files under the production memory limits, with
# all services at once? (docs/development.md#serving-load-test)
#
#   run.sh data <dir>       puts a downloaded graph, timetable or search index into data/
#   run.sh test <out dir>   starts the stack with what is there, sends the load and stops it. The
#                           results of the same requests in <out dir>/before are compared with
#   run.sh clear            deletes the data, for the next dataset
#
# For a GitHub runner (.github/workflows/serving-load-test.yml): it empties the page cache, adds
# a firewall rule and stops the stack. It refuses to run anywhere else.
#
# Env: OWM_VERSION, OWM_IMAGES, MOTIS_IMAGE (as for compose.images.yml), COUNTRIES ("de nl; all":
#      sets of requests, one after another), SETS_DIR (request sets of an earlier run, reused),
#      SECONDS_PER_RATE (120), RATES ("1 5 10"), NODE_MEMORY_MB (1307), MAP_GB (8), the
#      *_MEMORY limits of compose.16gb.yml
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] ||
  { echo "only for a GitHub-hosted runner: this empties the page cache and changes the firewall" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"
log() { echo "==> $(date +%T) $* [disk free: $(df -h --output=avail / | tail -1 | tr -d ' ')]"; }

# the file named $2 (or $2.zst) somewhere below $1 → $3, freeing the artifact's copy
take() {
  local from
  from="$(find "$1" -type f \( -name "$2" -o -name "$2.zst" \) | head -1)"
  [[ -n $from ]] || return 1
  if [[ $from == *.zst ]]; then zstd -dq --rm "$from" -o "$3/$2"; else mv "$from" "$3/$2"; fi
}

# What is in the folder decides what it is.
data() {
  local from=$1 found
  # a part of the Region data workflow (region-release.py pack): each chunk goes once it is unpacked,
  # so that the disk never holds the whole part twice
  if [[ -n $(find "$from" -maxdepth 1 -name '*.tar.zst.000') ]]; then
    mkdir "$from/part"
    for found in "$from"/*.tar.zst.[0-9]*; do cat "$found" && rm "$found"; done |
      tar -C "$from/part" --zstd -xf -
  fi
  if [[ -n $(find "$from" -name 'valhalla_tiles.tar*') ]]; then
    local f
    mkdir -p data/valhalla
    for f in valhalla_tiles.tar traffic.tar valhalla.json admins.sqlite timezones.sqlite; do
      take "$from" "$f" data/valhalla || { echo "no $f in the routing artifact" >&2; exit 1; }
    done
    # the lower bounds for long routes (ADR 0023), if the graph has them
    found="$(find "$from" -type d -name lower-bounds)"
    if [[ -n $found ]]; then mv "$found" data/valhalla/; fi
    # serving's own settings instead of the build's (the paths are set by the image at its start)
    python3 -I - data/valhalla/valhalla.json <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
c["mjolnir"].update(max_cache_size=1000000000, use_lru_mem_cache=False, lru_mem_cache_hard_control=False)
json.dump(c, open(sys.argv[1], "w"), indent=2)
PY
    scripts/data/valhalla-limits.sh >/dev/null
    log "routing: $(du -h data/valhalla/valhalla_tiles.tar | cut -f1), lower bounds: $(du -shc data/valhalla/lower-bounds 2>/dev/null | tail -1 | cut -f1)"
  elif [[ -n $(find "$from" -name '*.tar.zst' -o -name tt.bin) ]]; then
    found="$(find "$from" -name '*.tar.zst' | head -1)"
    if [[ -n $found ]]; then tar -C "$from" --zstd -xf "$found" && rm "$found"; fi
    found="$(find "$from" -name tt.bin | head -1)"
    [[ -s $found ]] || { echo "no tt.bin in the timetable artifact" >&2; exit 1; }
    found="$(dirname "$found")"
    [[ -s $found/config.yml ]] || cp "$(find "$from" -name config.yml | head -1)" "$found/"
    mkdir -p data/transit
    rm -rf data/transit/live
    mv "$found" data/transit/live
    # no realtime, no shared vehicles: they would be polled from public servers
    python3 -I - data/transit/live/config.yml <<'PY'
import re, sys
text = open(sys.argv[1]).read()
text = re.sub(r"^      rt:\n(?:        .*\n?)+", "", text, flags=re.M)
# import-transit.sh's limit, whatever a trial's config had
text = re.sub(r"(routing_max_timeout_seconds:) \d+", r"\1 20", text)
open(sys.argv[1], "w").write(text)
PY
    echo '[]' >data/transit/live/gbfs-feeds.json
    echo '[]' >data/transit/live/gtfsrt-feeds.json
    log "timetable: $(du -sh data/transit/live | cut -f1), tt.bin $(du -h data/transit/live/tt.bin | cut -f1)"
  else
    found="$(find "$from" -name meta.json -not -path '*/tantivy/*' | head -1)"
    [[ -n $found ]] || { echo "neither a graph, a timetable nor a search index in $from" >&2; exit 1; }
    mkdir -p data/geocoder
    rm -rf data/geocoder/index
    mv "$(dirname "$found")" data/geocoder/index
    log "search index: $(du -sh data/geocoder/index | cut -f1)"
  fi
  rm -rf "$from"
}

compose() {
  docker compose -f infra/docker-compose.yml -f infra/compose.16gb.yml -f infra/compose.images.yml \
    -f scripts/bench/stack/compose.yml ${EXTRA_COMPOSE:+-f "$EXTRA_COMPOSE"} --profile traffic --profile apps "$@"
}

anon_mb() { # service…: what their processes hold together
  local s id sum=0
  for s in "$@"; do
    id="$(docker inspect -f '{{.Id}}' "openwebmap-$s-1")"
    sum=$((sum + $(awk '$1 == "anon" {print int($2 / 1048576)}' "/sys/fs/cgroup/system.slice/docker-$id.scope/memory.stat")))
  done
  echo "$sum"
}

answers() { # service url started: waits for it and says how long it took
  if scripts/dev/wait-http.sh "$2" --timeout "${START_TIMEOUT:-300}" --interval 1 >/dev/null 2>&1; then
    echo "    $1 answers after $((SECONDS - $3)) s"
  else
    # (a result too: the others are measured without it)
    echo "::error::$1 doesn't answer after ${START_TIMEOUT:-300} s
$(compose ps -a "$1")
$(compose logs --tail 30 "$1")"
  fi
}

# The stack with nothing in the page cache, as after a reboot
start() {
  compose down --timeout 20 >/dev/null 2>&1 || true
  docker rm -f owm-ballast >/dev/null 2>&1 || true
  sync
  echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null
  local t0=$SECONDS
  compose up -d --no-build --quiet-pull --no-deps "${services[@]}" 2>&1 | tail -3
  local s
  for s in valhalla=8002/status transit=8096/health traffic=8090/health places=8091/health \
    gateway=8080/ geocoder=2322/status motis=8095/api/v1/health; do
    [[ " ${services[*]} " == *" ${s%%=*} "* ]] && answers "${s%%=*}" "http://127.0.0.1:${s#*=}" "$t0" &
  done
  wait
  # What the Node services hold in production with their feeds polled (measured 2026-12-23:
  # traffic 583, places 485, transit 239 MB), and don't here: held by a process that does nothing
  local idle missing
  idle="$(anon_mb traffic places transit)"
  missing=$((${NODE_MEMORY_MB:-1307} - idle))
  if ((missing > 0)); then
    docker run -d --name owm-ballast --network none --entrypoint node \
      "$OWM_IMAGES/places:$OWM_VERSION" --max-old-space-size=64 -e \
      "const held = Buffer.alloc($missing * 2 ** 20, 1); setInterval(() => held.length, 1e6)" >/dev/null
  fi
  log "up in $((SECONDS - t0)) s; Node services hold $idle MB, ballast $((missing > 0 ? missing : 0)) MB"
}

disk_speed() {
  command -v fio >/dev/null || sudo apt-get install -y -qq fio >/dev/null
  local file=$1 size
  # (the file was just written: without this its flushing is measured)
  sync "$file"
  for size in 4k 128k; do
    fio --name=read --filename="$file" --readonly --rw=randread --bs=$size --direct=1 --ioengine=psync \
      --numjobs=4 --time_based --runtime=8 --group_reporting --output-format=json |
      jq -r --arg s "$size" '.jobs[0].read | "disk, random \($s) reads, 4 at a time: \(.bw_bytes / 1e6 | floor) MB/s, \(.iops | floor)/s, p50 \(.clat_ns.percentile["50.000000"] / 1e6 * 100 | floor / 100) ms, p99 \(.clat_ns.percentile["99.000000"] / 1e6 * 100 | floor / 100) ms"'
  done
}

test_stack() {
  local out=$1 set name label rate departure without=()
  mkdir -p "$out" data/{transit/live,geocoder,tiles/offline,assets,traffic,places-cache}
  # the map archive's place on the disk and in the gateway's cache; what is in it doesn't matter
  head -c "${MAP_GB:-8}G" /dev/urandom >data/tiles/basemap.pmtiles
  export UID GID
  GID="$(id -g)"
  export TRAFFIC_UPSTREAM=traffic:8090 PLACES_UPSTREAM=places:8091 RATE_LIMIT_PRIVATE_CLIENTS=0
  echo 'TRAFFIC_SOURCES=none' >.env
  sudo swapoff -a
  # (kills of the test before aren't this one's)
  sudo dmesg -C
  # nothing the containers do reaches a public server
  local block=(DOCKER-USER -s 172.16.0.0/12 ! -d 172.16.0.0/12 -j REJECT)
  sudo iptables -I "${block[@]}"
  docker events --filter event=oom --filter event=die \
    --format '{{.Time}} {{.Action}} {{.Actor.Attributes.name}}' >"$out/events.txt" &
  local events=$!
  # shellcheck disable=SC2064
  trap "kill $events 2>/dev/null || true; sudo iptables -D ${block[*]}" EXIT
  {
    echo "$(nproc) CPUs ($(sed -n 's/^model name.*: //p' /proc/cpuinfo | head -1)), $(awk '/MemTotal/{print int($2 / 1024)}' /proc/meminfo) MB"
    disk_speed data/tiles/basemap.pmtiles
    du -shL data/valhalla/{valhalla_tiles.tar,traffic.tar,lower-bounds} data/transit/live data/geocoder/index 2>/dev/null || true
  } | tee "$out/machine.txt"

  local load=(node scripts/bench/stack/load.ts)
  services=(valhalla transit traffic places gateway limits)
  if [[ -s data/geocoder/index/meta.json ]]; then services+=(geocoder); else without+=(search); fi
  if [[ -s data/transit/live/tt.bin ]]; then services+=(motis); else without+=(plan board); fi
  # 07:30 in central Europe on a Wednesday three weeks into the timetable: no holiday week
  departure="$(python3 -I - data/transit/live/config.yml <<'PY'
import datetime, re, sys
try:
    first = datetime.date.fromisoformat(re.search(r"first_day: (\S+)", open(sys.argv[1]).read())[1])
except (OSError, TypeError, ValueError):
    first = datetime.date.today()
day = first + datetime.timedelta(days=21)
print(day + datetime.timedelta(days=(2 - day.weekday()) % 7), end="T06:30:00Z")
PY
  )"
  start | tee "$out/start.txt"
  IFS=';' read -r -a sets <<<"${COUNTRIES:-all}"
  for set in "${sets[@]}"; do
    set="$(xargs <<<"$set")" name="${set// /-}"
    if [[ -s ${SETS_DIR:-/none}/$name.json ]]; then
      cp "$SETS_DIR/$name.json" "$out/$name.json"
      log "requests for $set: those of an earlier run"
    else
      "${load[@]}" build --countries "$set" --time "$departure" --without "${without[*]}" --out "$out/$name.json" \
        --tile-file data/tiles/basemap.pmtiles
    fi
  done
  for set in "${sets[@]}"; do
    set="$(xargs <<<"$set")" name="${set// /-}"
    start | tee -a "$out/start.txt"
    # (trial)
    if [[ -n ${AFTER_START:-} ]]; then bash -c "$AFTER_START" | tee -a "$out/start.txt"; fi
    for label in cold warm; do
      "${load[@]}" pass --set "$out/$name.json" --label "$label" --out "$out/$name.jsonl" \
        --without "${without[*]}"
    done
    for rate in ${RATES-1 5 10}; do
      "${load[@]}" rate --set "$out/$name.json" --label "$rate×" --out "$out/$name.jsonl" \
        --factor "$rate" --seconds "${SECONDS_PER_RATE:-120}" --without "${without[*]}"
    done
    # (trial: the usual load, with many times as many connection searches)
    if [[ -n ${PLAN_FACTOR:-} ]]; then
      "${load[@]}" rate --set "$out/$name.json" --label "1×, plans $PLAN_FACTOR×" --out "$out/$name.jsonl" \
        --factor 1 --plans "$PLAN_FACTOR" --seconds "${PLAN_SECONDS:-240}" --without "${without[*]}"
    fi
    # (trial: phases of one's own, <label>|<factor>|<plans>|<seconds>|<long car routes at all times>;…)
    if [[ -n ${PHASES:-} ]]; then
      local phases p factor plans seconds always
      IFS=';' read -r -a phases <<<"$PHASES"
      for p in "${phases[@]}"; do
        IFS='|' read -r label factor plans seconds always <<<"$p"
        "${load[@]}" rate --set "$out/$name.json" --label "$label" --out "$out/$name.jsonl" --raw "$out/$name.raw" \
          --factor "$factor" --plans "$plans" --seconds "$seconds" --always "$always" --set-always "$SETS_DIR/always.json" \
          --without "${without[*]}"
      done
    fi
    if [[ -n ${AFTER_SET:-} ]]; then { echo "after $set:"; bash -c "$AFTER_SET"; } | tee -a "$out/start.txt"; fi
    local before=()
    if [[ -s $out/before/$name.jsonl ]]; then before=(--before "$out/before/$name.jsonl"); fi
    {
      echo "### Requests in: $set"
      echo
      "${load[@]}" report --out "$out/$name.jsonl" "${before[@]}"
      echo
    } >>"$out/report.md"
  done
  compose logs --tail 200 >"$out/logs.txt" 2>&1
  sudo dmesg | grep -iE 'killed process|out of memory' >"$out/oom.txt" || true
  compose down --timeout 20 >/dev/null 2>&1
  docker rm -f owm-ballast >/dev/null 2>&1 || true
  { echo "## ${TITLE:-Results}"; echo '```'; cat "$out/machine.txt"; echo "killed by the kernel:"; cat "$out/oom.txt"; echo '```'; } |
    cat - "$out/report.md" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
}

case "${1:-}" in
  data) data "$2" ;;
  test) test_stack "$2" ;;
  # (the services wrote some of it as other users)
  clear) sudo rm -rf data/{valhalla,transit,geocoder,tiles,traffic,places-cache} ;;
  *) echo "usage: run.sh data <dir> | test <out> | clear" >&2; exit 64 ;;
esac
