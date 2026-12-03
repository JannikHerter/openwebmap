#!/usr/bin/env bash
# Copies the fonts and sprites the map needs without a connection into the app
# (app/src/main/assets/offline): every glyph range of the fonts the style names, and the
# sprite sheets. Run after the map assets changed (data/assets, see its README). The sprite
# is the map style's own (apps/web/public/map-sprites, `pnpm --filter @openwebmap/web
# build-sprites` copies it here too).
#
# Every range, not only the Latin ones: a name in another script (a Greek restaurant, an
# embassy) asks for its range, and a range that is not there is a failed request that can
# hold up all the labels of that map tile. ~6 MB in the app, most ranges being nearly empty.
set -euo pipefail
cd "$(dirname "$0")/../../.."
SRC=data/assets
DST=apps/android/app/src/main/assets/offline
[[ -d $SRC/fonts ]] || { echo "no $SRC/fonts: fetch the map assets first (docs/development.md)" >&2; exit 1; }
rm -rf "${DST:?}/fonts" "${DST:?}/sprites"
mkdir -p "$DST/sprites"
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic"; do
  mkdir -p "$DST/fonts/$font"
  cp "$SRC/fonts/$font/"*.pbf "$DST/fonts/$font/"
done
cp "$SRC/fonts/OFL.txt" "$DST/fonts/"
for sheet in light dark; do
  for file in "$sheet.json" "$sheet.png" "$sheet@2x.json" "$sheet@2x.png"; do
    cp apps/web/public/map-sprites/*/"$file" "$DST/sprites/"
  done
done
du -sh "$DST"
