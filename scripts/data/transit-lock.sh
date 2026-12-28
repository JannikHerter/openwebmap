# shellcheck shell=bash
# Sourced by download-transit.sh, import-transit.sh and refresh-transit.sh: one of them at a
# time. They share data/transit/feeds and data/transit/build; a manual import next to the
# timer's refresh would build from a half-downloaded feed or two imports into one directory.
#
# transit_lock <data/transit> <wait>   wait: "now" (give up at once) or seconds
# Returns 1 if another job holds the lock (says so after waiting), 2 if it can't be taken.
# Takes data/transit/.lock on fd 9 (released when the script exits). A script started by the
# holder (refresh-transit.sh runs the other two) inherits the lock: OWM_TRANSIT_LOCKED=1.
transit_lock() {
  [[ ${OWM_TRANSIT_LOCKED:-} == 1 ]] && return 0
  exec 9>"$1/.lock" || { echo "cannot create $1/.lock" >&2; return 2; }
  if ! flock -n 9; then
    [[ $2 == now ]] && return 1
    echo "waiting for another transit data job to finish ($1/.lock) …" >&2
    flock -w "$2" 9 || { echo "another transit data job is still running after ${2}s" >&2; return 1; }
  fi
  export OWM_TRANSIT_LOCKED=1
}
