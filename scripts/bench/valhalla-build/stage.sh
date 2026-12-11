#!/bin/bash
# Inside a build container (scripts/bench/valhalla-build/run.sh): runs one command, samples
# the container's cgroup every 0.2 s, writes the metrics.   stage.sh <metrics file> <log file> <command...>
set -u
out=$1 log=$2; shift 2
cg=/sys/fs/cgroup
sample() {
  local max_cur=0 max_anon=0 max_file=0 max_mapped=0 max_dirty=0 cur anon file mapped dirty k v
  while :; do
    read -r cur < $cg/memory.current
    anon=0 file=0 mapped=0 dirty=0
    while read -r k v; do
      case $k in anon) anon=$v;; file) file=$v;; file_mapped) mapped=$v;; file_dirty) dirty=$v;; esac
    done < $cg/memory.stat
    ((cur > max_cur)) && max_cur=$cur
    ((anon > max_anon)) && max_anon=$anon
    ((file > max_file)) && max_file=$file
    ((mapped > max_mapped)) && max_mapped=$mapped
    ((dirty > max_dirty)) && max_dirty=$dirty
    echo "max_current=$max_cur max_anon=$max_anon max_file=$max_file max_file_mapped=$max_mapped max_file_dirty=$max_dirty" > "$out.sample"
    sleep 0.2
  done
}
sample & sp=$!
t0=$(date +%s.%N)
"$@" > "$log" 2>&1; rc=$?
t1=$(date +%s.%N)
kill $sp 2>/dev/null; wait $sp 2>/dev/null
{
  echo "rc=$rc"
  echo "wall_s=$(echo "$t1 $t0" | awk '{printf "%.1f", $1-$2}')"
  echo "memory_peak=$(cat $cg/memory.peak)"
  cat "$out.sample"
  awk '{print "cpu_" $1 "=" $2}' $cg/cpu.stat | grep -E "usage_usec|user_usec|system_usec"
  awk '{for(i=2;i<=NF;i++){split($i,a,"="); s[a[1]]+=a[2]}} END{print "io_rbytes=" s["rbytes"]+0; print "io_wbytes=" s["wbytes"]+0}' $cg/io.stat
  grep -E "^(oom|oom_kill|max) " $cg/memory.events | awk '{print "events_" $1 "=" $2}'
} > "$out"
rm -f "$out.sample"
exit $rc
