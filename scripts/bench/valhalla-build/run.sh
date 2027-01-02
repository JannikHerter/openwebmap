#!/usr/bin/env bash
# One measured Valhalla graph build: each stage of valhalla_build_tiles in its own container
# with a memory limit, its cgroup read by stage.sh (memory.peak, anon/file from memory.stat
# every 0.2 s, cpu.stat, io.stat, OOM kills) plus the disk the build has written so far.
# docs/research/2026-12-routing-build-scale.md has the results and how they were read.
#
#   scripts/bench/valhalla-build/run.sh <name> <pbf> <threads> <memory limit> [split|image]
#   python3 -I scripts/bench/valhalla-build/summary.py "$OUT"/<name> ...   # one row per stage
#
# split (default): every stage alone (-s X -e X), in the order util.cc runs them; image: the
# two calls the Docker image makes (-e build, -s enhance), as build-routing.sh does. Then
# valhalla_build_extract -t (the tar and traffic.tar). Builds into $OUT/<name> (default
# data/research/valhalla-build, git-ignored), with admins.sqlite, timezones.sqlite and
# default_speeds.json copied from $OWM_DATA/valhalla and the elevation tiles of
# $OWM_DATA/valhalla-elevation mounted read-only (a tile missing there is not downloaded:
# its edges get no elevation). Never writes to $OWM_DATA (but see FETCH_ELEV and FREE_PBF). Run it through
# scripts/dev/heavy-lock.sh --profile research on a shared machine.
#
# Env: IMAGE="$(scripts/data/build-routing-valhalla.sh)" measures our patched build instead of upstream's;
#      CONFIG_EXTRA='{"mjolnir":{"max_cache_size":200000000}}' merged into the config;
#      STAGES="initialize parseways ..." only these stages, no extract; KEEP_BINS=1 keeps the
#      temporary files (no cleanup stage), KEEP_TILES=1 the loose tiles; ELEV=0 no elevation;
#      FREE_PBF=1 empties <pbf> (the original!) once its nodes are read, for a small disk;
#      FETCH_ELEV=1 downloads the elevation tiles missing in $OWM_DATA before their stage;
#      REUSE=1 runs STAGES again on a kept build (metrics named <stage>-j<threads>[-LABEL],
#      with CONFIG_EXTRA in a config of its own; only build and enhance can run again on a
#      finished tile set, hierarchy aborts; with our patched build only enhance: it deletes
#      the temporary files build reads).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
OUT="${OUT:-$ROOT/data/research/valhalla-build}"
IMAGE="${IMAGE:-ghcr.io/valhalla/valhalla-scripted:3.9.3}"
[[ $# -ge 4 ]] || { sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 64; }
name=$1 pbf=$(realpath "$2") j=$3 cap=$4 mode=${5:-split}
W=$OUT/$name
SUFFIX=""
if [[ ${REUSE:-0} == 1 ]]; then
  [[ -f $W/valhalla.json ]] || { echo "no build in $W to reuse" >&2; exit 1; }
  SUFFIX="-j$j"
else
  rm -rf "$W"
  mkdir -p "$W/metrics" "$W/logs"
  # no copy-on-write on btrfs (the temporary files are rewritten a lot)
  chattr +C "$W" 2>/dev/null || true
  for f in admins.sqlite timezones.sqlite default_speeds.json; do cp --reflink=auto "$DATA/valhalla/$f" "$W/"; done
  elev=(--additional-data-elevation /elev)
  [[ ${ELEV:-1} == 0 ]] && elev=()
  docker run --rm --memory 256m --user "$(id -u):$(id -g)" --entrypoint valhalla_build_config "$IMAGE" \
    --mjolnir-tile-dir /w/valhalla_tiles --mjolnir-tile-extract /w/valhalla_tiles.tar \
    --mjolnir-timezone /w/timezones.sqlite --mjolnir-admin /w/admins.sqlite \
    --mjolnir-traffic-extract /w/traffic.tar --mjolnir-concurrency "$j" \
    --mjolnir-default-speeds-config /w/default_speeds.json "${elev[@]}" >"$W/valhalla.json"
fi
merge() { # <from> <to> <json>: <to> = <from> with <json> merged in
  python3 -I - "$@" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))
def merge(a, b):
    for k, v in b.items():
        if isinstance(v, dict):
            merge(a.setdefault(k, {}), v)
        else:
            a[k] = v
merge(c, json.loads(sys.argv[3]))
json.dump(c, open(sys.argv[2], "w"), indent=1)
PY
}
cfg=valhalla.json
if [[ -n ${CONFIG_EXTRA:-} ]]; then
  if [[ ${REUSE:-0} == 1 ]]; then
    cfg=valhalla-${LABEL:-x}.json SUFFIX="$SUFFIX-${LABEL:-x}"
    merge "$W/valhalla.json" "$W/$cfg" "$CONFIG_EXTRA"
  else
    merge "$W/valhalla.json" "$W/valhalla.json" "$CONFIG_EXTRA"
  fi
fi
in=/in/$(basename "$pbf")
run() {
  local label=$1$SUFFIX
  shift
  local c=owm-bench-valhalla-$name-$label
  docker rm -f "$c" >/dev/null 2>&1 || true
  echo "$(date +%T) $name $label" >&2
  local rc=0
  docker run --rm --name "$c" --memory "$cap" --memory-swap "$cap" --cpu-shares 512 -e VALHALLA_EXTRACT_MOVE -e VALHALLA_SEASON --user "$(id -u):$(id -g)" \
    -v "$W:/w" -v "$(dirname "$pbf"):/in:ro" -v "$DATA/valhalla-elevation:/elev:ro" -v "$HERE:/bench:ro" \
    --entrypoint /bench/stage.sh "$IMAGE" "/w/metrics/$label.txt" "/w/logs/$label.log" nice -n 10 "$@" || rc=$?
  echo "disk_bytes=$(du -sb --exclude=admins.sqlite --exclude=timezones.sqlite "$W" | cut -f1)" >>"$W/metrics/$label.txt"
  (cd "$W/valhalla_tiles" 2>/dev/null && find . -maxdepth 1 -type f -printf '%s %f\n' | sort -rn | head -20) >"$W/metrics/$label.files" || true
  return $rc
}
tiles=(valhalla_build_tiles -c "/w/$cfg" -j "$j")
if [[ $mode == image ]]; then
  run tiles-to-build "${tiles[@]}" -e build "$in"
  run tiles-from-enhance "${tiles[@]}" -s enhance "$in"
else
  stages=(initialize parseways parserelations parseareaways parsenodes buildareas constructedges build enhance filter transit bss hierarchy shortcuts elevation restrictions validate cleanup)
  [[ ${KEEP_BINS:-0} == 1 ]] && unset 'stages[-1]'
  [[ -n ${STAGES:-} ]] && read -ra stages <<<"$STAGES"
  for s in "${stages[@]}"; do
    if [[ $s == elevation && ${FETCH_ELEV:-0} == 1 ]]; then
      docker run --rm --user "$(id -u):$(id -g)" -v "$W:/w" -v "$DATA/valhalla-elevation:/elev" \
        --entrypoint valhalla_build_elevation "$IMAGE" -t -d -p 16 -c "/w/$cfg" -o /elev >"$W/logs/fetch-elevation.log" 2>&1
    fi
    run "$s" "${tiles[@]}" -s "$s" -e "$s" "$in"
    # (nothing reads the OSM file after its nodes: the later stages only want a path)
    if [[ $s == parsenodes && ${FREE_PBF:-0} == 1 ]]; then : >"$pbf"; fi
  done
fi
if [[ -n ${STAGES:-} ]]; then
  echo "$(date +%T) $name done (stages: $STAGES)" >&2
  exit 0
fi
run extract valhalla_build_extract -c "/w/$cfg" -t -v
[[ ${KEEP_TILES:-0} == 1 ]] || rm -rf "$W/valhalla_tiles"
echo "$(date +%T) $name done" >&2
