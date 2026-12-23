#!/usr/bin/env bash
# Today's four feeds: the same questions to the server with the old (base) and the new image
# at a 2 GB limit, without and with realtime (saved copies of the feeds, served from here).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$here/..; F=$root/data/transit/feeds D=$root/data/transit/build/data
bench=$root/scripts/data/bench-transit.py; mkdir -p "$W/logs" "$W/out" "$W/rt"
feeds=(); for f in de nl lu ch; do feeds+=("$f=$F/$f.gtfs.zip"); done
# one copy of each realtime feed for all servers, no sharing feeds
python3 - "$D/config.yml" "$W" <<'P'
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
P
ls -l "$W/rt"; n=$(ls "$W/rt" | wc -l); grep -n "18300" "$W/config.rt.yml"
now=$(date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:00Z)
mem() { awk '$1=="anon"{a=$2} $1=="file"{f=$2} $1=="workingset_refault_file"{r=$2} END{printf "anon %d MiB, file %d MiB, refaults %d MiB\n", a/1048576, f/1048576, r/256}' "$cg/memory.stat"; }
serve() { # name image config
  docker rm -f srv >/dev/null 2>&1; cp "$3" "$D/config.yml"; : >"$W/http.log"
  docker run -d --name srv --memory 2g --memory-swap 2g -v "$D:/data" -p 127.0.0.1:18195:8080 "$2" /motis server -d /data >/dev/null
  cg=/sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' srv).scope
  "$root/scripts/dev/wait-http.sh" http://127.0.0.1:18195/api/v1/health --timeout 300 >/dev/null || { docker logs --tail 30 srv; return 1; }
  (m=0; while a=$(awk '$1=="anon"{print $2; exit}' "$cg/memory.stat" 2>/dev/null) && [[ -n $a ]]; do ((a > m)) && { m=$a; echo "$1 highest heap $((m / 1048576)) MiB" >"$W/logs/$1.heap"; }; sleep 0.1; done) 2>/dev/null &
}
api=http://127.0.0.1:18195/api
(cd "$W/rt" && exec python3 -m http.server 18300 >"$W/http.log" 2>&1) & http=$!
{
for i in base new; do
  [[ $i == base ]] && img=$BASE || img=$NEW
  serve "$i" "$img" "$W/config.none.yml" || continue
  echo "== $i, no realtime: $(mem)"
  "$bench" direct --raptor "$api" "$W/out/$i" "$D" "${feeds[@]}"; mem
  for p in pong mixed; do for c in 1 4; do
    "$bench" load --clients $c --profile $p --details "$W/out/$i-$p-$c.details" "$api" "$W/out/$i-$p-$c.json" "$D" "${feeds[0]}"; done; done; mem
  docker logs srv >"$W/logs/$i.server.txt" 2>&1
  serve "$i-rt" "$img" "$W/config.rt.yml" || continue
  # (the second round of downloads starts when the first is applied)
  timeout 300 bash -c "until (( \$(grep -c GET '$W/http.log') > $n )); do sleep 1; done"; sleep 20
  echo "== $i, realtime at $now: $(mem)"
  python3 -I - "$bench" "$api" "$W/out/$i-rt" "$D" "$now" "${feeds[@]}" <<'P'
import sys, importlib.util as u
s = u.spec_from_file_location("bench", sys.argv[1]); b = u.module_from_spec(s); s.loader.exec_module(b)
b.departure = lambda _: sys.argv[5]
b.direct(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[6:], raptor=True)
P
  mem; grep -l '"realTime": *true' "$W/out/$i-rt"/*.json | wc -l | sed 's/$/ answers with realtime/'
  docker logs srv >"$W/logs/$i-rt.server.txt" 2>&1
done
echo "== compare"
"$bench" compare --ignore-source "$W/out/base" "$W/out/new" | tail -20
"$bench" compare --ignore-source "$W/out/base-rt" "$W/out/new-rt" | tail -20
for p in pong mixed; do for x in base-$p-4 new-$p-1 new-$p-4; do
  python3 -I -c 'import json,sys; a,b=(json.load(open(f)) for f in sys.argv[1:]); print(sys.argv[2].split("/")[-1], "vs base, 1 client:", sum(x!=y for x,y in zip(a,b)), "of", len(a), "differ")' "$W/out/base-$p-1.json" "$W/out/$x.json"; done; done
cat "$W"/logs/*.heap
} 2>&1 | tee "$W/logs/today.txt"
docker rm -f srv >/dev/null; kill $http
