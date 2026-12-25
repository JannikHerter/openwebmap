#!/usr/bin/env bash
# Trial. bounds.sh <lat,lon> <lat,lon> [refuse]: Valhalla runs with the config that has thor.lower_bounds, and answers a car
# route of over 1,500 km, which it refuses without bounds that fit (lower_bounds.cc). refuse: the same without the bounds' folder
set -euo pipefail
trap 'echo "::error::bounds.sh line $LINENO: $BASH_COMMAND"' ERR
conf=data/valhalla/valhalla.json c=openwebmap-valhalla-1
body="$(jq -nc --arg a "$1" --arg b "$2" '{costing:"auto",locations:[$a,$b|split(",")|{lat:(.[0]|tonumber),lon:(.[1]|tonumber)}]}')"
ask() { curl -sS --max-time 300 -o long.json -w '%{http_code} in %{time_total} s ' http://127.0.0.1:8002/route -d "$body"; jq -c 'if .trip then .trip.summary|{length,hours:(.time/3600)} else {error_code,error} end' long.json; }
echo "thor.lower_bounds: $(jq -c .thor.lower_bounds $conf)"
jq -e '.thor.lower_bounds=={directory:"/custom_files/lower-bounds",required_beyond:{auto:1500000,truck:1500000,motorcycle:1500000,bicycle:300000}}' $conf >/dev/null
docker exec $c cat /custom_files/valhalla.json | cmp - $conf
docker top $c | grep -o 'valhalla_service .*' | tee run.txt; grep -q /custom_files/valhalla.json run.txt
ls -l data/valhalla/lower-bounds; [[ $(ls data/valhalla/lower-bounds/*.bounds | wc -l) == 5 ]]
ask; ask; jq -e .trip.summary.length long.json >/dev/null
# (into a file first: grep -q would cut the pipe)
docker logs $c >valhalla.log 2>&1; grep 'Lower bounds /custom' valhalla.log | tail -5; grep -q 'Lower bounds /custom_files/lower-bounds/road.bounds: [0-9]' valhalla.log
if [[ ${3:-} == refuse ]]; then
  echo "without the folder:"; cp $conf conf.keep; jq '.thor.lower_bounds.directory="/custom_files/none"' conf.keep >$conf
  docker restart $c >/dev/null; scripts/dev/wait-http.sh http://127.0.0.1:8002/status --timeout 300
  ask; jq -e '.error_code==154' long.json >/dev/null; cat conf.keep >$conf
fi
echo "bounds: ok"
