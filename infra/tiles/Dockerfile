# Archive converter image (apps/tiles, Rust): scripts/data/ run it after a download.
#   docker build -f infra/tiles/Dockerfile apps/tiles
FROM rust:1-slim-bookworm AS build
WORKDIR /src
# keep the build from taking every core and a lot of RAM
ENV CARGO_BUILD_JOBS=4
COPY Cargo.toml Cargo.lock ./
COPY src ./src
# (a test reads it: every rule must be one the tool understands)
COPY keep.json ./
# the unit tests too: CI builds the image whenever the crate changes
RUN cargo test --release --locked && cargo build --release --locked && cp target/release/owm-tiles /owm-tiles

FROM debian:bookworm-slim
COPY --from=build /owm-tiles /usr/local/bin/owm-tiles
# not root (the scripts also pass the host user with --user)
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin tiles
USER tiles
ENTRYPOINT ["owm-tiles"]
