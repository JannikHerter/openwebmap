#!/usr/bin/env bash
# Builds the images of our own services, Valhalla with jemalloc and the gateway with the web
# app, named <prefix>/<service>:<tag>, and pushes them with --push. CI runs it for every
# commit on main (.github/workflows/ci.yml); a host that pulls them uses
# infra/compose.images.yml with OWM_IMAGES=<prefix> and OWM_VERSION=<tag>
# (docs/hosting.md#deploying).
#
#   scripts/ci/build-images.sh ghcr.io/owner/openwebmap "$(git rev-parse HEAD)" [--push]
#
# Env: SOURCE_URL (the repository's address, written into the images as a label; ghcr.io
#      then lists the packages under that repository)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PREFIX="${1:?usage: build-images.sh <prefix> <tag> [--push]}"
TAG="${2:?usage: build-images.sh <prefix> <tag> [--push]}"
PUSH="${3:-}"
[[ -z $PUSH || $PUSH == --push ]] || { echo "unknown option: $PUSH" >&2; exit 1; }

labels=(--label "org.opencontainers.image.revision=$TAG")
[[ -z ${SOURCE_URL:-} ]] || labels+=(--label "org.opencontainers.image.source=$SOURCE_URL")

build() { # service, Dockerfile, build context
  local image="$PREFIX/$1:$TAG"
  echo "==> $image"
  docker build -q "${labels[@]}" -f "$ROOT/$2" -t "$image" "$ROOT/$3" >/dev/null
  [[ $PUSH == --push ]] || return 0
  # ghcr.io sometimes answers the first push of a new package with "denied" while it creates
  # the package (seen 2026-12-05 for three of the five services); a second try then works
  docker push -q "$image" >/dev/null || {
    echo "push failed, retrying in 15 s" >&2
    sleep 15
    docker push -q "$image" >/dev/null
  }
}

build geocoder infra/geocoder/Dockerfile apps/geocoder
build traffic infra/traffic/Dockerfile .
build places infra/places/Dockerfile .
build transit infra/transit/Dockerfile .
build valhalla infra/valhalla/Dockerfile infra/valhalla
build gateway infra/gateway/Dockerfile .
