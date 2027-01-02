#!/usr/bin/env bash
# Installs the daily refresh of the public transport timetables as systemd user units
# (infra/systemd/owm-transit-refresh.service, running scripts/data/refresh-transit.sh from
# this checkout) for the user running this script, who must be allowed to use Docker. What
# starts it depends on TRANSIT_REFRESH (the shell variable, else TRANSIT_REFRESH= in
# infra/.env), which is written into the service, so the service and what starts it agree
# until this runs again:
#   import  (default) the daily timer owm-transit-refresh.timer: the box imports itself
#   upload  owm-transit-upload.path: whenever an upload's manifest arrives in
#           data/transit/upload (created here); the timer is disabled. And, once
#           ~/.config/openwebmap/transit-dispatch.env holds a token, owm-transit-dispatch.timer,
#           which starts the import on GitHub Actions at the workflow's schedule times
#           (scripts/data/dispatch-transit-import.sh: GitHub's scheduler is unreliable)
#
#   scripts/data/install-transit-timer.sh            install and enable (again after
#                                                    changing TRANSIT_REFRESH)
#   scripts/data/install-transit-timer.sh remove     disable and remove
#   scripts/data/install-transit-timer.sh fetch      also load, daily before the import, the files
#                                                    whose publishers don't answer GitHub's runners
#                                                    (owm-transit-fetch.timer, transit-feeds.py serve).
#                                                    Only this switches it on: "install" doesn't
#   scripts/data/install-transit-timer.sh fetch-off  no longer, and removes the files
#
# A user timer runs only while that user has a session, unless lingering is on:
# `sudo loginctl enable-linger <user>` (needed on a server nobody logs in to). A run missed
# meanwhile happens at the next start (Persistent=true).
# Log: journalctl --user -u owm-transit-refresh; next run: systemctl --user list-timers
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
NAME=owm-transit-refresh
UPLOAD=owm-transit-upload
DISPATCH=owm-transit-dispatch
FETCH=owm-transit-fetch
DISPATCH_CONF="$HOME/.config/openwebmap/transit-dispatch.env"

case "${1:-install}" in
  install)
    case "$ROOT" in
      *[[:space:]]*) echo "the checkout's path must not contain spaces (systemd units): $ROOT" >&2; exit 1 ;;
    esac
    mode="${TRANSIT_REFRESH:-}"
    if [[ -z $mode && -f "$ROOT/infra/.env" ]]; then
      mode="$(sed -n 's/^TRANSIT_REFRESH=//p' "$ROOT/infra/.env" | tail -n 1 | tr -d "\"'")"
    fi
    mode="${mode:-import}"
    [[ $mode == import || $mode == upload ]] || { echo "TRANSIT_REFRESH must be import or upload, not $mode" >&2; exit 1; }
    mkdir -p "$UNIT_DIR"
    for unit in "$NAME.service" "$NAME.timer" "$UPLOAD.path" "$DISPATCH.service" "$DISPATCH.timer"; do
      # @ROOT@ → this checkout ("|" as sed's separator: paths have no "|" … checked here)
      [[ $ROOT != *"|"* ]] || { echo "unsupported path: $ROOT" >&2; exit 1; }
      sed "s|@ROOT@|$ROOT|g; s|@MODE@|$mode|g" "$ROOT/infra/systemd/$unit" >"$UNIT_DIR/$unit"
    done
    systemctl --user daemon-reload
    if [[ $mode == upload ]]; then
      # where upload-transit.sh's key may write (rrsync's directory)
      mkdir -p "$ROOT/data/transit/upload"
      systemctl --user disable --now "$NAME.timer" 2>/dev/null || true
      systemctl --user enable --now "$UPLOAD.path"
      systemctl --user status --no-pager "$UPLOAD.path" | head -n 3
      if [[ -f $DISPATCH_CONF ]] && grep -q '^TRANSIT_DISPATCH_TOKEN=.' "$DISPATCH_CONF"; then
        chmod 600 "$DISPATCH_CONF"
        systemctl --user enable --now "$DISPATCH.timer"
        systemctl --user list-timers "$DISPATCH.timer"
      else
        systemctl --user disable --now "$DISPATCH.timer" 2>/dev/null || true
        echo "note: no TRANSIT_DISPATCH_TOKEN in $DISPATCH_CONF, so only GitHub's own schedule" \
          "starts the import (docs/hosting.md#transit-imports-from-github-actions)"
      fi
    else
      systemctl --user disable --now "$UPLOAD.path" "$DISPATCH.timer" 2>/dev/null || true
      systemctl --user enable --now "$NAME.timer"
      systemctl --user list-timers "$NAME.timer"
    fi
    if [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]]; then
      echo "note: lingering is off, so the timer runs only while $(id -un) is logged in" \
        "(sudo loginctl enable-linger $(id -un) to change that)"
    fi
    ;;
  fetch)
    # (paths as above)
    [[ $ROOT != *[[:space:]\|]* ]] || { echo "unsupported path: $ROOT" >&2; exit 1; }
    mkdir -p "$UNIT_DIR"
    for unit in "$FETCH.service" "$FETCH.timer"; do
      sed "s|@ROOT@|$ROOT|g" "$ROOT/infra/systemd/$unit" >"$UNIT_DIR/$unit"
    done
    systemctl --user daemon-reload
    systemctl --user enable --now "$FETCH.timer"
    systemctl --user list-timers "$FETCH.timer"
    ;;
  fetch-off)
    systemctl --user disable --now "$FETCH.timer" 2>/dev/null || true
    # (one that runs now would make the folder again)
    systemctl --user stop "$FETCH.service" 2>/dev/null || true
    rm -f "$UNIT_DIR/$FETCH.service" "$UNIT_DIR/$FETCH.timer"
    systemctl --user daemon-reload
    # (at once, not only when they are three days old)
    rm -rf "$ROOT/data/transit/served"
    echo "removed $FETCH, and the files it loaded"
    ;;
  remove)
    systemctl --user disable --now "$NAME.timer" "$UPLOAD.path" "$DISPATCH.timer" "$FETCH.timer" 2>/dev/null || true
    systemctl --user stop "$FETCH.service" 2>/dev/null || true # (as fetch-off)
    rm -f "$UNIT_DIR/$NAME.service" "$UNIT_DIR/$NAME.timer" "$UNIT_DIR/$UPLOAD.path" \
      "$UNIT_DIR/$DISPATCH.service" "$UNIT_DIR/$DISPATCH.timer" \
      "$UNIT_DIR/$FETCH.service" "$UNIT_DIR/$FETCH.timer"
    systemctl --user daemon-reload
    rm -rf "$ROOT/data/transit/served" # (as fetch-off)
    echo "removed $NAME"
    ;;
  *)
    echo "usage: $0 [install|remove|fetch|fetch-off]" >&2
    exit 1
    ;;
esac
