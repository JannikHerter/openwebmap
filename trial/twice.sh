#!/usr/bin/env bash
# the whole import twice, without and with the ways inside stations
set -euo pipefail
s=scripts/data/import-transit.sh
sed -i 's|^  rm -rf "$T/build/feeds"/\*$|  :|; s|^    station_exits$|    station_exits; [[ -z ${OWM_NO_WAYS:-} ]] \|\| : >"$STATION_WAYS"|' $s
grep -c 'OWM_NO_WAYS' $s
mkdir -p w
quiet() { tr '\r' '\n' | sed -u 's/\x1b\[[0-9;]*[A-Za-z]//g; /^ *[a-z_]*: \[/d; /^$/d' | grep -vE 'shapes.txt|trips.txt|^      ' ; }
for x in a b; do
  rm -f data/transit/build/data/meta/tt.json
  start=$SECONDS
  if [[ $x == a ]]; then export OWM_NO_WAYS=1; else unset OWM_NO_WAYS; fi
  $s build 2>&1 | quiet | tail -40
  echo "== $x: $((SECONDS - start)) s"; wc -l data/transit/build/station-ways.txt data/transit/build/walks-wanted.txt data/transit/walks.txt
  grep -hE 'loader.walks|walks added|links longer' data/transit/build/data/logs/*.txt || true
  mkdir "w/$x"; cp -a data/transit/build/data/. "w/$x/"; ls -l "w/$x/tt.bin" "w/$x"/station-exits.json; df -h . | tail -1
done
