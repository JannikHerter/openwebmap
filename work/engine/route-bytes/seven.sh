#!/usr/bin/env bash
# The seven countries, most important first; needs about 5 GB, so run it in a heavy-lock slot. Skips finished steps.
cd "$(dirname "$0")"; r=all; B=${B:-target/release/route-bytes}
s() { local f=logs/$r-$1.log; shift; grep -q "^-- " $f 2>/dev/null || $B "$@" > $f 2>&1; }
s cch cch data/$r
s query-1024-32-16-tiers-table-mld query data/$r 1024 32 16 tiers table mld
s live-real live data/$r 1024 32 16 real
s live-sim live data/$r 1024 32 16 sim 150000
s query-1024-16-16-tiers query data/$r 1024 16 16 tiers
s query-1024-4-16-tiers query data/$r 1024 4 16 tiers
s query-1024-64-16-tiers query data/$r 1024 64 16 tiers
s query-1024-256-16-tiers query data/$r 1024 256 16 tiers
s query-4096-32-16-tiers query data/$r 4096 32 16 tiers
s query-1024-32-16 query data/$r 1024 32 16
echo done > logs/seven.done
