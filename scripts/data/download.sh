#!/usr/bin/env bash
# Downloads all map data for the configured region into ./data.
#
#   scripts/data/download.sh           download everything
#   scripts/data/download.sh osm       only OSM extracts (routing), merged into one file
#   scripts/data/download.sh merge     only re-merge already downloaded extracts
#   scripts/data/download.sh photon    only geocoder dumps
#   scripts/data/download.sh tiles     only the basemap (PMTiles extract)
#   scripts/data/download.sh assets    only map fonts and sprites
#
# Sizes for Germany + Netherlands: OSM ~6.3 GB, Photon dumps ~2.5 GB, tiles ~9 GB.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"
PMTILES_VERSION="1.31.2"
what="${1:-all}"

mkdir -p "$DATA"/{osm,valhalla,photon,tiles,bin,traffic}

download_osm() {
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do
    name="$(basename "$extract")"
    echo "==> OSM extract $extract"
    curl -fL --retry 5 -C - -o "$DATA/osm/$name-latest.osm.pbf" \
      "https://download.geofabrik.de/$extract-latest.osm.pbf"
  done
  merge_osm
}

# Valhalla should be built from a single extract (separate extracts break routing across
# their borders), so the region's extracts are merged with osmium (run in a container).
merge_osm() {
  echo "==> Merging OSM extracts into data/valhalla/region.osm.pbf"
  rm -f "$DATA/valhalla/"*.pbf
  inputs=()
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do inputs+=("/osm/$(basename "$extract")-latest.osm.pbf"); done
  if [[ ${#inputs[@]} -eq 1 ]]; then
    ln -f "$DATA/osm/$(basename "${GEOFABRIK_EXTRACTS[0]}")-latest.osm.pbf" "$DATA/valhalla/region.osm.pbf"
    return
  fi
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA/osm:/osm:ro" -v "$DATA/valhalla:/out" \
    "$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)" osmium merge "${inputs[@]}" -o /out/region.osm.pbf --overwrite
}

download_photon() {
  for country in "${PHOTON_COUNTRIES[@]}"; do
    name="$(basename "$country")"
    echo "==> Photon dump $country"
    curl -fL --retry 5 -C - -o "$DATA/photon/$name.jsonl.zst" \
      "https://download1.graphhopper.com/public/$country/photon-dump-$name-1.0-latest.jsonl.zst"
  done
}

download_tiles() {
  if [[ ! -x "$DATA/bin/pmtiles" ]]; then
    curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/go-pmtiles_${PMTILES_VERSION}_Linux_x86_64.tar.gz" \
      | tar -xz -C "$DATA/bin" pmtiles
  fi
  build="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | python3 -c 'import json,sys; print(json.load(sys.stdin)[-1]["key"])')"
  echo "==> Basemap extract from Protomaps build $build (bbox $TILES_BBOX)"
  "$DATA/bin/pmtiles" extract "https://build.protomaps.com/$build" "$DATA/tiles/basemap.pmtiles.tmp" \
    --bbox="$TILES_BBOX" --download-threads=8
  mv "$DATA/tiles/basemap.pmtiles.tmp" "$DATA/tiles/basemap.pmtiles"
}

download_assets() {
  echo "==> Map fonts and sprites"
  if [[ -d "$DATA/assets/.git" ]]; then
    git -C "$DATA/assets" pull -q
  else
    git clone -q --depth 1 https://github.com/protomaps/basemaps-assets.git "$DATA/assets"
  fi
}

case "$what" in
  osm) download_osm ;;
  merge) merge_osm ;;
  photon) download_photon ;;
  tiles) download_tiles ;;
  assets) download_assets ;;
  all) download_assets; download_osm; download_photon; download_tiles ;;
  *) echo "unknown target: $what" >&2; exit 1 ;;
esac
echo "Done."
