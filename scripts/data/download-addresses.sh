#!/usr/bin/env bash
# Downloads the official address registers and converts each into
# data/addresses/jsonl/<id>.jsonl, which import-geocoder.sh adds to the search index for the
# house numbers OSM lacks (docs/data-sources/addresses.md: sources, licences, attribution).
#
#   scripts/data/download-addresses.sh          all sources
#   scripts/data/download-addresses.sh lu de-bw only these
#
# ~500 MB of downloads, ~2 GB converted, ~3 min. A file younger than ADDRESSES_MAX_AGE_DAYS
# (default 30; the German states publish quarterly, BOSA and Luxembourg weekly) is kept. A
# source that fails keeps its previous conversion (with a warning), so one publisher's portal
# being down doesn't stop the import; the script fails only when no source is usable.
#
# Env: ADDRESSES_DIR (default data/addresses), ADDRESSES_MAX_AGE_DAYS, FORCE=1 (download
#      everything again)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${ADDRESSES_DIR:-$ROOT/data/addresses}"
MAX_AGE_DAYS="${ADDRESSES_MAX_AGE_DAYS:-30}"
CONVERT="$ROOT/apps/geocoder/addresses/convert.ts"
PARSERS="$ROOT/apps/geocoder/addresses/registers.ts"
command -v unzip >/dev/null || { echo "ERROR: unzip is missing (most registers are zip files)" >&2; exit 1; }
# a stalled portal must not hold up the update: give up below 10 kB/s for 2 minutes
CURL=(curl -fL --retry 3 --max-redirs 5 --connect-timeout 30 --speed-limit 10000 --speed-time 120)

# A new source needs its licence checked and its source note on the legal notice pages and in
# the Android about screen (docs/data-sources/addresses.md#licences-and-our-use).
# id | download URL ("lu": looked up, the file's URL changes weekly) | file in the zip | convert arguments
SOURCES=(
  "lu|lu||lu"
  "be-vlg|https://opendata.bosa.be/download/best/openaddress-bevlg.zip|*.csv|best"
  "be-wal|https://opendata.bosa.be/download/best/openaddress-bewal.zip|*.csv|best"
  "be-bru|https://opendata.bosa.be/download/best/openaddress-bebru.zip|*.csv|best"
  "de-bw|https://opengeodata.lgl-bw.de/data/hk/hk_bw.zip|adressen-bw.txt|hk-de"
  "de-rp|https://geobasis-rlp.de/data/hk/current/zip/HAUSKOORDINATEN_RP.zip|HAUSKOORDINATEN_RP_hk.csv|hk-de"
  "de-nw|https://www.opengeodata.nrw.de/produkte/geobasis/lk/akt/gebref_txt/gebref_EPSG25832_ASCII.zip|gebref.txt|hk-de"
  "de-sn|https://geocloud.landesvermessung.sachsen.de/public.php/dav/files/B3HnXbDDgAkw69a/hk_sn_ascii.zip|*adressen*.txt|hk-de"
  "de-be|https://gdi.berlin.de/data/adressen_berlin/atom/HKO_EPSG25833.zip|adressen-be.txt|hk-de --city Berlin"
)

log() { echo "==> $(date +%H:%M:%S) $*"; }
fresh() {
  [[ "${FORCE:-0}" != "1" && -s "$1" && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]]
}
# the current addresses.csv of Luxembourg's BD-Adresses (data.public.lu's dataset API)
lu_url() {
  curl -fsS --retry 3 --max-time 60 "https://data.public.lu/api/1/datasets/adresses-georeferencees-bd-adresses/" |
    node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const r = JSON.parse(s).resources.find((r) => r.format === "csv" && r.title === "addresses.csv");
      if (!r) process.exit(1);
      console.log(r.url);
    })'
}

source_one() { # id url member args
  local id=$1 url=$2 member=$3 args=$4
  local raw="$DIR/raw/$id" out="$DIR/jsonl/$id.jsonl" file
  mkdir -p "$raw" "$DIR/jsonl"
  if [[ $id == lu ]]; then file="$raw/addresses.csv"; else file="$raw/$(basename "$url")"; fi
  if fresh "$file"; then
    log "$id: download is fresh, kept"
  else
    [[ $id == lu ]] && { url="$(lu_url)" || { echo "$id: dataset lookup failed" >&2; return 1; }; }
    log "$id: downloading $url"
    "${CURL[@]}" -o "$file.part" "$url" || { rm -f "$file.part"; return 1; }
    mv "$file.part" "$file" || return 1
  fi
  # a download that doesn't convert (a portal's maintenance page sent with 200) is not kept,
  # so the next run tries again instead of keeping it for MAX_AGE_DAYS
  bad() { echo "$id: $1" >&2; rm -f "$out.part" "$file"; return 1; }
  [[ -s $out && $out -nt $file && $out -nt $CONVERT && $out -nt $PARSERS ]] &&
    { log "$id: conversion up to date"; return 0; }
  log "$id: converting"
  # shellcheck disable=SC2086 # args are several words
  if [[ -n $member ]]; then
    unzip -p "$file" "$member" | node "$CONVERT" $args --src "$id" >"$out.part"
  else
    node "$CONVERT" $args --src "$id" <"$file" >"$out.part"
  fi || { bad "conversion failed"; return 1; }
  # a format change would leave the file nearly empty: keep the previous conversion then
  local n
  n=$(wc -l <"$out.part")
  ((n >= 1000)) || { bad "only $n addresses converted"; return 1; }
  mv "$out.part" "$out" || return 1
  log "$id: $n addresses"
}

ok=0 failed=()
for s in "${SOURCES[@]}"; do
  IFS='|' read -r id url member args <<<"$s"
  if [[ $# -gt 0 && " $* " != *" $id "* ]]; then continue; fi
  if source_one "$id" "$url" "$member" "$args"; then
    ok=$((ok + 1))
  else
    failed+=("$id")
    [[ -s $DIR/jsonl/$id.jsonl ]] && ok=$((ok + 1)) &&
      echo "WARNING: $id failed, its previous conversion stays in use" >&2
  fi
done
((${#failed[@]} == 0)) || echo "WARNING: failed: ${failed[*]}" >&2
# Rheinland-Pfalz's source note names the year of the download (docs/data-sources/addresses.md)
rp="$DIR/raw/de-rp/HAUSKOORDINATEN_RP.zip"
if [[ -s $rp ]] && ! grep -q "LVermGeoRP$(date -r "$rp" +%Y)" "$ROOT/apps/web/public/legal-notice.html"; then
  echo "WARNING: the RP data is from $(date -r "$rp" +%Y): update the year in its source note" \
    "(legal-notice.html, impressum.html, aboutAddresses in the Android strings)" >&2
fi
((ok > 0)) || { echo "ERROR: no address register usable" >&2; exit 1; }
log "address registers ready: $DIR/jsonl"
