#!/usr/bin/env bash
# Full data update (new region or fresh OSM data) with the independent steps in parallel:
#
#   1. downloads: OSM extracts (+ merge) and, with the search step, Photon dumps, in
#      parallel (network)
#   2. then, in parallel:
#        - basemap tiles extract        (network, starts right away — needs no OSM)
#        - the Overture places OSM lacks (~5 min, ≤ 4 GB, build-overture.sh): the search
#          import and our own tiles wait for it (it runs while routing builds)
#        - names for the churches OSM has none for (~2 min, build-worship-names.sh): the search
#          import and our own tiles wait for it
#        - terrain extract (Mapterhorn)  (network, ~2.4 GB, kept for 90 days)
#        - search index import          (download-addresses.sh, then import-geocoder.sh:
#                                        ~25 min, ≤ 6 GB; or Photon's
#                                        import-photon.sh: ~55 min, ~8 GB heap + OpenSearch)
#        - Valhalla routing graph build (~25 min, ~10–12 GB; +9 min the first time for
#          the elevation tiles)
#        - our hiking/cycling/indoor tiles (~5 min, build-overlays.sh), then the public
#          transport lines (~20 min, build-transit-lines.sh)
#        - venue outlines for "At this place" on the place card (~4 min, build-venues.sh)
#   3. transit (only if listed in STEPS): GTFS downloads + MOTIS import (~1 min plus the
#      downloads, ~8 GB peak), after the parallel steps so that the peaks don't add up
#      Each step swaps its result in when done; the old data keeps serving until then.
#
# The geocoder import and the Valhalla build together peak at ~18 GB RAM (with Photon's
# import instead ~25 GB). UPDATE_SERIAL=1 runs one step at a time when the machine
# fits each build individually. It keeps all the same inputs, outputs and checks.
#
#   scripts/data/update-region.sh                 everything except transit
#   UPDATE_SERIAL=1 scripts/data/update-region.sh   one step at a time
#   STEPS="search routing" scripts/data/update-region.sh
#   STEPS="download tiles terrain overture worship facilities search routing overlays transit" ...   with transit
#   SWAP=0 scripts/data/update-region.sh          build host (remote-build.sh): leave the
#        new routing graph in data/valhalla-next and the MOTIS build in data/transit/build
#        instead of swapping them in (and starting Valhalla/MOTIS) here
#
# "photon" is accepted as an old name of the "search" step. SEARCH_IMPORT overrides the
# search import script.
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
serial=${UPDATE_SERIAL:-0}
[[ $serial == 0 || $serial == 1 ]] || { echo "UPDATE_SERIAL must be 0 or 1" >&2; exit 1; }
LOGS="$ROOT/data/logs"
mkdir -p "$LOGS" && rm -f "$LOGS"/.*.result || exit 1
# unset = everything; set (even empty) = only the steps listed
STEPS="${STEPS-download tiles terrain overture worship facilities search routing overlays venues}"
STEPS=" ${STEPS} "
STEPS="${STEPS// photon / search }"
# The search index: the own geocoder once it exists, Photon until then
if [[ -z "${SEARCH_IMPORT:-}" ]]; then
  SEARCH_IMPORT="$ROOT/scripts/data/import-photon.sh"
  [[ -x "$ROOT/scripts/data/import-geocoder.sh" ]] && SEARCH_IMPORT="$ROOT/scripts/data/import-geocoder.sh"
fi
# (most other steps read region.osm.pbf too, some of them after routing)
[[ ${VALHALLA_BUILD_RELEASE_OSM:-0} == 0 ]] ||
  { echo "VALHALLA_BUILD_RELEASE_OSM=1 empties region.osm.pbf, only for build-routing.sh by itself" >&2; exit 1; }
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

# Use the same result files and final status in both modes. Keep the subshell
# in serial mode too, so no step inherits another step's changes.
run_bg() {
  (step "$@"; echo "${took[$1]} ${status[$1]}" >"$LOGS/.$1.result") &
  # A full disk can prevent writing the result. Never wait for a missing
  # file or let the summary silently omit that job.
  if [[ $serial == 1 ]]; then
    wait "$!" || { echo "could not record the result of $1" >&2; exit 1; }
  fi
}

total=$SECONDS
if has download; then
  run_bg download-osm "$ROOT/scripts/data/download.sh" osm
  # (only the search import reads them: remote-build.sh leaves it to the serve host)
  # (with GEOCODER_RECORDS=own the search step makes its records from the extract)
  has search && [[ ${GEOCODER_RECORDS:-photon} == photon ]] && run_bg download-photon "$ROOT/scripts/data/download.sh" photon
fi
has tiles && run_bg tiles "$ROOT/scripts/data/download.sh" tiles
has terrain && run_bg terrain "$ROOT/scripts/data/download-terrain.sh"

# Photon and routing need their downloads first; tiles keeps running meanwhile
if has download; then
  photon_code=0
  while [[ ! -f "$LOGS/.download-osm.result" ]] || { has search && [[ ${GEOCODER_RECORDS:-photon} == photon && ! -f "$LOGS/.download-photon.result" ]]; }; do sleep 5; done
  read -r _ osm_code <"$LOGS/.download-osm.result"
  has search && [[ ${GEOCODER_RECORDS:-photon} == photon ]] && read -r _ photon_code <"$LOGS/.download-photon.result"
  [[ $osm_code == 0 && $photon_code == 0 ]] || { echo "downloads failed — stopping"; wait; exit 1; }
fi
# the Overture places OSM lacks, from the fresh extract (~5 min): search and our own tiles
# take them, so that a place on the map is found too. A failed build (Overture's S3 down, a
# changed schema) doesn't fail a parallel update: the last places stay, and the summary says
# STALE. A serial expansion needs the new countries' on the first run and stops.
extra_input() { # step, script
  has "$1" || return 0
  run_bg "$1" "$ROOT/scripts/data/$2"
  [[ $serial == 1 ]] || return 0
  local code
  read -r _ code <"$LOGS/.$1.result"
  [[ $code == 0 ]] || { echo "$1 failed. Stopping before using its last result." >&2; exit 1; }
}
extra_input overture build-overture.sh
# names for the places of worship OSM has none for, from the fresh extract (~2 min)
extra_input worship build-worship-names.sh
extra_input facilities build-facilities.sh
# waits_for <step>: until the step (if it runs at all) has ended, well or not
waits_for() { while has "$1" && [[ ! -f "$LOGS/.$1.result" ]]; do sleep 5; done; }
# the address registers first (house numbers OSM lacks): one that fails keeps its previous
# conversion. Without one (and without Overture's copy, which German states have) the step stops here and the live index stays: the import would
# build an index without that register's house numbers and swap it in
# (ADDRESSES_ALLOW_MISSING=1 goes on without it)
# shellcheck disable=SC2329 # called by step
search_step() {
  if has download && [[ $SEARCH_IMPORT == */import-geocoder.sh ]]; then
    "$ROOT/scripts/data/download-addresses.sh" || {
      echo "ERROR: address registers failed (see above): search index not rebuilt" >&2
      return 1
    }
  fi
  waits_for overture
  waits_for worship
  if has facilities; then
    waits_for facilities
    local code
    read -r _ code <"$LOGS/.facilities.result"
    [[ $code == 0 ]] || { echo "facilities failed: search index not rebuilt"; return 1; }
  fi
  if [[ ${GEOCODER_RECORDS:-photon} == own ]]; then "$ROOT/scripts/data/build-search-records.sh" || return 1; fi
  "$SEARCH_IMPORT"
}
has search && run_bg search search_step
# low-emission zones from the fresh extract (~1 min)
has download && run_bg lez "$ROOT/scripts/data/download.sh" lez
# hiking/cycling routes and indoor maps from the same extract (~5 min), then the public
# transport lines (~20 min, ~2.3 GB RAM at most, less than the routing and search builds)
# shellcheck disable=SC2329 # called by step
overlays() {
  waits_for overture
  waits_for worship
  "$ROOT/scripts/data/build-overlays.sh" && "$ROOT/scripts/data/build-transit-lines.sh"
}
has overlays && run_bg overlays overlays
# the outlines of malls, stations, museums … whose shops the place card lists (~4 min)
has venues && run_bg venues "$ROOT/scripts/data/build-venues.sh"
if has routing; then
  if has search; then threads=$THREADS_PARALLEL; else threads=$(nproc); fi
  run_bg routing env VALHALLA_BUILD_THREADS="${VALHALLA_BUILD_THREADS:-$threads}" "$ROOT/scripts/data/build-routing.sh"
fi
wait

# Public transport last: the MOTIS import (~8 GB) would add to the Valhalla + search peak
if has transit; then
  # shellcheck disable=SC2329 # called by step
  transit() { "$ROOT/scripts/data/download-transit.sh" && "$ROOT/scripts/data/import-transit.sh" "$1"; }
  if [[ "${SWAP:-1}" == 0 ]]; then transit_target=build; else transit_target=all; fi
  step transit transit "$transit_target"
  echo "${took[transit]} ${status[transit]}" >"$LOGS/.transit.result" || exit 1
fi

echo
echo "Summary (total $(((SECONDS - total) / 60)) min):"
failed=0
for f in "$LOGS"/.*.result; do
  [[ -f "$f" ]] || continue
  name=$(basename "$f" .result)
  name=${name#.}
  read -r secs code <"$f"
  if [[ $code == 0 ]]; then result=ok
  elif [[ $name == overture || $name == worship ]]; then
    result="STALE (failed: the last ones, if any, stay)"
  else result=FAILED failed=1; fi
  printf '  %-16s %3d min  %s\n' "$name" $((secs / 60)) "$result"
  rm -f "$f"
done
exit $failed
