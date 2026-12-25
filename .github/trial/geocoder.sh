#!/usr/bin/env bash
# The geocoder's images a test compares.
#   geocoder.sh fetch <name>:<commit | run id/artifact>[:<MB to keep in memory>] …
#   geocoder.sh use <name>      the stack's next start takes this one; prints the compose file for EXTRA_COMPOSE
#   geocoder.sh check <name>    once it runs: does it keep the index in memory, if it should?
# With <MB> the container gets what the fix of the slow search needs: `--keep-mb` and no limit for locked memory
set -euo pipefail
dir="${RUNNER_TEMP:?}/geocoders"
mkdir -p "$dir"
fetch() {
  local name from keep image id
  IFS=: read -r name from keep <<<"$1"
  if [[ $from == */* ]]; then
    id="$(gh api "repos/$GH_REPO/actions/runs/${from%%/*}/artifacts?name=${from#*/}" --jq '[.artifacts[]|select(.expired|not)][0].id // empty')"
    [[ -n $id ]] || { echo "::error::no artifact $from"; exit 1; }
    mkdir "$dir/$name"
    gh api "repos/$GH_REPO/actions/artifacts/$id/zip" | bsdtar -xf - -C "$dir/$name"
    # (docker load reads gzip and zstd itself)
    image="$(find "$dir/$name" -type f -size +1M -exec docker load -q -i {} \; | sed -n 's/^Loaded image\( ID\)\?: //p' | head -1)"
    rm -r "${dir:?}/$name"
    [[ -n $image ]] || { echo "::error::no image in $from"; exit 1; }
  else
    image="$OWM_IMAGES/geocoder:$from"
    docker pull -q "$image"
  fi
  docker tag "$image" "trial-geocoder:$name"
  echo "services: {}" >"$dir/$name.yml"
  if [[ -n $keep ]]; then
    cat >"$dir/$name.yml" <<YML
services:
  geocoder:
    command: ["serve", "--index", "/data/index", "--listen", "0.0.0.0:2322", "--keep-mb", "$keep"]
    ulimits: { memlock: -1 }
YML
    touch "$dir/$name.keeps"
  fi
  echo "geocoder $name: $image${keep:+, keeps $keep MB}"
}
case "$1" in
  fetch) shift; for spec in "$@"; do fetch "$spec"; done ;;
  use) docker tag "trial-geocoder:$2" "$OWM_IMAGES/geocoder:$OWM_VERSION"; echo "$dir/$2.yml" ;;
  check)
    # (no search index, no geocoder)
    docker inspect openwebmap-geocoder-1 >/dev/null 2>&1 || exit 0
    echo "limits: $(docker inspect -f '{{.State.Status}}' openwebmap-limits-1 2>&1)"
    echo "geocoder $2: $(docker inspect -f '{{.Image}} {{json .Config.Cmd}} {{json .HostConfig.Ulimits}}' openwebmap-geocoder-1)"
    if [[ -e $dir/$2.keeps ]]; then
      docker logs openwebmap-geocoder-1 2>&1 | grep -a "keeping up to" || { echo "::error::$2 doesn't keep its index in memory"; exit 1; }
    fi ;;
esac
