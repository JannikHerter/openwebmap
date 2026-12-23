#!/usr/bin/env bash
# Installs the monthly data update as a systemd user unit (infra/systemd/owm-region-update.*,
# running scripts/data/region-update.sh from this checkout) for the user running this script,
# who must be allowed to use Docker (docs/hosting.md#region-data-from-github-actions).
#
#   scripts/data/install-region-timer.sh           install; nothing starts by itself yet:
#                                                  systemctl --user start owm-region-update
#   scripts/data/install-region-timer.sh enable    install, and run it every month
#   scripts/data/install-region-timer.sh remove    disable and remove
#
# Log: journalctl --user -u owm-region-update
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
CONF="${REGION_UPDATE_CONF:-$HOME/.config/openwebmap/region-update.env}"
NAME=owm-region-update

what="${1:-install}"
case $what in
  install | enable)
    [[ $ROOT != *[[:space:]\|]* ]] || { echo "unsupported path (systemd units): $ROOT" >&2; exit 1; }
    if [[ -f $CONF ]]; then chmod 600 "$CONF"; else
      echo "note: no $CONF (REGION_UPDATE_TOKEN=…): it can't start the workflow yet"
    fi
    mkdir -p "$UNIT_DIR"
    for unit in "$NAME.service" "$NAME.timer"; do
      sed "s|@ROOT@|$ROOT|g" "$ROOT/infra/systemd/$unit" >"$UNIT_DIR/$unit"
    done
    systemctl --user daemon-reload
    if [[ $what == enable ]]; then
      systemctl --user enable --now "$NAME.timer"
      systemctl --user list-timers "$NAME.timer"
    else
      echo "installed $NAME.service. Start it with: systemctl --user start --no-block $NAME"
    fi
    if [[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]]; then
      echo "note: lingering is off, so it runs only while $(id -un) is logged in" \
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
    echo "usage: $0 [install|enable|remove]" >&2
    exit 1
    ;;
esac
