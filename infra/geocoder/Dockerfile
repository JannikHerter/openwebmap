# Geocoder image (apps/geocoder, Rust). Build context: apps/geocoder
#   docker build -f infra/geocoder/Dockerfile apps/geocoder
# Builds with the official Rust image and runs on debian-slim (+ zstd, which the index build
# uses to read the Photon dumps).
FROM rust:1-slim-bookworm AS build
WORKDIR /src
# keep the build from taking every core and a lot of RAM
ENV CARGO_BUILD_JOBS=6
COPY Cargo.toml Cargo.lock ./
# dependencies first (own layer, cached while only src/ changes)
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cargo build --release --locked && rm -rf src
COPY src ./src
RUN touch src/main.rs && cargo build --release --locked && cp target/release/geocoder /geocoder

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
