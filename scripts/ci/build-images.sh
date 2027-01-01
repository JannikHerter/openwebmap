#!/usr/bin/env bash
# Builds the images of our own services, Valhalla with jemalloc and the gateway with the web
# app, named <prefix>/<service>:<tag>, and pushes them with --push. CI runs it for every
# commit on main (.github/workflows/ci.yml); a host that pulls them uses
# infra/compose.images.yml with OWM_IMAGES=<prefix> and OWM_VERSION=<tag>
# (docs/hosting.md#deploying).
#
#   scripts/ci/build-images.sh ghcr.io/owner/openwebmap "$(git rev-parse HEAD)" [--push]
#
# Here (update-stack.sh) it builds one image after another with `docker build`. In CI
# (BUILDX=1, needs a docker-container builder: `docker buildx create --use`) it
# - builds them all at once and reuses the layers that main's last run left in the registry
#   (<prefix>/<service>:buildcache, written with --push only),
# - keeps the result in the builder: only the gateway's image is there for `docker run`,
# - on a pull request into main builds only the images whose inputs it changes: what the
#   Dockerfile copies, the Dockerfile and this script (skip-unchanged.sh has the rules),
# - writes gateway=true to the step's output when it built that one.
#
# Env: SOURCE_URL (the repository's address, written into the images as a label; ghcr.io
#      then lists the packages under that repository), BUILDX (see above)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PREFIX="${1:?usage: build-images.sh <prefix> <tag> [--push]}"
TAG="${2:?usage: build-images.sh <prefix> <tag> [--push]}"
PUSH="${3:-}"
[[ -z $PUSH || $PUSH == --push ]] || { echo "unknown option: $PUSH" >&2; exit 1; }

IMAGES=( # service, Dockerfile, build context, what else is checked with it
  "geocoder infra/geocoder/Dockerfile ."
  "traffic infra/traffic/Dockerfile ."
  "places infra/places/Dockerfile ."
  "transit infra/transit/Dockerfile ."
  "valhalla infra/valhalla/Dockerfile infra/valhalla"
  "tiles infra/tiles/Dockerfile apps/tiles"
  "gateway infra/gateway/Dockerfile . scripts/ci/smoke-gateway.sh"
)
# Nobody pulls this one (scripts/data/build-search-records.sh builds it where it runs): only a pull request that
# changes something in it builds it, to see that it can be built. Not main: a failure would keep the others from hosts.
[[ ${BUILDX:-} != 1 || -n $PUSH || ${GITHUB_REF:-} == refs/heads/main ]] || IMAGES+=("records infra/records/Dockerfile .")
labels=(--label "org.opencontainers.image.revision=$TAG")
[[ -z ${SOURCE_URL:-} ]] || labels+=(--label "org.opencontainers.image.source=$SOURCE_URL")

# ghcr.io sometimes answers the first push of a new package with "denied" while it creates
# the package (seen 2026-12-05 for three of the five services); a second try then works
twice() {
  "$@" && return
  echo "push failed, retrying in 15 s" >&2
  sleep 15
  "$@"
}

build() { # service, Dockerfile, build context …
  local image="$PREFIX/$1:$TAG"
  echo "==> $image"
  docker build -q "${labels[@]}" -f "$ROOT/$2" -t "$image" "$ROOT/$3" >/dev/null
  [[ $PUSH == --push ]] || return 0
  twice docker push -q "$image" >/dev/null
}

buildx() { # service, Dockerfile, build context
  local cache="type=registry,ref=$PREFIX/$1:buildcache"
  # (no provenance: a plain image, as `docker push` makes it)
  local cmd=(docker buildx build --progress=plain --provenance=false "${labels[@]}"
    --cache-from "$cache" -f "$ROOT/$2" -t "$PREFIX/$1:$TAG")
  if [[ $PUSH == --push ]]; then
    twice "${cmd[@]}" --push --cache-to "$cache,mode=max" "$ROOT/$3"
  elif [[ $1 == gateway ]]; then
    "${cmd[@]}" --load "$ROOT/$3"
  else
    "${cmd[@]}" --output type=cacheonly "$ROOT/$3"
  fi
}

# The paths an image is made of, from the root: a Dockerfile's COPY lines (not the ones from
# another stage), itself, and what applies to every image.
inputs() { # Dockerfile, build context
  if grep -nE '^\s*(ADD|COPY\s.*[[\\])' "$ROOT/$1" >&2; then
    echo "$1: write it as plain COPY lines, or teach build-images.sh to read it" >&2
    return 1
  fi
  awk -v dir="$2/" '
    BEGIN { if (dir == "./") dir = "" }
    toupper($1) == "COPY" && !/ --from=/ {
      n = 0
      for (i = 2; i <= NF; i++) if ($i !~ /^--/) path[++n] = $i
      for (i = 1; i < n; i++) print dir path[i]
    }' "$ROOT/$1"
  [[ ! -e $ROOT/$2/.dockerignore ]] || echo "$2/.dockerignore"
  printf '%s\n' "$1" scripts/ci/build-images.sh
}

unchanged() { # Dockerfile, build context, more paths
  local paths out
  paths="$(inputs "$1" "$2")" || exit 1
  mapfile -t paths <<<"$paths"
  paths+=("${@:3}")
  out="$(mktemp)"
  (cd "$ROOT" && GITHUB_OUTPUT="$out" scripts/ci/skip-unchanged.sh "${paths[@]}") >"$out.log" ||
    { cat "$out.log"; exit 1; }
  grep -q skip=true "$out"
}

if [[ ${BUILDX:-} != 1 ]]; then
  for image in "${IMAGES[@]}"; do
    # shellcheck disable=SC2086
    build $image
  done
  exit 0
fi

logs="$(mktemp -d)"
declare -A jobs=()
for image in "${IMAGES[@]}"; do
  read -r service file context more <<<"$image"
  # shellcheck disable=SC2086
  if unchanged "$file" "$context" $more; then
    echo "==> $service: nothing it is made of has changed, not built"
    continue
  fi
  { time buildx "$service" "$file" "$context"; } >"$logs/$service" 2>&1 &
  jobs[$service]=$!
done
failed=0
for service in "${!jobs[@]}"; do
  rc=0
  wait "${jobs[$service]}" || rc=$?
  ((rc == 0)) || failed=1
  echo "::group::$service: $( ((rc)) && echo FAILED || echo built), $(sed -n 's/^real\t//p' "$logs/$service")"
  cat "$logs/$service"
  echo "::endgroup::"
  ((rc == 0)) || echo "::error::the $service image failed to build or push"
done
[[ -z ${jobs[gateway]:-} || -z ${GITHUB_OUTPUT:-} ]] || echo "gateway=true" >>"$GITHUB_OUTPUT"
exit "$failed"
