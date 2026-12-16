#!/usr/bin/env bash
# Runs the on-device UI tests on ONE device or emulator.
#
#   apps/android/scripts/connected-test.sh <serial> [live|bench]
#
# `./gradlew connectedDebugAndroidTest` without a serial runs on every connected device, a
# developer's own phone included: always name the device (see `adb devices`).
# With `live`, the tests talk to the local stack (pnpm infra:up) instead of recorded answers.
set -euo pipefail

serial="${1:?usage: connected-test.sh <serial> [live|bench]}"
cd "$(dirname "$0")/.."

args=()
port=8080
if [[ "${2:-}" == "live" ]]; then
  args+=("-Pandroid.testInstrumentationRunnerArguments.owmLive=true")
elif [[ "${2:-}" == "bench" ]]; then
  port=${OWM_BENCH_PORT:-8080}
  args+=("-Pandroid.testInstrumentationRunnerArguments.class=org.openwebmap.app.PerformanceBenchmark"
         "-Pandroid.testInstrumentationRunnerArguments.owmBench=${OWM_BENCH_RUNS:-7}")
fi
# the map tiles (and, with `live`, everything else) come from the gateway on this machine
adb -s "$serial" reverse tcp:8080 "tcp:$port" >/dev/null

# a heavy job: waits for one of the machine's slots (docs/development.md#shared-machine)
ANDROID_SERIAL="$serial" ../../scripts/dev/heavy-lock.sh -- ./gradlew :app:connectedDebugAndroidTest "${args[@]}"
if [[ "${2:-}" == "bench" ]]; then
  grep -h 'OWM_PERF ' app/build/outputs/androidTest-results/connected/debug/*/logcat-*PerformanceBenchmark*.txt
fi
