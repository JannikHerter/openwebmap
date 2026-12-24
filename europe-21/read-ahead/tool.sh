#!/bin/bash
# tool.sh c <name>...  compile tools/<name>.cc in parallel;  tool.sh l <name>... link against libvalhalla.a
W=$(cd "$(dirname "$0")" && pwd); m=$1; shift
docker run --rm --cpus 2 --memory 4g -u $(id -u):$(id -g) -v $W/src:/s -v $W:/w -w /w/tools valhalla-dev-local:24.04 bash -c "
for t in $*; do ( if [ $m = c ]; then g++ -g1 -O2 -std=gnu++20 -DAUTO_DOWNLOAD=0 -DENABLE_LZ4 -DENABLE_HTTP -DHAS_REMOTE_API=0 -DBOOST_BIND_GLOBAL_PLACEHOLDERS -I/s -I/s/src -I/s/valhalla -I/s/build/src -I/s/build/src/valhalla -isystem /s/third_party/rapidjson/include -isystem /s/third_party/date/include -isystem /s/third_party/unordered_dense/include -isystem /s/third_party/cpp-statsd-client/include -c \$t.cc -o \$t.o
 else g++ \$t.o /s/build/src/libvalhalla.a -lprotobuf-lite -lcurl -lz -llz4 -ltiff -lgeotiff -lpthread -o \$t; fi ) & done; wait"
