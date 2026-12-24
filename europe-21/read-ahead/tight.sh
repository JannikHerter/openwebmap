#!/bin/bash
# tight.sh <name> <step> <memory> : as together.sh, with the slow disk and only that much memory (its own cgroup)
W=$(cd "$(dirname "$0")" && pwd); cd $W; m=$W/mnt-$1; mkdir -p $m; sed "s#$W/mnt#$m#g" cfg.json > cfg-$1.json
OWM_READ_AHEAD_KB=${RA:-128} OWM_READ_US=150 setsid bin/slow files $m -f -o max_threads=40 >slow-$1.log 2>&1 &
sleep 1
systemd-run --user --scope -q -p MemoryMax=$3 -p MemorySwapMax=0 --setenv=OWM_BLOCK=$OWM_BLOCK bash -c "lib/ld-linux-x86-64.so.2 --library-path lib tools/$B cfg-$1.json set.tsv $m/reads $2 > load-$1.tsv 2> load-$1.err; c=/sys/fs/cgroup\$(cut -d: -f3 /proc/self/cgroup); grep -E '^(workingset_refault_file|pgmajfault|file) ' \$c/memory.stat | tr '\n' ' ' > stat-$1"
fusermount3 -u $m; echo "$1: $(tail -1 load-$1.tsv) errors $(wc -l < load-$1.err) $(cat stat-$1)"
