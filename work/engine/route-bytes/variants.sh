#!/usr/bin/env bash
# ./variants.sh <region>: all measurements for a region, one process at a time; skips finished ones
cd "$(dirname "$0")"; r=$1; B=${B:-target/release/route-bytes}
q() { local f=logs/$r-query-$(echo "$*" | tr ' ' '-').log; grep -q "^-- " $f 2>/dev/null || $B query data/$r "$@" > $f 2>&1; }
l() { local f=logs/$r-live-$(echo "$*" | tr ' ' '-').log; grep -q "^-- " $f 2>/dev/null || $B live data/$r "$@" > $f 2>&1; }
grep -q "^-- " logs/$r-cch.log 2>/dev/null || $B cch data/$r > logs/$r-cch.log 2>&1
q 1024 32 16; q 1024 32 16 table mld; q 1024 32 2; q 4096 32 4
l 1024 32 16 real; l 1024 32 16 sim 150000
q 1024 4 4; q 1024 16 4; q 1024 64 4; q 1024 256 4; q 4096 32 16; q 256 32 4
grep -q "^-- " logs/$r-layout.log 2>/dev/null || $B layout data/$r 4,16,64,256 > logs/$r-layout.log 2>&1
echo done > logs/$r-variants.done
