#!/usr/bin/env bash
# Builds the shared logic (owm-core behind owm-ffi) as the apps load it, and copies it to a folder:
#
#   engine/build.sh wasm <folder>      core.wasm, plan.wasm, nav.wasm and route.wasm (docs/engine-routing.md) for the browser
#   engine/build.sh android <folder>   <abi>/libowm.so for each processor, needs ANDROID_NDK_HOME
#   engine/build.sh host <folder>      libowm.so for this computer (the Android app's JVM tests)
#
# The apps' builds call this themselves (apps/web/engine-plugin.ts, apps/android/app/build.gradle.kts).
# A build is kept under a hash of its sources, for all checkouts on this computer: only a change
# in the Rust code compiles anything. With rustup installed that takes seconds, otherwise it runs
# in Docker (rust:<version>), so nobody has to install Rust.
#
# Env: OWM_ENGINE_CACHE (default ~/.cache/openwebmap/engine)
set -euo pipefail
what="${1:?usage: engine/build.sh wasm|android|host <folder>}"
out="${2:?usage: engine/build.sh wasm|android|host <folder>}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$(dirname "${BASH_SOURCE[0]}")"

platform=""
[[ $what != host ]] || platform="-$(uname -sm | tr ' ' -)"
# (every crate, also one that this module leaves out: a list by hand would miss the next one)
hash_sources() {
  find Cargo.toml Cargo.lock rust-toolchain.toml build.sh crates -type f | LC_ALL=C sort |
    xargs sha256sum | sha256sum | cut -c1-16
}
hash=$(hash_sources)
cache="${OWM_ENGINE_CACHE:-$HOME/.cache/openwebmap/engine}"
kept="$cache/$hash/$what$platform"

# A file that is already right keeps its date: the apps' builds then have nothing to do.
deliver() {
  local file
  (cd "$kept" && find . -type f) | while read -r file; do
    cmp -s "$kept/$file" "$out/$file" && continue
    mkdir -p "$(dirname "$out/$file")"
    cp "$kept/$file" "$out/$file.$$"
    mv "$out/$file.$$" "$out/$file"
  done
}
if [[ -d $kept ]]; then
  deliver
  exit
fi

# One at a time: Gradle asks for two targets at once, and rustup breaks when two of it install the
# toolchain. (The Docker build below runs this script again, inside this lock.)
if [[ -z ${OWM_ENGINE_LOCKED:-} ]] && command -v flock >/dev/null; then
  mkdir -p "$cache"
  exec 9>"$cache/lock"
  flock 9
  if [[ -d $kept ]]; then
    deliver
    exit
  fi
fi

if ! command -v rustup >/dev/null; then
  version=$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)
  echo "engine: building $what in Docker (rust:$version)" >&2
  # (apps/tiles: tools/height-pack builds on it, and cargo reads every member of the workspace)
  mounts=(-v "$PWD:/engine" -v "$PWD/../apps/tiles:/apps/tiles:ro" -v "$cache:/cache" -v "owm-engine-rustup:/usr/local/rustup" -v "$out:/out")
  [[ $what != android ]] ||
    mounts+=(-v "${ANDROID_NDK_HOME:?the folder of the Android NDK}:/ndk:ro" -e ANDROID_NDK_HOME=/ndk)
  mkdir -p "$cache"
  # Inside scripts/dev/own-network.sh we look like root, but Docker runs outside of it: the files there
  # belong to whoever started it.
  outside() { awk -v id="$1" 'id >= $1 && id < $1 + $3 { print $2 + id - $1; exit }' "$2"; }
  user="$(outside "$(id -u)" /proc/self/uid_map 2>/dev/null || id -u):$(outside "$(id -g)" /proc/self/gid_map 2>/dev/null || id -g)"
  exec docker run --rm --memory 3g --cpus 2 --user "$user" -e HOME=/tmp -e CARGO_HOME=/tmp/cargo \
    -e CARGO_TARGET_DIR=/tmp/target -e OWM_ENGINE_CACHE=/cache -e OWM_ENGINE_LOCKED=1 "${mounts[@]}" "rust:$version-slim-bookworm" /engine/build.sh "$what" /out
fi

echo "engine: building $what" >&2
# (a folder set for all projects: one of its own for each checkout, Cargo takes the crates of another
# checkout for these otherwise, and the wrong module would be kept)
target_dir="${CARGO_TARGET_DIR:+$CARGO_TARGET_DIR/owm-$(pwd | sha256sum | cut -c1-8)}"
target_dir="${target_dir:-$PWD/target}"
new="$kept.$$"
trap 'rm -rf "$new"' EXIT
mkdir -p "$new"
# the core's areas, and the routing engine for the data files
build() { CARGO_TARGET_DIR="$target_dir" cargo build --locked -p owm-ffi --no-default-features --features "$@" >&2; }

case $what in
  wasm)
    # one module per area, loaded when it is needed
    for area in core plan nav route; do
      build "$area" --profile wasm --target wasm32-unknown-unknown
      cp "$target_dir/wasm32-unknown-unknown/wasm/owm_ffi.wasm" "$new/$area.wasm"
    done
    ;;
  host)
    build core,plan,nav --profile phone
    cp "$target_dir/phone/libowm_ffi.so" "$new/libowm.so"
    ;;
  android)
    bin=$(echo "${ANDROID_NDK_HOME:?the folder of the Android NDK}"/toolchains/llvm/prebuilt/*/bin)
    # 26: the app's minSdk
    export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$bin/aarch64-linux-android26-clang"
    export CARGO_TARGET_ARMV7_LINUX_ANDROIDEABI_LINKER="$bin/armv7a-linux-androideabi26-clang"
    export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$bin/x86_64-linux-android26-clang"
    build core,plan,nav --profile phone --target aarch64-linux-android --target armv7-linux-androideabi --target x86_64-linux-android
    for abi in arm64-v8a:aarch64-linux-android armeabi-v7a:armv7-linux-androideabi x86_64:x86_64-linux-android; do
      mkdir -p "$new/${abi%%:*}"
      cp "$target_dir/${abi#*:}/phone/libowm_ffi.so" "$new/${abi%%:*}/libowm.so"
    done
    ;;
  *) echo "engine/build.sh: what is \"$what\"?" >&2; exit 1 ;;
esac
if [[ $(hash_sources) != "$hash" ]]; then
  echo "engine: a source changed during the build, building again" >&2
  rm -rf "$new"
  exec "$PWD/build.sh" "$what" "$out"
fi
# (another checkout may have been faster)
mv -T "$new" "$kept" 2>/dev/null || [[ -d $kept ]]
deliver
