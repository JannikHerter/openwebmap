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
#   WEB_URL=<url> ...             the web app asked before tiles are left out (COARSE_AROUND, regions.sh)
#   EXTRACT_RESERVE_GB=5 ...      check the extract's size first, keep 5 GB free (regions.sh)
#
# Size for the region (bbox in regions.sh):
#   z10 ~210 MB · z11 ~610 MB · z12 ~1.9 GB (default; ~2.4 GB as Mapterhorn has it)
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
# the extract as downloaded, until it is converted: named by its settings, so that a run with
# others doesn't take it
RAW="${OUT%/*}/terrain-raw-$(cksum <<<"$URL $MAXZOOM $TILES_BOXES $TILES_REGION" | cut -d' ' -f1).pmtiles"
MAX_AGE_DAYS="${MAX_AGE_DAYS:-90}"
# all that a run which was cut short leaves: extracts, and the converter's output so far
leftovers() { find "${OUT%/*}" -maxdepth 1 \( -name 'terrain-raw-*' -o -name 'terrain.pmtiles.tmp*' \) "$@"; }

# A recent extract can still have last month's smaller region. Check the
# PMTiles v3 header and declared tile data before reusing or publishing it.
# check_terrain <file> [cut]: `cut` for one that was just cut to today's boxes
check_terrain() {
  python3 -I - "$1" "$TILES_BOXES" "$MAXZOOM" "$COARSE_OUTSIDE" "${2:-}" <<'PY'
import gzip, json, os, struct, sys
path, boxes, zoom, coarse, cut = sys.argv[1:]
with open(path, "rb") as f:
    h = f.read(127)
    size = os.fstat(f.fileno()).st_size
    f.seek(int.from_bytes(h[24:32], "little"))
    meta = f.read(int.from_bytes(h[32:40], "little"))
if len(h) != 127 or h[:8] != b"PMTiles\x03" or h[99] != 4:
    sys.exit(f"{path}: expected a WebP PMTiles v3 archive")
offset, length = struct.unpack_from("<QQ", h, 56)
if not length or offset < 127 or offset + length > size:
    sys.exit(f"{path}: missing or truncated tile data")
if h[100] != 0 or h[101] < int(zoom) or h[118] > h[101]:
    sys.exit(f"{path}: expected terrain through zoom {zoom}")
def corners(text): return [[round(float(c) * 1e7) for c in box.split(",")] for box in text.split(";") if box]
# (with room for rounding)
def holds(a, b): return a[0] <= b[0] + 1 and a[1] <= b[1] + 1 and a[2] >= b[2] - 1 and a[3] >= b[3] - 1
wanted = corners(boxes)
header = struct.unpack_from("<4i", h, 102)
notes = json.loads((gzip.decompress(meta) if meta and h[97] == 2 else meta) or "{}")
left_out = notes.get("owm:coarser_tiles")
# What it was cut to. The header has only the one box around everything: with islands the converter
# notes them all. Not converted, it says nothing of what is missing between them: only one cut to
# exactly the wanted box is sure to be whole
cut_to = corners(notes.get("owm:boxes", "")) or [header]
if not all(any(holds(a, box) for a in cut_to) for box in wanted):
    if not (cut and all(holds(header, box) for box in wanted)):
        sys.exit(f"{path}: terrain does not cover {boxes}")
if not (cut or left_out or "owm:boxes" in notes or len(wanted) == 1 and holds(wanted[0], header)):
    sys.exit(f"{path}: doesn't say which areas it was cut for")
# (a country may have come into the area where tiles were left out. Back to fewer countries, or to a
# map without the islands, is fine: what they need whole is whole)
def rule(text):
    zoom, _, areas = (text or ":").partition(":")
    return zoom, corners(areas)
(zoom_then, areas), (zoom_now, needed) = rule(left_out), rule(coarse)
whole = all(any(holds(a, box) for a in areas) for box in wanted)
same = zoom_then == zoom_now and all(any(holds(a, box) for a in areas) for box in needed)
if left_out and not whole and not same:
    sys.exit(f"{path}: tiles are left out by another rule: {left_out}")
PY
}
if [[ ${1:-} == --check ]]; then check_terrain "$2"; exit; fi

# The legal pages name the publishers of a list in the repository. Only a warning: the terrain is
# still good, and the list needs somebody to look at a new licence.
check_credits() {
  curl -fsSL --max-time 60 https://download.mapterhorn.com/attribution.json | python3 -I -c '
import json, sys
def rows(f): return {(s["source"], s["producer"], s["license"]) for s in json.load(f)}
with open(sys.argv[1], "rb") as known: new = rows(sys.stdin.buffer) - rows(known)
if new:
    print("==> WARNING: the legal pages do not credit these terrain sources as Mapterhorn does now:",
          " ".join(sorted(s[0] for s in new)))
    print("    run node scripts/data/terrain-credits.ts, commit and deploy the web app")
' "$ROOT/scripts/data/terrain-sources.json" 2>/dev/null ||
    echo "==> terrain: could not compare Mapterhorn's sources with our credits (docs/data-sources/terrain.md)"
}

# A box cannot establish coverage of a custom outline. Always recut those.
if [[ "${FORCE:-0}" != 1 && -z $TILES_REGION && -s "$OUT" && -n "$(find "$OUT" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]] &&
  check_terrain "$OUT"; then
  leftovers -mtime +7 -delete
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
# (without the converter nothing is left out)
((convert)) || COARSE_OUTSIDE=""
coarser_tiles_shown "${WEB_URL:-http://127.0.0.1:8080}"
# (its name has the boxes)
if [[ -z $TILES_REGION && -n "$(find "$RAW" -mtime -7 2>/dev/null)" ]] && check_terrain "$RAW" cut; then
  echo "==> Terrain extract of a run that was cut short (kept)"
  # the disk may have filled up since (extract_fits checks before a download)
  part="$(stat -c %s "$OUT.tmp.part" 2>/dev/null || echo 0)"
  need=$(($(stat -c %s "$RAW") * ${copy:-0} / 100 - part + ${EXTRACT_RESERVE_GB:-0} * 1024 ** 3))
  if ((convert && need > $(df -B1 --output=avail "${OUT%/*}" | tail -n 1))); then
    echo "not enough disk to rewrite it (keeping ${EXTRACT_RESERVE_GB:-0} GB)" >&2
    exit 1
  fi
else
  leftovers -delete
  area="$(tiles_area)"
  echo "==> Terrain extract from $URL ($(tiles_area_name), z0–$MAXZOOM)"
  # ~20 min at the ~1.5 MB/s Mapterhorn's server gave us (2026-11-20). pmtiles extract can't
  # resume; on failure just run again. The old file keeps serving until the new one is done.
  EXTRACT_COPY_PERCENT=$copy extract_fits "$(dirname "$OUT")" "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM"
  lean_pmtiles extract "$URL" "$OUT.tmp" "$area" --maxzoom="$MAXZOOM" \
    --download-threads=8
  [[ -n $TILES_REGION ]] || check_terrain "$OUT.tmp" cut
  mv "$OUT.tmp" "$RAW"
fi
if ((convert)); then
  echo "==> Terrain: coarser height steps at z12"
  [[ -z $COARSE_OUTSIDE ]] || echo "==> tiles left out, whole zoom and areas: $COARSE_OUTSIDE"
  # (an outline is cut to none of the boxes)
  boxes=()
  [[ -z $TILES_ISLANDS || -n $TILES_REGION ]] || boxes=("$TILES_BOXES")
  COARSE_OUTSIDE="$COARSE_OUTSIDE" "$ROOT/scripts/data/convert-tiles.sh" terrain "$RAW" "$OUT.tmp" "${boxes[@]}"
  lean_pmtiles verify "$OUT.tmp"
  [[ -n $TILES_REGION ]] || check_terrain "$OUT.tmp" cut
  mv "$OUT.tmp" "$OUT"
else
  mv "$RAW" "$OUT"
fi
leftovers -delete
check_credits
echo "Done: $(du -h "$OUT" | cut -f1) $OUT"
