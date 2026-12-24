#!/usr/bin/env bash
# Benelux with the final layout, and once with turn costs as a size estimate. Skips finished steps.
cd "$(dirname "$0")"; B=${B:-target/release/route-bytes}
s() { local f=logs/$1.log; shift; grep -q "^-- " $f 2>/dev/null || $B "$@" > $f 2>&1; }
s all-verify verify data/all 1024 32
s bnl-query-1024-32-16-tiers-table query data/bnl 1024 32 16 tiers table
s bnl-live2-sim live data/bnl 1024 32 16 sim 150000
s bnl-turns turns data/bnl data/bnl-t
s bnl-turns-order turnorder data/bnl-t 2
s bnl-turns-cch cch data/bnl-t
s bnl-turns-pairs pairs data/bnl-t 60 2
s bnl-turns-query query data/bnl-t 1024 32 16 tiers table
date > HEAVY-DONE
