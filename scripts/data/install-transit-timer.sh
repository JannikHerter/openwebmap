#!/usr/bin/env bash
# Installs the daily refresh of the public transport timetables as a systemd user timer
# (infra/systemd/owm-transit-refresh.{service,timer}, running scripts/data/refresh-transit.sh
# from this checkout) for the user running this script, who must be allowed to use Docker.
#
#   scripts/data/install-transit-timer.sh            install and enable
#   scripts/data/install-transit-timer.sh remove     disable and remove
#
# A user timer runs only while that user has a session, unless lingering is on:
# `sudo loginctl enable-linger <user>` (needed on a server nobody logs in to). A run missed
# meanwhile happens at the next start (Persistent=true).
# Log: journalctl --user -u owm-transit-refresh; next run: systemctl --user list-timers
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
NAME=owm-transit-refresh

case "${1:-install}" in
  install)
    case "$ROOT" in
      *[[:space:]]*) echo "the checkout's path must not contain spaces (systemd units): $ROOT" >&2; exit 1 ;;
    esac
    mkdir -p "$UNIT_DIR"
    for ext in service timer; do
      # @ROOT@ → this checkout ("|" as sed's separator: paths have no "|" … checked here)
      [[ $ROOT != *"|"* ]] || { echo "unsupported path: $ROOT" >&2; exit 1; }
      sed "s|@ROOT@|$ROOT|g" "$ROOT/infra/systemd/$NAME.$ext" >"$UNIT_DIR/$NAME.$ext"
    done
    systemctl --user daemon-reload
    systemctl --user enable --now "$NAME.timer"
    systemctl --user list-timers "$NAME.timer"
    if [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]]; then
      echo "note: lingering is off, so the timer runs only while $(id -un) is logged in" \
        "(sudo loginctl enable-linger $(id -un) to change that)"
    fi
    ;;
  remove)
    systemctl --user disable --now "$NAME.timer" 2>/dev/null || true
    rm -f "$UNIT_DIR/$NAME.service" "$UNIT_DIR/$NAME.timer"
    systemctl --user daemon-reload
    echo "removed $NAME"
    ;;
  *)
    echo "usage: $0 [install|remove]" >&2
    exit 1
    ;;
esac
