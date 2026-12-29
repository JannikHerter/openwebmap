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
COPY --from=trial truck.patch count.patch /trial/
RUN git apply /patch/valhalla.patch /patch/speed-penalty.patch /patch/bicycle-ferry.patch \
  && cp /patch/lower_bounds.h /patch/lower_bounds_format.h valhalla/thor/ \
  && cp /patch/lower_bounds.cc src/thor/ \
  && git apply /trial/truck.patch \
  && cp /patch/build_lower_bounds.cc src/valhalla_build_lower_bounds.cc \
  && cmake -B build -DCMAKE_BUILD_TYPE=Release -DENABLE_DATA_TOOLS=OFF -DENABLE_TESTS=OFF \
    -DENABLE_PYTHON_BINDINGS=OFF -DENABLE_SINGLE_FILES_WERROR=OFF \
  && cmake --build build --parallel "$(nproc)" \
    --target valhalla_service valhalla_build_lower_bounds \
  && g++ -std=c++20 -O2 -I/patch /patch/pack_lower_bounds.cc -o build/valhalla_pack_lower_bounds \
  && strip build/valhalla_service build/valhalla_build_lower_bounds build/valhalla_pack_lower_bounds
# the same with counters
RUN mkdir /plain && cp build/valhalla_service build/valhalla_build_lower_bounds build/valhalla_pack_lower_bounds /plain/ \
  && git apply --recount /trial/count.patch && cmake --build build --parallel "$(nproc)" --target valhalla_service && strip build/valhalla_service

FROM ${BASE}
USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjemalloc2 \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(find /usr/lib -name libjemalloc.so.2 | head -n 1)" /usr/local/lib/libjemalloc.so.2
COPY --from=build /plain/valhalla_service /usr/local/bin/
COPY --from=build /src/build/valhalla_service /usr/local/bin/valhalla_service_count
COPY --from=build /plain/valhalla_build_lower_bounds /plain/valhalla_pack_lower_bounds /usr/local/bin/
ENV LD_PRELOAD=/usr/local/lib/libjemalloc.so.2 \
  MALLOC_CONF=background_thread:true
# reads what long routes need right after the start (docs/hosting.md#after-a-start-of-valhalla)
COPY warm-up.py start.sh /usr/local/bin/
ENTRYPOINT ["/usr/local/bin/start.sh"]
# (upstream's: a new ENTRYPOINT clears it)
CMD ["build_tiles"]
