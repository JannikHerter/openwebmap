#!/usr/bin/env bash
# Today's four feeds: the same questions to the old and the new server in turns, at a 2 GB
# limit each, without and with realtime (saved copies of the feeds, served from here).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$here/..; F=$root/data/transit/feeds D=$root/data/transit/build/data
bench=$root/scripts/data/bench-transit.py; part=$1
feeds=(); for f in de nl lu ch; do feeds+=("$f=$F/$f.gtfs.zip"); done
if [[ $part == setup ]]; then
mkdir -p "$W/logs" "$W/out" "$W/rt"
python3 - "$D/config.yml" "$W" <<'E'
import subprocess, sys, yaml
c = yaml.safe_load(open(sys.argv[1])); w = sys.argv[2]; n = 0
c.pop("gbfs", None)
sets = c["timetable"]["datasets"]
for d in sets.values():
    for r in d.get("rt") or []:
        n += 1
        subprocess.run(["curl", "-fsSL", "--max-time", "120", "-A", "OpenWebMap-data-scripts", "-o", f"{w}/rt/{n}.pb", r["url"]], check=False)
        r["url"] = f"http://172.17.0.1:18300/{n}.pb"
yaml.safe_dump(c, open(f"{w}/config.rt.yml", "w"), sort_keys=False)
for d in sets.values(): d.pop("rt", None)
yaml.safe_dump(c, open(f"{w}/config.none.yml", "w"), sort_keys=False)
E
ls -l "$W/rt"; date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:00Z >"$W/now"
# like the server (Debian 13)
echo always | sudo tee /sys/kernel/mm/transparent_hugepage/enabled; cat /sys/kernel/mm/transparent_hugepage/enabled
(cd "$W/rt" && exec nohup python3 -m http.server 18300 >"$W/http.log" 2>&1) &
fi
cg() { echo "/sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' "$1").scope"; }
serve() { # name image config port: a copy of the data each, so no server profits from the other's page cache
  mkdir -p "$W/data"; cp -r --reflink=auto "$D" "$W/data/$1"; cp "$W/config.$3.yml" "$W/data/$1/config.yml"
  docker run -d --name "$1" --cpus 1 --memory 2g --memory-swap 2g -v "$W/data/$1:/data" -p "127.0.0.1:$4:8080" "$2" /motis server -d /data >/dev/null
  "$root/scripts/dev/wait-http.sh" "http://127.0.0.1:$4/api/v1/health" --timeout 300 >/dev/null || docker logs --tail 30 "$1"
  local c; c=$(cg "$1")
  (m=0; while a=$(awk '$1=="anon"{print $2; exit}' "$c/memory.stat" 2>/dev/null) && [[ -n $a ]]; do ((a > m)) && { m=$a; echo "$1 highest heap $((m / 1048576)) MiB" >"$W/logs/$1.heap"; }; sleep 0.2; done) 2>/dev/null &
}
if [[ $part == setup ]]; then
  serve old-none "$BASE" none 18195; serve new-none "$NEW" none 18196; serve old-rt "$BASE" rt 18197; serve new-rt "$NEW" rt 18198
  # (the third round of downloads starts when the second is applied)
  timeout 300 bash -c "until (( \$(grep -c GET '$W/http.log') > 4 * $(ls "$W/rt" | wc -l) )); do sleep 1; done"; sleep 20
  exit 0
fi
[[ $part == plain ]] && export PER_FEED=40 RAPTOR=0 || export PER_FEED=8 RAPTOR=1
{
python3 -I "$here/side.py" "$bench" "$D" "$W/out/$part-none" - 18195 18196 "${feeds[@]}" >"$W/logs/$part-none.txt" 2>&1 & a=$!
python3 -I "$here/side.py" "$bench" "$D" "$W/out/$part-rt" "$(cat "$W/now")" 18197 18198 "${feeds[@]}" >"$W/logs/$part-rt.txt" 2>&1 & b=$!
wait $a $b
for k in none rt; do echo "== $part, $k"; cat "$W/logs/$part-$k.txt"; "$bench" compare --ignore-source "$W/out/$part-$k/old" "$W/out/$part-$k/new" | tail -12; done
grep -l '"realTime": *true' "$W/out/$part-rt/new"/*.json | wc -l | sed 's/$/ answers with realtime/'
cat "$W"/logs/*.heap
if [[ $part == raptor ]]; then
  # four at a time: the answers must not depend on what runs next to them
  for n in old new; do docker update --cpus 3 $n-none >/dev/null; for c in 1 4; do
    timeout 400 "$bench" load --clients $c --profile pong --details "$W/out/$n-pong-$c.details" "http://127.0.0.1:$([[ $n == old ]] && echo 18195 || echo 18196)/api" "$W/out/$n-pong-$c.json" "$D" "${feeds[0]}"; done; done
  for x in old-pong-4 new-pong-1 new-pong-4; do
    python3 -I -c 'import json,sys; a,b=(json.load(open(f)) for f in sys.argv[1:]); print(sys.argv[2].split("/")[-1], "vs old, 1 client:", sum(x!=y for x,y in zip(a,b)), "of", len(a), "differ")' "$W/out/old-pong-1.json" "$W/out/$x.json"; done
  cat "$W"/logs/*.heap
fi
for c in old-none new-none old-rt new-rt; do docker logs $c >"$W/logs/$c.server.txt" 2>&1; awk -v c=$c '$1=="anon_thp"{print c, "huge pages", $2/1048576, "MiB"}' "$(cg $c)/memory.stat"; done
} 2>&1 | tee "$W/logs/$part.txt"
