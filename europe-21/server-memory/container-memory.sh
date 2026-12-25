#!/usr/bin/env bash
# Memory of the stack's containers, from their cgroups. Only reads, once, no loop.
#   ssh owm@<server> bash -s < container-memory.sh > before.txt
#   ssh owm@<server> bash -s < container-memory.sh > after.txt
#   ./container-memory.sh before.txt after.txt     what happened in between (runs here, no server)
# current/anon/file are now; the other columns count since the container's start:
# reread = workingset_refault_file (data that had been pushed out and was read again),
# wait = time in which some process of the container waited for the disk (io.pressure "some").
set -euo pipefail
export LC_ALL=C

if [ $# -eq 2 ]; then
  exec awk '
    FNR == 1 { file++ }
    /^#/ { t[file] = $2; print (file == 1 ? "from " : "to   ") $3, $4; next }
    $1 == "container" || NF < 11 { next }
    file == 1 { start[$1] = $11; r[$1] = $6; c[$1] = $7; w[$1] = $8; next }
    !head++ { printf "%.1f h\n%-10s %8s %10s %8s %8s %14s %5s  %s\n", (t[2] - t[1]) / 3600, "container", "full_%", "reread_MB", "cpu_s", "wait_s", "reread_MB/cpu_s", "oom", "counted since" }
    { same = ($1 in start) && start[$1] == $11
      R = $6 - (same ? r[$1] : 0); C = $7 - (same ? c[$1] : 0); W = $8 - (same ? w[$1] : 0); re[$1] = R
      printf "%-10s %8.0f %10.0f %8.0f %8.1f %14.1f %5d  %s\n", $1, $3 * 100 / $2, R, C, W, (C > 0 ? R / C : 0), $10, (same ? "the first reading" : "its start " $11) }
    END { if (re["valhalla"] > 0) printf "motis reread / valhalla reread: %.2f\n", re["motis"] / re["valhalla"] }
  ' "$1" "$2"
fi
[ $# -eq 0 ] || { echo "usage: $0 [before.txt after.txt]" >&2; exit 64; }

page=$(getconf PAGESIZE)
echo "# $(date '+%s %F %T')"
printf '%-10s %8s %8s %8s %8s %10s %8s %8s %8s %4s %s\n' container limit_MB current anon file reread_MB cpu_s wait_s at_limit oom started
docker ps -q --no-trunc --filter label=com.docker.compose.project=openwebmap |
  xargs -r docker inspect -f '{{.Id}} {{index .Config.Labels "com.docker.compose.service"}} {{.State.StartedAt}}' |
  sort -k2 | while read -r id name started; do
    cd "/sys/fs/cgroup/system.slice/docker-$id.scope" || continue
    awk -v name="$name" -v started="${started%.*}Z" -v page="$page" '
      FILENAME == "memory.max" { max = $1 }
      FILENAME == "memory.current" { cur = $1 }
      FILENAME == "memory.stat" { s[$1] = $2 }
      FILENAME == "cpu.stat" && $1 == "usage_usec" { cpu = $2 }
      FILENAME == "io.pressure" && $1 == "some" { sub("total=", "", $5); wait = $5 }
      FILENAME == "memory.events" { e[$1] = $2 }
      END { M = 1048576
        printf "%-10s %8.0f %8.0f %8.0f %8.0f %10.0f %8.0f %8.1f %8d %4d %s\n", name, max / M, cur / M, s["anon"] / M, s["file"] / M,
          s["workingset_refault_file"] * page / M, cpu / 1e6, wait / 1e6, e["max"], e["oom_kill"], started }
    ' memory.max memory.current memory.stat cpu.stat io.pressure memory.events
  done
