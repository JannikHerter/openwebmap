#!/usr/bin/env bash
# ./pipeline.sh <region> …: order and reference routes, one process at a time, 2 threads; finished steps are skipped
cd "$(dirname "$0")"
B=${B:-target/release/route-bytes}
for r in "$@"; do
  [ -f data/$r/edges ] || $B contract data/$r > logs/$r-contract.log 2>&1
  [ -f data/$r/rank ] || $B order data/$r 2 > logs/$r-order.log 2>&1
  [ -f data/$r/pairs ] || $B pairs data/$r 200 2 > logs/$r-pairs.log 2>&1
done
