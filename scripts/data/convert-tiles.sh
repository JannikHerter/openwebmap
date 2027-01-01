#!/usr/bin/env bash
# Rewrites a downloaded map archive into a smaller one with our converter (apps/tiles, in a
# container). The download scripts run it. A run that was killed goes on where it was when it is
# started again with the same input: it keeps <out>.part and <out>.journal until then.
#
#   scripts/data/convert-tiles.sh slim <in.pmtiles> <out.pmtiles>   # the basemap without what no app
#                                             # reads, by apps/tiles/keep.json (docs/map-style.md#slim-tiles)
#   scripts/data/convert-tiles.sh slim <url> <out.pmtiles> <west,south,east,north>[;…]
#                                             # the same, read from a server while it is rewritten
#   scripts/data/convert-tiles.sh terrain <in.pmtiles> <out.pmtiles> [<boxes>]   # coarser height steps at z12
#                                             # (docs/data-sources/terrain.md#coarser-height-steps); with
#                                             # the boxes it was cut to, when they are several: noted in it
#   scripts/data/convert-tiles.sh --check   # only whether a converter is there (builds or pulls it)
#
# COARSE_OUTSIDE=<zoom>:<west,south,east,north>[;…]: tiles deeper than <zoom> that touch none of these
# areas are left out (regions.sh says which, docs/map-style.md#tiles-left-out).
# In a checkout the image is built from it. Without one (the serve host gets the scripts only)
# it is CI's image of the version that runs there (infra/.env next to data/).
# TILES_IMAGE: another image. TILES_THREADS: default the cores less two, at most 8.
# TILES_MEMORY: the container's memory cap (default 1g).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
threads="${TILES_THREADS:-$(($(nproc) > 10 ? 8 : $(nproc) > 2 ? $(nproc) - 2 : 1))}"
image="${TILES_IMAGE:-}"

if [[ -z $image && -f $ROOT/infra/tiles/Dockerfile ]]; then
  image=openwebmap/tiles:local
  docker build -q -t "$image" -f "$ROOT/infra/tiles/Dockerfile" "$ROOT/apps/tiles" >/dev/null
elif [[ -z $image && -f $DATA/../infra/.env ]]; then
  setting() { sed -n "s/^$1=//p" "$DATA/../infra/.env" | tail -n 1 | tr -d "\"'"; }
  images="$(setting OWM_IMAGES)" version="$(setting OWM_VERSION)"
  [[ -z $images || -z $version ]] || image="$images/tiles:$version"
fi
[[ -n $image ]] || { echo "convert-tiles: neither a checkout nor infra/.env with OWM_IMAGES and OWM_VERSION" >&2; exit 1; }
docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
if [[ ${1:-} == --check ]]; then exit; fi

command="${1:?usage: convert-tiles.sh <command> <in.pmtiles> <out.pmtiles>}"
in="${2:?no input}"
out="$(realpath -m "${3:?no output}")"
# Named, so that a stopped script stops it too. A low CPU weight and a memory cap: on the serve
# host the live services come first.
container="owm-tiles-$$"
options=()
if [[ $in == http*://* ]]; then
  mounts=()
else
  in="$(realpath "$in")"
  mounts=(--network none -v "$(dirname "$in"):/in:ro") in="/in/$(basename "$in")"
fi
if [[ $command == slim ]]; then
  mounts+=(-v "$ROOT/apps/tiles/keep.json:/keep.json:ro") options=(/keep.json "${@:4}")
else
  options=("${@:4}")
fi
# (an argument, not the environment: a converter that doesn't know it stops)
coarse=()
[[ -z ${COARSE_OUTSIDE:-} ]] || coarse=("--coarse-outside=$COARSE_OUTSIDE")
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
docker run --rm --name "$container" --cpu-shares 128 --memory "${TILES_MEMORY:-1g}" \
  --user "$(id -u):$(id -g)" -v "$(dirname "$out"):/out" "${mounts[@]}" \
  "$image" "${coarse[@]}" "$command" "$in" "/out/$(basename "$out")" "$threads" "${options[@]}"
