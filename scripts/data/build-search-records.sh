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
# Out: data/records/region.jsonl.zst, only ever complete. The store it is made in
#      (data/records/store, about as large as the extract) is removed again.
#
# Env: OWM_DATA (default <checkout>/data), RECORDS_MEMORY (the container's limit, default 8g),
#      RECORDS_SORT_MB (for sorting while the store is built, default 1024).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
in="$(realpath "${1:-$DATA/valhalla/region.osm.pbf}")"
[[ -s $in ]] || { echo "no $in (run scripts/data/download.sh osm)" >&2; exit 1; }
out="$DATA/records" name="owm-records-$$"
mkdir -p "$out"
docker build -q -t openwebmap/records:local -f "$ROOT/infra/records/Dockerfile" "$ROOT/engine" >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$out/store" "$out/region.jsonl.zst.part"' EXIT
rm -rf "$out/store"
start=$(date +%s)
docker run --rm --name "$name" --network none --cpu-shares 128 --memory "${RECORDS_MEMORY:-8g}" \
  --user "$(id -u):$(id -g)" -v "$in:/in.osm.pbf:ro" -v "$out:/out" openwebmap/records:local bash -c '
    set -eo pipefail
    owm-living build /in.osm.pbf /out/store "$1"
    owm-places records /out/store
    time=$(osmium fileinfo -g header.option.osmosis_replication_timestamp /in.osm.pbf)
    owm-places records /out/store - "$time" | zstd -q -T0 -f -o /out/region.jsonl.zst.part
  ' records "${RECORDS_SORT_MB:-1024}"
mv "$out/region.jsonl.zst.part" "$out/region.jsonl.zst"
echo "$out/region.jsonl.zst: $(du -h "$out/region.jsonl.zst" | cut -f1), $((($(date +%s) - start) / 60)) min"
