# The search's records from OSM (engine/tools/owm-places and owm-living, Rust): scripts/data/build-search-records.sh runs it.
#   docker build -f infra/records/Dockerfile .
FROM rust:1-slim-bookworm AS build
WORKDIR /src
# keep the build from taking every core and a lot of RAM
ENV CARGO_BUILD_JOBS=4
# (Cargo reads all of the workspace, and a tool in there builds on apps/tiles)
COPY engine engine
COPY apps/tiles apps/tiles
RUN cargo build --release --locked --manifest-path engine/Cargo.toml -p owm-living -p owm-places \
  && cp engine/target/release/owm-living engine/target/release/owm-places /usr/local/bin/

FROM debian:trixie-slim
# osmium says how old an extract is
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool zstd && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/owm-living /usr/local/bin/owm-places /usr/local/bin/
# not root (the script also passes the host user with --user)
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin records
USER records
