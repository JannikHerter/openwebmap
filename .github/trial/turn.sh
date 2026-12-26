#!/usr/bin/env bash
# turn.sh <n> <main|new|zero|two|one>: one run of the sets in SETS into out/<n>-<variant>, with main's image of Valhalla or the pull
# request's, that with its own limit of second searches (new), with none, with 2 or with 1
set -euo pipefail
out="out/$1-$2"
sudo rm -f data/tiles/basemap.pmtiles
mkdir -p "$out"
image=new limit=
case "$2" in main) image=main ;; new) ;; zero) limit=0 ;; two) limit=2 ;; one) limit=1 ;; *) echo "no variant $2" >&2; exit 64 ;; esac
sudo python3 -I - data/valhalla/valhalla.json "$limit" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
c["thor"].pop("second_searches", None)
if sys.argv[2]:
    c["thor"]["second_searches"] = int(sys.argv[2])
open(sys.argv[1], "w").write(json.dumps(c, indent=2))
PY
docker tag "trial-valhalla:$image" "$OWM_IMAGES/valhalla:$OWM_VERSION"
want="$(docker image inspect -f '{{.Id}}' "trial-valhalla:$image")"
export SETS_DIR="$PWD/requests" TITLE="$1 $2" COUNTRIES="$SETS" RATES="" VALHALLA_MEMORY=9g MOTIS_MEMORY=2560m
export AFTER_START="[[ \$(docker inspect -f '{{.Image}}' openwebmap-valhalla-1) == $want ]] && echo 'Valhalla: $2 $want' || { echo '::error::not the image of $2'; exit 1; }
has=\$(docker exec openwebmap-valhalla-1 python3 -c 'import json; print(json.load(open(\"/custom_files/valhalla.json\"))[\"thor\"].get(\"second_searches\", \"\"))')
[[ \$has == '$limit' ]] && echo \"second searches: \${has:-not set}\" || { echo \"::error::second_searches is '\$has', not '$limit'\"; exit 1; }
.github/trial/like-server.sh
sudo python3 -I .github/trial/own.py $out/own.jsonl >/dev/null 2>&1 </dev/null &"
export AFTER_SET="docker logs openwebmap-valhalla-1 2>&1 | grep -a -e Warm-up -e 'ower bounds'; docker inspect -f '{{.Name}} restarts {{.RestartCount}} oom {{.State.OOMKilled}}' openwebmap-valhalla-1 openwebmap-motis-1 openwebmap-geocoder-1; sudo python3 -I .github/trial/cached.py data/valhalla"
scripts/bench/stack/run.sh test "$out"
rm -f "$out/threads.json" "$out/usual.json"
