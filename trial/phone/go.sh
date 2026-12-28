#!/usr/bin/env bash
# The whole test: trial/phone/go.sh SERIAL [PARTS] [BROWSER]. Opens a page in the phone's browser (com.android.chrome, org.mozilla.firefox)
# through the USB cable; changes no setting of the phone. BROWSER "hand": opens nothing, waits two hours for somebody to open
# localhost:8471 on the phone. Exit 3: the phone is locked, 4: the browser didn't open.
set -euo pipefail
cd "$(dirname "$0")"; serial=$1 parts=${2:-start,server,pasted,fast,slow,real} browser=${3:-com.android.chrome} port=${PORT:-8471} out=$PWD/phone-$(date +%H%M).json
adb -s "$serial" get-state > /dev/null
[ "$browser" != hand ] && [[ $(adb -s "$serial" shell dumpsys window) == *isKeyguardShowing=true* ]] && { echo "The phone is locked: its owner has to unlock it."; exit 3; }
[ "$browser" = hand ] || grep -qx "package:$browser" <<< "$(adb -s "$serial" shell pm list packages -e "$browser" | tr -d '\r')" || { echo "$browser is switched off or not installed."; exit 4; }
adb -s "$serial" shell dumpsys battery | grep -E "level|temperature"
limit=1500; [ "$browser" != hand ] || limit=7200
timeout $limit node serve.mjs "$out" "$port" & server=$!
trap 'adb -s "$serial" reverse --remove "tcp:$port" || true; kill $server 2> /dev/null || true' EXIT
../../scripts/dev/wait-http.sh "http://127.0.0.1:$port/"
adb -s "$serial" reverse "tcp:$port" "tcp:$port"
if [ "$browser" = hand ]; then echo "waiting: open localhost:$port on the phone"
else
  opened=$(adb -s "$serial" shell "am start -a android.intent.action.VIEW -d 'http://localhost:$port/?parts=$parts' $browser" 2>&1); echo "$opened"
  if grep -q "^Error" <<< "$opened"; then exit 4; fi
fi
wait $server
adb -s "$serial" shell dumpsys battery | grep -E "level|temperature"
node report.mjs "$out"
