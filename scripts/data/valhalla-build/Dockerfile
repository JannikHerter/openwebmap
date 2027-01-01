# Valhalla for building routing graphs: the upstream image with a valhalla_build_tiles that reads
# and writes its temporary files in map order (build.patch), keeps customs posts out of
# shortcuts (border-control.patch), uses the speed limits (speed-limits.patch), in winter the lower ones
# (seasonal-limits.patch), respects driveway access restrictions (driveway-access.patch), and uses speeds
# learned from measured roads (learned-speeds.patch, README.md).
# Everything else stays upstream's; the service's image has a patch of its own (infra/valhalla).
#   scripts/data/build-routing-valhalla.sh
ARG BASE
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS builder
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates cmake g++ git libboost-dev libcurl4-openssl-dev libgeos++-dev libgeos-dev \
    libluajit-5.1-dev liblz4-dev libprotobuf-dev libspatialite-dev libsqlite3-dev libssl-dev luajit make \
    pkgconf protobuf-compiler python3 spatialite-bin xxd zlib1g-dev
ARG COMMIT
WORKDIR /src/valhalla
RUN git init -q . && git fetch -q --depth 1 https://github.com/valhalla/valhalla.git "$COMMIT" \
  && git checkout -q FETCH_HEAD && git submodule update --init --depth 1 -q
COPY *.patch /src/
RUN git apply --index /src/build.patch && git apply --index /src/border-control.patch \
  && git apply --index /src/speed-limits.patch && git apply --index /src/seasonal-limits.patch \
  && git apply --index /src/driveway-access.patch && git apply --index /src/learned-speeds.patch \
  && luajit lua/test_driveway.lua
ARG JOBS=4
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DENABLE_TESTS=Off -DENABLE_SERVICES=Off \
    -DENABLE_PYTHON_BINDINGS=Off -DENABLE_GEOTIFF=Off -DENABLE_SINGLE_FILES_WERROR=Off \
    -DENABLE_CCACHE=Off \
  && make -C build valhalla_build_tiles "-j$JOBS" && strip build/valhalla_build_tiles

FROM ${BASE}
COPY --from=builder /src/valhalla/build/valhalla_build_tiles /usr/local/bin/valhalla_build_tiles
COPY --from=builder /src/valhalla/scripts/valhalla_build_extract /usr/local/bin/valhalla_build_extract
COPY learned-speeds.bin /usr/local/share/owm/learned-speeds.bin
