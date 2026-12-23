#!/usr/bin/env bash
# Times the Android app's host benchmarks (apps/android/benchmarks: core/ on the JVM) of two
# checkouts against each other on one machine (CI's `android-perf` job,
# .github/workflows/android-perf.yml; docs/android-performance.md#on-ci-the-android-perf-job):
# builds each into a jar (core-test.sh --bench-build), runs the two in turns, one JVM per round
# (A B, B A, A B …), and gives the verdict (apps/android/scripts/host-bench-compare.ts; exit 1
# when B is clearly slower).
#
#   scripts/ci/android-bench-ab.sh <checkout A> <checkout B> <out folder>
#
# Both builds run this checkout's benchmarks (apps/android/benchmarks, RouteReplay.kt) with its
# core-test.sh: only core/, StyleLayers.kt, the assets and fixtures differ, as in the web job,
# where bench.ts comes from the PR. So a PR that changes what a scenario does or how Runner.kt
# measures isn't called slower for that. A checkout whose core/ they don't compile against (an
# API the PR changed) is built with its own instead, and the summary says so. The same checkout
# twice: an A/A run, the noise.
#
# BENCH_RUNS (default 10) rounds, BENCH_NAMES (default main,PR) for the table. Appends to
# $GITHUB_STEP_SUMMARY when set. Not for a busy machine: its timings say nothing
# (docs/development.md#shared-machine).
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd -P)"
[[ $# == 3 ]] || { echo "usage: android-bench-ab.sh <checkout A> <checkout B> <out folder>" >&2 && exit 64; }
mkdir -p "$3"
out="$(cd "$3" && pwd -P)"
runs=${BENCH_RUNS:-10}
bench_code=(apps/android/benchmarks apps/android/scripts/core-test.sh apps/android/scripts/core-test
  apps/android/app/src/androidTest/java/org/openwebmap/app/RouteReplay.kt)

swap() { # <checkout> <from>: each of bench_code from <from> (a checkout or a saved copy)
  local i
  for i in "${!bench_code[@]}"; do
    rm -rf "${1:?}/${bench_code[i]}"
    if [[ -e $2/${bench_code[i]} ]]; then cp -a "$2/${bench_code[i]}" "$1/${bench_code[i]}"; fi
  done
}
build() { # <checkout> <a|b>: $out/<a|b>/run
  local repo saved f ok=""
  repo="$(cd "$1" && pwd -P)"
  if [[ $repo != "$here" ]]; then
    # its own files back afterwards
    saved="$(mktemp -d)"
    for f in "${bench_code[@]}"; do
      mkdir -p "$saved/$(dirname "$f")"
      if [[ -e $repo/$f ]]; then cp -a "$repo/$f" "$saved/$f"; fi
    done
    swap "$repo" "$here"
    "$repo/apps/android/scripts/core-test.sh" --bench-build "$out/$2" && ok=1
    swap "$repo" "$saved"
    rm -rf "$saved"
    [[ -n $ok ]] && return
    echo "${2^^}: doesn't compile with this checkout's benchmarks, building its own" >&2
    "$repo/apps/android/scripts/core-test.sh" --bench-build "$out/$2"
    echo "${2^^}'s core/ doesn't compile with this run's benchmarks, so ${2^^} ran its own: an operation whose work changed shows as a change of time." >>"$out/notes.md"
    return
  fi
  "$repo/apps/android/scripts/core-test.sh" --bench-build "$out/$2"
}
: >"$out/notes.md"
echo "::group::build A ($1) and B ($2)"
build "$1" a
build "$2" b
echo "::endgroup::"

rm -rf "$out/rounds"
mkdir -p "$out/rounds"
round() { # <a|b> <round>
  local log="$out/rounds/$2-$1.log"
  if ! "$out/$1/run" --json >"$log" 2>&1 || ! grep '^{"benchmarks":' "$log" >"$out/rounds/$2-$1.json"; then
    cat "$log" >&2
    echo "${1^^} failed in round $2" >&2
    exit 1
  fi
}
start=$SECONDS
for ((i = 1; i <= runs; i++)); do
  n=$(printf %02d "$i")
  # A first in odd rounds, B first in even ones: a runner that speeds up or slows down over
  # the job affects both alike
  if ((i % 2)); then order=(a b); else order=(b a); fi
  round "${order[0]}" "$n"
  round "${order[1]}" "$n"
  echo "round $i of $runs: $((SECONDS - start)) s"
done

node "$here/apps/android/scripts/host-bench-compare.ts" "$out" --names="${BENCH_NAMES:-main,PR}" \
  ${GITHUB_STEP_SUMMARY:+--summary="$GITHUB_STEP_SUMMARY"}
