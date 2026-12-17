#!/usr/bin/env bash
# Runs the on-device UI tests on ONE device or emulator.
#
#   apps/android/scripts/connected-test.sh <serial> [live]
#
# `./gradlew connectedDebugAndroidTest` without a serial runs on every connected device, a
# developer's own phone included: always name the device (see `adb devices`).
# With `live`, the tests talk to the local stack (pnpm infra:up) instead of recorded answers.
set -euo pipefail

serial="${1:?usage: connected-test.sh <serial> [live]}"
cd "$(dirname "$0")/.."

args=()
if [[ "${2:-}" == "live" ]]; then
  args+=("-Pandroid.testInstrumentationRunnerArguments.owmLive=true")
fi
# the map tiles (and, with `live`, everything else) come from the gateway on this machine
adb -s "$serial" reverse tcp:8080 tcp:8080 >/dev/null

# a heavy job: waits for one of the machine's slots (docs/development.md#shared-machine)
ANDROID_SERIAL="$serial" ../../scripts/dev/heavy-lock.sh --profile android -- ./gradlew :app:connectedDebugAndroidTest "${args[@]}"
