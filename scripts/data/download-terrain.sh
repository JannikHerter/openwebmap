#!/usr/bin/env bash
# Terrain (hillshade, 3D terrain, contour lines) for the region: a bbox extract of
# Mapterhorn's planet.pmtiles (terrarium-encoded 512 px WebP tiles, z0–12) into
# data/tiles/terrain.pmtiles, served by the gateway's /tiles/* file server. Its z12 gets coarser
# height steps where nobody can tell (convert-tiles.sh, apps/tiles/src/terrain.rs): a fifth less
# disk, a quarter less to download per z12 tile. Without a converter (no Docker, or a serve host
# whose version has none yet) the extract stays as it is, which only costs the disk.
#
#   scripts/data/download-terrain.sh
#   TERRAIN_MAXZOOM=11 scripts/data/download-terrain.sh     smaller file
#   TILES_REGION=<geojson> ...    outline instead of bbox (opt-in, see regions.sh)
#   OWM_DATA=<dir> TILES_OUT=<dir> ...   another data folder, and where the file goes
#                                 (remote-build.sh on the serve host: data/tiles/.next)
#   EXTRACT_RESERVE_GB=5 ...      check the extract's size first, keep 5 GB free (regions.sh)
#
# Size for DE + NL + BE + LU (bbox in regions.sh):
#   z10 ~135 MB · z11 ~380 MB · z12 ~1.2 GB (default; ~1.5 GB as Mapterhorn has it)
# z12 with 512 px tiles is ~12 m per pixel at 51° N — as sharp as hillshade/contours need
# at street zoom (MapLibre overzooms beyond). Mapterhorn's z13–17 archives (1 m DGM, AHN)
# would add tens of GB for little visible gain. Licences: docs/data-sources/terrain.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
source "$ROOT/scripts/data/regions.sh"
MAXZOOM="${TERRAIN_MAXZOOM:-12}"
URL="${TERRAIN_URL:-https://download.mapterhorn.com/planet.pmtiles}"
OUT="${TILES_OUT:-$DATA/tiles}/terrain.pmtiles"
# the extract as downloaded, until it is converted
RAW="${OUT%/*}/terrain-raw.pmtiles"
MAX_AGE_DAYS="${MAX_AGE_DAYS:-90}"

# A recent extract can still have last month's smaller region. Check the
# PMTiles v3 header and declared tile data before reusing or publishing it.
check_terrain() {
  python3 -I - "$1" "$TILES_BBOX" "$MAXZOOM" <<'PY'
import os, struct, sys
path, bbox, zoom = sys.argv[1:]
with open(path, "rb") as f:
    h = f.read(127)
    size = os.fstat(f.fileno()).st_size
if len(h) != 127 or h[:8] != b"PMTiles\x03" or h[99] != 4:
    sys.exit(f"{path}: expected a WebP PMTiles v3 archive")
offset, length = struct.unpack_from("<QQ", h, 56)
if not length or offset < 127 or offset + length > size:
    sys.exit(f"{path}: missing or truncated tile data")
if h[100] != 0 or h[101] < int(zoom) or h[118] > h[101]:
    sys.exit(f"{path}: expected terrain through zoom {zoom}")
w, s, e, n = struct.unpack_from("<4i", h, 102)
west, south, east, north = [round(float(c) * 1e7) for c in bbox.split(",")]
if w > west + 1 or s > south + 1 or e < east - 1 or n < north - 1:
    sys.exit(f"{path}: terrain does not cover {bbox}")
PY
}
if [[ ${1:-} == --check ]]; then check_terrain "$2"; exit; fi

# A box cannot establish coverage of a custom outline. Always recut those.
if [[ "${FORCE:-0}" != 1 && -z $TILES_REGION && -s "$OUT" && -n "$(find "$OUT" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]] &&
  check_terrain "$OUT"; then
  echo "==> terrain.pmtiles is younger than $MAX_AGE_DAYS days (kept; FORCE=1 to refresh)"
  exit 0
fi

mkdir -p "$(dirname "$OUT")"
"$ROOT/scripts/data/download.sh" pmtiles
convert=0 copy=""
if ((MAXZOOM >= 12)); then
  if "$ROOT/scripts/data/convert-tiles.sh" --check; then convert=1 copy=85; else
    echo "==> terrain: no converter here, the extract is kept as it is (about a quarter larger)"
  fi
fi
if [[ -z $TILES_REGION && -n "$(find "$RAW" -mtime -7 2>/dev/null)" ]] && check_terrain "$RAW"; then
  echo "==> Terrain extract of a run that was cut short (kept)"
else
  rm -f "$RAW"
  area="$(tiles_area)"
  echo "==> Terrain extract from $URL (${area#--}, z0–$MAXZOOM)"
  # ~20 min at the ~1.5 MB/s Mapterhorn's server gave us (2026-11-20). pmtiles extract can't
  # resume; on failure just run again. The old file keeps serving until the new one is done.
  EXTRACT_COPY_PERCENT=$copy extract_fits "$(dirname "$OUT")" "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM"
  "$DATA/bin/pmtiles" extract "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM" \
    --download-threads=8
  [[ -n $TILES_REGION ]] || check_terrain "$OUT.tmp"
  mv "$OUT.tmp" "$RAW"
fi
if ((convert)); then
  echo "==> Terrain: coarser height steps at z12"
  "$ROOT/scripts/data/convert-tiles.sh" terrain "$RAW" "$OUT.tmp"
  "$DATA/bin/pmtiles" verify "$OUT.tmp"
  [[ -n $TILES_REGION ]] || check_terrain "$OUT.tmp"
  mv "$OUT.tmp" "$OUT"
  rm -f "$RAW"
else
  mv "$RAW" "$OUT"
fi
echo "Done: $(du -h "$OUT" | cut -f1) $OUT"
