#!/usr/bin/env bash
# Downloads the official address registers and converts each into
# data/addresses/jsonl/<id>.jsonl, which import-geocoder.sh adds to the search index for the
# house numbers OSM lacks (docs/data-sources/addresses.md: sources, licences, attribution).
#
#   scripts/data/download-addresses.sh          all sources
#   scripts/data/download-addresses.sh lu de-bw only these
#
# The countries whose registers we don't read ourselves come from Overture Maps' `addresses`
# theme, all in one format (docs/data-sources/addresses.md#overture): as ov-<country>.jsonl.zst,
# for the countries of regions.sh that the converter has rules for, and the German states that
# aren't in the list below (ov-de).
#
# ~1.1 GB of downloads, ~2.9 GB converted, ~5 min. A file younger than ADDRESSES_MAX_AGE_DAYS
# (default 30; the German states publish quarterly, BOSA and Luxembourg weekly) is kept. A
# source that fails keeps its previous conversion (with a warning), so one publisher's portal
# being down doesn't stop the import. A source that fails and has no previous conversion is tried
# twice more after all the others (ADDRESSES_ROUNDS, default 3), with ADDRESSES_RETRY_WAIT_S (default 300) in between (on
# 2026-12-23 two minutes without an answer from one portal cost a build its hour). The registers of
# Luxembourg and the German states that still can't be downloaded come from Overture, whose addresses are
# copies of the same registers: North Rhine-Westphalia's portal doesn't answer GitHub's runners at
# all (docs/data-sources/addresses.md#a-portal-that-doesnt-answer). Any other missing source, and
# a download that doesn't convert, fails the script (exit 1): the index would be built without its house numbers, and the
# import can't tell (on 2026-12-11 production's index lost Berlin's that way, after the
# publisher had moved the file into a folder of the zip). ADDRESSES_ALLOW_MISSING=1 goes on
# without such a source; on GitHub Actions the step's output "missing" names them, and "copies"
# the registers whose copy stands in although another runner may get an answer.
#
# Env: ADDRESSES_DIR (default data/addresses), ADDRESSES_MAX_AGE_DAYS, FORCE=1 (download
#      everything again), ADDRESSES_ALLOW_MISSING=1 (exit 0 although a source has no
#      conversion: the import then builds the index without it), OVERTURE_ADDRESSES (the
#      theme's files, a parquet glob; default the release's on S3), OVERTURE_ADDRESSES_MEMORY
#      (DuckDB's limit, default 1500MB; it sorts on disk beyond that)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${ADDRESSES_DIR:-$ROOT/data/addresses}"
# The converter's temporary duplicate index can outgrow a RAM-backed /tmp.
# It is unlinked as soon as SQLite opens it and freed when that process ends.
export SQLITE_TMPDIR="$DIR"
MAX_AGE_DAYS="${ADDRESSES_MAX_AGE_DAYS:-30}"
CONVERT="$ROOT/apps/geocoder/addresses/convert.ts"
PARSERS="$ROOT/apps/geocoder/addresses/registers.ts"
OVERTURE_SQL="$ROOT/scripts/data/overture-addresses.sql"
OVERTURE_PARSER="$ROOT/apps/geocoder/addresses/overture.ts"
# The release we take. The source notes name it, so it changes together with them (a test
# compares them), after a look at what changed (docs/data-sources/addresses.md#a-new-release)
OVERTURE_ADDRESSES_RELEASE="2026-12-16.0"
# shellcheck source=regions.sh
source "$ROOT/scripts/data/regions.sh"
# shellcheck source=duckdb.sh
source "$ROOT/scripts/data/duckdb.sh"
command -v unzip >/dev/null || { echo "ERROR: unzip is missing (most registers are zip files)" >&2; exit 1; }
# a stalled portal must not hold up the update: give up below 10 kB/s for 2 minutes
CURL=(curl -fL --retry 3 --max-redirs 5 --connect-timeout 30 --speed-limit 10000 --speed-time 120)

# A new source needs its licence checked and its source note on the legal notice pages and in
# the Android about screen (docs/data-sources/addresses.md#licences-and-our-use).
# id | download URL ("lu": looked up, the file's URL changes weekly) | file in the zip (an unzip
# pattern, whose * also matches a folder) | convert arguments ("@tables@": the folder the zip's
# small tables are unpacked to, for "bev")
SOURCES=(
  "lu|lu||lu"
  "be-vlg|https://opendata.bosa.be/download/best/openaddress-bevlg.zip|*.csv|best"
  "be-wal|https://opendata.bosa.be/download/best/openaddress-bewal.zip|*.csv|best"
  "be-bru|https://opendata.bosa.be/download/best/openaddress-bebru.zip|*.csv|best"
  "de-bw|https://opengeodata.lgl-bw.de/data/hk/hk_bw.zip|adressen-bw.txt|hk-de"
  "de-rp|https://geobasis-rlp.de/data/hk/current/zip/HAUSKOORDINATEN_RP.zip|HAUSKOORDINATEN_RP_hk.csv|hk-de"
  "de-nw|https://www.opengeodata.nrw.de/produkte/geobasis/lk/akt/gebref_txt/gebref_EPSG25832_ASCII.zip|gebref.txt|hk-de"
  "de-sn|https://geocloud.landesvermessung.sachsen.de/public.php/dav/files/B3HnXbDDgAkw69a/hk_sn_ascii.zip|*adressen*.txt|hk-de"
  "de-be|https://gdi.berlin.de/data/adressen_berlin/atom/HKO_EPSG25833.zip|*adressen-be.txt|hk-de --city Berlin"
  # Austria (BEV, CC BY 4.0, a new record date twice a year) and Switzerland + Liechtenstein
  # (swisstopo OGD, daily)
  "at|https://data.bev.gv.at/download/Adressregister/Adresse_Relationale_Tabellen_Stichtagsdaten.zip|ADRESSE.csv|bev --tables @tables@"
  "ch|https://data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/amtliches-gebaeudeadressverzeichnis_ch/amtliches-gebaeudeadressverzeichnis_ch_2056.csv.zip|*.csv|swiss"
  "li|https://data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/amtliches-gebaeudeadressverzeichnis_li/amtliches-gebaeudeadressverzeichnis_li_2056.csv.zip|*.csv|swiss --country li"
)

# GitHub's runners have never got an answer from these: no use asking on another one, the copy is it
# (docs/data-sources/addresses.md#a-portal-that-doesnt-answer)
NO_ANSWER_TO_GITHUB=" de-nw "

log() { echo "==> $(date +%H:%M:%S) $*"; }
# Read the record date field. The product title also contains "Stichtagsdaten".
# Require one distinct value before passing it to grep (newlines separate grep patterns).
bev_date() {
  local date
  date=$(unzip -p "$1" Aktualitaetsstand.txt 2>/dev/null | iconv -f latin1 -t utf-8 2>/dev/null |
    sed -n -e 's/[[:space:]]*$//' \
      -e 's/^[[:space:]]*Aktualitätsstand (Stichtag) der enthaltenen Daten:[[:space:]]*//p' |
    sort -u) || return 1
  [[ $date =~ ^[0-9]{2}\.[0-9]{2}\.[0-9]{4}$ ]] || return 1
  echo "$date"
}
fresh() {
  [[ "${FORCE:-0}" != "1" && -s "$1" && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS" 2>/dev/null)" ]]
}
# Only an unavailable portal allows a copy, not a change to the dataset or file format.
lu_url() {
  node -e '
    const r = JSON.parse(require("node:fs").readFileSync(0, "utf8")).resources
      .find((r) => r.format === "csv" && r.title === "addresses.csv");
    if (!r?.url) process.exit(1);
    console.log(r.url);'
}

source_one() { # id url member args
  local id=$1 url=$2 member=$3 args=$4
  local raw="$DIR/raw/$id" out="$DIR/jsonl/$id.jsonl" file
  mkdir -p "$raw" "$DIR/jsonl"
  if [[ $id == lu ]]; then file="$raw/addresses.csv"; else file="$raw/$(basename "$url")"; fi
  # Austria: a kept download of another date than the source note names (the note was updated
  # for BEV's next date) is downloaded again, else its data would go on under the new date
  local again=0 stichtag
  if [[ $id == at ]] && fresh "$file"; then
    if ! stichtag=$(bev_date "$file") ||
      ! grep -qF "Stichtagsdaten vom $stichtag" "$ROOT/apps/web/public/legal-notice.html" 2>/dev/null; then
      log "$id: the kept download (${stichtag:-unknown date}) doesn't match the source note: downloading again"
      again=1
    fi
  fi
  if ((!again)) && fresh "$file"; then
    log "$id: download is fresh, kept"
  else
    local http
    unreachable[$id]=1
    if [[ $id == lu ]]; then
      http=$(curl -fsS --retry 3 --max-time 60 -w '%{http_code}' -o "$raw/dataset.json" \
        "https://data.public.lu/api/1/datasets/adresses-georeferencees-bd-adresses/") || {
        [[ $http != 4?? || $http == 408 ]] || refused[$id]=1
        echo "$id: dataset lookup failed" >&2
        return 1
      }
      url=$(lu_url <"$raw/dataset.json") || {
        changed[$id]=1
        echo "$id: no addresses.csv in dataset metadata" >&2
        return 1
      }
    fi
    log "$id: downloading $url"
    http="$("${CURL[@]}" -w '%{http_code}' -o "$file.part" "$url")" || {
      [[ $http != 4?? || $http == 408 ]] || refused[$id]=1 # (408: a timeout)
      rm -f "$file.part"
      return 1
    }
    unset "unreachable[$id]"
    mv "$file.part" "$file" || return 1
  fi
  # a download that doesn't convert (a portal's maintenance page sent with 200) is not kept,
  # so the next run tries again instead of keeping it for MAX_AGE_DAYS
  bad() { echo "$id: $1" >&2; changed[$id]=1; rm -f "$out.part" "$file"; return 1; }
  local current=0
  [[ -s $out && $out -nt $file && $out -nt $CONVERT && $out -nt $PARSERS ]] && ! overture_copy "$id" && current=1
  if [[ $id == at ]]; then
    # An empty date would match the prefix of every source note, even for a cached conversion.
    stichtag=$(bev_date "$file") || { bad "no record date in Aktualitaetsstand.txt"; return 1; }
    if ((current)) && ! grep -qF "Stichtagsdaten vom $stichtag" "$ROOT/apps/web/public/legal-notice.html" 2>/dev/null; then
      current=0
    fi
  fi
  ((current)) && { log "$id: conversion up to date"; return 0; }
  # Austria's source note names the data's record date (a new one twice a year): new data
  # only with a source note that names its date. The download is kept, the previous
  # conversion (of the date the note names) stays in use until the note is updated.
  if [[ $id == at ]]; then
    # every copy of the note this checkout has: the six legal pages and the Android app's four
    # languages (the search build on the server gets them sent with the scripts; a test keeps
    # their dates equal), at least the English legal notice
    local note stale=()
    for note in "$ROOT"/apps/web/public/{,ar/,fr/,nl/,tr/}legal-notice.html \
      "$ROOT"/apps/web/public/impressum.html \
      "$ROOT"/apps/android/app/src/main/res/values{,-de,-fr,-nl}/strings.xml; do
      [[ -e $note || $note == */public/legal-notice.html ]] || continue
      grep -qF "Stichtagsdaten vom $stichtag" "$note" 2>/dev/null || stale+=("${note#"$ROOT"/}")
    done
    if ((${#stale[@]})); then
      echo "$id: the data are of $stichtag, the source note names another date in ${stale[*]}" \
        "(new data: update the note first; a note updated ahead of BEV: the data come once BEV" \
        "publishes them; a note updated before the kept download is ${MAX_AGE_DAYS} days old:" \
        "FORCE=1 $0 $id)" >&2
      return 1
    fi
  fi
  log "$id: converting"
  # the arguments as words (a data folder with spaces stays one word)
  local -a argv
  read -ra argv <<<"$args"
  if [[ $args == *@tables@* ]]; then
    unzip -o -q "$file" STRASSE.csv GEMEINDE.csv ORTSCHAFT.csv -d "$raw/tables" ||
      { bad "the zip's tables (STRASSE, GEMEINDE, ORTSCHAFT) are missing"; return 1; }
    local i
    for i in "${!argv[@]}"; do [[ ${argv[i]} != @tables@ ]] || argv[i]=$raw/tables; done
  fi
  if [[ -n $member ]]; then
    unzip -p "$file" "$member" | node "$CONVERT" "${argv[@]}" --src "$id" >"$out.part"
  else
    node "$CONVERT" "${argv[@]}" --src "$id" <"$file" >"$out.part"
  fi || {
    # what the zip holds instead, before it is deleted: a publisher renamed or moved the file
    [[ -z $member ]] || echo "$id: looked for $member; the zip holds: $(unzip -Z1 "$file" 2>/dev/null | head -n 10 | tr '\n' ' ')" >&2
    bad "conversion failed"
    return 1
  }
  # a format change would leave the file nearly empty: keep the previous conversion then
  local n
  n=$(wc -l <"$out.part")
  ((n >= 1000)) || { bad "only $n addresses converted"; return 1; }
  mv "$out.part" "$out" || return 1
  log "$id: $n addresses"
}

# Overture's rows of one country, sorted on disk by town and street, through the converter.
# Read from S3 without keeping a copy: only the country's parts of the files (all 19 countries'
# are 0.9 GB). A fallback takes the usual register's filename (lu.jsonl or de-<state>.jsonl),
# so the next successful download replaces it. (Each step checked by hand: `set -e` doesn't apply behind the `&&` below.)
overture_one() { # country [state]
  local cc=$1 state=${2:-} id="ov-$1${2:+-$2}" release="$OVERTURE_ADDRESSES_RELEASE"
  local out="$DIR/jsonl/$id.jsonl.zst" work="$DIR/raw/$id" files="${OVERTURE_ADDRESSES:-}" n states
  local -a zstd=(--zstd)
  if [[ -n $state || $cc == lu ]]; then
    out="$DIR/jsonl/${id#ov-}.jsonl"
    zstd=()
  fi
  if [[ ${FORCE:-0} != 1 && -s $out && "$(cat "$work/release" 2>/dev/null)" == "$release" &&
    $out -nt $CONVERT && $out -nt $OVERTURE_PARSER && $out -nt $OVERTURE_SQL ]]; then
    log "$id: conversion up to date"
    return 0
  fi
  # (beside the addresses where only their folder is there: remote-build.sh's container)
  install_duckdb "${ADDRESSES_DIR:-$ROOT/data}/bin" || return 1
  if [[ -z $files ]]; then
    local releases
    releases="$(overture_releases)" || { echo "$id: Overture's bucket doesn't answer" >&2; return 1; }
    if ! grep -qxF "$release" <<<"$releases"; then
      echo "$id: Overture release $release isn't on S3 any more (there: $(tr '\n' ' ' <<<"$releases"))." \
        "Take a newer one: docs/data-sources/addresses.md#a-new-release" >&2
      return 1
    fi
    files="s3://overturemaps-us-west-2/release/$release/theme=addresses/type=address/*"
  fi
  log "$id: converting Overture's addresses ($release)"
  rm -rf "$work" && mkdir -p "$work/tmp" "$DIR/jsonl" || return 1
  if [[ -n $state ]]; then states="['${state^^}']"; else
    states="$(node "$CONVERT" overture --states "$cc")" || return 1
  fi
  # (.output: DuckDB's messages, not what COPY writes to stdout. The box: Europe, so without
  # France's overseas departments, which are other countries of the region if any)
  {
    [[ $files != s3://* ]] || echo "$OVERTURE_S3_SQL"
    printf '%s\n' ".output /dev/null" \
      "SET memory_limit = '${OVERTURE_ADDRESSES_MEMORY:-1500MB}';" \
      "SET temp_directory = '$work/tmp';" \
      "SET VARIABLE files = '$files';" \
      "SET VARIABLE country = '${cc^^}';" \
      "SET VARIABLE states = $states::VARCHAR[];" \
      "SET VARIABLE bbox = [-32.0, 27.0, 45.0, 72.0];"
    cat "$OVERTURE_SQL"
  } | "$DUCKDB" -no-agent -bail |
    node "$CONVERT" overture --country "$cc" "${zstd[@]}" >"$out.part" 2>"$work/convert.log" ||
    { cat "$work/convert.log" >&2; echo "$id: conversion failed" >&2; rm -rf "$out.part" "$work/tmp"; return 1; }
  rm -rf "$work/tmp"
  cat "$work/convert.log"
  n=$(sed -n 's/.*"written":\([0-9]*\).*/\1/p' "$work/convert.log")
  ((${n:-0} >= 1000)) || { echo "$id: only ${n:-0} addresses converted" >&2; rm -f "$out.part"; return 1; }
  mv "$out.part" "$out" && echo "$release" >"$work/release" || return 1
  log "$id: $n addresses"
}

convert_source() { # one line of SOURCES
  local id url member args
  IFS='|' read -r id url member args <<<"$1"
  if [[ $id == ov-* ]]; then overture_one "${id#ov-}"; else source_one "$id" "$url" "$member" "$args"; fi
}

# whether a register's conversion is Overture's copy: then a newer release or converter replaces it
overture_copy() { [[ $(head -n 1 "$DIR/jsonl/$1.jsonl" 2>/dev/null) == *'"src":"ov-'* ]]; }

asked=0 failed=() missing=() copies=()
# sources whose last download failed, those that sent a file that doesn't convert, and those that
# answered with a refusal or "not found" (HTTP 4xx but 408)
declare -A unreachable=() changed=() refused=()
# the registers we read ourselves, then Overture's countries of the region (those asked for by
# name also outside it)
overture="$(node "$CONVERT" overture --countries)"
for cc in $overture; do
  [[ $cc != lu ]] || continue # only as a fallback for lu, never a second file alongside it
  if [[ " ${COUNTRY_CODES[*]} " == *" $cc "* || " $* " == *" ov-$cc "* ]]; then
    SOURCES+=("ov-$cc|||")
  fi
done
for s in "${SOURCES[@]}"; do
  id=${s%%|*}
  if [[ $# -gt 0 && " $* " != *" $id "* ]]; then continue; fi
  # (part of the region, regions.sh: only these countries' registers)
  cc=${id#ov-}
  if [[ -n ${REGION_COUNTRIES:-} && " $REGION_COUNTRIES " != *" ${cc%%-*} "* ]]; then continue; fi
  asked=$((asked + 1))
  convert_source "$s" && continue
  if [[ -s $DIR/jsonl/$id.jsonl || -s $DIR/jsonl/$id.jsonl.zst ]] && ! overture_copy "$id"; then
    echo "WARNING: $id failed, its previous conversion stays in use" >&2
    failed+=("$id")
  else
    missing+=("$s")
  fi
done
for ((again = 1; again < ${ADDRESSES_ROUNDS:-3}; again++)); do
  ((${#missing[@]} > 0)) || break
  log "trying again in ${ADDRESSES_RETRY_WAIT_S:-300} s: ${missing[*]%%|*}"
  sleep "${ADDRESSES_RETRY_WAIT_S:-300}"
  left=()
  for s in "${missing[@]}"; do convert_source "$s" || left+=("$s"); done
  missing=("${left[@]}")
done
try_copy() {
  [[ -n ${unreachable[$1]:-} && -z ${changed[$1]:-} ]] || return 1
  case $1 in
    de-*) overture_one de "${1#de-}" ;;
    lu) overture_one lu ;;
    *) return 1 ;;
  esac
}
left=()
for s in "${missing[@]}"; do
  id=${s%%|*}
  if try_copy "$id"; then
    copies+=("$id")
  elif overture_copy "$id"; then
    echo "WARNING: $id failed, Overture's copy from before stays in use" >&2
    failed+=("$id")
  else
    left+=("$s")
  fi
done
missing=("${left[@]}")
missing=("${missing[@]%%|*}")
failed+=("${missing[@]}")
((asked > 0 || $# == 0)) || { echo "ERROR: no such source: $*" >&2; exit 1; }
# (a region of countries without a register, like Türkiye alone: OSM's house numbers only)
((asked > 0)) || log "no address register for: ${COUNTRY_CODES[*]}"
((${#failed[@]} == 0)) || echo "WARNING: failed: ${failed[*]}" >&2
if ((${#copies[@]} > 0)); then
  # (::warning:: shows it on the run's page of GitHub Actions. On stdout: it has to start a line,
  # and the progress of another download may stand on stderr)
  echo "${GITHUB_ACTIONS:+::warning::}WARNING: can't be downloaded, Overture's copy of the register" \
    "is used instead: ${copies[*]}"
  # for the next job too: a portal that gave no answer here often gives one to another runner. Not one
  # that refused: we don't go around that
  others=()
  for id in "${copies[@]}"; do
    [[ -n ${refused[$id]:-} || $NO_ANSWER_TO_GITHUB == *" $id "* ]] || others+=("$id")
  done
  [[ -z ${GITHUB_OUTPUT:-} || ${#others[@]} == 0 ]] || echo "copies=${others[*]}" >>"$GITHUB_OUTPUT"
fi
# Rheinland-Pfalz's source note names the year of the download (docs/data-sources/addresses.md)
rp="$DIR/raw/de-rp/HAUSKOORDINATEN_RP.zip"
if [[ -s $rp ]] && ! grep -q "LVermGeoRP$(date -r "$rp" +%Y)" "$ROOT/apps/web/public/legal-notice.html"; then
  echo "WARNING: the RP data is from $(date -r "$rp" +%Y): update the year in its source note" \
    "(legal-notice.html, impressum.html, aboutAddresses in the Android strings)" >&2
fi
if ((${#missing[@]} > 0)); then
  # for the next job, which tries them on another runner (region-data.yml)
  [[ -z ${GITHUB_OUTPUT:-} ]] || echo "missing=${missing[*]}" >>"$GITHUB_OUTPUT"
  if [[ ${ADDRESSES_ALLOW_MISSING:-0} != 1 ]]; then
    echo "ERROR: no conversion of: ${missing[*]}. An index built now would lack their house" \
      "numbers. Fix the source (see above; the publisher may have changed the download), or" \
      "go on without it: ADDRESSES_ALLOW_MISSING=1" >&2
    exit 1
  fi
  echo "WARNING: no conversion of: ${missing[*]} (going on, ADDRESSES_ALLOW_MISSING=1: an index" \
    "built now would lack their house numbers)" >&2
fi
log "address registers ready: $DIR/jsonl"
