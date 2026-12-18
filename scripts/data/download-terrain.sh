#!/usr/bin/env bash
# Terrain (hillshade, 3D terrain, contour lines) for the region: a bbox extract of
# Mapterhorn's planet.pmtiles (terrarium-encoded 512 px WebP tiles, z0–12) into
# data/tiles/terrain.pmtiles, served by the gateway's /tiles/* file server.
#
#   scripts/data/download-terrain.sh
#   TERRAIN_MAXZOOM=11 scripts/data/download-terrain.sh     smaller file
#   TILES_REGION=<geojson> ...    outline instead of bbox (opt-in, see regions.sh)
#   OWM_DATA=<dir> TILES_OUT=<dir> ...   another data folder, and where the file goes
#                                 (remote-build.sh on the serve host: data/tiles/.next)
#   EXTRACT_RESERVE_GB=5 ...      check the extract's size first, keep 5 GB free (regions.sh)
#
# Size for DE + NL + BE + LU (bbox in regions.sh):
#   z10 ~135 MB · z11 ~380 MB · z12 ~1.5 GB (default)
# z12 with 512 px tiles is ~12 m per pixel at 51° N — as sharp as hillshade/contours need
# at street zoom (MapLibre overzooms beyond). Mapterhorn's z13–17 archives (1 m DGM, AHN)
# would add tens of GB for little visible gain. Licences: docs/data-sources/terrain.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
source "$ROOT/scripts/data/regions.sh"
PMTILES_VERSION="1.31.2"
MAXZOOM="${TERRAIN_MAXZOOM:-12}"
URL="${TERRAIN_URL:-https://download.mapterhorn.com/planet.pmtiles}"
OUT="${TILES_OUT:-$DATA/tiles}/terrain.pmtiles"
MAX_AGE_DAYS="${MAX_AGE_DAYS:-90}"

mkdir -p "$(dirname "$OUT")" "$DATA/bin"
if [[ ! -x "$DATA/bin/pmtiles" ]]; then
  curl -fsSL "https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/go-pmtiles_${PMTILES_VERSION}_Linux_x86_64.tar.gz" |
    tar -xz -C "$DATA/bin" pmtiles
fi

# A recent extract can still have last month's smaller region. A header can prove
# rectangular bounds only, so always recut a custom outline.
check_terrain() { python3 -I "$ROOT/scripts/data/check-coverage.py" --terrain "$1"; }
if [[ "${FORCE:-0}" != 1 && -z $TILES_REGION && -s "$OUT" && -n "$(find "$OUT" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]] &&
  check_terrain "$OUT"; then
  echo "==> terrain.pmtiles is younger than $MAX_AGE_DAYS days (kept; FORCE=1 to refresh)"
  exit 0
fi

area="$(tiles_area)"
echo "==> Terrain extract from $URL (${area#--}, z0–$MAXZOOM)"
# ~20 min at the ~1.5 MB/s Mapterhorn's server gave us (2026-11-20). pmtiles extract can't
# resume; on failure just run again. The old file keeps serving until the new one is done.
extract_fits "$(dirname "$OUT")" "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM"
"$DATA/bin/pmtiles" extract "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM" \
  --download-threads=8
[[ -n $TILES_REGION ]] || check_terrain "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
echo "Done: $(du -h "$OUT" | cut -f1) $OUT"
