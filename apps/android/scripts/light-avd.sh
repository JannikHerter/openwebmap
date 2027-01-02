#!/usr/bin/env bash
# Create a small phone for the Device panel, or run connected-test on our own emulator
# from a terminal. No changes to existing profiles or running devices.
set -euo pipefail

cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
name=OWM_Light_API_30
avds="${ANDROID_AVD_HOME:-${ANDROID_USER_HOME:-$HOME/.android}/avd}"
config="$avds/$name.avd/config.ini"

prepare() {
  if [[ ! -e "$avds/$name.ini" && ! -e "$avds/$name.avd" ]]; then
    echo no | "$sdk/cmdline-tools/latest/bin/avdmanager" create avd -n "$name" \
      -k 'system-images;android-30;google_apis;x86_64' -d pixel_5
    # Keep roughly the Pixel 5's viewport in dp at fewer than half as many pixels.
    for setting in hw.lcd.width=720 hw.lcd.height=1560 hw.lcd.density=300 hw.ramSize=2048 \
      hw.cpu.ncore=2 hw.gpu.enabled=yes hw.gpu.mode=host showDeviceFrame=no \
      fastboot.forceColdBoot=no fastboot.forceFastBoot=yes; do
      sed -i "/^${setting%%=*} *=/d" "$config"
      echo "$setting" >>"$config"
    done
  fi
  [[ -f "$config" ]] || { echo "Incomplete AVD: $config" >&2; exit 1; }
  echo "$name"
}

if (($# == 0)); then
  prepare
  exit
fi
serial=$1
port=${serial#emulator-}
[[ $serial =~ ^emulator-5[56][0-9][02468]$ ]] && ((port >= 5554 && port <= 5682)) ||
  { echo "usage: light-avd.sh [emulator-<free even port 5554..5682> [live|bench]]" >&2; exit 64; }

# Get a slot before starting the emulator. Only stop the process we started, even on failure.
if [[ ${OWM_HEAVY_LOCKED:-} != 1 ]]; then
  # A benchmark runs for hours on a quiet machine: not on small hosts (docs/development.md).
  profile=android
  [[ ${2:-} == bench ]] && profile=research
  exec ../../scripts/dev/heavy-lock.sh --profile "$profile" -- scripts/light-avd.sh "$@"
fi
prepare
devices="$(adb devices)"
if grep -q "^${serial}[[:space:]]" <<<"$devices"; then
  echo "$serial already in use" >&2
  exit 1
fi
# (the feature: without it the 3D buildings get spikes, docs/android.md#spikes-from-the-3d-buildings-on-an-emulator)
"$sdk/emulator/emulator" -avd "$name" -port "$port" -no-window -gpu host -feature VulkanAllocateHostMemory &
pid=$!
waiter=""
cleanup() {
  if [[ -n $waiter ]]; then kill -TERM "$waiter" 2>/dev/null || true; fi
  kill -TERM "$pid" 2>/dev/null || true
  wait "$pid" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
../../scripts/dev/wait-device.sh "$serial" &
waiter=$!
# A busy AVD can exit immediately. Don't hold a slot until the boot timeout.
wait -n -p finished "$pid" "$waiter"
[[ $finished == "$waiter" ]] || exit 1
waiter=""
kill -0 "$pid"
adb -s "$serial" emu avd name | tr -d '\r' | grep -Fx "$name"
scripts/connected-test.sh "$@"
