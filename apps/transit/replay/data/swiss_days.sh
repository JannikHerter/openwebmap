#!/usr/bin/env bash
# Every day of the Swiss actual data the portal still has (the last 50) that <folder> lacks, the oldest first, one at a time
# with the pause its robots.txt asks for: apps/transit/replay/data/swiss_days.sh <folder>
set -euo pipefail
out=$1
here=$(cd "$(dirname "$0")" && pwd)
site=https://data.opentransportdata.swiss
mkdir -p "$out"
page=$(curl -fsSL --retry 3 -A openwebmap-research "$site/en/dataset/ist-daten-v2")
grep -oE '/dataset/[0-9a-f-]{36}/resource/[0-9a-f-]{36}/download/[0-9]{4}-[0-9]{2}-[0-9]{2}_istdaten\.csv' <<<"$page" |
  awk -F/ '{print substr($NF, 1, 10), $0}' | sort -u |
  while read -r day path; do
    [[ -s $out/$day.tsv.zst ]] && continue
    sleep 10
    if curl -fsSL -A openwebmap-research "$site$path" | python3 -I "$here/swiss_day.py" | zstd -q -12 -T0 -f -o "$out/part"; then
      mv "$out/part" "$out/$day.tsv.zst"
      echo "$day $(stat -c %s "$out/$day.tsv.zst") bytes"
    else
      rm -f "$out/part"
      echo "$day failed"
    fi
  done
