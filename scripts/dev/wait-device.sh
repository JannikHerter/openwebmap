#!/usr/bin/env bash
# Waits until an Android emulator or device has booted far enough to install and test on:
# adb lists it as `device`, sys.boot_completed is 1 and the package manager answers.
#
#   scripts/dev/wait-device.sh <serial> [--timeout S] [--interval S]
#
# Fails at once (exit 2) when the serial is unauthorized (accept the prompt on the device),
# or isn't connected and isn't an emulator (emulator-*, which appear while they start).
# Never unlocks or otherwise touches the device. --timeout: default 300 s.
# Exit status: 0 ready, 1 timed out, 2 failed for sure, 64 wrong usage (scripts/dev/lib/wait.sh).
set -uo pipefail
# shellcheck source-path=SCRIPTDIR source=lib/wait.sh
source "$(dirname "$0")/lib/wait.sh"
USAGE="wait-device.sh <serial> [--timeout S] [--interval S]"
WAIT_TIMEOUT=300

serial=""
while (($#)); do
  case $1 in
    -*) common_option "$1" "${2:-}" || usage_error "unknown option $1" && shift ;;
    *) [[ -z $serial ]] || usage_error "one serial only" && serial=$1 ;;
  esac
  shift
done
[[ -n $serial ]] || usage_error "no serial (see adb devices)"
command -v adb >/dev/null || usage_error "adb isn't on PATH (\$ANDROID_HOME/platform-tools)"

on_device() { timeout "$(probe_time 10)" adb -s "$serial" shell "$@" 2>/dev/null | tr -d '\r'; }

check() {
  local list state boot
  # a failing adb (its server restarting, hung) says nothing about the device: ask again
  if ! list="$(timeout "$(probe_time 10)" adb devices 2>&1)"; then
    STATE="adb devices failed (${list##*$'\n'})"
    return 1
  fi
  state="$(awk -F'\t' -v s="$serial" '$1 == s { print $2 }' <<<"$list")"
  case $state in
    device) ;;
    "")
      if [[ $serial == emulator-* ]]; then
        STATE="not in adb devices yet (the emulator is still starting?)"
        return 1
      fi
      STATE="not connected"
      DETAIL="$(timeout "$(probe_time 10)" adb devices -l 2>/dev/null)"
      return 2
      ;;
    unauthorized)
      STATE="unauthorized: accept the USB debugging prompt on the device"
      return 2
      ;;
    *)
      STATE="adb says $state"
      return 1
      ;;
  esac
  out_of_time && { STATE="adb lists it as device; out of time for more"; return 1; }
  boot="$(on_device getprop sys.boot_completed)"
  if [[ $boot != 1 ]]; then
    STATE="booting (sys.boot_completed: ${boot:-not set})"
    return 1
  fi
  out_of_time && { STATE="booted; out of time for the package manager"; return 1; }
  if ! on_device pm path android | grep '^package:' >/dev/null; then
    STATE="booted, but the package manager doesn't answer yet"
    return 1
  fi
  STATE="booted"
}

wait_until "$serial"
