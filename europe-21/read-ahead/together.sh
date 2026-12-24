#!/bin/bash
# together.sh <name> <step> [read ahead KB] : every <step>th request of the load test's set, one after the other, without the slow disk's delay: how much is read
W=$(cd "$(dirname "$0")" && pwd); cd $W; m=$W/mnt-$1; mkdir -p $m
OWM_READ_US=0 OWM_READ_AHEAD_KB=${3:-128} setsid bin/slow files $m -f -o max_threads=10 >slow-$1.log 2>&1 &
sleep 1; sed "s#$W/mnt#$m#g" cfg.json > cfg-$1.json
lib/ld-linux-x86-64.so.2 --library-path lib tools/${B:-load-ahead} cfg-$1.json set.tsv $m/reads $2 > load-$1.tsv 2> load-$1.err; fusermount3 -u $m
echo "$1: $(tail -1 load-$1.tsv) errors $(wc -l < load-$1.err)"
