#!/usr/bin/env bash
# Full data update (new region or fresh OSM data) with the independent steps in parallel:
#
#   1. downloads: OSM extracts (+ merge) and Photon dumps, in parallel (network)
#   2. then, in parallel:
#        - basemap tiles extract        (network, starts right away — needs no OSM)
#        - terrain extract (Mapterhorn)  (network, ~1.5 GB, kept for 90 days)
#        - Photon search index import   (~55 min, ~8 GB heap + OpenSearch)
#        - Valhalla routing graph build (~25 min, ~10–12 GB; +9 min the first time for
#          the elevation tiles)
#        - our hiking/cycling/indoor tiles (~5 min, build-overlays.sh)
#      Each step swaps its result in when done; the old data keeps serving until then.
#
# Running Photon and Valhalla together needs ~25 GB RAM at peak: on a 32 GB machine keep
# some swap/zram as a safety net (docs/development.md). Without it, use STEPS to run them
# one after the other, e.g. STEPS="tiles photon" then STEPS=routing.
#
#   scripts/data/update-region.sh                 everything
#   STEPS="photon routing" scripts/data/update-region.sh
#
# Logs: data/logs/<step>.log; a timing summary is printed at the end.
set -uo pipefail

# Don't let the machine suspend mid-update: every step would just pause (on 2026-11-20 a
# desktop idle suspend added 65 minutes). Re-run ourselves under a logind sleep/idle lock.
if [[ -z "${OWM_NO_SLEEP:-}" ]] && command -v systemd-inhibit >/dev/null &&
  systemd-inhibit --what=sleep:idle --who=OpenWebMap --why=test true 2>/dev/null; then
  OWM_NO_SLEEP=1 exec systemd-inhibit --what=sleep:idle --who=OpenWebMap \
    --why="Map data update (scripts/data/update-region.sh)" "$0" "$@"
fi

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LOGS="$ROOT/data/logs"
mkdir -p "$LOGS"
rm -f "$LOGS"/.*.result
# unset = everything; set (even empty) = only the steps listed
STEPS="${STEPS-download tiles terrain photon routing overlays}"
# Leave some cores to Photon/OpenSearch while both build
THREADS_PARALLEL=$(($(nproc) > 6 ? $(nproc) - 4 : $(nproc)))

has() { [[ " $STEPS " == *" $1 "* ]]; }
declare -A started took status
step() { # name, command...
  local name=$1
  shift
  started[$name]=$SECONDS
  echo "==> $(date +%H:%M:%S) $name started (log: data/logs/$name.log)"
  "$@" >"$LOGS/$name.log" 2>&1
  local code=$?
  took[$name]=$((SECONDS - started[$name]))
  status[$name]=$code
  echo "==> $(date +%H:%M:%S) $name $([[ $code == 0 ]] && echo "done" || echo "FAILED ($code)") after $((took[$name] / 60)) min"
  return $code
}

# step results from background jobs come back through files
run_bg() { (step "$@"; echo "${took[$1]} ${status[$1]}" >"$LOGS/.$1.result") & }

total=$SECONDS
if has download; then
  run_bg download-osm "$ROOT/scripts/data/download.sh" osm
  run_bg download-photon "$ROOT/scripts/data/download.sh" photon
fi
has tiles && run_bg tiles "$ROOT/scripts/data/download.sh" tiles
has terrain && run_bg terrain "$ROOT/scripts/data/download-terrain.sh"

# Photon and routing need their downloads first; tiles keeps running meanwhile
if has download; then
  while [[ ! -f "$LOGS/.download-osm.result" || ! -f "$LOGS/.download-photon.result" ]]; do sleep 5; done
  read -r _ osm_code <"$LOGS/.download-osm.result"
  read -r _ photon_code <"$LOGS/.download-photon.result"
  [[ $osm_code == 0 && $photon_code == 0 ]] || { echo "downloads failed — stopping"; wait; exit 1; }
fi
has photon && run_bg photon env PHOTON_HEAP="${PHOTON_HEAP:-8g}" "$ROOT/scripts/data/import-photon.sh"
# low-emission zones from the fresh extract (~1 min)
has download && run_bg lez "$ROOT/scripts/data/download.sh" lez
# hiking/cycling routes and indoor maps from the same extract (~5 min)
has overlays && run_bg overlays "$ROOT/scripts/data/build-overlays.sh"
if has routing; then
  threads=$(has photon && echo "$THREADS_PARALLEL" || nproc)
  run_bg routing env VALHALLA_BUILD_THREADS="${VALHALLA_BUILD_THREADS:-$threads}" "$ROOT/scripts/data/build-routing.sh"
fi
wait

echo
echo "Summary (total $(((SECONDS - total) / 60)) min):"
failed=0
for f in "$LOGS"/.*.result; do
  [[ -f "$f" ]] || continue
  name=$(basename "$f" .result)
  name=${name#.}
  read -r secs code <"$f"
  printf '  %-16s %3d min  %s\n' "$name" $((secs / 60)) "$([[ $code == 0 ]] && echo ok || echo FAILED)"
  [[ $code == 0 ]] || failed=1
  rm -f "$f"
done
exit $failed
