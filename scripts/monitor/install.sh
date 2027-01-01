#!/usr/bin/env bash
# Installs the monitoring on the serving box (docs/hosting.md#monitoring), as the user that
# runs the stack:
#   - a systemd user timer that runs scripts/monitor/check.sh every 5 min
#     (infra/systemd/owm-monitor.{service,timer})
#   - hooks in the daily timetable refresh (owm-transit-refresh) that report its runs
#     (scripts/monitor/ping-transit.sh), when TRANSIT_PING_URL is set
#
#   scripts/monitor/install.sh            install and enable (again after changing the URLs)
#   scripts/monitor/install.sh remove     disable and remove
#
# The ping URLs go into ~/.config/openwebmap/monitor.env (mode 600):
#   MONITOR_PING_URL=https://hc-ping.com/<uuid>
#   TRANSIT_PING_URL=https://hc-ping.com/<uuid>
#   DATA_PING_URL=https://hc-ping.com/<uuid>     (pinged while the monthly data is fresh)
#   FEEDS_PING_URL=https://hc-ping.com/<uuid>    (fails while a data feed is too old)
#   MONITOR_RESTARTS=3    (restart a service that hangs, at most so often per hour)
# Needs lingering (sudo loginctl enable-linger <user>; scripts/setup-server.sh does it).
# Log: journalctl --user -t owm-monitor
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
CONF="$HOME/.config/openwebmap/monitor.env"
DROPIN="$UNIT_DIR/owm-transit-refresh.service.d/monitor.conf"

case "${1:-install}" in
  install)
    [[ $ROOT != *[[:space:]\|]* ]] || { echo "unsupported checkout path: $ROOT" >&2; exit 1; }
    [[ -f $CONF ]] || { echo "missing $CONF (MONITOR_PING_URL=…, TRANSIT_PING_URL=…)" >&2; exit 1; }
    chmod 600 "$CONF"
    # shellcheck disable=SC1090
    source "$CONF"
    [[ -n ${MONITOR_PING_URL:-} ]] || { echo "MONITOR_PING_URL not set in $CONF" >&2; exit 1; }
    mkdir -p "$UNIT_DIR"
    for ext in service timer; do
      sed "s|@ROOT@|$ROOT|g" "$ROOT/infra/systemd/owm-monitor.$ext" >"$UNIT_DIR/owm-monitor.$ext"
    done
    if [[ -n ${TRANSIT_PING_URL:-} ]]; then
      mkdir -p "$(dirname "$DROPIN")"
      cat >"$DROPIN" <<CONF
# reports each run to TRANSIT_PING_URL (scripts/monitor/install.sh)
[Service]
ExecStartPre=-$ROOT/scripts/monitor/ping-transit.sh start
ExecStopPost=-$ROOT/scripts/monitor/ping-transit.sh stop
CONF
    else
      rm -f "$DROPIN"
    fi
    systemctl --user daemon-reload
    systemctl --user enable --now owm-monitor.timer
    systemctl --user list-timers owm-monitor.timer
    ;;
  remove)
    systemctl --user disable --now owm-monitor.timer 2>/dev/null || true
    rm -f "$UNIT_DIR/owm-monitor.service" "$UNIT_DIR/owm-monitor.timer" "$DROPIN"
    systemctl --user daemon-reload
    echo "removed owm-monitor (and the refresh's hooks); $CONF is kept"
    ;;
  *)
    echo "usage: $0 [install|remove]" >&2
    exit 1
    ;;
esac
