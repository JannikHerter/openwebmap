# Valhalla with jemalloc instead of glibc's malloc (docs/hosting.md#valhalla-memory).
#   docker build infra/valhalla
#
# glibc keeps the memory a request freed inside the worker thread's arena: a long-running
# Valhalla grew to 3.5 GB of anonymous memory on openwebmap.org, of which ~1.1 GB is data it
# uses. jemalloc gives freed pages back after a few seconds; its background thread does that
# instead of the request threads, which keeps the tail latency at glibc's (measured with
# scripts/bench/valhalla-compare.sh, research/2026-12-server-limits.md).
#
# The upstream version lives here only: scripts/data/build-routing.sh and the benchmark read
# BASE from this file. After changing it, rebuild the local image too:
# `docker compose -f infra/docker-compose.yml up -d --build valhalla`.
ARG BASE=ghcr.io/valhalla/valhalla-scripted:3.9.3
FROM ${BASE}

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjemalloc2 \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(find /usr/lib -name libjemalloc.so.2 | head -n 1)" /usr/local/lib/libjemalloc.so.2
ENV LD_PRELOAD=/usr/local/lib/libjemalloc.so.2 \
  MALLOC_CONF=background_thread:true
