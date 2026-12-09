# Valhalla with jemalloc instead of glibc's malloc, for the benchmark's "jemalloc" variant
# (scripts/bench/valhalla-variant.sh). BASE: the image in infra/docker-compose.yml.
ARG BASE
FROM ${BASE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libjemalloc2 \
  && rm -rf /var/lib/apt/lists/*
ENV LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libjemalloc.so.2
