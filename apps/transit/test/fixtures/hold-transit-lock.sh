# shellcheck shell=bash
# Sourced via BASH_ENV in the swap contention test. A separate open of the same file
# competes with the script's descriptor, even in the same process. Hold the lock from
# the first try until the script calls flock again to wait. Both calls use real flock.
flock() {
  if [[ $1 == -n ]]; then
    exec {test_holder}>"$TEST_TRANSIT_LOCK"
    command flock -n "$test_holder" || exit 1
  elif [[ $1 == -w ]]; then
    exec {test_holder}>&-
    command flock "$@" && echo "test: acquired the lock on retry"
    return
  fi
  command flock "$@"
}
