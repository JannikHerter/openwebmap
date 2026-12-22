# shellcheck shell=bash
# Sourced by scripts/dev/wait-*.sh. A script sets USAGE and WAIT_TIMEOUT (its default),
# parses its arguments with common_option, defines `check` and calls `wait_until`.
#
# check returns 0 ready, 1 not yet, 2 failed for sure (waiting longer can't help), and sets
# STATE to one line about what it saw, DETAIL optionally to more lines for a failure.
# wait_until exits
#   0 ready · 1 timed out · 2 failed for sure · 64 wrong usage
# A check must not hang or outlast the deadline: limit each command it runs with
# probe_time (curl --max-time "$(probe_time 5)", timeout "$(probe_time 10)" …).
# Every line goes to stdout, so Monitor and run_in_background show it: while waiting at most
# one progress line a minute (OWM_WAIT_PROGRESS seconds: the tests set 0, a line per check),
# then one result line (plus DETAIL, indented).

WAIT_INTERVAL=2
WAIT_PROGRESS="${OWM_WAIT_PROGRESS:-60}"
STATE=""
DETAIL=""
WAIT_START=""
WAIT_DEADLINE=""

usage_error() {
  echo "$*" >&2
  echo "usage: $USAGE" >&2
  exit 64
}

# common_option <option> <value>: --timeout / --interval; returns 1 for any other option
common_option() {
  case $1 in
    --timeout | --interval)
      [[ ${2:-} =~ ^[0-9]+$ && $2 -gt 0 ]] || usage_error "$1 needs a whole number of seconds > 0, got '${2:-}'"
      if [[ $1 == --timeout ]]; then WAIT_TIMEOUT=$2; else WAIT_INTERVAL=$2; fi
      ;;
    *) return 1 ;;
  esac
}

# wait_start: the deadline starts now (wait_until calls it; a script whose checks need
# preparation, like finding containers, calls it before that)
wait_start() {
  [[ -n $WAIT_START ]] && return
  WAIT_START=$SECONDS
  WAIT_DEADLINE=$((WAIT_START + WAIT_TIMEOUT))
}

# out_of_time: the deadline has passed (a check with several probes skips the rest; the last
# check, which comes at the deadline, still probes)
out_of_time() { [[ -n $WAIT_DEADLINE ]] && ((SECONDS > WAIT_DEADLINE)); }

# probe_time <seconds>: a command's time limit, cut to what is left until the deadline (≥ 1 s)
probe_time() {
  [[ -z $WAIT_DEADLINE ]] && echo "$1" && return
  local left=$((WAIT_DEADLINE - SECONDS))
  ((left < 1)) && left=1
  echo $((left < $1 ? left : $1))
}

print_detail() {
  [[ -n $DETAIL ]] && echo "    ${DETAIL//$'\n'/$'\n'    }"
  return 0
}

# wait_until <what>: e.g. "emulator-5554 booted"
wait_until() {
  local what=$1 start next_progress rc left
  wait_start
  start=$WAIT_START next_progress=$((SECONDS + WAIT_PROGRESS))
  while :; do
    rc=0
    check || rc=$?
    case $rc in
      0)
        echo "ready after $((SECONDS - start))s: $what${STATE:+ ($STATE)}"
        # a script's own last words when ready (wait-stack.sh: whether the stack is old)
        if declare -F on_ready >/dev/null; then on_ready || true; fi
        exit 0
        ;;
      2)
        echo "failed: $what: $STATE"
        print_detail
        exit 2
        ;;
    esac
    if ((SECONDS - start >= WAIT_TIMEOUT)); then
      echo "timed out after ${WAIT_TIMEOUT}s waiting for $what: $STATE"
      print_detail
      exit 1
    fi
    if ((SECONDS >= next_progress)); then
      echo "still waiting ($((SECONDS - start))/${WAIT_TIMEOUT}s) for $what: $STATE"
      next_progress=$((SECONDS + WAIT_PROGRESS))
    fi
    # not past the deadline: the last check comes at the timeout, not up to an interval later
    left=$((WAIT_TIMEOUT - (SECONDS - start)))
    ((left > 0)) && sleep $((left < WAIT_INTERVAL ? left : WAIT_INTERVAL))
  done
}
