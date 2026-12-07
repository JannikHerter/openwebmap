#!/usr/bin/env bash
# Runs a heavy job (the web e2e suite, a Gradle build, on-device UI tests, a Rust build in
# Docker) once one of a few machine-wide slots is free, so agent threads in different
# worktrees don't all load the machine at once (docs/development.md#shared-machine).
#
#   scripts/dev/heavy-lock.sh [--slots N] [--timeout S] -- <command> [args …]
#
# Slots: N lock files (default 2, OWM_HEAVY_SLOTS) in $XDG_RUNTIME_DIR/openwebmap-heavy, shared
# by every checkout of the user. A slot is a flock: it is free again when the job ends, also
# when the job is killed, and the folder is emptied on reboot, so nothing goes stale.
# While waiting it prints which jobs hold the slots, once a minute. A job started inside a
# job (OWM_HEAVY_LOCKED=1) runs at once.
# The command doesn't inherit the lock's file descriptor: a daemon it starts (Gradle, adb,
# Vite) doesn't keep the slot after the job. The command runs in its own process group with
# stdin from /dev/null. SIGINT (Ctrl-C) and SIGTERM are passed on to that whole group; after
# one, the slot is held until the group has ended (at most 30 s more, OWM_HEAVY_GRACE). If this
# script is killed outright (SIGKILL), the command gets SIGTERM (setpriv --pdeathsig), but
# not what it started, and the slot is free at once: kill the job, not this script. Ctrl-Z
# is ignored: stop a job with Ctrl-C. Started with `&` from a script, a command ignores
# SIGINT, with or without this wrapper: stop it with SIGTERM.
# Exit status: the command's; 75 no slot was free within --timeout (default 1800 s,
# OWM_HEAVY_TIMEOUT); 64 wrong usage.
set -uo pipefail

usage() {
  echo "$*" >&2
  echo "usage: heavy-lock.sh [--slots N] [--timeout S] -- <command> [args …]" >&2
  exit 64
}

slots="${OWM_HEAVY_SLOTS:-2}" timeout="${OWM_HEAVY_TIMEOUT:-1800}"
while (($#)); do
  case $1 in
    --slots) slots=${2:-} && shift ;;
    --timeout) timeout=${2:-} && shift ;;
    --) shift && break ;;
    *) usage "unknown option $1 (the command goes after --)" ;;
  esac
  shift
done
(($#)) || usage "no command"
[[ $slots =~ ^[0-9]+$ && $slots -gt 0 ]] || usage "--slots needs a number > 0, got '$slots'"
[[ $timeout =~ ^[0-9]+$ ]] || usage "--timeout needs whole seconds, got '$timeout'"

[[ ${OWM_HEAVY_LOCKED:-} == 1 ]] && exec "$@"

dir="${OWM_HEAVY_DIR:-${XDG_RUNTIME_DIR:-/tmp/owm-$UID}/openwebmap-heavy}"
mkdir -p "$dir" || usage "cannot create $dir"

fd="" slot=""
take_slot() {
  local i
  for ((i = 1; i <= slots; i++)); do
    exec {fd}>>"$dir/slot-$i.lock" || continue
    if flock -n "$fd"; then
      slot=$i
      return 0
    fi
    exec {fd}>&-
  done
  return 1
}

# the jobs in the slots now (a slot's .info is only shown while its lock is held)
holders() {
  local i
  for ((i = 1; i <= slots; i++)); do
    flock -n "$dir/slot-$i.lock" true 2>/dev/null && continue
    echo "  slot $i: $(cat "$dir/slot-$i.info" 2>/dev/null || echo '(unknown job)')"
  done
}

start=$SECONDS next_report=$SECONDS
until take_slot; do
  if ((SECONDS - start >= timeout)); then
    echo "heavy-lock: no free slot after ${timeout}s, not started: $*" >&2
    holders >&2
    exit 75
  fi
  if ((SECONDS >= next_report)); then
    echo "heavy-lock: all $slots slots are busy, waiting ($((SECONDS - start))/${timeout}s):" >&2
    holders >&2
    next_report=$((SECONDS + 60))
  fi
  left=$((timeout - (SECONDS - start)))
  ((left > 0)) && sleep $((left < 2 ? left : 2))
done

echo "pid $$ since $(date +%H:%M:%S) in ${PWD/#"$HOME"/\~}: $*" >"$dir/slot-$slot.info"
((SECONDS > start)) && echo "heavy-lock: got slot $slot after $((SECONDS - start))s" >&2

export OWM_HEAVY_LOCKED=1
# The job runs in the background, so that this script can pass signals on, and in a process
# group of its own (set -m), so that they reach everything it started: a background job of a
# script would ignore SIGINT, and a signal to its pid alone would miss Gradle's or
# Playwright's children. Without the lock's fd, and without stdin: a background group that
# reads the terminal would be stopped.
set -m
pdeath=()
command -v setpriv >/dev/null && pdeath=(setpriv --pdeathsig TERM --)
"${pdeath[@]}" "$@" {fd}>&- </dev/null &
job=$!
# job control only for that fork: with it on, `wait` would return at once for a job that is
# stopped (SIGSTOP), and the loop below would spin
set +m
signalled=""
trap 'signalled=1; kill -TERM -- "-$job" 2>/dev/null' TERM
trap 'signalled=1; kill -INT -- "-$job" 2>/dev/null' INT
# Ctrl-Z would stop this script but not the job in its own group (and passing it on doesn't
# survive the resume): ignore it rather than seem stopped while the job runs on
trap '' TSTP
while :; do
  wait "$job"
  rc=$?
  # wait returns early (>128) when a trapped signal arrives: wait again for the job's own end
  kill -0 "$job" 2>/dev/null || break
done
# After a signal, what the job started (Playwright's browsers, Gradle's workers) may still be
# shutting down. Without one, a process left in the group is a daemon: it doesn't keep the slot.
if [[ -n $signalled ]]; then
  end=$((SECONDS + ${OWM_HEAVY_GRACE:-30}))
  while kill -0 -- "-$job" 2>/dev/null && ((SECONDS < end)); do sleep 0.2; done
fi
exit "$rc"
