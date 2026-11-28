#!/usr/bin/env bash
# Copies the fonts and sprites the map needs without a connection into the app
# (app/src/main/assets/offline): the Latin glyph ranges of the three fonts of the style and
# the sprite sheets. Run after the map assets changed (data/assets, see its README).
set -euo pipefail
cd "$(dirname "$0")/../../.."
SRC=data/assets
DST=apps/android/app/src/main/assets/offline
[[ -d $SRC/fonts ]] || { echo "no $SRC/fonts: fetch the map assets first (docs/development.md)" >&2; exit 1; }
rm -rf "${DST:?}/fonts" "${DST:?}/sprites"
mkdir -p "$DST/sprites"
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic"; do
  mkdir -p "$DST/fonts/$font"
  # Basic Latin + Latin-1, Latin Extended, general punctuation: the names of our region
  for range in 0-255 256-511 8192-8447; do
    cp "$SRC/fonts/$font/$range.pbf" "$DST/fonts/$font/"
  done
done
cp "$SRC/fonts/OFL.txt" "$DST/fonts/"
for sheet in light dark; do
  for file in "$sheet.json" "$sheet.png" "$sheet@2x.json" "$sheet@2x.png"; do
    cp "$SRC/sprites/v4/$file" "$DST/sprites/"
  done
done
du -sh "$DST"
