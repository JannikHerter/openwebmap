#!/usr/bin/env bash
# nigiri's own tests with this checkout's patches; leaves nigiri-test and the ABI's libraries in data/transit/motis-src
set -euo pipefail
sed '/^echo "==> Image /,$d; s/--target motis /--target nigiri-test /' scripts/data/build-transit-motis.sh >scripts/data/build-tests.sh
grep -q 'target nigiri-test' scripts/data/build-tests.sh
src=$PWD/data/transit/motis-src n=$PWD/data/transit/motis-src/motis/deps/nigiri
img=$(sed -n 's/^BUILD_IMAGE="\(.*\)"/\1/p' scripts/data/build-transit-motis.sh)
quiet() { "$@" >build.log 2>&1 || { grep -A12 'error:\|FAILED' build.log | head -150; tail -30 build.log; exit 1; }; }
quiet bash scripts/data/build-tests.sh; grep -aE 'patch|applied' build.log
run() { docker run --rm -u "$(id -u):$(id -g)" -v "$src:/w" -w /w/motis/deps/nigiri --entrypoint /w/motis/build/deps/nigiri/nigiri-test "$img" "$@"; }
run --gtest_filter='-owm.*' >test.log 2>&1 && rc=0 || rc=$?
grep -aE '^\[  (FAILED|PASSED)|tests ran|Failure|Which is' -A3 test.log | cut -c1-300 | head -80 || true; echo "exit $rc"
cp trial/dump_test.cc "$n/test/dump_test.cc"
quiet docker run --rm -u "$(id -u):$(id -g)" -e HOME=/w/.home -v "$src:/w" -w /w/motis --entrypoint sh "$img" -c \
  "git config --global --add safe.directory '*'; touch deps/nigiri/CMakeLists.txt; cmake --build build --target nigiri-test -j4"
exit "$rc"
