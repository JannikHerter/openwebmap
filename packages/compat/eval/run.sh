#!/usr/bin/env bash
# eval/run.sh before|after [ids: 01,02] [corpus|corpus-holdout]: opens real projects in a container
# without network; results and pictures in <data>/runs/<corpus>-<before|after>/. See README.md.
# LOOK='<expression>' prints what it is in the page at the end, to find out why something looks odd.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
data=${OWM_COMPAT_DATA:-$HOME/openwebmap/data/research/open-platform}
cache=${OWM_COMPAT_CACHE:-$HOME/.cache/owm-compat-eval}
mode=$1 ids=${2:-} set=${3:-corpus}
out=$data/runs/$set-$mode
mkdir -p "$out" "$data/external"
exec podman run --rm --memory 3g --cpus 2 --network none --shm-size 512m --security-opt label=disable \
  ${LOOK:+-e "LOOK=$LOOK"} \
  -v "$here:/eval:ro" -v "$data/tools/runner:/recorder:ro" -v "$data/$set:/corpus:ro" \
  -v "$data/external:/external:ro" -v "$cache/socket:/socket" -v "$out:/out" \
  owm-compat-runner node /eval/run.ts "$mode" "$ids"
