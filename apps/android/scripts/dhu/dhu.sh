#!/usr/bin/env bash
# The Desktop Head Unit (Android Auto on the desktop) for a real phone, see
# docs/android.md#android-auto. It works around the DHU's expired certificate (a clock shim)
# and the libc++ it needs, and takes console commands through a pipe, so scripts can drive it.
#
#   apps/android/scripts/dhu/dhu.sh start <serial> [config]   e.g. config = default_720p
#   apps/android/scripts/dhu/dhu.sh cmd tap 400 300           any DHU console command:
#                                                             screenshot <file.png>, day, night, …
#   apps/android/scripts/dhu/dhu.sh log                       the DHU's output so far
#   apps/android/scripts/dhu/dhu.sh stop
#
# On the phone first: Android Auto up to date, its developer settings on (tap "Version" until
# they're offered), "Unknown sources" on, and "Start head unit server" from its ⋮ menu.
#
# Env: ANDROID_HOME (SDK), OWM_DHU_LIBCXX_DIR (a folder with libc++.so.1 + libc++abi.so.1, when
# the system has none), OWM_DHU_EPOCH (the DHU's start time, Unix seconds), OWM_DHU_DIR (state).
# The shim, the libc++ links, the pipe and the log live in OWM_DHU_DIR, outside the repo; they
# are rebuilt when missing.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
state="${OWM_DHU_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/openwebmap-dhu}"
auto="${ANDROID_HOME:-$HOME/Android/Sdk}/extras/google/auto"
pipe="$state/in"

die() { echo "dhu.sh: $*" >&2; exit 1; }

running() { [[ -f "$state/pid" ]] && kill -0 "$(cat "$state/pid")" 2>/dev/null; }

# libc++ and libc++abi must come from the same build: link a pair into $state/lib
link_libcxx() {
  mkdir -p "$state/lib"
  if ldconfig -p 2>/dev/null | grep 'libc++\.so\.1 ' >/dev/null &&
    ldconfig -p 2>/dev/null | grep 'libc++abi\.so\.1 ' >/dev/null; then
    return
  fi
  local dir="${OWM_DHU_LIBCXX_DIR:-}"
  if [[ -z "$dir" ]]; then
    local f
    while IFS= read -r f; do
      if [[ -e "$(dirname "$f")/libc++abi.so.1" ]]; then
        dir="$(dirname "$f")"
        break
      fi
    done < <(find /opt /usr/local/lib /usr/lib -maxdepth 5 -name 'libc++.so.1' 2>/dev/null)
  fi
  [[ -n "$dir" && -e "$dir/libc++.so.1" && -e "$dir/libc++abi.so.1" ]] ||
    die "no libc++.so.1 + libc++abi.so.1 pair found: install libc++ or set OWM_DHU_LIBCXX_DIR"
  ln -sf "$dir/libc++.so.1" "$dir/libc++abi.so.1" "$state/lib/"
}

build_shim() {
  if [[ ! -f "$state/timeshift.so" || "$here/timeshift.c" -nt "$state/timeshift.so" ]]; then
    command -v cc >/dev/null || die "needs a C compiler (cc) for the clock shim"
    cc -shared -fPIC -O2 -o "$state/timeshift.so" "$here/timeshift.c" -ldl
  fi
}

start() {
  local serial="${1:?usage: dhu.sh start <serial> [config]}" config="${2:-}"
  [[ -x "$auto/desktop-head-unit" ]] ||
    die "no DHU in $auto: sdkmanager --channel=3 \"extras;google;auto\""
  running && die "already running (pid $(cat "$state/pid")); dhu.sh stop first"
  mkdir -p "$state"
  build_shim
  link_libcxx
  adb -s "$serial" forward tcp:5277 tcp:5277 >/dev/null

  local args=()
  [[ -n "$config" ]] && args=(-c "config/$config.ini")
  rm -f "$pipe"
  mkfifo "$pipe"
  # The DHU reads its console from the pipe. Opening it read-write keeps it open, so the DHU
  # never sees the end of its input between commands. setsid: `stop` ends the whole group.
  (
    cd "$auto"
    exec setsid env LD_LIBRARY_PATH="$state/lib:$auto" LD_PRELOAD="$state/timeshift.so" \
      bash -c 'exec 3<>"$0"; exec ./desktop-head-unit "${@}" <&3' "$pipe" "${args[@]}"
  ) >"$state/dhu.log" 2>&1 &
  echo $! >"$state/pid"
  echo "DHU started (pid $!), log: $state/dhu.log"
}

stop() {
  if running; then
    kill -- "-$(cat "$state/pid")" 2>/dev/null || kill "$(cat "$state/pid")"
  fi
  rm -f "$state/pid" "$pipe"
}

case "${1:-}" in
start) shift; start "$@" ;;
stop) stop ;;
cmd)
  shift
  running || die "not running: dhu.sh start <serial> first"
  echo "$*" >"$pipe"
  ;;
log) cat "$state/dhu.log" ;;
*) sed -n '2,13p' "$0"; exit 2 ;;
esac
