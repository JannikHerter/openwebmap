#!/usr/bin/env bash
# Downloads all map data for the configured region into ./data.
#
#   scripts/data/download.sh           download everything
#   scripts/data/download.sh osm       only OSM extracts (routing), merged into one file
#   scripts/data/download.sh merge     only re-merge already downloaded extracts
#   scripts/data/download.sh boundaries  only the admin boundaries for Valhalla's admins.sqlite
#   scripts/data/download.sh photon    only geocoder dumps
#   scripts/data/download.sh tiles     only the basemap (PMTiles extract)
#   scripts/data/download.sh terrain   only the terrain (Mapterhorn extract, download-terrain.sh)
#   scripts/data/download.sh assets    only map fonts and sprites
#   scripts/data/download.sh lez       only low-emission zones (OSM + NDW) → data/tiles/lez.geojson
#
# Sizes for DE + NL + BE + LU: OSM ~7.2 GB, Photon dumps ~3 GB, tiles ~10 GB, terrain ~1.5 GB.
#
# Env: OWM_DATA (another data folder than this checkout's data/: remote-build.sh runs a copy
# of this script on the serve host), TILES_OUT (where the basemap and the world overview go,
# default data/tiles; remote-build.sh stages them in data/tiles/.next), EXTRACT_RESERVE_GB
# (check each extract's size first and keep that much disk free: extract_fits in regions.sh).
# OSM_BOUNDARY_OVERPASS: complete the local country outlines with one historical query
# for missing members only. Set to a suitable HTTPS endpoint, or "offline" to forbid it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
TILES_OUT="${TILES_OUT:-$DATA/tiles}"
source "$ROOT/scripts/data/regions.sh"
PMTILES_VERSION="1.31.2"
# the Protomaps tile schema our map style is written for (apps/web/src/map/basemap, ADR 0015)
TILE_SCHEMA_MAJOR=4
what="${1:-all}"

# valhalla-elevation is created here so that Docker doesn't create it (as root) on mount
mkdir -p "$DATA"/{osm,valhalla,valhalla-elevation,photon,tiles,bin,traffic}

# Files younger than this are kept (set FORCE=1 to download everything again)
MAX_AGE_DAYS="${MAX_AGE_DAYS:-7}"
fresh() {
  [[ "${FORCE:-0}" != "1" && -s "$1" && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]]
}

download_osm() {
  local i cached=()
  for i in "${!GEOFABRIK_EXTRACTS[@]}"; do
    if fresh "$DATA/osm/${OSM_INPUTS[i]}"; then
      echo "==> OSM extract ${GEOFABRIK_EXTRACTS[i]} (fresh, kept)"
      cached+=("$i")
    else
      download_extract "$i"
    fi
  done
  merge_osm "${cached[@]}"
  download_boundaries
}

download_extract() {
  local extract=${GEOFABRIK_EXTRACTS[$1]} file="$DATA/osm/${OSM_INPUTS[$1]}"
  echo "==> OSM extract $extract"
  # Geofabrik first; the openstreetmap.fr mirror (same layout) if Geofabrik fails
  curl -fL --retry 3 --max-redirs 5 -o "$file.part" "https://download.geofabrik.de/$extract-latest.osm.pbf" ||
    curl -fL --retry 3 --max-redirs 5 -o "$file.part" "https://download.openstreetmap.fr/extracts/$extract-latest.osm.pbf"
  mv "$file.part" "$file"
}

# osmium-tool in a container (the host doesn't need it): osmium_run <docker args...> -- <osmium args...>
osmium_run() {
  local args=()
  while [[ $1 != -- ]]; do args+=("$1"); shift; done
  shift
  docker run --rm -u "$(id -u):$(id -g)" "${args[@]}" "$(docker build -q - <<'DOCKERFILE'
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool && rm -rf /var/lib/apt/lists/*
DOCKERFILE
)" "$@"
}

# An expansion or resumed download can mix yesterday's cached neighbours with
# today's roads. osmium merge would keep both versions of a changed border
# object. Read just the PBF headers, refreshing only older cached inputs once.
# The explicit merge command supplies no cache indices and never downloads.
check_snapshots() {
  local times newest i dates=() refresh=()
  times=$(osmium_run -v "$DATA/osm:/osm:ro" -- sh -ec '
    for file do
      t=$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$file")
      echo "${t:-unknown}"
    done' sh "${OSM_INPUTS[@]/#//osm/}")
  mapfile -t dates <<<"$times"
  [[ ${#dates[@]} == "${#OSM_INPUTS[@]}" ]] || { echo "missing OSM headers" >&2; return 1; }
  newest=$(sed '/^unknown$/d' <<<"$times" | LC_ALL=C sort | tail -1)
  for i in "${!dates[@]}"; do
    if [[ ${dates[i]} == unknown ]]; then
      echo "WARNING: ${OSM_INPUTS[i]} has no replication time, check its date before publishing" >&2
    elif [[ ${dates[i]} != "$newest" ]]; then
      if [[ " $* " != *" $i "* ]]; then
        echo "mixed OSM snapshots: ${OSM_INPUTS[i]} is at ${dates[i]}, newest $newest. Retry 'osm' when the extracts agree" >&2
        return 1
      fi
      refresh+=("$i")
    fi
  done
  if ((${#refresh[@]})); then
    echo "==> refreshing ${#refresh[@]} cached OSM extracts older than $newest"
    for i in "${refresh[@]}"; do download_extract "$i"; done
    check_snapshots
  elif [[ -n $newest && $times != *unknown* ]]; then
    # osmium merge drops this header. Only carry it over if all inputs agree.
    merge_options+=("--output-header=osmosis_replication_timestamp=$newest")
  fi
}

# Valhalla should be built from a single extract (separate extracts break routing across
# their borders), so the region's extracts are merged with osmium (run in a container).
merge_osm() {
  local out="$DATA/valhalla/region.osm.pbf" stamp="$DATA/valhalla/region.inputs" merge_options=()
  # Older merges have the same input stamp even if they mixed two snapshots.
  # Check first so a refreshed neighbour also participates in the mtime test.
  if ((${#OSM_INPUTS[@]} > 1)); then check_snapshots "$@"; fi
  # Skip when the same extracts were merged and none of them is newer than the result
  if [[ "${FORCE:-0}" != 1 && -s "$out" && -f "$stamp" && "$(<"$stamp")" == "${OSM_INPUTS[*]}" ]]; then
    local newer=0
    for f in "${OSM_INPUTS[@]}"; do [[ "$DATA/osm/$f" -nt "$out" ]] && newer=1; done
    if [[ $newer == 0 ]]; then echo "==> region.osm.pbf is up to date (kept)"; return; fi
  fi
  echo "==> Merging OSM extracts into data/valhalla/region.osm.pbf"
  rm -f "$out.part"
  if [[ ${#OSM_INPUTS[@]} -eq 1 ]]; then
    ln "$DATA/osm/${OSM_INPUTS[0]}" "$out.part"
  else
    osmium_run -v "$DATA/osm:/osm:ro" -v "$DATA/valhalla:/out" -- \
      osmium merge "${merge_options[@]}" "${OSM_INPUTS[@]/#//osm/}" -o /out/region.osm.pbf.part -f pbf --overwrite
  fi
  [[ -s $out.part ]] || { echo "no merged OSM extract" >&2; return 1; }
  echo "${OSM_INPUTS[*]}" >"$stamp.part"
  # A running graph build may hold a hard link to the previous PBF. A cut
  # between renames must force a re-merge, never accept the old input list.
  rm -f "$stamp"
  if [[ $out.part -ef $out ]]; then rm "$out.part"; else mv "$out.part" "$out"; fi
  mv "$stamp.part" "$stamp"
}

# Input for Valhalla's admins.sqlite (country/state polygons → driving side, country access
# defaults, border crossings): the boundary relations of region.osm.pbf, with the country
# relations of regions.sh replaced by complete copies from the OSM API. Geofabrik extracts
# cut relations at their edge, and Valhalla drops a country whose outline doesn't close —
# the Netherlands (2323309, incl. the Caribbean islands) was missing that way.
# The relations are re-fetched after 30 days (FORCE=1: now); ~1 min, ~55 MB XML.
download_boundaries() {
  local dir="$DATA/osm/boundaries" out="$DATA/osm/admin-boundaries.osm.pbf"
  local region="$DATA/valhalla/region.osm.pbf"
  [[ -s "$region" ]] || { echo "no $region — run: $0 osm" >&2; exit 1; }
  if [[ -n ${OSM_BOUNDARY_OVERPASS:-} ]]; then
    complete_boundaries "$region" "$out"
    return
  fi
  mkdir -p "$dir"
  local rebuild=0 files=() id f
  for id in "${COUNTRY_RELATIONS[@]}"; do
    f="$dir/relation-$id.osm"
    files+=("/boundaries/relation-$id.osm")
    if MAX_AGE_DAYS=30 fresh "$f"; then continue; fi
    echo "==> OSM boundary relation $id (complete, from the OSM API)"
    if curl -fsS --retry 3 --max-time 900 -A "OpenWebMap-data-scripts" -o "$f.part" \
      "https://api.openstreetmap.org/api/0.6/relation/$id/full" &&
      grep -q "<relation id=\"$id\"" "$f.part"; then
      mv "$f.part" "$f"
    elif [[ -s "$f" ]]; then
      echo "    download failed — keeping the copy from $(date -r "$f" +%F)" >&2
      rm -f "$f.part"
    else
      rm -f "$f.part"
      echo "download of boundary relation $id failed" >&2
      return 1
    fi
  done
  if [[ "${FORCE:-0}" != 1 && -s "$out" && ! -e $out.local && "$out" -nt "$region" ]]; then
    for f in "${files[@]}"; do [[ "$DATA/osm$f" -nt "$out" ]] && rebuild=1; done
    [[ $rebuild == 0 ]] && { echo "==> admin-boundaries.osm.pbf is up to date (kept)"; return; }
  fi
  echo "==> Building data/osm/admin-boundaries.osm.pbf"
  # apply-changes: the newer version of each object wins (the API copy is newer)
  osmium_run -v "$DATA/valhalla:/in:ro" -v "$DATA/osm:/osm" -v "$dir:/boundaries:ro" -- sh -c '
    set -e
    osmium tags-filter /in/region.osm.pbf r/boundary=administrative,political \
      -o /osm/.admin-extract.osm.pbf --overwrite
    osmium apply-changes /osm/.admin-extract.osm.pbf "$@" -o /osm/admin-boundaries.osm.pbf.part \
      -f pbf --overwrite
    rm /osm/.admin-extract.osm.pbf' sh "${files[@]}"
  mv "$out.part" "$out"
  rm -f "$out.local"
}

# Start with the small administrative extract we need anyway. Selecting just
# direct ways and nodes avoids following subarea relations into whole provinces.
complete_boundaries() (
  local region=$1 out=$2 stamp="$2.local" helper="$ROOT/scripts/data/complete-boundaries.py"
  local tmp i countries=()
  for i in "${!COUNTRY_RELATIONS[@]}"; do countries+=("${OVERTURE_COUNTRIES[i]}:${COUNTRY_RELATIONS[i]}"); done
  inputs() { echo "v2 ${countries[*]}"; stat -Lc '%d %i %s %y' "$region"; }
  local before
  before=$(inputs)
  if [[ ${FORCE:-0} != 1 && -s $out && -f $stamp && $(<"$stamp") == "$before"$'\n'"$(stat -Lc '%d %i %s %y' "$out")" ]]; then
    echo "==> Local admin boundaries are up to date (kept)"
    return
  fi
  tmp=$(mktemp -d "$DATA/osm/.admin.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  echo "==> Checking ${#countries[@]} country outlines in region.osm.pbf"
  osmium_run -v "$DATA/valhalla:/in:ro" -v "$tmp:/osm" -- sh -ec '
    osmium fileinfo -g header.option.osmosis_replication_timestamp /in/region.osm.pbf >/osm/date
    osmium tags-filter /in/region.osm.pbf r/boundary=administrative,political -o /osm/local.osm.pbf
    osmium getid /osm/local.osm.pbf "$@" -o /osm/roots.osm' sh "${COUNTRY_RELATIONS[@]/#/r}"
  python3 -I "$helper" members "$tmp" "${countries[@]}"
  # With --with-history getid succeeds for a subset. The checker below accounts
  # for every missing ID, including any missing nodes of the ways we do have.
  osmium_run -v "$tmp:/osm" -- osmium getid -H -r --id-file /osm/members.ids \
    /osm/local.osm.pbf -o /osm/geometry.osm
  python3 -I "$helper" complete "$tmp" "${countries[@]}"
  if [[ -s $tmp/patch.osm ]]; then
    osmium_run -v "$tmp:/osm" -- osmium apply-changes /osm/local.osm.pbf /osm/patch.osm -o /osm/complete.osm.pbf
  else
    mv "$tmp/local.osm.pbf" "$tmp/complete.osm.pbf"
  fi
  [[ -s $tmp/complete.osm.pbf && $before == "$(inputs)" ]] || { echo "missing or changed boundary inputs" >&2; return 1; }
  mv "$tmp/complete.osm.pbf" "$out"
  { echo "$before"; stat -Lc '%d %i %s %y' "$out"; } >"$tmp/stamp"
  mv "$tmp/stamp" "$stamp"
)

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
  # the newest build of the tile schema our map style is written for (ADR 0015,
  # docs/map-style.md): a new major version can rename layers or kinds, so it is not taken
  # unchecked. The list says each build's schema version.
  build="$(curl -fsSL https://build-metadata.protomaps.dev/builds.json | python3 -c '
import json, sys
builds = [b for b in json.load(sys.stdin) if str(b.get("version", "")).split(".")[0] == sys.argv[1]]
print(builds[-1]["key"] if builds else "")' "$TILE_SCHEMA_MAJOR")"
  if [[ -z "$build" ]]; then
    echo "No Protomaps build with tile schema v$TILE_SCHEMA_MAJOR: check docs/map-style.md" >&2
    exit 1
  fi
  area="$(tiles_area)"
  mkdir -p "$TILES_OUT"
  # the road shields are built from the extract below: fail now rather than after it
  "$ROOT/scripts/data/build-shields.sh" --check
  echo "==> Basemap extract from Protomaps build $build (${area#--})"
  extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$TILES_OUT/basemap.pmtiles.tmp" "$area"
  "$DATA/bin/pmtiles" extract "https://build.protomaps.com/$build" "$TILES_OUT/basemap.pmtiles.tmp" \
    "$area" --download-threads=8
  # and what the extract says itself, in case the list was wrong
  schema="$("$DATA/bin/pmtiles" show "$TILES_OUT/basemap.pmtiles.tmp" | awk '$1 == "version" { print $2 }')"
  if [[ "${schema%%.*}" != "$TILE_SCHEMA_MAJOR" ]]; then
    rm -f "$TILES_OUT/basemap.pmtiles.tmp"
    echo "Protomaps build $build has tile schema ${schema:-unknown}, the map style is written for v$TILE_SCHEMA_MAJOR: check docs/map-style.md first" >&2
    exit 1
  fi
  # the road shields' own tiles, from this extract: they sit on its road pieces
  echo "==> Road shields (build-shields.sh)"
  "$ROOT/scripts/data/build-shields.sh" "$TILES_OUT/basemap.pmtiles.tmp" "$TILES_OUT/shields.pmtiles"
  mv "$TILES_OUT/basemap.pmtiles.tmp" "$TILES_OUT/basemap.pmtiles"
  # the whole world at zoom 0–8 (~560 MB: towns, main roads, rivers): drawn beyond the region
  # and on the globe. Zoom 9 would be 1.6 GB, 7 190 MB; the browser only loads tiles in view.
  echo "==> World overview (zoom 0–8)"
  extract_fits "$TILES_OUT" "https://build.protomaps.com/$build" "$TILES_OUT/world-low.pmtiles.tmp" --maxzoom=8
  "$DATA/bin/pmtiles" extract "https://build.protomaps.com/$build" "$TILES_OUT/world-low.pmtiles.tmp" \
    --maxzoom=8 --download-threads=4
  mv "$TILES_OUT/world-low.pmtiles.tmp" "$TILES_OUT/world-low.pmtiles"
}

# Low-emission zones for route warnings: OSM boundary=low_emission_zone (DE/BE/LU, ODbL) from
# the merged region extract, plus the official NDW emission zones API for NL (CC0). ~1 min.
download_lez() {
  [[ -s "$DATA/valhalla/region.osm.pbf" ]] || { echo "no region.osm.pbf — run '$0 osm' first" >&2; exit 1; }
  mkdir -p "$DATA/lez"
  echo "==> Low-emission zones from OSM"
  osmium_run -v "$DATA/valhalla:/in:ro" -v "$DATA/lez:/out" -- sh -c '
    osmium tags-filter /in/region.osm.pbf r/boundary=low_emission_zone w/boundary=low_emission_zone \
      -o /out/osm-lez.osm.pbf --overwrite &&
    osmium export /out/osm-lez.osm.pbf -o /out/osm-lez.geojson -f geojson --overwrite --geometry-types=polygon'
  echo "==> Emission zones from NDW (NL)"
  curl -fsS --retry 3 -A "OpenWebMap data pipeline" -o "$DATA/lez/ndw.json.part" \
    "https://data.ndw.nu/api/rest/static-road-data/emission-zones/v1/map"
  mv "$DATA/lez/ndw.json.part" "$DATA/lez/ndw.json"
  node "$ROOT/scripts/data/build-lez.ts" "$DATA/lez/osm-lez.geojson" "$DATA/lez/ndw.json" "$DATA/tiles/lez.geojson"
}

download_assets() {
  echo "==> Map fonts and sprites"
  if [[ -d "$DATA/assets/.git" ]]; then
    git -C "$DATA/assets" pull -q
  else
    git clone -q --depth 1 https://github.com/protomaps/basemaps-assets.git "$DATA/assets"
  fi
}

OSM_INPUTS=()
for extract in "${GEOFABRIK_EXTRACTS[@]}"; do OSM_INPUTS+=("${extract##*/}-latest.osm.pbf"); done

case "$what" in
  osm) download_osm ;;
  merge) merge_osm ;;
  boundaries) download_boundaries ;;
  photon) download_photon ;;
  tiles) download_tiles ;;
  assets) download_assets ;;
  lez) download_lez ;;
  terrain) "$ROOT/scripts/data/download-terrain.sh" ;;
  all) download_assets; download_osm; download_photon; download_tiles; download_lez; "$ROOT/scripts/data/download-terrain.sh" ;;
  *) echo "unknown target: $what" >&2; exit 1 ;;
esac
echo "Done."
