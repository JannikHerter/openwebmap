#!/usr/bin/env bash
# Builds the MapLibre the app uses from source: MapLibre Native's release with patches/ on top
# (ADR 0021, docs/android.md#our-maplibre).
#
#   build.sh           build it into build/repository, a Maven repository that the app's Gradle
#                      build then prefers to the archive CI published
#   build.sh archive   the same, and pack it as build/maplibre-<version>.zip (what CI publishes)
#   build.sh source    only fetch the source and apply the patches (to work on them)
#   build.sh version   print the version these patches make: it changes with their contents
#
# OWM_MAPLIBRE_PATCHES  another folder of patches, e.g. to compare without one of them
# OWM_MAPLIBRE_ABIS     fewer processors, e.g. "arm64-v8a" for one phone
# OWM_MAPLIBRE_WORK     where the source and its build go (~10 GB; default: build/)
# OWM_MAPLIBRE_SOURCE   the source folder's name there, always fetched anew (default: source-<version>;
#                       CI's compiler cache needs the same path for every version)
# Needs git, JDK 17 (CI's) or 21, the Android SDK (ANDROID_HOME; Gradle fetches the NDK), CMake
# and Ninja. A full build takes about half an hour on 4 cores.
# shellcheck disable=SC2336 # cp -r: what follows "# BUILD" is part of the version, so it stays as it is
set -euo pipefail

# MapLibre Native's release and its commit (a tag can be moved)
upstream=13.8.1
commit=0e98316e4da449236147ed563e61593661fe83f7

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
patches="$(realpath "${OWM_MAPLIBRE_PATCHES:-$here/patches}")"
abis="${OWM_MAPLIBRE_ABIS:-arm64-v8a armeabi-v7a x86_64}"
work="$(realpath -m "${OWM_MAPLIBRE_WORK:-$here/build}")"
repository="$here/build/repository"

# What the library is made of: the release, the patches in their order, and how it is built
version="$upstream-owm.$({
  echo "$commit"
  cat "$patches"/*.patch
  sed -n '/^# BUILD$/,/^# END$/p' "${BASH_SOURCE[0]}"
} | sha256sum | cut -c1-8)"

# A new tree for each version: patches never meet the leftovers of others
fetch_source() {
  source="$work/${OWM_MAPLIBRE_SOURCE:-source-$version}"
  if [[ -z "${OWM_MAPLIBRE_SOURCE:-}" && -e "$source/.owm-patched" ]]; then return; fi
  rm -rf "$source"
  mkdir -p "$source"
  git -C "$source" init -q
  git -C "$source" remote add origin https://github.com/maplibre/maplibre-native.git
  git -C "$source" fetch -q --depth 1 origin "$commit"
  git -C "$source" checkout -q --detach FETCH_HEAD
  git -C "$source" submodule --quiet update --init --recursive --depth 1 --jobs 8
  local patch
  for patch in "$patches"/*.patch; do
    echo "applying $(basename "$patch")"
    git -C "$source" apply --index "$patch"
  done
  touch "$source/.owm-patched"
}

# Everything below decides what comes out, so it is part of the version.
# BUILD
build() {
  fetch_source
  echo "$version" >"$source/platform/android/VERSION"
  # No path of this machine in the library, so the same input gives the same library anywhere.
  # MapLibre's build sets the compiler's flags itself, clang takes more of them from here.
  export CCC_OVERRIDE_OPTIONS="#+-ffile-prefix-map=$source=/maplibre-native +-ffile-prefix-map=$ANDROID_HOME/ndk=/ndk"
  rm -rf "$source/published"
  (cd "$source/platform/android" && ./gradlew --no-daemon --console=plain -Pmaplibre.abis="$abis" \
    :MapLibreAndroid:publishVulkanReleasePublications -PpublicationRepositoryUrl="file://$source/published")
  rm -rf "$repository"
  mkdir -p "$repository/org/maplibre/gl/android-sdk"
  cp -r "$source/published/org/maplibre/gl/android-sdk/$version" "$repository/org/maplibre/gl/android-sdk/"
  if (($(unzip -p "$repository"/org/maplibre/gl/android-sdk/*/*.aar | grep -caF -e "$source" -e "$ANDROID_HOME"))); then
    echo "the library contains paths of this machine: -ffile-prefix-map didn't reach the compiler" >&2
    return 1
  fi
  # checksums beside the files: archive.sha256 covers the whole archive
  find "$repository" -type f \( -name '*.md5' -o -name '*.sha1' -o -name '*.sha256' -o -name '*.sha512' \) -delete
}

archive() {
  build
  cp "$source/LICENSE.md" "$source/LICENSES.core.md" "$repository/"
  jar --create --no-manifest --date=2020-01-01T00:00:00Z --file "$here/build/maplibre-$version.zip" -C "$repository" .
}
# END

# Gradle finds out only after compiling the C++ for minutes
check_java() {
  local java="${JAVA_HOME:+$JAVA_HOME/bin/}java" major
  major=$("$java" -version 2>&1 | sed -nE 's/.*version "([0-9]+).*/\1/p') || true
  if [[ "$major" != 17 && "$major" != 21 ]]; then
    echo "MapLibre's build needs JDK 17 or 21, $java is ${major:-not there}: set JAVA_HOME" >&2
    exit 1
  fi
}

# One command per line, no `build && …`: that would go on after a failed step (bash turns -e off there).
case "${1:-build}" in
  build)
    check_java
    build
    echo "MapLibre $version: $repository"
    ;;
  archive)
    check_java
    archive
    (cd "$here/build" && sha256sum "maplibre-$version.zip")
    ;;
  source)
    fetch_source
    echo "$source"
    ;;
  version) echo "$version" ;;
  *)
    sed -n '2,/^set /{/^#/p}' "${BASH_SOURCE[0]}" >&2
    exit 64
    ;;
esac
