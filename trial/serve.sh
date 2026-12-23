#!/usr/bin/env bash
# Serve $W/data with IMAGE at MEM (no swap), page cache dropped first, and ask plans.
#   serve.sh NAME IMAGE MEM → $W/out/NAME (answers), $W/logs/NAME.txt
set -uo pipefail
name=$1 image=$2 mem=$3 port=${PORT:-18195} here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$W/out/$name" "$W/logs"; log=$W/logs/$name.txt; : >"$log"
say() { echo "$name: $*" | tee -a "$log"; }
docker rm -f "srv-$port" >/dev/null 2>&1
sync; for f in "$W"/data/*; do [[ -f $f ]] && dd of="$f" oflag=nocache conv=notrunc,fdatasync count=0 status=none; done
t0=$(date +%s%N)
docker run -d --name "srv-$port" --memory "$mem" --memory-swap "$mem" ${CPUS:+--cpus $CPUS} -v "$W/data:/data" -p "127.0.0.1:$port:8080" "$image" /motis server -d /data >/dev/null
cg=/sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' "srv-$port").scope
mem() { awk '$1=="anon"{a=$2} $1=="file"{f=$2} $1=="workingset_refault_file"{r=$2} $1=="pgmajfault"{m=$2} END{printf "anon %d MiB, file %d MiB, refaults %d MiB, major faults %d", a/1048576, f/1048576, r/256, m}' "$cg/memory.stat"
  awk '{for(i=2;i<=NF;i++) if($i~/^rbytes/){split($i,x,"=");s+=x[2]}} END{printf ", read %d MiB", s/1048576}' "$cg/io.stat"; }
api=http://127.0.0.1:$port/api
"$here/../scripts/dev/wait-http.sh" "$api/v1/health" --timeout 900 >/dev/null 2>&1 || { say "NOT UP"; docker logs --tail 30 "srv-$port"; say "oom=$(docker inspect -f '{{.State.OOMKilled}}' "srv-$port")"; exit 1; }
say "up after $((($(date +%s%N) - t0) / 1000000)) ms at $mem: $(mem)"
# highest heap, sampled
(max=0; while [[ -r $cg/memory.stat ]]; do a=$(awk '$1=="anon"{print $2; exit}' "$cg/memory.stat" 2>/dev/null) || break; ((a > max)) && { max=$a; echo "$max" >"$W/out/$name.anon"; }; sleep 0.1; done) 2>/dev/null &
p() { timeout "${T:-1500}" python3 -I "$here/plans.py" "$api" "$@" --places "$W/places.json" --label "$name " | tee -a "$log"; }
for s in ${SETS:-local region far}; do p "$W/out/$name/$s" --sets "$s"; say "after $s: $(mem)"; done
if [[ -n ${AGAIN:-1} ]]; then p "$W/out/$name/again" --sets "local,region,far"; say "after all again: $(mem)"; fi
if [[ -n ${LOAD:-1} ]]; then p "$W/out/$name/load" --sets "local,region,far" --clients 4; say "after 4 clients: $(mem)"; fi
say "highest heap $(($(cat "$W/out/$name.anon") / 1048576)) MiB, oom=$(docker inspect -f '{{.State.OOMKilled}}' "srv-$port")"
[[ -x $here/ttmap ]] && "$here/ttmap" "$W/data/tt.bin" res | head -30 >"$W/logs/$name.ttmap.txt"
docker rm -f "srv-$port" >/dev/null
