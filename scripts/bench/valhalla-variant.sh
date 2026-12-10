#!/usr/bin/env bash
# A second Valhalla for the benchmark (scripts/bench/valhalla.ts), next to the stack's: the
# same tiles and config, read-only, with one allocator setting changed.
#
#   scripts/bench/valhalla-variant.sh start <variant> [--port 8012] [--memory 9.5g] [--cpus 4]
#   scripts/bench/valhalla-variant.sh stop
#
# Variants, combined with "+" (e.g. arena8+nothp):
#   default        the upstream image (BASE in infra/valhalla/Dockerfile): glibc's malloc
#   arena<N>       GLIBC_TUNABLES=glibc.malloc.arena_max=N (at most N malloc arenas)
#   mmap<N>k       GLIBC_TUNABLES=glibc.malloc.mmap_threshold=N KiB: blocks from that size get
#                  their own mapping, returned at free (fixed: no dynamic threshold)
#   nothp          no transparent huge pages for Valhalla only: prctl(PR_SET_THP_DISABLE)
#                  before exec (kept across exec and by the threads; no host change)
#   jemalloc       jemalloc via LD_PRELOAD (infra/valhalla/Dockerfile) with its defaults
#   bgthread       with jemalloc: MALLOC_CONF=background_thread:true (unused pages are returned
#                  by jemalloc's own thread instead of the request threads). jemalloc+bgthread
#                  is the image infra/docker-compose.yml runs
# The host-wide THP settings (enabled=madvise, khugepaged/max_ptes_none=0) need root on the
# host: set them there before `start default`. nothp made no difference on openwebmap.org
# (docs/hosting.md#valhalla-memory).
#
# Environment: OWM_DATA (default: this checkout's data/), BENCH_NAME (default owm-vbench).
# The container has no restart policy: it is gone after a reboot. Stop it when done.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
data=${OWM_DATA:-$repo/data}
name=${BENCH_NAME:-owm-vbench}
image=$(sed -n 's/^ARG BASE=//p' "$repo/infra/valhalla/Dockerfile")
[[ -n $image ]] || { echo "no ARG BASE in infra/valhalla/Dockerfile" >&2; exit 1; }

cmd=${1:-}
variant=${2:-}
shift $(($# < 2 ? $# : 2))
port=8012 memory="" cpus=""
while (($#)); do
  case $1 in
    --port) port=$2 && shift ;;
    --memory) memory=$2 && shift ;;
    --cpus) cpus=$2 && shift ;;
    *) echo "unknown option $1" >&2 && exit 64 ;;
  esac
  shift
done

if [[ $cmd == stop ]]; then
  docker rm -f "$name" >/dev/null 2>&1 || true
  exit 0
fi
[[ $cmd == start && -n $variant ]] || { awk 'NR > 1 && !/^#/ { exit } NR > 1' "$0" >&2; exit 64; }

env=() wrap=() img=$image tunables=()
IFS=+ read -ra parts <<<"$variant"
for part in "${parts[@]}"; do
  case $part in
    default | nothp | jemalloc) ;;
    bgthread) ;;
    arena[0-9]*) tunables+=("glibc.malloc.arena_max=${part#arena}") ;;
    mmap[0-9]*k) tunables+=("glibc.malloc.mmap_threshold=$((${part//[!0-9]/} * 1024))") ;;
    *) echo "unknown variant $part" >&2 && exit 64 ;;
  esac
done
if ((${#tunables[@]})); then
  env+=(-e "GLIBC_TUNABLES=$(IFS=: && echo "${tunables[*]}")")
fi
if [[ +$variant+ == *+nothp+* ]]; then
  wrap=(python3 -c "$(cat <<'PY'
import ctypes, os, sys
# PR_SET_THP_DISABLE = 41: no transparent huge pages for this process and what it execs
if ctypes.CDLL(None, use_errno=True).prctl(41, 1, 0, 0, 0) != 0:
    sys.exit("prctl(PR_SET_THP_DISABLE) failed: errno %d" % ctypes.get_errno())
os.execvp(sys.argv[1], sys.argv[1:])
PY
)")
fi
if [[ +$variant+ == *+bgthread+* && +$variant+ != *+jemalloc+* ]]; then
  echo "bgthread needs jemalloc (jemalloc+bgthread)" >&2 && exit 64
fi
if [[ +$variant+ == *+jemalloc+* ]]; then
  img=openwebmap/valhalla-jemalloc:bench
  docker build -q -t "$img" "$repo/infra/valhalla" >/dev/null
  conf=""
  [[ +$variant+ != *+bgthread+* ]] || conf=background_thread:true
  env+=(-e "MALLOC_CONF=$conf")
fi

docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --user "$(id -u):$(id -g)" \
  ${memory:+--memory "$memory" --memory-swap "$memory"} ${cpus:+--cpus "$cpus"} \
  -v "$data/valhalla:/custom_files:ro" \
  -v "$data/valhalla-elevation:/custom_files/elevation_data:ro" \
  -p "127.0.0.1:$port:8002" \
  -e "VARIANT=$variant" "${env[@]}" \
  --entrypoint "${wrap[0]:-valhalla_service}" \
  "$img" "${wrap[@]:1}" ${wrap[0]:+valhalla_service} /custom_files/valhalla.json 4 >/dev/null
"$repo/scripts/dev/wait-http.sh" "http://127.0.0.1:$port/status" --timeout 300 >/dev/null
echo "$name ($variant) on http://127.0.0.1:$port"
