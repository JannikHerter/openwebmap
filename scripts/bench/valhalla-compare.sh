#!/usr/bin/env bash
# Compares allocator variants of Valhalla (scripts/bench/valhalla-variant.sh) with the
# benchmark (scripts/bench/valhalla.ts), unattended: first throughput and latency at 1, 4 and 8
# clients for every variant, in interleaved rounds (so a busier hour hits all variants alike),
# then hours of load per variant, each in a fresh process, for its memory over time.
#
#   scripts/bench/valhalla-compare.sh <out-dir> [--variants "default jemalloc …"] [--rounds 2]
#       [--seconds 120] [--soak-hours 3] [--soak-variants "…"] [--memory 5g] [--cpus 4]
#       [--port 8012] [--traffic-cache <copy of data/traffic/match-cache.sqlite>]
#
# --soak-variants: the variants that get the hours of load (default: all of --variants;
# "" for none).
#
# <out-dir> gets requests.jsonl (built on the first variant if missing), throughput.jsonl,
# soak-<variant>.jsonl, arenas-<variant>.txt and log.txt. Takes a day with the defaults: start
# it detached (nohup setsid … &) and follow log.txt. Needs node (NODE, default: on the PATH).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
out=${1:?usage: valhalla-compare.sh <out-dir> [options]}
shift
variants="default jemalloc mmap1024k nothp arena8 arena4" rounds=2 seconds=120 soak=3
memory=5g cpus=4 port=8012 cache="" soaked=unset
while (($#)); do
  case $1 in
    --variants) variants=$2 ;;
    --rounds) rounds=$2 ;;
    --seconds) seconds=$2 ;;
    --soak-hours) soak=$2 ;;
    --soak-variants) soaked=$2 ;;
    --memory) memory=$2 ;;
    --cpus) cpus=$2 ;;
    --port) port=$2 ;;
    --traffic-cache) cache=$2 ;;
    *) echo "unknown option $1" >&2 && exit 64 ;;
  esac
  shift 2
done
[[ $soaked != unset ]] || soaked=$variants
node=${NODE:-node}
url=http://127.0.0.1:$port
name=${BENCH_NAME:-owm-vbench}
mkdir -p "$out"
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$out/log.txt"; }
start() { "$here/valhalla-variant.sh" start "$1" --port "$port" --memory "$memory" --cpus "$cpus"; }
trap '"$here/valhalla-variant.sh" stop' EXIT

if [[ ! -s $out/requests.jsonl ]]; then
  first=${variants%% *}
  log "building the request set on $first"
  start "$first"
  "$node" "$here/valhalla.ts" requests --url "$url" --out "$out/requests.jsonl" \
    ${cache:+--traffic-cache "$cache"} 2>&1 | tee -a "$out/log.txt"
fi

for ((r = 1; r <= rounds; r++)); do
  for v in $variants; do
    log "round $r: $v"
    start "$v"
    "$node" "$here/valhalla.ts" run --url "$url" --requests "$out/requests.jsonl" --warmup \
      --clients 1,4,8 --seconds "$seconds" --container "$name" --label "$v round $r" \
      --out "$out/throughput.jsonl" 2>&1 | tee -a "$out/log.txt"
  done
done

for v in $soaked; do
  log "soak: $v, $soak h"
  start "$v"
  "$node" "$here/valhalla.ts" soak --url "$url" --requests "$out/requests.jsonl" --hours "$soak" \
    --container "$name" --label "$v" --out "$out/soak-$v.jsonl" >>"$out/log.txt" 2>&1
  docker exec --privileged -u 0 -i "$name" python3 - <"$here/valhalla-arenas.py" >"$out/arenas-$v.txt" 2>&1 ||
    log "arenas: not readable for $v"
  log "soak done: $v $(tail -1 "$out/soak-$v.jsonl")"
done
log "all done"
