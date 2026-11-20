#!/usr/bin/env bash
# Regenerates apps/places/src/imagery-coverage.json (which aerial imagery source covers
# which area) from the admin boundaries that download.sh fetched for Valhalla
# (data/osm/admin-boundaries.osm.pbf). Only needed when a source or the region changes.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
[[ -s "$DATA/osm/admin-boundaries.osm.pbf" ]] || {
  echo "no data/osm/admin-boundaries.osm.pbf — run: scripts/data/download.sh osm" >&2
  exit 1
}
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
image="$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)"
docker run --rm -u "$(id -u):$(id -g)" -v "$DATA/osm:/osm:ro" -v "$tmp:/out" "$image" sh -c '
  osmium tags-filter /osm/admin-boundaries.osm.pbf r/admin_level=2,4 -o /out/adm.osm.pbf &&
  osmium export /out/adm.osm.pbf -o /out/adm.geojsonseq -f geojsonseq --geometry-types=polygon -a id'
python3 -I "$ROOT/scripts/data/imagery-coverage.py" "$tmp/adm.geojsonseq" \
  "$ROOT/apps/places/src/imagery-coverage.json"
