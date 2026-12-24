#!/bin/bash
# build.sh <jobs> <targets...>: compiles src in the dev image
W=$(cd "$(dirname "$0")" && pwd); j=$1; shift
docker run --rm --cpus $j --memory 9g -u $(id -u):$(id -g) -e HOME=/tmp -e CCACHE_DIR=/s/build/.ccache -v $W/src:/s -v $W:/w -w /s valhalla-dev-local:24.04 bash -c "
[ -f build/CMakeCache.txt ] || cmake -B build -DCMAKE_BUILD_TYPE=Release -DENABLE_SERVICES=OFF -DENABLE_PYTHON_BINDINGS=OFF -DENABLE_SINGLE_FILES_WERROR=OFF -DENABLE_TESTS=OFF -DENABLE_DATA_TOOLS=OFF -DCMAKE_CXX_FLAGS='-g1' >build.log 2>&1
nice make -C build -j$j $*"
