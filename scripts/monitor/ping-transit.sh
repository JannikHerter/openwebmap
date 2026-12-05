#!/usr/bin/env bash
# Reports the daily timetable refresh (owm-transit-refresh) to TRANSIT_PING_URL, a
# Healthchecks-style ping URL: "start" when the run begins, its exit status (with the end of
# its log) when it ends. The service then alerts on a failed run, one that takes too long,
# and a day without one. Hooked into the service by scripts/monitor/install.sh.
#
#   ping-transit.sh start | stop      (stop reads EXIT_STATUS, which systemd sets)
set -uo pipefail

CONF="${MONITOR_CONF:-$HOME/.config/openwebmap/monitor.env}"
# shellcheck disable=SC1090
[[ -f $CONF ]] && source "$CONF"
[[ -n ${TRANSIT_PING_URL:-} ]] || exit 0
url="${TRANSIT_PING_URL%/}"

case "${1:-}" in
  start) curl -fsS --max-time 10 --retry 3 -o /dev/null "$url/start" ;;
  stop)
    # a number from an exit code; a signal name (TERM after the timeout) is a failure
    status="${EXIT_STATUS:-1}"
    [[ $status =~ ^[0-9]+$ ]] || status=fail
    journalctl --user -u owm-transit-refresh -n 40 -o cat --no-pager 2>/dev/null |
      curl -fsS --max-time 10 --retry 3 -o /dev/null --data-binary @- "$url/$status"
    ;;
  *) echo "usage: $0 start|stop" >&2; exit 1 ;;
esac
exit 0
