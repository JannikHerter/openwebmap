# Valhalla with jemalloc instead of glibc's malloc (docs/hosting.md#valhalla-memory) and with
# tight lower bounds for long routes (lower-bounds/, ADR 0023). speed-penalty.patch switches off
# Valhalla's penalty for roads faster than a request's top_speed: the apps' eco option sends 100,
# and the faster a motorway is in the graph, the further an eco car went round it. Mopeds keep it.
# bicycle-ferry.patch looks for a faster ride when the best one takes a ferry
# (docs/architecture.md, "Bikes and ferries").
#   docker build infra/valhalla
#
# glibc keeps the memory a request freed inside the worker thread's arena: a long-running
# Valhalla grew to 3.5 GB of anonymous memory on openwebmap.org, of which ~1.1 GB is data it
# uses. jemalloc gives freed pages back after a few seconds; its background thread does that
# instead of the request threads, which keeps the tail latency at glibc's (measured with
# scripts/bench/valhalla-compare.sh, research/2026-12-server-limits.md).
#
# The service is compiled here, from the same release as the base image with our patch, plus the
# program that computes the bounds for a finished graph. Upstream's own programs (the graph
# build) stay as they are. It takes ten minutes on four cores, and CI's build cache keeps it.
#
# The upstream version lives here only: scripts/data/build-routing.sh and the benchmark read
# BASE from this file, and the source's tag is the image's. After changing it, rebuild the local
# image too: `docker compose -f infra/docker-compose.yml up -d --build valhalla`.
ARG BASE=ghcr.io/valhalla/valhalla-scripted:3.9.3
FROM ${BASE} AS build
ARG BASE
USER root
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates cmake g++ git libboost-dev libcurl4-openssl-dev libczmq-dev libgeotiff-dev \
    liblz4-dev libprotobuf-dev libtiff-dev libzmq3-dev make pkgconf protobuf-compiler \
    python3-minimal zlib1g-dev \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git -c advice.detachedHead=false clone --quiet --depth 1 --branch "${BASE##*:}" \
  --recurse-submodules --shallow-submodules https://github.com/valhalla/valhalla.git .
COPY speed-penalty.patch bicycle-ferry.patch /patch/
COPY lower-bounds /patch
RUN git apply /patch/valhalla.patch /patch/speed-penalty.patch /patch/bicycle-ferry.patch \
  && cp /patch/lower_bounds.h /patch/lower_bounds_format.h valhalla/thor/ \
  && cp /patch/lower_bounds.cc src/thor/ \
  && cp /patch/build_lower_bounds.cc src/valhalla_build_lower_bounds.cc \
  && cmake -B build -DCMAKE_BUILD_TYPE=Release -DENABLE_DATA_TOOLS=OFF -DENABLE_TESTS=OFF \
    -DENABLE_PYTHON_BINDINGS=OFF -DENABLE_SINGLE_FILES_WERROR=OFF \
  && cmake --build build --parallel "$(nproc)" \
    --target valhalla_service valhalla_build_lower_bounds \
  && g++ -std=c++20 -O2 -I/patch /patch/pack_lower_bounds.cc -o build/valhalla_pack_lower_bounds \
  && strip build/valhalla_service build/valhalla_build_lower_bounds build/valhalla_pack_lower_bounds

FROM ${BASE}
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjemalloc2 \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(find /usr/lib -name libjemalloc.so.2 | head -n 1)" /usr/local/lib/libjemalloc.so.2
COPY --from=build /src/build/valhalla_service /usr/local/bin/
COPY --from=build /src/build/valhalla_build_lower_bounds /src/build/valhalla_pack_lower_bounds /usr/local/bin/
ENV LD_PRELOAD=/usr/local/lib/libjemalloc.so.2 \
  MALLOC_CONF=background_thread:true
# reads what long routes need right after the start (docs/hosting.md#after-a-start-of-valhalla)
COPY warm-up.py start.sh /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/start.sh"]
# (upstream's: a new ENTRYPOINT clears it)
CMD ["build_tiles"]
