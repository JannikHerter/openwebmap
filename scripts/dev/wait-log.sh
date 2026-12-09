#!/usr/bin/env bash
# Waits until a line in a log file matches: a job that keeps running in the background (a dev
# server, an emulator) has reached the point you need. For a job that should simply finish
# (a build, a test suite) use run_in_background on the job itself instead: its completion
# notification is the wait.
#
#   scripts/dev/wait-log.sh <file> <regex> [--fail <regex>] [--pid N] [--new]
#                           [--timeout S] [--interval S]
#
# <regex>, --fail: extended regexes (grep -E). Fails at once (exit 2, with the last 30 lines)
# when a line matches --fail, or when process --pid has ended without a matching line.
# --new: only lines written after the start count (a log that is appended to on each run).
# A file that doesn't exist yet is waited for. --timeout: default 600 s.
# Exit status: 0 ready, 1 timed out, 2 failed for sure, 64 wrong usage (scripts/dev/lib/wait.sh).
set -uo pipefail
# shellcheck source-path=SCRIPTDIR source=lib/wait.sh
source "$(dirname "$0")/lib/wait.sh"
USAGE="wait-log.sh <file> <regex> [--fail <regex>] [--pid N] [--new] [--timeout S] [--interval S]"
WAIT_TIMEOUT=600

file="" regex="" fail="" pid="" new=0
positional=()
while (($#)); do
  case $1 in
    --fail) fail=${2:-} && shift ;;
    --pid)
      [[ ${2:-} =~ ^[0-9]+$ ]] || usage_error "--pid needs a process id, got '${2:-}'"
      pid=$2 && shift
      ;;
    --new) new=1 ;;
    -*) common_option "$1" "${2:-}" || usage_error "unknown option $1" && shift ;;
    *) positional+=("$1") ;;
  esac
  shift
done
((${#positional[@]} == 2)) || usage_error "needs a file and a regex"
file=${positional[0]} regex=${positional[1]}

# which file (device:inode) the offset belongs to: a log replaced by a new file starts at 0.
# One stat for both, following a symlink to the log itself.
offset=0 inode=""
if ((new)) && meta="$(stat -L -c '%s %d:%i' "$file" 2>/dev/null)"; then
  read -r offset inode <<<"$meta"
fi

alive() { [[ -z $pid ]] || kill -0 "$pid" 2>/dev/null; }

check() {
  local text line meta size now lfd
  if [[ ! -f $file ]]; then
    alive || { STATE="process $pid ended before $file was written"; return 2; }
    STATE="$file doesn't exist yet"
    return 1
  fi
  # opened once: its size, identity and text all come from the same file, even if the path is
  # renamed over meanwhile
  if ! exec {lfd}<"$file" 2>/dev/null; then
    alive || { STATE="process $pid ended, and $file can't be read"; return 2; }
    STATE="$file can't be read"
    return 1
  fi
  meta="$(stat -L -c '%s %d:%i' "/dev/fd/$lfd")"
  read -r size now <<<"$meta"
  # a log written anew since the start (truncated, or replaced by another file): all of it counts
  if [[ $now != "$inode" ]] || ((size < offset)); then
    offset=0 inode=$now
  fi
  text="$(tail -c +$((offset + 1)) <&"$lfd")"
  exec {lfd}<&-
  if [[ -n $fail ]] && line="$(grep -m 1 -E -- "$fail" <<<"$text")"; then
    STATE="a line matches --fail /$fail/: $line"
    DETAIL="$(tail -n 30 <<<"$text")"
    return 2
  fi
  if line="$(grep -m 1 -E -- "$regex" <<<"$text")"; then
    STATE="$line"
    return 0
  fi
  if ! alive; then
    STATE="process $pid ended without a line matching /$regex/"
    DETAIL="$(tail -n 30 <<<"$text")"
    return 2
  fi
  STATE="no line matches /$regex/ yet ($(wc -l <<<"$text") lines)"
  return 1
}

wait_until "a line matching /$regex/ in $file"
