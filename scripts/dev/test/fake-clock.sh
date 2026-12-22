# shellcheck shell=bash
# A fast clock for the tests of scripts that wait in a loop (heavy-lock.sh, wait-*.sh,
# emulator-test.sh): run them with BASH_ENV=<this file>. `sleep 30` then takes 0.1 s and moves
# bash's SECONDS, which those loops measure their timeouts with, 30 s on. So a test that waits
# for a timeout is quick, and one that waits for something else can allow an hour, however slow
# the machine is.
# Only for whole seconds, and only in those scripts: not in the commands, stubs and jobs they
# start, nor for `read -t`, `flock -w` and `date`, which keep to the real time.
# FAKE_SLEEPS: a file that gets a line with the seconds of each such sleep.
case ${0##*/} in
  heavy-lock.sh | wait-*.sh | emulator-test.sh)
    sleep() {
      if [[ $1 == *[!0-9]* ]]; then
        command sleep "$1"
        return
      fi
      [[ -z ${FAKE_SLEEPS:-} ]] || echo "$1" >>"$FAKE_SLEEPS"
      command sleep 0.1
      SECONDS=$((SECONDS + $1))
    }
    ;;
esac
