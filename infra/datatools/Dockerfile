# Tools for building our own map layers from the OSM extract (scripts/data/build-overlays.sh):
# osmium (filter), GDAL (assemble route relations into lines), tippecanoe (vector tiles).
FROM debian:trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends osmium-tool gdal-bin tippecanoe ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /data
