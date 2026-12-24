# Geocoder image (apps/geocoder and the ranking in engine/crates/owm-search, Rust).
#   docker build -f infra/geocoder/Dockerfile .
# Builds with the official Rust image and runs on debian-slim (+ zstd, which the index build
# uses to read the Photon dumps).
FROM rust:1-slim-bookworm AS build
WORKDIR /src
# keep the build from taking every core and a lot of RAM
ENV CARGO_BUILD_JOBS=6
COPY engine/Cargo.toml engine/
COPY engine/crates/owm-store/Cargo.toml engine/crates/owm-store/
# (its manifest names one)
COPY engine/crates/owm-store/examples engine/crates/owm-store/examples
COPY engine/crates/owm-search/Cargo.toml engine/crates/owm-search/
COPY apps/geocoder/Cargo.toml apps/geocoder/Cargo.lock apps/geocoder/
# dependencies first (own layer, cached while only our sources change)
RUN mkdir engine/crates/owm-store/src engine/crates/owm-search/src apps/geocoder/src \
  && touch engine/crates/owm-store/src/lib.rs engine/crates/owm-search/src/lib.rs apps/geocoder/src/lib.rs \
  && echo 'fn main() {}' > apps/geocoder/src/main.rs \
  && cargo build --release --locked --manifest-path apps/geocoder/Cargo.toml
COPY engine/crates/owm-store engine/crates/owm-store
COPY engine/crates/owm-search engine/crates/owm-search
COPY apps/geocoder/src apps/geocoder/src
# (newer than the empty ones that were built above)
RUN find engine/crates apps/geocoder/src -name '*.rs' -exec touch {} + \
  && cargo build --release --locked --manifest-path apps/geocoder/Cargo.toml \
  && cp apps/geocoder/target/release/geocoder /geocoder

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends zstd \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /geocoder /usr/local/bin/geocoder
# not root (compose and import-geocoder.sh also pass the host user with --user)
RUN useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin geocoder
USER geocoder
EXPOSE 2322
ENTRYPOINT ["geocoder"]
CMD ["serve", "--index", "/data/index", "--listen", "0.0.0.0:2322"]
