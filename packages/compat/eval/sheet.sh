#!/usr/bin/env bash
# eval/sheet.sh <out.png> [ids: 01,02] [corpus-after]: the pictures of a run side by side, at load and after use.
set -euo pipefail
data=${OWM_COMPAT_DATA:-$HOME/openwebmap/data/research/open-platform}
dir=$data/runs/${3:-corpus-after}
args=()
for f in "$dir"/*-used.png; do
  id=$(basename "$f" -used.png)
  [[ -z "${2:-}" ]] || [[ ",$2," == *",${id%%-*},"* ]] || continue
  args+=(-label "$id" "$dir/$id.png" -label "$id, used" "$f")
done
montage "${args[@]}" -tile 4x -geometry 480x320+6+6 -background white "$1"
