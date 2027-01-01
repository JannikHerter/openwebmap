#!/usr/bin/env bash
# Makes the search's records out of OpenStreetMap ourselves, with our own rules for addresses
# (engine/tools/owm-places, ADR 0028 and 0029), in the format of the Photon dumps.
# `GEOCODER_RECORDS=own scripts/data/import-geocoder.sh` builds the search index from them. Without
# that it reads the downloaded dumps as before: they stay the fallback.
#
#   scripts/data/build-search-records.sh [<extract.osm.pbf>]
#
# In:  the region's extract, default data/valhalla/region.osm.pbf (download.sh osm). All countries
#      in one file: a house near a border belongs to a country only if its border is in there.
#      Without a file given, also the parts of the countries that aren't on the map (SEARCH_TABLE in
#      regions.sh: overseas areas of France and the Netherlands, about 1 GB), downloaded for this.
#      How often people read about a place decides which one comes first: QRank's page views (CC0,
#      126 MB), in data/records/qrank.csv.gz. Asked for again when they are a month old, and only
#      downloaded if there are others by then (qrank.etag says which these are).
# Out: data/records/region.jsonl.zst, only ever complete. The store it is made in
#      (data/records/store) is removed again. It needs up to about three times the extract's
#      size for a while: its files are merged into new ones before the old ones go.
#
# Env: OWM_DATA (default <checkout>/data), RECORDS_MEMORY (the container's limit, default 12g:
#      the positions of all nodes are in memory, about 6.3 bytes each, 9 GB for twelve countries),
#      RECORDS_SORT_MB (for sorting while the store is built, default 1024), RECORDS_VIEWS=none
#      (without page views: large towns still come first, sights don't),
#      RECORDS_OVERSEAS=none (only what is on the map).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
source "$ROOT/scripts/data/regions.sh" # (first: it uses names like ours)
in="$(realpath "${1:-$DATA/valhalla/region.osm.pbf}")"
[[ -s $in ]] || { echo "no $in (run scripts/data/download.sh osm)" >&2; exit 1; }
out="$DATA/records" name="owm-records-$$"
mkdir -p "$out"
overseas=() mounts=()
if [[ -z ${1:-} && ${RECORDS_OVERSEAS:-} != none ]]; then
  "$ROOT/scripts/data/download.sh" overseas >&2
  overseas=("${SEARCH_FILES[@]/#//overseas/}")
  ((${#overseas[@]} == 0)) || mounts=(-v "$DATA/osm/overseas:/overseas:ro")
fi
views="$out/qrank.csv.gz"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$out/store" "$out/region.jsonl.zst.part" "$out/qrank.csv.gz.part" "$out/qrank.etag.part"' EXIT
if [[ ${RECORDS_VIEWS:-} == none ]]; then
  views=/dev/null
elif [[ -z $(find "$views" -mtime -30 2>/dev/null) ]]; then
  known=()
  [[ -s $views && -s $out/qrank.etag ]] && known=(--etag-compare "$out/qrank.etag")
  # (left by a run that was cut off, they would count as this one's)
  rm -f "$views.part" "$out/qrank.etag.part"
  code=$(curl -fsSL --retry 3 --max-time 900 -A "OpenWebMap-data-scripts" "${known[@]}" --etag-save "$out/qrank.etag.part" \
      -w '%{http_code}' -o "$views.part" https://qrank.toolforge.org/download/qrank.csv.gz) || code=failed
  if [[ $code == 304 ]]; then
    echo "no newer page views than those of $(date -r "$views" +%F)" >&2
    touch "$views"
  elif [[ $code == 200 ]] && gzip -t "$views.part" 2>/dev/null; then
    mv "$views.part" "$views"
    mv "$out/qrank.etag.part" "$out/qrank.etag"
  elif [[ -s $views ]]; then
    echo "no newer page views, using those of $(date -r "$views" +%F)" >&2
  else
    echo "can't fetch the page views (RECORDS_VIEWS=none goes on without)" >&2
    exit 1
  fi
fi
docker build -q -t openwebmap/records:local -f "$ROOT/infra/records/Dockerfile" "$ROOT/engine" >/dev/null
rm -rf "$out/store"
start=$(date +%s)
docker run --rm --init -e TINI_KILL_PROCESS_GROUP=1 --name "$name" --network none --cpu-shares 128 --memory "${RECORDS_MEMORY:-12g}" \
  --user "$(id -u):$(id -g)" -v "$in:/in.osm.pbf:ro" "${mounts[@]}" -v "$views:/views.gz:ro" -v "$out:/out" openwebmap/records:local bash -c '
    set -eo pipefail
    mb=$1; shift
    owm-living build /in.osm.pbf /out/store "$mb" "$@"
    if [[ -s /views.gz ]]; then
      gzip -dc /views.gz | owm-places records --views /dev/stdin /out/store
    else
      owm-places records /out/store
    fi
    time=$(osmium fileinfo -g header.option.osmosis_replication_timestamp /in.osm.pbf)
    owm-places records /out/store - "$time" | zstd -q -T0 -f -o /out/region.jsonl.zst.part
  ' records "${RECORDS_SORT_MB:-1024}" "${overseas[@]}"
mv "$out/region.jsonl.zst.part" "$out/region.jsonl.zst"
echo "$out/region.jsonl.zst: $(du -h "$out/region.jsonl.zst" | cut -f1), $((($(date +%s) - start) / 60)) min"
