#!/usr/bin/env bash
# The Overture Maps places OpenStreetMap doesn't have: shops, doctors, offices … of the region
# that Overture is sure of, as our POI kinds, without the ones OSM has already
# (docs/data-sources/overture-places.md, ADR 0020). Writes
#   data/overture/search/places.jsonl  Photon dump lines for the search index
#                                       (import-geocoder.sh; remote-build.sh ships this folder)
#   data/overture/places.geojsonl       points for the map's extra POI layer (build-overlays.sh),
#                                       without the search-only ones (SEARCH_ONLY)
#   data/overture/stats.csv             per source: places, already in OSM, doubles, added,
#                                       of them search only
# Licence: the result is a derivative database of OSM (it is what OSM lacks), so ODbL, with
# the sources' credits (Overture: CDLA-Permissive-2.0, Foursquare Apache-2.0, AllThePlaces
# CC0); this script is the "method of making" ODbL 4.6 asks to offer.
#
#   scripts/data/build-overture.sh      (~5 min, ~4 GB RAM; reads ~1 GB of Overture's files
#                                        from S3; needs data/valhalla/region.osm.pbf)
#
# Env: OVERTURE_RELEASE (default: RELEASE below, e.g. to try a newer one), OVERTURE_PLACES (the
#      place files, a parquet glob; default the release's on S3), OVERTURE_MEMORY (DuckDB's
#      limit, default 4GB), OVERTURE_ALLOW_SHRINK=1 (take a result with < 80 % of the last
#      one's places), OWM_DATA (another data folder).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
# shellcheck source=regions.sh
source "$ROOT/scripts/data/regions.sh"
OUT="$DATA/overture"
WORK="$DATA/overture-build"
IMAGE="openwebmap/datatools:local"
# The release we take, not simply the latest: a release can change a source's data a lot
# (2026-12-16.0: Foursquare's places in our region ×4, all at the confidence our threshold lets
# through), and someone looks at a new one before it goes on the map
# (docs/data-sources/overture-places.md#a-new-release)
RELEASE="2026-11-18.0"
DUCKDB_VERSION="2.0.1"
DUCKDB_SHA256="b676268be4d39e4e41a904442c9796c9914e645cc085c7505f048f2c992b5eca"
# the arm64 build of the same version, only for CI (scripts/ci/install-test-tools.sh)
# shellcheck disable=SC2034
DUCKDB_SHA256_ARM64="84e37891fcc45c887e30220f51a4914995cd8174139e87f8efd311ac83c956a7"
DUCKDB="$DATA/bin/duckdb"
BUCKET="https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com"
log() { echo "==> $(date +%H:%M:%S) $*"; }

PBF="$DATA/valhalla/region.osm.pbf"
[[ -s $PBF ]] || { echo "no $PBF — run: scripts/data/download.sh osm" >&2; exit 1; }
mkdir -p "$OUT/search" "$WORK" "$DATA/bin"

# ---- DuckDB's command line tool, in the pinned version ----
if ! [[ -x $DUCKDB && "$("$DUCKDB" -no-agent --version 2>/dev/null)" == "v$DUCKDB_VERSION "* ]]; then
  [[ "$(uname -sm)" == "Linux x86_64" ]] || { echo "DuckDB is fetched for Linux x86_64 only" >&2; exit 1; }
  log "DuckDB $DUCKDB_VERSION"
  curl -fsSL -o "$WORK/duckdb.tar.gz" \
    "https://github.com/duckdb/duckdb/releases/download/v$DUCKDB_VERSION/duckdb-cli-linux-amd64.tar.gz"
  echo "$DUCKDB_SHA256  $WORK/duckdb.tar.gz" | sha256sum -c --quiet
  tar -xzf "$WORK/duckdb.tar.gz" -C "$WORK" duckdb
  mv "$WORK/duckdb" "$DUCKDB"
  rm "$WORK/duckdb.tar.gz"
fi

# ---- the release ----
if [[ -z ${OVERTURE_PLACES:-} ]]; then
  release="${OVERTURE_RELEASE:-$RELEASE}"
  releases="$(curl -fsS "$BUCKET/?list-type=2&prefix=release/&delimiter=/" |
    grep -o 'release/[0-9][0-9.-]*/' | cut -d/ -f2 | sort -V)" ||
    { echo "Overture's bucket doesn't answer" >&2; exit 1; }
  if ! grep -qxF "$release" <<<"$releases"; then
    # (S3 keeps a release for about 60 days, two releases)
    echo "Overture release $release isn't on S3 (there: $(tr '\n' ' ' <<<"$releases")):" \
      "look at a newer one and put it into RELEASE" \
      "(docs/data-sources/overture-places.md#a-new-release)" >&2
    exit 1
  fi
  OVERTURE_PLACES="s3://overturemaps-us-west-2/release/$release/theme=places/type=place/*"
  newest="$(tail -1 <<<"$releases")"
  newer=""
  if [[ $newest != "$release" ]]; then
    newer=" (newer: $newest, docs/data-sources/overture-places.md#a-new-release)"
  fi
  log "Overture release $release$newer"
fi

# ---- OSM's named places, to leave out what OSM has ----
log "OSM's named places"
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -w /data/overture-build "$IMAGE" "$@"
}
# (disused:*: a closed shop OSM still knows of isn't Overture's open one either; its name is
# often disused:name or old_name by then. Factory sites and industrial land: a firm Overture
# lists is often OSM's "Liebherr-Werk Ehingen" as man_made=works or a named landuse area. The
# name tags: NAME_KEYS in overture-osm.ts.)
run osmium tags-filter /data/valhalla/region.osm.pbf nwr/shop nwr/amenity nwr/office \
  nwr/healthcare nwr/craft nwr/tourism nwr/leisure nwr/club nwr/disused:shop \
  nwr/disused:amenity nwr/man_made=works nwr/industrial \
  nwr/landuse=industrial,commercial,retail -o pois.osm.pbf --overwrite
run osmium tags-filter pois.osm.pbf nwr/name nwr/alt_name nwr/official_name nwr/short_name \
  nwr/old_name nwr/disused:name nwr/brand -o named.osm.pbf --overwrite
run osmium export named.osm.pbf -f geojsonseq --geometry-types=point,polygon \
  -o named.geojsonseq --overwrite
node "$ROOT/scripts/data/overture-osm.ts" <"$WORK/named.geojsonseq" >"$WORK/osm-places.jsonl"
node "$ROOT/scripts/data/overture-categories.ts" >"$WORK/categories.csv"

# ---- the query ----
log "Overture's places (DuckDB)"
rm -rf "$WORK/out" "$WORK/work.duckdb" "$WORK/work.duckdb.wal" "$WORK/tmp"
mkdir -p "$WORK/out"
countries="$(printf "'%s'," "${OVERTURE_COUNTRIES[@]}")"
IFS=, read -r west south east north <<<"$TILES_BBOX"
sql() { printf '%s\n' "$@"; }
{
  if [[ $OVERTURE_PLACES == s3://* ]]; then
    # (anonymous: the bucket is public)
    sql ".output /dev/null" "INSTALL httpfs; LOAD httpfs;" \
      "CREATE SECRET overture (TYPE s3, PROVIDER config, REGION 'us-west-2');" ".output"
  fi
  sql "SET memory_limit = '${OVERTURE_MEMORY:-4GB}';" \
    "SET temp_directory = '$WORK/tmp';" \
    "SET VARIABLE places = '$OVERTURE_PLACES';" \
    "SET VARIABLE osm = '$WORK/osm-places.jsonl';" \
    "SET VARIABLE categories = '$WORK/categories.csv';" \
    "SET VARIABLE countries = [${countries%,}];" \
    "SET VARIABLE bbox = [$west, $south, $east, $north];" \
    "SET VARIABLE out = '$WORK/out';"
  cat "$ROOT/scripts/data/overture-places.sql"
} | "$DUCKDB" -no-agent -bail "$WORK/work.duckdb"

added="$(wc -l <"$WORK/out/places.geojsonl")"
# a release with far fewer places (a schema change, a cut-short read) keeps the last result
if [[ -s $OUT/places.geojsonl && ${OVERTURE_ALLOW_SHRINK:-0} != 1 ]]; then
  before="$(wc -l <"$OUT/places.geojsonl")"
  if ((added * 10 < before * 8)); then
    echo "only $added places, $before before (< 80 %): kept the previous ones (OVERTURE_ALLOW_SHRINK=1)" >&2
    exit 1
  fi
fi
mv "$WORK/out/places.jsonl" "$OUT/search/places.jsonl"
mv "$WORK/out/places.geojsonl" "$WORK/out/stats.csv" "$OUT/"
rm -rf "$WORK"
# (the places are out already: a host without column only prints the table plainer)
column -s, -t <"$OUT/stats.csv" || cat "$OUT/stats.csv"
log "$(wc -l <"$OUT/search/places.jsonl") Overture places OSM doesn't have, $added of them on the map: $OUT"
