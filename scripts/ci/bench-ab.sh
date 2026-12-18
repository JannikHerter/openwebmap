#!/usr/bin/env bash
# Times two builds of the web app against each other on one machine (CI's `web-perf` job,
# .github/workflows/web-perf.yml; docs/development.md#measuring-speed): both served by
# apps/web/scripts/bench-server.ts with one backend cache, a warm-up pass of the bench that
# fills that cache from the upstream, then the measured pass, A and B in turns, and the
# verdict (apps/web/scripts/bench-compare.ts; exit 1 when B is clearly slower).
#
#   scripts/ci/bench-ab.sh <dist A> <dist B> <out folder>
#
# BENCH_RUNS (default 10) rounds, BENCH_ONLY (default load,jump,search,click) scenarios,
# BENCH_UPSTREAM (default https://openwebmap.org), BENCH_DELAY (default 40) ms per answer,
# BENCH_NAMES (default main,PR) for the table. Appends to $GITHUB_STEP_SUMMARY when set.
# Not for a busy machine: its timings say nothing (docs/development.md#shared-machine).
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 3 ]] || { echo "usage: bench-ab.sh <dist A> <dist B> <out folder>" >&2 && exit 64; }
dist_a=$(realpath "$1")
dist_b=$(realpath "$2")
mkdir -p "$3"
out=$(realpath "$3")
runs=${BENCH_RUNS:-10}
only=${BENCH_ONLY:-load,jump,search,click}
: >"$out/server.log" # appended to: the server's lines and the passes' markers

node apps/web/scripts/bench-server.ts "$dist_a" "$dist_b" \
  --upstream="${BENCH_UPSTREAM:-https://openwebmap.org}" --delay="${BENCH_DELAY:-40}" \
  >>"$out/server.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
scripts/dev/wait-log.sh "$out/server.log" '^https://' --pid "$server" --timeout 30
read -r url_a url_b < <(grep -m1 '^https://' "$out/server.log")

bench() { # pass name
  pnpm --silent --filter @openwebmap/web bench "$url_a" "$url_b" --runs="$runs" --only="$only" \
    --full-map --out="$out/$1.json" 2>&1 | tee "$out/$1.log"
}
echo "::group::warm-up pass (fills the backend cache from the upstream; not compared)"
start=$SECONDS
bench warmup
echo "::endgroup::"
echo "warm-up: $((SECONDS - start)) s"
curl -sk "$url_a/__bench/stats?reset" >"$out/stats-warmup.json"
echo "--- measured pass" >>"$out/server.log"
start=$SECONDS
bench measured
echo "measured: $((SECONDS - start)) s"
curl -sk "$url_a/__bench/stats" >"$out/stats-measured.json"

node apps/web/scripts/bench-compare.ts "$out/measured.json" --names="${BENCH_NAMES:-main,PR}" \
  --stats="$out/stats-measured.json" ${GITHUB_STEP_SUMMARY:+--summary="$GITHUB_STEP_SUMMARY"}
