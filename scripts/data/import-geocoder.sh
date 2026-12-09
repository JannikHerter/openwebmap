#!/usr/bin/env bash
# Builds the search index of our geocoder (apps/geocoder, ADR 0011) from the Photon country
# dumps that download.sh fetched (data/photon/*.jsonl.zst), then swaps it in atomically and
# restarts the geocoder container.
#
# DE + NL + BE + LU (2026-12-09): 18–24 min, own memory (RssAnon) peaks at ~4 GB with the
# defaults (~1.6x GEOCODER_MEM_MB; the container limit also fills with page cache, which is
# reclaimable, and VmHWM counts mapped index files too),
# ~16 GB temporary disk, index 5.7 GB (docs/architecture.md, "Geocoding"). The buffers are
# fractions of GEOCODER_MEM_MB, so memory should stay there for bigger regions too; the
# planet has not been built yet (estimate: ~3x the final index size as temporary disk).
#
# House numbers OSM lacks come from the official address registers (data/addresses/jsonl,
# made by download-addresses.sh; docs/data-sources/addresses.md): `geocoder conflate` compares
# them with the live index (read only) and the build adds the rest. Without a usable live index
# (the first import, a fresh build host, an older index format) an index of the OSM dumps alone
# is built first to compare with (+~18 min). Conflating takes ~2 min; the index grows by ~0.1 GB.
#
# Before the swap the new index must hold >= 90 % of the live index's documents and answer a
# test search and reverse lookup; after it, the recreated geocoder must answer, otherwise the
# previous index is put back and served by the previous image (a new binary may not read the
# previous index's format; the new index stays in data/geocoder/index.failed, its image is
# tagged openwebmap/geocoder:failed). The previous index is kept as data/geocoder/index.old
# until the next import.
#
# Env: GEOCODER_MEM_MB (sort + indexing buffers, default 2500), GEOCODER_THREADS (default 5),
#      GEOCODER_BUILD_MEMORY (container limit, default 6g), GEOCODER_MAX_BAD_RATIO (0.001),
#      GEOCODER_ALLOW_SHRINK=1 (swap in an index with < 90 % of the live one's documents),
#      HEALTH_QUERY (Berlin), HEALTH_TIMEOUT (120 s), GEOCODER_URL (http://127.0.0.1:2322),
#      COMPOSE (default: docker compose -f infra/docker-compose.yml),
#      GEOCODER_ADDRESSES (directory of register *.jsonl, default data/addresses/jsonl; empty:
#      OSM only). For a test build next to the live one: GEOCODER_DIR (default data/geocoder;
#      the running geocoder is left alone then, and with no index there the registers are
#      compared with an OSM-only base, +~18 min) and GEOCODER_IMAGE (an image built
#      beforehand; the compose build is skipped then).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$ROOT/data"
read -r -a COMPOSE <<<"${COMPOSE:-docker compose -f $ROOT/infra/docker-compose.yml}"
source "$ROOT/scripts/data/regions.sh"

# OSM tags kept for the place card (same list as scripts/data/import-photon.sh)
EXTRA_TAGS="name,opening_hours,opening_hours:kitchen,phone,contact:phone,website,contact:website,email,contact:email,website:menu,reservation,wheelchair,wheelchair:description,toilets,toilets:wheelchair,cuisine,diet:vegan,diet:vegetarian,diet:gluten_free,takeaway,delivery,outdoor_seating,indoor_seating,internet_access,internet_access:fee,smoking,payment:cash,payment:credit_cards,payment:debit_cards,payment:contactless,brand,operator,brewery,description,wikidata,wikipedia,image,wikimedia_commons,panoramax,panoramax:0,panoramax:1,panoramax:2,panoramax:3,mapillary,level,fee,charging_station:output,socket:type2,socket:type2_cable,socket:type2_combo,socket:chademo,socket:type2:output,socket:type2_combo:output,socket:chademo:output,capacity,stars,rooms"
LANGUAGES="de,nl,en,fr"
MEM_MB="${GEOCODER_MEM_MB:-2500}"
THREADS="${GEOCODER_THREADS:-5}"
IMAGE="${GEOCODER_IMAGE:-openwebmap/geocoder:local}"
ADDR="${GEOCODER_ADDRESSES-$DATA/addresses/jsonl}"

files=()
for country in "${PHOTON_COUNTRIES[@]}"; do
  f="$(basename "$country").jsonl.zst"
  [[ -f "$DATA/photon/$f" ]] || { echo "missing $DATA/photon/$f (run scripts/data/download.sh)" >&2; exit 1; }
  files+=("/dumps/$f")
done

GEO="${GEOCODER_DIR:-$DATA/geocoder}"
NEW="$GEO/new" TMP="$GEO/tmp" LIVE="$GEO/index" OLD="$GEO/index.old"
BASE="$GEO/base" EXTRA="$GEO/registers.jsonl"
URL="${GEOCODER_URL:-http://127.0.0.1:2322}"
NAME="owm-geocoder-import-$$"
log() { echo "==> $(date +%H:%M:%S) $*"; }
fail() { echo "ERROR: $*" >&2; exit 1; }
running() { [[ -n "$("${COMPOSE[@]}" ps -q geocoder 2>/dev/null)" ]]; }
# one query against an index directory below data/geocoder, without a server
offline_query() {
  docker run --rm --user "$(id -u):$(id -g)" -v "$GEO:/data:ro" "$IMAGE" \
    "$1" --index "/data/$2" "$3" 2>/dev/null | grep -q '"features":\[{'
}
# the running geocoder answers real queries
serving() {
  curl -fsS --max-time 5 "$URL/status" >/dev/null &&
    curl -fsS --max-time 5 "$URL/api?q=${HEALTH_QUERY:-Berlin}&limit=1" | grep -q '"features":\[{'
}
wait_serving() {
  local deadline=$((SECONDS + ${HEALTH_TIMEOUT:-120}))
  until serving; do
    ((SECONDS < deadline)) || return 1
    sleep 2
  done
}

swapped=0
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # an unfinished build; after the swap new/ is gone (or briefly holds the previous index)
  if [[ $swapped == 0 ]]; then rm -rf "$NEW" "$TMP"; fi
  rm -rf "$BASE" "$EXTRA" "$EXTRA.part"
}
trap cleanup EXIT

# build_index <dir below $GEO> [with-registers]: the dumps (and the conflated registers) → index
build_index() {
  local extra=""
  [[ ${2:-} == with-registers ]] && extra="cat /data/$(basename "$EXTRA");"
  # zstd -dc of several files concatenates them; repeated header/country lines are fine.
  # The build fails on a truncated or broken dump (more than 0.1 % unparseable lines).
  docker run --rm --name "$NAME" --memory "${GEOCODER_BUILD_MEMORY:-6g}" \
    --user "$(id -u):$(id -g)" \
    -v "$DATA/photon:/dumps:ro" -v "$GEO:/data" \
    --entrypoint bash "$IMAGE" -c "
      set -o pipefail
      { zstd -dc ${files[*]} || exit 1; $extra } | geocoder build --out /data/$1 --tmp /data/tmp \
        --mem-mb $MEM_MB --threads $THREADS --languages $LANGUAGES --extra-tags '$EXTRA_TAGS' \
        --max-bad-ratio ${GEOCODER_MAX_BAD_RATIO:-0.001}
    " 2>&1 | tee -a "$GEO/import.log"
  rm -rf "$TMP"
}

# the image the running geocoder uses, for a rollback: put back under the name the build
# below replaces (the one $COMPOSE starts the geocoder from, which may not be the one the
# running container came from, e.g. infra/compose.images.yml), and tagged so that an image
# prune keeps it once its container has been recreated
image="" prev_image=""
cid="$("${COMPOSE[@]}" ps -q geocoder 2>/dev/null)" || true
if [[ -n $cid ]]; then
  image="$("${COMPOSE[@]}" config --images geocoder)"
  prev_image="$(docker inspect --format '{{.Image}}' "$cid")"
  docker tag "$prev_image" openwebmap/geocoder:rollback
fi
[[ -n ${GEOCODER_IMAGE:-} ]] || "${COMPOSE[@]}" build geocoder
mkdir -p "$GEO"
# repair a swap interrupted between its two renames
if [[ ! -e $LIVE && -d $OLD ]]; then
  log "index missing, index.old present: restoring it (interrupted swap)"
  mv "$OLD" "$LIVE"
fi
rm -rf "$NEW" "$TMP" "$BASE" "$EXTRA"
: >"$GEO/import.log"
start=$(date +%s)

# ---- address registers: what OSM lacks, compared with the live index ----
registers=()
[[ -n $ADDR ]] && for f in "$ADDR"/*.jsonl; do [[ -s $f ]] && registers+=("$f"); done
if ((${#registers[@]} == 0)); then
  log "no address registers${ADDR:+ in $ADDR} (scripts/data/download-addresses.sh): OSM house numbers only"
  build_index new
else
  conflate() { # index dir below $GEO
    log "conflating ${#registers[@]} address registers with the $1 index"
    cat "${registers[@]}" | docker run --rm -i --name "$NAME" --user "$(id -u):$(id -g)" -v "$GEO:/data:ro" \
      "$IMAGE" conflate --index "/data/$1" --threads "$THREADS" >"$EXTRA.part" 2> >(tee -a "$GEO/import.log" >&2)
  }
  # the live index can be of an older index format than this build's (the geocoder refuses it)
  if ! { [[ -s $LIVE/meta.json ]] && conflate index; }; then
    log "no usable live index: building one of the OSM dumps alone to compare the registers with"
    build_index base
    conflate base
  fi
  mv "$EXTRA.part" "$EXTRA"
  rm -rf "$BASE"
  build_index new with-registers
fi
log "built in $(($(date +%s) - start)) s: $(du -sh "$NEW" | cut -f1)"

# ---- check the new index before it goes live ----
docs() { sed -n 's/^ *"docs": *\([0-9]*\).*/\1/p' "$1/meta.json" | head -1; }
new_docs="$(docs "$NEW")"
[[ -n $new_docs ]] || fail "new index has no meta.json document count"
if [[ -f $LIVE/meta.json ]]; then
  old_docs="$(docs "$LIVE")"
  # much smaller than the live one: a dump is missing or cut short (GEOCODER_ALLOW_SHRINK=1)
  if [[ -n $old_docs && ${GEOCODER_ALLOW_SHRINK:-0} != 1 ]] && ((new_docs * 10 < old_docs * 9)); then
    fail "new index has $new_docs documents, the live one $old_docs (< 90 %): not swapped"
  fi
fi
offline_query query new "q=${HEALTH_QUERY:-Berlin}&limit=1" || fail "new index: test search failed"
offline_query reverse new "lat=52.52&lon=13.405&limit=1" || fail "new index: test reverse failed"
log "new index: $new_docs documents, test queries ok"

# ---- swap: one atomic rename exchange (coreutils ≥ 9.5), else two renames ----
rm -rf "$OLD"
swapped=1
if [[ -d $LIVE ]]; then
  if mv --exchange -T "$NEW" "$LIVE" 2>/dev/null; then
    mv -T "$NEW" "$OLD"
  else
    mv -T "$LIVE" "$OLD"
    mv -T "$NEW" "$LIVE"
  fi
else
  mv -T "$NEW" "$LIVE"
fi
log "swapped in (previous index kept as data/geocoder/index.old)"

# a running geocoder keeps the old files mapped until it restarts (it serves data/geocoder:
# not after a test build into GEOCODER_DIR)
if [[ $GEO -ef $DATA/geocoder ]] && running; then
  # recreated, not restarted: the image was just rebuilt too
  if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate geocoder || ! wait_serving; then
    log "the geocoder doesn't answer on the new index: rolling back"
    rm -rf "$GEO/index.failed"
    mv -T "$LIVE" "$GEO/index.failed"
    [[ -d $OLD ]] && mv -T "$OLD" "$LIVE"
    # with the previous binary too: the new one may not read the previous index's format
    if [[ -n $prev_image ]]; then
      docker tag "$image" openwebmap/geocoder:failed
      docker tag "$prev_image" "$image"
    fi
    if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate geocoder || ! wait_serving; then
      echo "WARNING: the geocoder is unhealthy after the rollback too" >&2
    fi
    fail "new index kept in data/geocoder/index.failed"
  fi
  # warm the page cache a little: the first searches otherwise each read from disk
  for q in Berlin Amsterdam Brussel Luxembourg Hamburg München Köln Rotterdam Antwerpen Bahnhof; do
    curl -fsS --max-time 5 "$URL/api?q=$q&limit=5" >/dev/null || true
  done
  log "geocoder serves the new index"
fi
echo "Geocoder index ready (rollback: data/geocoder/index.old)."
