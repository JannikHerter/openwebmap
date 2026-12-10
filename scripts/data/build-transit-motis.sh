#!/usr/bin/env bash
# Builds the MOTIS image with OpenWebMap's memory patches until upstream has them
# (scripts/data/transit-motis/README.md): MOTIS maps tt.bin and the street graph's
# routing.bin copy-on-write instead of reading them into the heap, so ~3 GB of its memory
# becomes page cache the kernel can drop and re-read. Same results, same speed.
#
#   scripts/data/build-transit-motis.sh     → image localhost/openwebmap-motis:<version>-mmap
#
# The `localhost/` name can't be pulled from any registry: a host that never built (or
# loaded) the image fails instead of fetching someone else's. Build it on the host that
# serves, or copy it there:
#   docker save localhost/openwebmap-motis:2.11.4-mmap | ssh SERVER docker load
# Then select it with MOTIS_IMAGE (docs/data-sources/transit.md#memory).
#
# Takes ~1 h on 5 cores the first time (C++, ~2,200 build steps; incremental afterwards).
# Needs ~4 GB for the build image, ~3 GB of sources and ~5 GB of build output in
# data/transit/motis-src. Works offline once the images and sources are there.
#
# Environment:
#   MOTIS_BUILD_MEM   memory limit of the build container (default 6g, + 2g swap)
#   MOTIS_BUILD_JOBS  parallel compile jobs (default 4; ~1–1.5 GB per job)
#   MOTIS_SRC         where sources and build output go (default data/transit/motis-src)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION=2.11.4
# pinned: the patches and measurements are for exactly these images (UPSTREAM_IMAGE is also
# the daily import's MOTIS_IMAGE in .github/workflows/transit-import.yml: change both)
UPSTREAM_IMAGE="ghcr.io/motis-project/motis:$VERSION@sha256:594eff881d4319549387563a28dffb2ac48650df5422325a44a6c2f69f79e9b9"
BUILD_IMAGE="ghcr.io/motis-project/docker-cpp-build@sha256:a83d26877020365e3b9c827eb2366c2e11d056b4d5e0b4c9f6075cf75342f17d"
IMAGE="localhost/openwebmap-motis:$VERSION-mmap"
PATCHES="$ROOT/scripts/data/transit-motis"
SRC="${MOTIS_SRC:-$ROOT/data/transit/motis-src}"
JOBS="${MOTIS_BUILD_JOBS:-4}"
# the dependency commits the patches were made for (motis v2.11.4's .pkg)
declare -A DEP_COMMITS=([cista]=f89fd09 [nigiri]=18bf63c [osr]=248b798)

to_mib() { # docker memory value (6g, 6G, 6144m, 6442450944) → MiB
  local v=${1,,} n
  n=${v%[kmgt]}
  [[ $n =~ ^[0-9]+$ ]] || { echo "invalid memory value: $1" >&2; exit 1; }
  case $v in
    *k) echo $(( n / 1024 )) ;;
    *m) echo "$n" ;;
    *g) echo $(( n * 1024 )) ;;
    *t) echo $(( n * 1024 * 1024 )) ;;
    *) echo $(( n / 1024 / 1024 )) ;;
  esac
}
MEM_MIB="$(to_mib "${MOTIS_BUILD_MEM:-6g}")"

pull_once() { # image: pull only when it isn't there yet (offline builds keep working)
  docker image inspect "$1" >/dev/null 2>&1 || docker pull -q "$1" >/dev/null
}

in_build_container() { # command, run in the motis source tree
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/w/.home \
    --memory "${MEM_MIB}m" --memory-swap "$(( MEM_MIB + 2048 ))m" \
    -v "$SRC:/w" -w /w/motis --entrypoint sh "$BUILD_IMAGE" \
    -c "git config --global --add safe.directory '*'; $1"
}

check_patches() { # fails unless every dependency is at its commit with its patch applied
  local dep have
  for dep in "${!DEP_COMMITS[@]}"; do
    have="$(git -C "$SRC/motis/deps/$dep" rev-parse --short=7 HEAD)"
    [[ $have == "${DEP_COMMITS[$dep]}" ]] ||
      { echo "deps/$dep is at $have, the patches are for ${DEP_COMMITS[$dep]}" >&2; return 1; }
    git -C "$SRC/motis/deps/$dep" apply --reverse --check "$PATCHES/$dep.patch" 2>/dev/null ||
      { echo "deps/$dep: $dep.patch is not applied" >&2; return 1; }
  done
}

mkdir -p "$SRC/.home"
if [[ ! -d "$SRC/motis/.git" ]]; then
  echo "==> MOTIS v$VERSION sources"
  git clone -q --depth 1 --branch "v$VERSION" https://github.com/motis-project/motis.git "$SRC/motis"
fi
head="$(git -C "$SRC/motis" rev-parse HEAD)"
tag="$(git -C "$SRC/motis" rev-parse -q --verify "refs/tags/v$VERSION^{commit}" || true)"
[[ -n $tag && $head == "$tag" ]] ||
  { echo "$SRC/motis is not at v$VERSION (HEAD $head); remove it to clone again" >&2; exit 1; }

pull_once "$BUILD_IMAGE"
pull_once "$UPSTREAM_IMAGE"
echo "==> Dependencies (pkg)"
in_build_container "/opt/pkg -l"

echo "==> Patches"
for dep in "${!DEP_COMMITS[@]}"; do
  have="$(git -C "$SRC/motis/deps/$dep" rev-parse --short=7 HEAD)"
  [[ $have == "${DEP_COMMITS[$dep]}" ]] ||
    { echo "deps/$dep is at $have, the patches are for ${DEP_COMMITS[$dep]}" >&2; exit 1; }
  if git -C "$SRC/motis/deps/$dep" apply --reverse --check "$PATCHES/$dep.patch" 2>/dev/null; then
    echo "    $dep: already applied"
  else
    git -C "$SRC/motis/deps/$dep" apply "$PATCHES/$dep.patch"
    echo "    $dep: applied"
  fi
done

echo "==> Build (-j$JOBS, memory ${MEM_MIB} MiB)"
start=$SECONDS
# cmake runs pkg again; it keeps local changes, but a reset (other pkg flags, another
# build image) would build unpatched sources — hence the check afterwards
in_build_container "cmake -G Ninja -S . -B build --preset=linux-amd64-release >/dev/null &&
  cmake --build build --target motis -j$JOBS"
echo "    $(( (SECONDS - start) / 60 )) min"
check_patches || { echo "the build did not use the patched sources: not building the image" >&2; exit 1; }
echo "    patches verified in deps/{cista,nigiri,osr}"

echo "==> Image $IMAGE"
ctx="$(mktemp -d "$SRC/.image-XXXXXX")"
trap 'rm -rf "$ctx"' EXIT
cp "$SRC/motis/build/motis" "$ctx/motis"
printf 'FROM %s\nCOPY motis /motis\n' "$UPSTREAM_IMAGE" >"$ctx/Dockerfile"
docker build -q -t "$IMAGE" "$ctx" >/dev/null
docker run --rm "$IMAGE" /motis --version
echo "==> Done. Use it with MOTIS_IMAGE=$IMAGE (docs/data-sources/transit.md#memory)"
