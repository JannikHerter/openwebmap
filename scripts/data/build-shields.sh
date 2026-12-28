#!/usr/bin/env bash
# Builds the road number shields' own tiles (shields.pmtiles) from a basemap extract: per tile,
# the basemap's road pieces that show a shield, with each shield's text, colour and offset
# worked out once here instead of by every MapLibre worker in the browser
# (apps/web/scripts/build-shield-tiles.ts, docs/map-style.md#road-shields). download.sh tiles
# runs it on every new basemap, before swapping it in: the shields sit on the basemap's road
# pieces and must come from the same extract. Directory entries and output tiles now stream
# in bounded batches. Each worker keeps only a bounded cache of shield values.
#
#   scripts/data/build-shields.sh [basemap.pmtiles] [shields.pmtiles]
#     default: data/tiles/basemap.pmtiles → shields.pmtiles next to it
#   scripts/data/build-shields.sh --check   # only whether it can run here
#
# With this checkout's Node and dependencies (pnpm install) it runs the script directly;
# without (the serve host has no Node) the bundled script (apps/web/scripts/
# build-shield-tiles.bundle.mjs: apps/web/scripts/bundle-shield-builder.ts, which
# remote-build.sh sends along) in a Node container (SHIELDS_IMAGE, default node:24-bookworm-slim).
# SHIELDS_THREADS: worker threads (default: the cores less two, at most 8). SHIELDS_MEMORY: the
# container's memory cap (default 1 GB + 320 MB per thread). SHIELDS_BUNDLE: the bundled script
# somewhere else. SHIELDS_LOCK: see below.
#
# A bundled run that was cut after its tiles were built (while packing them) goes on from there:
# reading the 49 countries' basemap took 33 minutes, packing takes one.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
threads="${SHIELDS_THREADS:-$(($(nproc) > 10 ? 8 : $(nproc) > 2 ? $(nproc) - 2 : 1))}"
image="${SHIELDS_IMAGE:-node:24-bookworm-slim}"
script="$ROOT/apps/web/scripts/build-shield-tiles.ts"
bundle="${SHIELDS_BUNDLE:-$ROOT/apps/web/scripts/build-shield-tiles.bundle.mjs}"

# How it runs here: this checkout's Node with the script's packages resolvable, else the bundle
# in a container. `--check` (download.sh, before the ~20 min extract) only checks that one of
# them will work: a missing `pnpm install` shows up before the extract, not after it.
native() {
  command -v node >/dev/null && (cd "$ROOT/apps/web" && node --input-type=module -e '
    if (+process.versions.node.split(".")[0] < 24) process.exit(1);
    for (const p of ["@maplibre/maplibre-gl-style-spec", "@maplibre/vt-pbf", "@mapbox/vector-tile", "pbf"])
      import.meta.resolve(p);' 2>/dev/null)
}
if native; then runner=native
elif [[ -f $bundle ]] && command -v docker >/dev/null; then runner=docker
else
  echo "build-shields: neither Node >= 24 with this checkout's dependencies (pnpm install) nor $bundle and Docker" >&2
  exit 1
fi
[[ -x $DATA/bin/pmtiles ]] || { echo "no $DATA/bin/pmtiles (scripts/data/download.sh tiles installs it)" >&2; exit 1; }
if [[ ${1:-} == --check ]]; then
  # (a release from before them: its builder would stop at the first one, after the download)
  if [[ $runner == docker && -n ${COARSE_OUTSIDE:-} ]] && ! grep -q owm:coarser "$bundle"; then
    echo "build-shields: $bundle is too old for a basemap with tiles left out: take one from a newer release, or make the whole map (COARSE_AROUND=\"\")" >&2
    exit 1
  fi
  [[ $runner == native ]] || docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
  exit 0
fi

in="$(realpath "${1:-$DATA/tiles/basemap.pmtiles}")"
out="$(realpath -m "${2:-$(dirname "$in")/shields.pmtiles}")"
[[ -s $in ]] || { echo "no basemap $in" >&2; exit 1; }

# SHIELDS_LOCK: a lock file held while building (remote-build.sh: the serve host's
# memory-heavy imports take it too)
if [[ -n ${SHIELDS_LOCK:-} ]]; then
  exec 8>"$SHIELDS_LOCK"
  if ! flock -n 8; then
    echo "==> road shields: waiting for $SHIELDS_LOCK (a memory-heavy job)"
    flock -w 7200 8 || { echo "$SHIELDS_LOCK still held after 2 h" >&2; exit 1; }
  fi
fi

# next to the result (same file system: renamed in at the end); a dot folder, which the
# gateway doesn't serve. One of a build that was killed goes first (~0.5 GB).
dir="$(dirname "$out")"
# One build per folder: a second one would delete the first one's files (the lock is on the folder)
exec 7<"$dir"
flock -n 7 || { echo "another build of the road shields is running in $dir" >&2; exit 1; }
# The finished tiles before they are packed, and in `from` what they were made of: this basemap file
# and this builder. Only with the bundle, which is the whole builder in one file.
built="$dir/.shields-built" from="" reused=0
[[ $runner == native ]] || from="$(stat -c '%i %s %y' "$in") $(sha256sum <"$bundle")"
rm -rf "$dir"/.shields.*
if [[ -n $from && -s $built/shields.mbtiles && $(cat "$built/from" 2>/dev/null) == "$from" ]]; then
  reused=1
else
  rm -rf "$built"
fi
work="$(mktemp -d "$dir/.shields.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if ((reused)); then
  echo "==> road shields: the tiles of a run that was cut short (kept)"
elif [[ $runner == native ]]; then
  node "$script" "$in" "$work/shields.mbtiles" --threads="$threads"
else
  # named, so that a killed build stops it too; a low CPU weight and a memory cap: on the
  # serve host the live services come first. The cap also covers the filesystem cache.
  container="owm-shields-$$"
  trap 'docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  docker run --rm --name "$container" --network none --cpu-shares 128 \
    --memory "${SHIELDS_MEMORY:-$((1024 + 320 * threads))m}" --user "$(id -u):$(id -g)" \
    -v "$bundle:/owm/build-shield-tiles.mjs:ro" -v "$in:/in/basemap.pmtiles:ro" -v "$work:/out" \
    "$image" node /owm/build-shield-tiles.mjs /in/basemap.pmtiles /out/shields.mbtiles --threads="$threads"
fi
tiles="$work/shields.mbtiles"
if [[ -n $from ]]; then
  if ((!reused)); then
    mkdir "$built"
    mv "$tiles" "$built/shields.mbtiles"
    sync "$built/shields.mbtiles" # (`from` must not outlive a power cut that the tiles don't)
    echo "$from" >"$built/from"
  fi
  tiles="$built/shields.mbtiles"
fi
# (after --check, which wants the caller's COARSE_OUTSIDE)
source "$ROOT/scripts/data/regions.sh"
code=0
{ lean_pmtiles convert "$tiles" "$work/shields.pmtiles" && lean_pmtiles verify "$work/shields.pmtiles"; } || code=$?
if ((code)); then
  # killed (128 and more): the tiles are fine. Kept ones that fail otherwise are built again
  ((code >= 128 || !reused)) || rm -rf "$built"
  exit "$code"
fi
mv "$work/shields.pmtiles" "$out"
rm -rf "$built"
ls -la "$out"
