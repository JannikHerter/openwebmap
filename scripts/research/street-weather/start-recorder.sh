#!/usr/bin/env bash
# Starts the street weather recorder (recorder.py) in the background, with small fixed limits.
# Safe to run again: it does nothing while one runs. It doesn't come back by itself after a reboot.
#   start-recorder.sh [folder]     folder with venv/ (made if missing) and recordings/
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="${1:-$here}"
unit=street-weather-recorder
if systemctl --user is-active --quiet "$unit"; then
  echo "Already running. Its log: journalctl --user -u $unit -f"
  exit 0
fi
if [[ ! -x "$work/venv/bin/python" ]]; then
  python3 -m venv "$work/venv"
  "$work/venv/bin/pip" install -q numpy eccodes eccodeslib
fi
systemd-run --user --unit="$unit" --collect --quiet \
  -p MemoryMax=400M -p MemorySwapMax=0 -p CPUQuota=40% -p Nice=19 -p IOSchedulingClass=idle \
  -p Restart=on-failure -p RestartSec=120 \
  "$work/venv/bin/python" "$here/recorder.py" "$work/recordings"
echo "Started. Its log: journalctl --user -u $unit -f"
