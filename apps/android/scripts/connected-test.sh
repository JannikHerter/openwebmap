#!/usr/bin/env bash
# Runs the on-device UI tests on ONE device or emulator.
#
#   apps/android/scripts/connected-test.sh <serial> [live|bench]
#
# `./gradlew connectedDebugAndroidTest` without a serial runs on every connected device, a
# developer's own phone included: always name the device (see `adb devices`).
# With `live`, the tests talk to the local stack (pnpm infra:up) instead of recorded answers.
# With `bench`, run only the performance replay (docs/android-performance.md).
set -euo pipefail

serial="${1:?usage: connected-test.sh <serial> [live|bench]}"
cd "$(dirname "$0")/.."

args=()
port=8080
profile=android
if [[ "${2:-}" == "live" ]]; then
  args+=("-Pandroid.testInstrumentationRunnerArguments.owmLive=true")
elif [[ "${2:-}" == "bench" ]]; then
  # hours on a quiet machine: not on small hosts (docs/development.md#shared-machine)
  profile=research
  port=${OWM_BENCH_PORT:-8080}
  rounds=${OWM_BENCH_RUNS:-7}
  [[ $rounds =~ ^[1-9][0-9]*$ ]] || { echo "OWM_BENCH_RUNS needs a positive integer" >&2; exit 64; }
  start="$(mktemp)"
  trap 'rm -f "$start"' EXIT
  args+=("-Pandroid.testInstrumentationRunnerArguments.class=org.openwebmap.app.PerformanceBenchmark"
         "-Pandroid.testInstrumentationRunnerArguments.owmBench=$rounds")
fi
# the map tiles (and, with `live`, everything else) come from the gateway on this machine
adb -s "$serial" reverse tcp:8080 "tcp:$port" >/dev/null

# a heavy job: waits for one of the machine's slots (docs/development.md#shared-machine)
ANDROID_SERIAL="$serial" ../../scripts/dev/heavy-lock.sh --profile "$profile" -- ./gradlew :app:connectedDebugAndroidTest "${args[@]}"
if [[ "${2:-}" == "bench" ]]; then
  # Old results from a different emulator can still be in the output directory.
  mapfile -d '' -t logs < <(find app/build/outputs/androidTest-results/connected/debug \
    -name 'logcat-*PerformanceBenchmark*.txt' -newer "$start" -print0)
  ((${#logs[@]} == 1)) || { echo "Expected one new performance log" >&2; exit 1; }
  grep -E 'OWM_PERF |Köln z13:' "${logs[0]}"
  grep -q "OWM_PERF $rounds navigation.traffic " "${logs[0]}"
fi
