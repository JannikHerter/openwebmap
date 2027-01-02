#!/usr/bin/env bash
# Builds the MOTIS image with OpenWebMap's patches: for imports two fixes (GTFS ticketing, the
# same train in two feeds) and the walks between stops, for serving those for memory and speed,
# the delays of a train in two feeds and SNCF's alerts (scripts/data/transit-motis/README.md).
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
#   MOTIS_COMPACT_IMPORT=1 allocate optional trip fields on demand (adds -compact)
# The experiment has its own image tag and default source directory.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION=2.11.4
# Pin the sources as well as both images. The daily import caches the resulting image.
MOTIS_COMMIT=e020e64d048d66d076078f900bade368a58b3b22
UPSTREAM_IMAGE="ghcr.io/motis-project/motis:$VERSION@sha256:594eff881d4319549387563a28dffb2ac48650df5422325a44a6c2f69f79e9b9"
BUILD_IMAGE="ghcr.io/motis-project/docker-cpp-build@sha256:a83d26877020365e3b9c827eb2366c2e11d056b4d5e0b4c9f6075cf75342f17d"
PATCHES="$ROOT/scripts/data/transit-motis"
JOBS="${MOTIS_BUILD_JOBS:-4}"
# the commits the patches were made for (the dependencies' from motis v2.11.4's .pkg)
declare -A DEP_COMMITS=([motis]=${MOTIS_COMMIT:0:7} [cista]=f89fd09 [nigiri]=18bf63c [osr]=248b798)
# Separate patches so a tree with the mmap patches already applied can be reused.
patches=(cista nigiri nigiri.ticketing nigiri-merge nigiri-alerts nigiri-search nigiri-rt nigiri.walks
  nigiri.departures nigiri-times nigiri-days osr motis motis.departures motis.times motis.bounds)
# (nigiri.walks uses its given_time())
patches+=(nigiri-transfers)
disabled=()
suffix=""
# from nigiri's master, not needed once MOTIS pins a nigiri from 2026-12-11 or later
patches+=(nigiri-starts)
# (each changes lines of the one before: nigiri-search, nigiri-bounds, nigiri-near, nigiri-threads)
patches+=(nigiri-bounds nigiri-near)
patches+=(nigiri.strategy motis.strategy)
# (its test uses nigiri.strategy's one_to_all(), motis.days changes lines of motis.bounds)
patches+=(nigiri-threads motis.days)
case ${MOTIS_COMPACT_IMPORT:-0} in
  0) disabled+=(nigiri-compact) ;;
  1) patches+=(nigiri-compact); suffix+="-compact" ;;
  *) echo "MOTIS_COMPACT_IMPORT must be 0 or 1" >&2; exit 1 ;;
esac
# (a missing one would count as nothing to apply)
for patch in "${patches[@]}" "${disabled[@]}"; do
  [[ -s $PATCHES/$patch.patch && -r $PATCHES/$patch.patch ]] ||
    { echo "can't read $PATCHES/$patch.patch" >&2; exit 1; }
done
IMAGE="localhost/openwebmap-motis:$VERSION-mmap$suffix"
SRC="${MOTIS_SRC:-$ROOT/data/transit/motis-src$suffix}"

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

dep_patches() { # dependency → its patches in their order, as one: a later one may change an earlier one's lines
  local patch
  for patch in "${patches[@]}"; do
    [[ ${patch%%[.-]*} != "$1" ]] || cat "$PATCHES/$patch.patch"
  done
}

patch_deps() { # apply before building, verify afterwards
  local dep dir have
  for dep in $(printf '%s\n' "${patches[@]%%[.-]*}" | sort -u); do
    dir="$SRC/motis"
    [[ $dep == motis ]] || dir+="/deps/$dep"
    have="$(git -C "$dir" rev-parse --short=7 HEAD)"
    [[ $have == "${DEP_COMMITS[$dep]}" ]] ||
      { echo "$dep is at $have, the patches are for ${DEP_COMMITS[$dep]}" >&2; return 1; }
    if dep_patches "$dep" | git -C "$dir" apply --reverse --check - 2>/dev/null; then
      echo "    $dep: patches already applied"
    elif [[ $1 == apply ]]; then
      # A reused tree can have an older version of a patch, which neither applies nor
      # reverses: start again from that dependency's pinned sources.
      [[ -z $(git -C "$dir" status --porcelain) ]] || echo "    $dep: reset to its pinned sources"
      git -C "$dir" checkout -q -- .
      git -C "$dir" clean -fdq
      dep_patches "$dep" | git -C "$dir" apply -
      echo "    $dep: patches applied"
    else
      echo "$dep: not all patches are applied" >&2
      return 1
    fi
  done
  # A reused tree can contain even a partial experiment. Require a clean forward
  # application to rule that out, after checking the pinned dependency revision.
  for patch in "${disabled[@]}"; do
    if ! git -C "$SRC/motis/deps/nigiri" apply --check "$PATCHES/$patch.patch"; then
      echo "Cannot verify $patch is disabled. Use a clean MOTIS_SRC or check the patch against pinned nigiri." >&2
      return 1
    fi
  done
}

mkdir -p "$SRC/.home"
if [[ ! -d "$SRC/motis/.git" ]]; then
  echo "==> MOTIS v$VERSION sources"
  git clone -q --depth 1 --branch "v$VERSION" https://github.com/motis-project/motis.git "$SRC/motis"
fi
head="$(git -C "$SRC/motis" rev-parse HEAD)"
tag="$(git -C "$SRC/motis" rev-parse -q --verify "refs/tags/v$VERSION^{commit}" || true)"
[[ $tag == "$MOTIS_COMMIT" && $head == "$tag" ]] ||
  { echo "$SRC/motis is not at v$VERSION (HEAD $head); remove it to clone again" >&2; exit 1; }

pull_once "$BUILD_IMAGE"
pull_once "$UPSTREAM_IMAGE"
echo "==> Dependencies (pkg)"
in_build_container "/opt/pkg -l"

echo "==> Patches"
patch_deps apply

echo "==> Build (-j$JOBS, memory ${MEM_MIB} MiB)"
start=$SECONDS
# cmake runs pkg again; it keeps local changes, but a reset (other pkg flags, another
# build image) would build unpatched sources — hence the check afterwards
in_build_container "cmake -G Ninja -S . -B build --preset=linux-amd64-release >/dev/null &&
  cmake --build build --target motis -j$JOBS"
echo "    $(( (SECONDS - start) / 60 )) min"
patch_deps verify || { echo "the build did not use the patched sources: not building the image" >&2; exit 1; }
echo "    patches verified: ${patches[*]}"

echo "==> Image $IMAGE"
ctx="$(mktemp -d "$SRC/.image-XXXXXX")"
trap 'rm -rf "$ctx"' EXIT
cp "$SRC/motis/build/motis" "$ctx/motis"
printf 'FROM %s\nCOPY motis /motis\n' "$UPSTREAM_IMAGE" >"$ctx/Dockerfile"
docker build -q -t "$IMAGE" "$ctx" >/dev/null
docker run --rm "$IMAGE" /motis --version
echo "==> Done. Use it with MOTIS_IMAGE=$IMAGE (docs/data-sources/transit.md#memory)"
