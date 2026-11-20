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
# Sizes for DE + NL + BE + LU: OSM ~7.2 GB, Photon dumps ~3 GB, tiles ~10 GB.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
source "$ROOT/scripts/data/regions.sh"
PMTILES_VERSION="1.31.2"
what="${1:-all}"

mkdir -p "$DATA"/{osm,valhalla,photon,tiles,bin,traffic}

# Files younger than this are kept (set FORCE=1 to download everything again)
MAX_AGE_DAYS="${MAX_AGE_DAYS:-7}"
fresh() {
  [[ "${FORCE:-0}" != "1" && -s "$1" && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]]
}

download_osm() {
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do
    name="$(basename "$extract")"
    if fresh "$DATA/osm/$name-latest.osm.pbf"; then echo "==> OSM extract $extract (fresh, kept)"; continue; fi
    echo "==> OSM extract $extract"
    # Geofabrik first; the openstreetmap.fr mirror (same layout) if Geofabrik fails
    curl -fL --retry 3 --max-redirs 5 -o "$DATA/osm/$name-latest.osm.pbf.part" \
      "https://download.geofabrik.de/$extract-latest.osm.pbf" ||
      curl -fL --retry 3 --max-redirs 5 -o "$DATA/osm/$name-latest.osm.pbf.part" \
        "https://download.openstreetmap.fr/extracts/$extract-latest.osm.pbf"
    mv "$DATA/osm/$name-latest.osm.pbf.part" "$DATA/osm/$name-latest.osm.pbf"
  done
  merge_osm
}

# Valhalla should be built from a single extract (separate extracts break routing across
# their borders), so the region's extracts are merged with osmium (run in a container).
merge_osm() {
  local out="$DATA/valhalla/region.osm.pbf" stamp="$DATA/valhalla/region.inputs"
  inputs=()
  for extract in "${GEOFABRIK_EXTRACTS[@]}"; do inputs+=("$(basename "$extract")-latest.osm.pbf"); done
  # Skip when the same extracts were merged and none of them is newer than the result
  if [[ "${FORCE:-0}" != 1 && -s "$out" && -f "$stamp" && "$(cat "$stamp")" == "${inputs[*]}" ]]; then
    local newer=0
    for f in "${inputs[@]}"; do [[ "$DATA/osm/$f" -nt "$out" ]] && newer=1; done
    if [[ $newer == 0 ]]; then echo "==> region.osm.pbf is up to date (kept)"; return; fi
  fi
  echo "==> Merging OSM extracts into data/valhalla/region.osm.pbf"
  rm -f "$out.part"
  if [[ ${#inputs[@]} -eq 1 ]]; then
    ln -f "$DATA/osm/${inputs[0]}" "$out"
  else
    docker run --rm -u "$(id -u):$(id -g)" -v "$DATA/osm:/osm:ro" -v "$DATA/valhalla:/out" \
      "$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)" osmium merge "${inputs[@]/#//osm/}" -o /out/region.osm.pbf.part -f pbf --overwrite
    # replace, don't overwrite in place: a running graph build may hold a hard link to it
    mv "$out.part" "$out"
  fi
  echo "${inputs[*]}" >"$stamp"
}

download_photon() {
  for country in "${PHOTON_COUNTRIES[@]}"; do
    name="$(basename "$country")"
    if fresh "$DATA/photon/$name.jsonl.zst"; then echo "==> Photon dump $country (fresh, kept)"; continue; fi
    echo "==> Photon dump $country"
    curl -fL --retry 5 -o "$DATA/photon/$name.jsonl.zst.part" \
      "https://download1.graphhopper.com/public/$country/photon-dump-$name-1.0-latest.jsonl.zst"
    mv "$DATA/photon/$name.jsonl.zst.part" "$DATA/photon/$name.jsonl.zst"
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
