#!/usr/bin/env bash
# Builds the Valhalla image that build-routing.sh builds graphs with: upstream's, with a
# valhalla_build_tiles that works in map order, so that a graph much larger than the memory
# doesn't read its temporary files over and over (scripts/data/valhalla-build/README.md).
#
#   scripts/data/build-routing-valhalla.sh          → prints the image's name on the last line
#   scripts/data/build-routing-valhalla.sh name     only print the name
#
# The name has a hash of the sources (version, Dockerfile, patch): an image that is there is
# up to date. The `localhost/` prefix can't be pulled from any registry.
#
# Env: VALHALLA_COMPILE_JOBS (default 4, ~1.5 GB of memory each).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="$ROOT/scripts/data/valhalla-build"
BASE="$(sed -n 's/^ARG BASE=//p' "$ROOT/infra/valhalla/Dockerfile")"
# The sources of BASE's version. The patch is made for them: change them together.
VERSION=3.9.3
COMMIT=5c7f918e61306521d79cc4496d40c19c5305fa4b
[[ $BASE == *":$VERSION" ]] ||
  { echo "infra/valhalla/Dockerfile uses $BASE, the build patch is for $VERSION (scripts/data/valhalla-build/README.md)" >&2; exit 1; }
hash="$({ echo "$BASE $COMMIT"; cat "$SRC/Dockerfile" "$SRC"/*.patch "$SRC"/*.bin; } | sha256sum | cut -c1-12)"
IMAGE="localhost/openwebmap-valhalla-build:$VERSION-$hash"

case "${1:-build}" in
  name) ;;
  build)
    if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
      echo "==> compiling $IMAGE (once per version of the patch)" >&2
      docker build --build-arg "BASE=$BASE" --build-arg "COMMIT=$COMMIT" \
        --build-arg "JOBS=${VALHALLA_COMPILE_JOBS:-4}" -t "$IMAGE" "$SRC" >&2
    fi ;;
  *) echo "usage: $0 [build|name]" >&2; exit 64 ;;
esac
echo "$IMAGE"
