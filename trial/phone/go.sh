#!/usr/bin/env bash
# The whole test: trial/phone/go.sh SERIAL [PARTS]. Opens a page in the phone's Chrome through the USB cable; changes no setting of the phone.
set -euo pipefail
cd "$(dirname "$0")"; serial=$1 parts=${2:-start,server,pasted,fast,slow,real} port=8471 out=$PWD/phone-$(date +%H%M).json
adb -s "$serial" get-state > /dev/null
adb -s "$serial" shell dumpsys window | grep -q "isKeyguardShowing=true" && { echo "The phone is locked: its owner has to unlock it."; exit 3; }
adb -s "$serial" shell dumpsys battery | grep -E "level|temperature"
trap 'adb -s "$serial" reverse --remove tcp:$port || true' EXIT
adb -s "$serial" reverse tcp:$port tcp:$port
(sleep 2; adb -s "$serial" shell "am start -a android.intent.action.VIEW -d 'http://localhost:$port/?parts=$parts' com.android.chrome" ) &
timeout 1500 node serve.mjs "$out" $port
adb -s "$serial" shell dumpsys battery | grep -E "level|temperature"
node report.mjs "$out"
