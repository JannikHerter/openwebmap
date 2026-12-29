#!/usr/bin/env bash
# publish-packs.py with a build's files, on this disk: the first release, an update, and the way back. Time and room.
#   try-publish.sh <publish-packs.py> <folder with graph.pack and hierarchy.*.pack> <hierarchy dataset>
set -euo pipefail
script=$1 from=$2 hierarchy=$3
rm -rf published incoming
mkdir -p published incoming
ln "$from/graph.pack" "$from/$hierarchy.pack" incoming/
step() {
  local start=$SECONDS
  echo "=== $*"
  python3 "$script" published "$@"
  echo "took $((SECONDS - start)) s"
  cat published/current.json
  echo
  find published -type f -printf '%s %P\n' | sort -k2
  df -h . | tail -1
}
step publish europe "graph=incoming/graph.pack" "$hierarchy=incoming/$hierarchy.pack"
first=$(cat published/current.json)
sleep 1 # (a release's name is its second)
step publish europe "$hierarchy="
[[ $(cat published/current.json) != "$first" ]]
step back
[[ $(cat published/current.json) == "$first" ]]
echo "back at the first release"
