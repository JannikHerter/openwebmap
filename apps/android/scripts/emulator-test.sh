#!/usr/bin/env bash
# The app's device tests on an emulator made for them, on CI (android-ui.yml) and here:
#
#   apps/android/scripts/emulator-test.sh phone|tablet [<Class>[#<method>]]
#   apps/android/scripts/emulator-test.sh install phone|tablet    # only download what is missing
#
# The class is one of org.openwebmap.app's, for example CarMapSurfaceTest. The emulator is
# created, started and thrown away by each run, and boots while Gradle builds the APKs (one of
# Gradle's managed devices boots only after the build, and twice). No other device is touched.
# What the tests leave is in app/build/{reports/androidTests,outputs/androidTest-results,
# outputs/connected_android_test_additional_output} and, about the emulator, app/build/emulator.
set -euo pipefail

usage() {
  echo "usage: emulator-test.sh phone|tablet [<Class>[#<method>]] | install phone|tablet" >&2
  exit 64
}
(($# == 1 || $# == 2)) || usage
only_install=""
if [[ $1 == install ]]; then
  only_install=1
  shift
  (($# == 1)) || usage
fi
device=$1
# Google APIs images: on the slimmer ATD images (for automated tests) the car map never reaches
# its surface. x86_64, as the APK has no 32-bit x86 code and the images can't run ARM code.
case $device in
  # a small phone on an older Android, like OWM_Phone_API_30 (docs/android.md)
  phone) image='system-images;android-30;google_apis;x86_64' width=1080 height=2340 density=440 ;;
  # A wide screen on the Android the app targets: the panel at the side. Android Studio's small
  # tablet (960 x 600 dp), not the Pixel Tablet: drawn in software, the time the tests take
  # grows with the pixels, and the Pixel Tablet has 1.8 times as many.
  tablet) image='system-images;android-37.0;google_apis;x86_64' width=1920 height=1200 density=320 ;;
  *) usage ;;
esac
tests=()
if [[ -n ${2:-} ]]; then
  [[ $2 =~ ^[a-zA-Z0-9_.]+(#[a-zA-Z0-9_]+)?$ ]] || usage
  tests=("-Pandroid.testInstrumentationRunnerArguments.class=org.openwebmap.app.$2")
fi

cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
PATH="$sdk/platform-tools:$PATH"

# One at a time: CI starts it ahead of the tests, which then wait here for the rest of it.
install() (
  flock 9
  missing=()
  for package in emulator "$image"; do
    # sdkmanager writes this file last. The folder is there after a failed download too.
    [[ -s $sdk/${package//;//}/package.xml ]] || missing+=("$package")
  done
  # the licences are accepted on CI's runners and wherever the app has been built
  ((${#missing[@]} == 0)) || "$sdk/cmdline-tools/latest/bin/sdkmanager" "${missing[@]}" </dev/null
) 9>"$sdk/.owm-emulator-install.lock"
if [[ -n $only_install ]]; then
  install
  exit
fi

gpu=host
if [[ ${CI:-} == true ]]; then
  gpu=swiftshader_indirect # no GPU on the runner
elif [[ ${OWM_HEAVY_LOCKED:-} != 1 ]]; then
  # a slot of the machine for the build and the emulator (docs/development.md#shared-machine)
  exec ../../scripts/dev/heavy-lock.sh --profile android -- scripts/emulator-test.sh "$@"
fi

work="$PWD/app/build/emulator"
results="$PWD/app/build/outputs/androidTest-results/connected"
rm -rf "$work" "$results" app/build/outputs/connected_android_test_additional_output
mkdir -p "$work/avd"

# avdmanager and the emulator look for devices in different places unless told
export ANDROID_AVD_HOME="$work/avd"
# this run's alone, to tell our emulator from another thread's
name="owm-$device-$$"

# In a process group of its own, so that all of it can be stopped.
emulator() {
  install
  # The Pixel 5's buttons and sensors for both. The tablet has the same but for its screen, and
  # the SDK tools on CI's runners don't know it.
  "$sdk/cmdline-tools/latest/bin/avdmanager" create avd -n "$name" -k "$image" -d pixel_5 <<<no
  local config="$work/avd/$name.avd/config.ini" setting
  sed -i '/^skin\./d' "$config"
  for setting in hw.lcd.width=$width hw.lcd.height=$height hw.lcd.density=$density \
    hw.cpu.ncore=2 hw.ramSize=2048 disk.dataPartition.size=6G hw.keyboard=no; do
    sed -i "/^${setting%%=*} *=/d" "$config"
    echo "$setting" >>"$config"
  done
  # The first even port no other emulator has, looked up when ours is about to take it.
  local port=5554 running
  running="$(adb devices)"
  while grep -q "^emulator-$port[[:space:]]" <<<"$running"; do port=$((port + 2)); done
  echo "emulator-$port" >"$work/serial.new"
  mv "$work/serial.new" "$work/serial"
  exec "$sdk/emulator/emulator" -avd "$name" -port "$port" -no-window -no-audio \
    -no-boot-anim -no-snapshot -gpu "$gpu"
}
set -m
emulator >"$work/emulator.log" 2>&1 &
emulator=$!
set +m
waiter=""
stop() {
  trap '' INT TERM # a second Ctrl-C must not leave the emulator running
  [[ -z $waiter ]] || kill "$waiter" 2>/dev/null || true
  kill -- "-$emulator" 2>/dev/null || true
  # one that hangs while it shuts down must not outlive the slot (heavy-lock.sh allows 30 s)
  for _ in {1..10}; do
    kill -0 -- "-$emulator" 2>/dev/null || break
    sleep 1
  done
  kill -KILL -- "-$emulator" 2>/dev/null || true
  wait "$emulator" 2>/dev/null || true
  rm -rf "$work/avd"
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# A download Maven Central refuses with 429 is tried 6 times over ~2.5 min instead of 3 times
# over 3 s.
gradle=(./gradlew -Dorg.gradle.internal.repository.max.tentatives=6
  -Dorg.gradle.internal.repository.initial.backoff=5000)
"${gradle[@]}" :app:assembleDebug :app:assembleDebugAndroidTest

not_started() {
  echo "The emulator did not start:" >&2
  # without sdkmanager's progress bars
  tr '\r' '\n' <"$work/emulator.log" | grep -vE '^\[=* *\] |^ *$' | tail -n 40 >&2 || true
  exit 1
}
# Downloading the image may take longer than the build. Only then does the time to boot count.
until [[ -s $work/serial ]]; do
  kill -0 "$emulator" 2>/dev/null || not_started
  sleep 0.5
done
# Without a serial Gradle would test on every connected device, a personal phone included.
ANDROID_SERIAL="$(<"$work/serial")"
export ANDROID_SERIAL
../../scripts/dev/wait-device.sh "$ANDROID_SERIAL" --timeout 300 &
waiter=$!
# whichever ends first: an emulator that has stopped never boots
wait -n "$waiter" "$emulator" || not_started
kill "$waiter" 2>/dev/null || true
waiter=""
# and not one that another thread started on this port at the same moment
[[ "$(adb -s "$ANDROID_SERIAL" emu avd name | tr -d '\r' | head -n 1)" == "$name" ]] || not_started

"${gradle[@]}" :app:connectedDebugAndroidTest "${tests[@]}"

# Gradle is content when it could not install the app or no test matched.
ran="$(find "$results" -name 'TEST-*.xml' -exec cat {} + 2>/dev/null | grep -c '<testcase ' || true)"
skipped="$(find "$results" -name 'TEST-*.xml' -exec cat {} + 2>/dev/null | grep -c '<skipped' || true)"
echo "$((ran - skipped)) tests ran on the $device, $skipped were skipped"
((ran > skipped)) || { echo "No test ran" >&2; exit 1; }
