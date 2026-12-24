#!/bin/bash
# wait-run.sh <run id> [minutes between requests]: returns when a GitHub run has ended; one request each time, and none while the limit is used up
R=JannikHerter/openwebmap
while :; do
  read left reset < <(gh api rate_limit --jq '.resources.core|"\(.remaining) \(.reset)"' 2>/dev/null)
  if [ "${left:-0}" -lt 100 ]; then w=$(( ${reset:-0} - $(date +%s) + 30 )); sleep $(( w > 60 ? w : 300 )); continue; fi
  s=$(gh api repos/$R/actions/runs/$1 --jq '"\(.status) \(.conclusion)"' 2>/dev/null)
  case $s in completed*) echo "$1 $s"; exit 0;; esac
  sleep $(( ${2:-10} * 60 ))
done
