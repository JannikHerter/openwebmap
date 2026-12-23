#!/usr/bin/env bash
# Does a graph stitched from four shards equal the graph built whole? For one region:
#   verify.sh <work dir> <region.osm.pbf> <lon,lat of a corner of level 0 cells> <margin degrees> <compare bbox W,S,E,N> …
# Builds it whole twice (3.9.3 differs from run to run: the noise to compare with) and as the
# world's four quadrants around the corner plus the margin and all ferries' ends, stitches them (stitch.py), then
# compares tiles (tilecmp.py, rescmp.py), references (check.py) and answers
# (../valhalla-compare.py). Needs docker, osmium, python3-numpy. Env: THREADS (4),
# PAIRS (60 per bbox), NOISE=0 (no second whole build).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(realpath -m "$1") pbf=$(realpath "$2") corner=$3 margin=$4 j=${THREADS:-4} noise=${NOISE:-1}
IMAGE=ghcr.io/valhalla/valhalla-scripted:3.9.3
py=${PYTHON:-/usr/bin/python3}
compare=$here/../valhalla-compare.py; [[ -f $compare ]] || compare=$here/valhalla-compare.py
mkdir -p "$W"; cd "$W"
say() { echo; echo "== $(date +%T) $*"; }
v() { docker run --rm --user "$(id -u):$(id -g)" -v "$W:/w" --entrypoint "$1" $IMAGE "${@:2}"; }
[[ $pbf == "$W/region.osm.pbf" ]] || ln -f "$pbf" region.osm.pbf
if [[ ! -s admins.sqlite ]]; then
  osmium tags-filter region.osm.pbf r/boundary=administrative -o admin.osm.pbf -O --no-progress
  v valhalla_build_admins -i '{"mjolnir":{"admin":"/w/admins.sqlite"}}' /w/admin.osm.pbf >/dev/null 2>&1
fi
config() {
  v valhalla_build_config --mjolnir-tile-dir "/w/$1/valhalla_tiles" --mjolnir-tile-extract "/w/$1/valhalla_tiles.tar" \
    --mjolnir-traffic-extract "/w/$1/traffic.tar" --mjolnir-timezone "" --mjolnir-admin /w/admins.sqlite \
    --mjolnir-concurrency "$j" --mjolnir-max-cache-size 500000000
}
build() { # <name> <pbf>
  mkdir -p "$1"; config "$1" >"$1/valhalla.json"
  local t=$SECONDS
  v valhalla_build_tiles -c "/w/$1/valhalla.json" -j "$j" "/w/$2" >"$1/log" 2>&1 || { tail -30 "$1/log"; exit 1; }
  echo "$1: built in $((SECONDS - t)) s, $(du -sm "$1/valhalla_tiles" | cut -f1) MB, input $(($(stat -c %s "$2") >> 20)) MB"
}
say "whole, twice"
build whole region.osm.pbf
[[ $noise == 0 ]] || build whole2 region.osm.pbf
say "ferries' ends, for every shard"
osmium tags-filter region.osm.pbf w/route=ferry,shuttle_train -f opl --no-progress | $py -I "$here/ferry-boxes.py" >ferries.geojson
osmium extract -s complete_ways -p ferries.geojson region.osm.pbf -o ferries.osm.pbf -O --no-progress
ls -la ferries.osm.pbf
say "shards"
lon=${corner%,*} lat=${corner#*,}
box() { awk -v w="$1" -v s="$2" -v e="$3" -v n="$4" -v m="$margin" 'function c(v,l){return v<-l?-l:v>l?l:v}
  BEGIN{printf "%g,%g,%g,%g",c(w-m,180),c(s-m,90),c(e+m,180),c(n+m,90)}'; }
shards=()
for q in "nw -180 $lat $lon 90" "ne $lon $lat 180 90" "sw -180 -90 $lon $lat" "se $lon -90 180 $lat"; do
  read -r n w s e t <<<"$q"
  osmium extract -s complete_ways -b "$(box "$w" "$s" "$e" "$t")" region.osm.pbf -o "$n.cut.osm.pbf" -O --no-progress
  osmium merge "$n.cut.osm.pbf" ferries.osm.pbf -o "$n.osm.pbf" -O --no-progress; rm "$n.cut.osm.pbf"
  build "$n" "$n.osm.pbf"
  shards+=("$n=$n/valhalla_tiles")
done
say "stitch"
rm -rf stitched; mkdir stitched; config stitched >stitched/valhalla.json
$py -I "$here/stitch.py" stitched/valhalla_tiles "$corner" "${shards[@]}" || echo "stitch: references lost, see above"
pairs=("whole stitched"); [[ $noise == 0 ]] || pairs=("whole whole2" "whole stitched")
for x in "${pairs[@]}"; do
  read -r a b <<<"$x"
  say "tiles: $a against $b"
  $py -I "$here/tilecmp.py" $a/valhalla_tiles $b/valhalla_tiles || true
  $py -I "$here/rescmp.py" $a/valhalla_tiles $b/valhalla_tiles || true
done
for x in whole stitched; do say "references: $x"; $py -I "$here/check.py" $x/valhalla_tiles "$corner" || true; done
say "answers"
p=18102 names=(whole stitched); [[ $noise == 0 ]] || names+=(whole2)
for x in "${names[@]}"; do
  v valhalla_build_extract -c "/w/$x/valhalla.json" -t -O >"$x/extract.log" 2>&1
  docker rm -f "owm-shards-$x" >/dev/null 2>&1 || true
  docker run -d --name "owm-shards-$x" --memory 3g -p 127.0.0.1:$p:8002 -v "$W:/w:ro" --entrypoint valhalla_service $IMAGE "/w/$x/valhalla.json" 2 >/dev/null
  timeout 60 bash -c "until curl -fs localhost:$p/status >/dev/null; do sleep 0.5; done"
  p=$((p + 1))
done
i=0
for box in "${@:5}"; do # each box in its own process, the noise beside it
  i=$((i + 1))
  $py -I "$compare" http://localhost:18102 http://localhost:18103 --bbox "$box" --seed $i --pairs "${PAIRS:-60}" >"answers-$i.txt" 2>&1 &
  [[ $noise == 0 ]] || $py -I "$compare" http://localhost:18102 http://localhost:18104 --bbox "$box" --seed $i --pairs "${PAIRS:-60}" >"noise-$i.txt" 2>&1 &
done
wait
for f in answers-*.txt $([[ $noise == 0 ]] || ls noise-*.txt); do say "$f (answers: whole against stitched, noise: whole against whole2)"; cat "$f"; done
docker rm -f "${names[@]/#/owm-shards-}" >/dev/null
