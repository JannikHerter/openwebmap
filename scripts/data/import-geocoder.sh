#!/usr/bin/env bash
# Builds the search index of our geocoder (apps/geocoder, ADR 0011) from the Photon country
# dumps that download.sh fetched (data/photon/*.jsonl.zst), then swaps it in atomically and
# restarts the geocoder container.
#
# All seven countries (2026-12-23, OSM only, a GitHub runner with 4 vCPU): 10.4 min with the
# default memory, of which 1.7 GB was its own (RssAnon; the container limit also fills with page
# cache, which is reclaimable, and VmHWM counts mapped index files too), index 3.4 GB. All of
# Europe: 34.5 min with GEOCODER_MEM_MB=6000 (4 GB of its own), 50 min with the default on a slower
# runner (2.3 GB), ~9 GB of temporary files next to the 15 GB index. The buffers are fractions of
# GEOCODER_MEM_MB; what grows with the region is the table of distinct addresses with their names
# (1.8 million for Europe).
# docs/research/2026-12-search-index-europe.md; docs/architecture.md, "Geocoding".
#
# House numbers OSM lacks come from the official address registers (data/addresses/jsonl,
# made by download-addresses.sh; docs/data-sources/addresses.md): `geocoder conflate` compares
# them with the live index (read only) and the build adds the rest. Without a usable live index
# (the first import, a fresh build host, an older index format) an index of the OSM dumps alone
# is built first to compare with (+~10 min), and so is one when the live index has no OSM house
# near a register's sample (its country's dump not imported yet, `covers_registers`).
# Conflating ~5 M addresses takes a few minutes.
#
# The places Overture knows and OSM lacks (data/overture/search/places.jsonl, made by
# build-overture.sh; docs/data-sources/overture-places.md) go in too, when there: shops,
# doctors, offices … without an OSM id (+~1 M documents, +0.6 GB, +~4 min on DE + NL + BE + LU).
#
# Names for the churches OSM has none for (data/worship/names/names.jsonl, made by
# build-worship-names.sh; docs/data-sources/worship-names.md) go in the same way (+~3,000
# documents, the churches the dumps leave out).
#
# Unnamed facilities for Nearby, and access restrictions on those in the dump, from
# build-facilities.sh (GEOCODER_FACILITIES, default data/facilities/places.jsonl, empty: none).
#
# Before staging or swapping, require every country, >= 90 % of the live document count
# (also documents and house numbers per country once counted) and a test search and reverse
# lookup. After the swap the recreated geocoder must answer, otherwise the
# previous index is put back and served by the previous image (a new binary may not read the
# previous index's format; the new index stays in data/geocoder/index.failed, its image is
# tagged openwebmap/geocoder:failed). The previous index is kept as data/geocoder/index.old
# until the next import.
#
# Env: GEOCODER_MEM_MB (sort + indexing buffers, default 2500), GEOCODER_THREADS (default 5),
#      GEOCODER_BUILD_MEMORY (container limit, default 6g), GEOCODER_MAX_BAD_RATIO (0.001),
#      GEOCODER_ALLOW_SHRINK=1 (accept a drop below 90 % of an existing count),
#      HEALTH_QUERY (Berlin), HEALTH_REVERSE (lat=52.52&lon=13.405), HEALTH_TIMEOUT (120 s), GEOCODER_URL (http://127.0.0.1:2322),
#      COMPOSE (default: docker compose -f infra/docker-compose.yml),
#      GEOCODER_ADDRESSES (directory of register *.jsonl and ov-*.jsonl.zst, default
#      data/addresses/jsonl; empty: OSM only), GEOCODER_OVERTURE (the Overture places, default
#      data/overture/search/places.jsonl; empty: none), GEOCODER_NAMES (the church names,
#      default data/worship/names/names.jsonl; empty: none). For a test build next to the live
#      one: GEOCODER_DIR (default data/geocoder; the running geocoder is left alone then, and
#      with no index there the registers are compared with an OSM-only base, +~10 min) and
#      GEOCODER_IMAGE (an image built beforehand; the compose build is skipped then).
#      GEOCODER_STAGE=1: build and check the new index, then leave it in
#      $GEOCODER_DIR/index.next (the name swap-staged.sh swaps in) instead of swapping it in
#      here; the running geocoder is left alone (remote-build.sh's search phase
#      on a serve host). GEOCODER_NICE=1: the import's containers run with a low CPU weight
#      (--cpu-shares 128) and idle I/O priority, so the live services come first.
#      OWM_DATA (default <checkout>/data), GEOCODER_DUMPS (default data/photon).
#      GEOCODER_RECORDS=own: the records we made from OSM (build-search-records.sh, one file for the
#      region in data/records) instead of the dumps. Same checks before the swap.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
read -r -a COMPOSE <<<"${COMPOSE:-docker compose -f $ROOT/infra/docker-compose.yml}"
source "$ROOT/scripts/data/regions.sh"

# OSM tags kept for the place card (same list as scripts/data/import-photon.sh), and an
# Overture place's id and source (its credit on the card)
EXTRA_TAGS="name,opening_hours,opening_hours:kitchen,phone,contact:phone,website,contact:website,email,contact:email,website:menu,website:booking,reservation,reservation:website,website:reservation,wheelchair,wheelchair:description,toilets,toilets:wheelchair,cuisine,diet:vegan,diet:vegetarian,diet:gluten_free,takeaway,delivery,outdoor_seating,indoor_seating,internet_access,internet_access:fee,smoking,payment:cash,payment:credit_cards,payment:debit_cards,payment:contactless,brand,operator,brewery,description,wikidata,wikipedia,image,wikimedia_commons,panoramax,panoramax:0,panoramax:1,panoramax:2,panoramax:3,mapillary,level,fee,fee:conditional,charge,charge:conditional,bicycle,motorcar,charging_station:output,socket:type2,socket:type2_cable,socket:type2_combo,socket:chademo,socket:type2:output,socket:type2_combo:output,socket:chademo:output,capacity,stars,rooms,iata,icao,overture:id,overture:source"
EXTRA_TAGS+=",access,access:conditional,foot,foot:conditional"
LANGUAGES="de,nl,en,fr"
# towns, villages, regions, countries and well-known places also by their names in these (docs/architecture.md)
PLACE_LANGUAGES="es,it,pt,ca,ro,pl,cs,sk,sl,hr,sr,bs,mk,bg,uk,ru,be,hu,fi,et,lv,lt,sv,da,nb,no,is,el,tr,ar,sq,ga,eu,gl,mt"
MEM_MB="${GEOCODER_MEM_MB:-2500}"
THREADS="${GEOCODER_THREADS:-5}"
IMAGE="${GEOCODER_IMAGE:-openwebmap/geocoder:local}"
ADDR="${GEOCODER_ADDRESSES-$DATA/addresses/jsonl}"
OVERTURE="${GEOCODER_OVERTURE-$DATA/overture/search/places.jsonl}"
NAMES="${GEOCODER_NAMES-$DATA/worship/names/names.jsonl}"
FACILITIES="${GEOCODER_FACILITIES-$DATA/facilities/places.jsonl}"
STAGE="${GEOCODER_STAGE:-0}"
# low priority: a CPU weight for the container (nice on this script wouldn't reach it, Docker
# starts its processes) and the idle I/O class inside (mq-deadline and BFQ serve it last,
# with an aging limit so that it isn't starved)
LOW=() IDLE=""
if [[ ${GEOCODER_NICE:-0} == 1 ]]; then
  LOW=(--cpu-shares 128) IDLE="ionice -c 3"
fi
RECORDS="${GEOCODER_RECORDS:-photon}"
case $RECORDS in
  photon) DUMPS="${GEOCODER_DUMPS:-$DATA/photon}" names_of=("${PHOTON_COUNTRIES[@]##*/}") get=download.sh ;;
  own) DUMPS="${GEOCODER_DUMPS:-$DATA/records}" names_of=(region) get=build-search-records.sh ;;
  *) echo "GEOCODER_RECORDS must be photon or own" >&2; exit 1 ;;
esac
files=()
for f in "${names_of[@]/%/.jsonl.zst}"; do
  [[ -f "$DUMPS/$f" ]] || { echo "missing $DUMPS/$f (run scripts/data/$get)" >&2; exit 1; }
  files+=("/dumps/$f")
done

GEO="${GEOCODER_DIR:-$DATA/geocoder}"
NEW="$GEO/new" TMP="$GEO/tmp" LIVE="$GEO/index" OLD="$GEO/index.old"
BASE="$GEO/base" EXTRA="$GEO/registers.jsonl.zst"
URL="${GEOCODER_URL:-http://127.0.0.1:2322}"
NAME="owm-geocoder-import-$$"
log() { echo "==> $(date +%H:%M:%S) $*"; }
fail() { echo "ERROR: $*" >&2; exit 1; }
running() { [[ -n "$("${COMPOSE[@]}" ps -q geocoder 2>/dev/null)" ]]; }
# one query against an index directory below data/geocoder, without a server
offline_query() {
  docker run --rm --user "$(id -u):$(id -g)" -v "$GEO:/data:ro" "$IMAGE" \
    "$1" --index "/data/$2" "$3" 2>/dev/null | grep '"features":\[{' >/dev/null
}
# the running geocoder answers real queries
serving() {
  curl -fsS --max-time 5 "$URL/status" >/dev/null &&
    curl -fsS --max-time 5 "$URL/api?q=${HEALTH_QUERY:-Berlin}&limit=1" | grep '"features":\[{' >/dev/null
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

# build_index <dir below $GEO> [with-registers]: the dumps (and the conflated registers) → index;
# all but the OSM-only base with the Overture places and the church names
build_index() {
  local extra="" overture=() names=() names_arg="" facilities=() facilities_arg=""
  # (each with || exit 1: the group's status is only its last command's)
  [[ ${2:-} == with-registers ]] && extra="zstd -dc /data/$(basename "$EXTRA") || exit 1;"
  if [[ $1 != base && -n $OVERTURE && -s $OVERTURE ]]; then
    log "with $(wc -l <"$OVERTURE") Overture places ($OVERTURE)"
    overture=(-v "$OVERTURE:/overture.jsonl:ro")
    extra+=" cat /overture.jsonl || exit 1;"
  fi
  if [[ $1 != base && -n $NAMES && -s $NAMES ]]; then
    log "with $(wc -l <"$NAMES") names for churches ($NAMES)"
    names=(-v "$NAMES:/names.jsonl:ro") names_arg="--names /names.jsonl"
  fi
  if [[ $1 != base && -n $FACILITIES && -s $FACILITIES ]]; then
    log "with $(wc -l <"$FACILITIES") OSM facilities ($FACILITIES)"
    facilities=(-v "$FACILITIES:/facilities.jsonl:ro") facilities_arg="--facilities /facilities.jsonl"
  fi
  # zstd -dc of several files concatenates them; repeated header/country lines are fine.
  # The build fails on a truncated or broken dump (more than 0.1 % unparseable lines).
  docker run --rm --name "$NAME" --memory "${GEOCODER_BUILD_MEMORY:-6g}" "${LOW[@]}" \
    --user "$(id -u):$(id -g)" \
    -v "$DUMPS:/dumps:ro" -v "$GEO:/data" "${overture[@]}" "${names[@]}" "${facilities[@]}" \
    --entrypoint bash "$IMAGE" -c "
      set -o pipefail
      { $IDLE zstd -dc ${files[*]} || exit 1; $extra } | $IDLE geocoder build --out /data/$1 --tmp /data/tmp \
        --mem-mb $MEM_MB --threads $THREADS --languages $LANGUAGES --place-languages $PLACE_LANGUAGES --extra-tags '$EXTRA_TAGS' \
        --max-bad-ratio ${GEOCODER_MAX_BAD_RATIO:-0.001} $names_arg $facilities_arg
    " 2>&1 | tee -a "$GEO/import.log"
  rm -rf "$TMP"
}

# the image the running geocoder uses, for a rollback: put back under the name the build
# below replaces (the one $COMPOSE starts the geocoder from, which may not be the one the
# running container came from, e.g. infra/compose.images.yml), and tagged so that an image
# prune keeps it once its container has been recreated
image="" prev_image="" cid=""
# (staging: the swap is swap-staged.sh's, which restarts the geocoder on its image)
[[ $STAGE == 1 ]] || cid="$("${COMPOSE[@]}" ps -q geocoder 2>/dev/null)" || true
if [[ -n $cid ]]; then
  image="$("${COMPOSE[@]}" config --images geocoder)"
  prev_image="$(docker inspect --format '{{.Image}}' "$cid")"
  docker tag "$prev_image" openwebmap/geocoder:rollback
fi
[[ -n ${GEOCODER_IMAGE:-} ]] || "${COMPOSE[@]}" build geocoder
mkdir -p "$GEO"
# repair a swap interrupted between its two renames (staging: swap-staged.sh's, it repairs
# its own)
if [[ $STAGE != 1 && ! -e $LIVE && -d $OLD ]]; then
  log "index missing, index.old present: restoring it (interrupted swap)"
  mv "$OLD" "$LIVE"
fi
rm -rf "$NEW" "$TMP" "$BASE" "$EXTRA"
: >"$GEO/import.log"
# the registers: *.jsonl, and Overture's countries (ov-<country>.jsonl.zst) as far as the
# region has them (a file of a country it had once, or of another region's build, stays out)
registers=()
if [[ -n $ADDR && -d $ADDR ]]; then
  ADDR="$(realpath "$ADDR")" # (for docker's -v)
  for f in "$ADDR"/*.jsonl "$ADDR"/ov-*.jsonl.zst; do
    [[ -s $f ]] || continue
    cc=$(basename "$f" .jsonl.zst)
    [[ $f != *.zst || " ${OVERTURE_COUNTRIES[*],,} " == *" ${cc#ov-} "* ]] || continue
    registers+=("$(basename "$f")")
  done
fi
# an image from before the register house numbers can't compare them with the index: say so
# now, not after a ~10 min build
# (its usage text lists the commands; --help exits with 2)
if ((${#registers[@]} > 0)) &&
  [[ "$(docker run --rm --entrypoint geocoder "$IMAGE" --help 2>&1 || true)" != *conflate* ]]; then
  fail "$IMAGE has no \`geocoder conflate\` (older than the register house numbers): use a newer GEOCODER_IMAGE, or GEOCODER_ADDRESSES= for OSM's house numbers only"
fi
# Older images ignore unknown build options, losing the access checks as well as the places.
if [[ -n $FACILITIES && -s $FACILITIES ]] &&
  [[ "$(docker run --rm --entrypoint geocoder "$IMAGE" --help 2>&1 || true)" != *--facilities* ]]; then
  fail "$IMAGE lacks geocoder build --facilities: use a newer GEOCODER_IMAGE"
fi
start=$(date +%s)

# ---- address registers: what OSM lacks, compared with the live index ----
if ((${#registers[@]} == 0)); then
  log "no address registers${ADDR:+ in $ADDR} (scripts/data/download-addresses.sh): OSM house numbers only"
  build_index new
else
  # a shell command in the geocoder's image with the registers in /registers, their files as
  # its arguments. (Read in there: the host needs no zstd.)
  with_registers() { # script
    docker run --rm --name "$NAME" --memory "${GEOCODER_BUILD_MEMORY:-6g}" "${LOW[@]}" \
      --user "$(id -u):$(id -g)" -v "$ADDR:/registers:ro" -v "$GEO:/data:ro" -w /registers \
      --entrypoint bash "$IMAGE" -c "set -o pipefail
        show() { case \$1 in *.zst) $IDLE zstd -dc -- \"\$1\" ;; *) $IDLE cat -- \"\$1\" ;; esac; }
        $1" geocoder "${registers[@]}"
  }
  conflate() { # index dir below $GEO
    log "conflating ${#registers[@]} address registers with the $1 index"
    with_registers "for f; do show \"\$f\" || exit 1; done |
      $IDLE geocoder conflate --index /data/$1 --threads $THREADS |
      zstd -q -T2" >"$EXTRA.part" 2> >(tee -a "$GEO/import.log" >&2)
  }
  # Whether the live index has each register's country: 2,000 addresses from all over each
  # register, conflated with it, must have some OSM house nearby (its first 2,000 can be one
  # village that OSM has no houses of). A country it lacks (an
  # index from before the dumps of AT and CH) would add all of its addresses as new, next to
  # the OSM houses of the next import: then the registers are compared with an index of the
  # dumps built now.
  covers_registers() {
    local sample="$GEO/registers-sample.jsonl" c n w out
    with_registers "for f; do show \"\$f\" | shuf -n 2000 || exit 1; done" >"$sample" 2>/dev/null || { rm -f "$sample"; return 1; }
    out="$(with_registers "$IDLE geocoder conflate --index /data/index --threads $THREADS \
      </data/registers-sample.jsonl" 2>/dev/null)" || { rm -f "$sample"; return 1; }
    # (written lines per country: the addresses that are no OSM house)
    out="$(grep -o '"country_code":"[a-z]*"' <<<"$out" | sort | uniq -c || true)"
    for c in $(grep -o '"c":"[a-z]*"' "$sample" | cut -d'"' -f4 | sort -u); do
      n=$(grep -c "\"c\":\"$c\"" "$sample")
      # all of them written (99 %: a line that can't be read doesn't hide a missing country)
      w=$(awk -v k="\"country_code\":\"$c\"" '$2 == k {print $1}' <<<"$out")
      if ((n >= 1000 && ${w:-0} * 100 >= n * 99)); then
        log "the live index has an OSM house near hardly any of $n sampled addresses of '$c' (no dump of it yet?)"
        rm -f "$sample"
        return 1
      fi
    done
    rm -f "$sample"
  }
  # the live index can be of an older index format than this build's (the geocoder refuses it)
  if ! { [[ -s $LIVE/meta.json ]] && covers_registers && conflate index; }; then
    log "no usable live index (missing, of another format, or without a register's country):" \
      "building one of the OSM dumps alone to compare the registers with"
    build_index base
    conflate base
  fi
  mv "$EXTRA.part" "$EXTRA"
  rm -rf "$BASE"
  build_index new with-registers
fi
log "built in $(($(date +%s) - start)) s: $(du -sh "$NEW" | cut -f1)"

# ---- check the new index before it goes live ----
# regions.sh lists the ISO codes for Overture. Photon can share a dump across countries.
new_docs="$(python3 -I "$ROOT/scripts/data/check-search-index.py" \
  "$NEW/meta.json" "$LIVE/meta.json" "${OVERTURE_COUNTRIES[@],,}")"
offline_query query new "q=${HEALTH_QUERY:-Berlin}&limit=1" || fail "new index: test search failed"
offline_query reverse new "${HEALTH_REVERSE:-lat=52.52&lon=13.405}&limit=1" || fail "new index: test reverse failed"
log "new index: $new_docs documents, test queries ok"

if [[ $STAGE == 1 ]]; then
  # one rename, so index.next is only ever complete and checked
  rm -rf "$GEO/index.next"
  swapped=1
  mv -T "$NEW" "$GEO/index.next"
  log "staged as ${GEO#"$DATA/"}/index.next (swap-staged.sh search swaps it in)"
  exit 0
fi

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
