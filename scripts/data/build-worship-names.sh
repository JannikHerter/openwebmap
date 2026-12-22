#!/usr/bin/env bash
# Names for the places of worship OSM has without one, from Wikidata and the official monument
# lists (docs/data-sources/worship-names.md). Writes
#   data/worship/names/names.jsonl   {osm, name, source, lon, lat, wikidata?}, one a line: read
#                                    by build-overlays.sh (the map) and import-geocoder.sh
#                                    (the search)
#   data/worship/sources/            the sources as downloaded, kept for a month; one that can't
#                                    be reached keeps its previous download
# Licence: a derivative database of OSM, ODbL, with the sources' credits.
#
#   scripts/data/build-worship-names.sh   (~2 min; needs data/valhalla/region.osm.pbf)
#
# Env: WORSHIP_MAX_AGE_DAYS (default 25), FORCE=1 (download everything again),
#      WORSHIP_ALLOW_SHRINK=1 (take a result with < 80 % of the last one's names), OWM_DATA
#      (another data folder).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="${OWM_DATA:-$ROOT/data}"
OUT="$DATA/worship/names"
SOURCES="$DATA/worship/sources"
WORK="$DATA/worship/build"
IMAGE="openwebmap/datatools:local"
MAX_AGE_DAYS="${WORSHIP_MAX_AGE_DAYS:-25}"
CURL=(curl -fsSL --retry 2 --connect-timeout 30 --max-time 300)
log() { echo "==> $(date +%H:%M:%S) $*"; }

PBF="$DATA/valhalla/region.osm.pbf"
[[ -s $PBF ]] || { echo "no $PBF — run: scripts/data/download.sh osm" >&2; exit 1; }
rm -rf "$WORK"
mkdir -p "$OUT" "$SOURCES" "$WORK"
docker build -q -t "$IMAGE" "$ROOT/infra/datatools" >/dev/null
run() {
  docker run --rm -u "$(id -u):$(id -g)" -v "$DATA:/data" -w /data/worship/build "$IMAGE" "$@"
}

# ---- the sources: each writes its file to $1 ----
# (commands chained with &&: `set -e` is off in a function whose status is tested)

# Wikidata's religious buildings (Q24398318) of a country (CC0), with the names in our
# languages and the language of their municipality. Asked of QLever (University of Freiburg),
# which answers in seconds; Wikidata's own query service times out on a country.
wikidata() { # file, country's id
  local label="" l
  for l in de nl fr it mul; do
    label+=" OPTIONAL { ?i rdfs:label ?${l}0 FILTER(LANG(?${l}0) = '$l') }"
  done
  "${CURL[@]}" -o "$1" -H "Accept: text/csv" https://qlever.dev/api/wikidata --data-urlencode "query=
    PREFIX wd: <http://www.wikidata.org/entity/>
    PREFIX wdt: <http://www.wikidata.org/prop/direct/>
    PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
    SELECT ?i ?c (SAMPLE(?lang0) AS ?lang) (SAMPLE(?de0) AS ?de) (SAMPLE(?nl0) AS ?nl)
      (SAMPLE(?fr0) AS ?fr) (SAMPLE(?it0) AS ?it) (SAMPLE(?mul0) AS ?mul)
    WHERE {
      ?i wdt:P17 wd:$2 . ?i wdt:P31/wdt:P279* wd:Q24398318 . ?i wdt:P625 ?c .
      OPTIONAL { ?i wdt:P131/wdt:P37/wdt:P218 ?lang0 } $label
    } GROUP BY ?i ?c"
}

# A list's GeoJSON in degrees (the publishers' own are in metres, or degrees to 10 m only)
to_degrees() { # GeoJSON in $WORK, output
  run ogr2ogr -f GeoJSON -t_srs EPSG:4326 -lco RFC7946=YES "$2" "$1"
}

# Baden-Württemberg's monuments whose text has a church in it (23,600 of 117,000, 68 MB)
de-bw() {
  local word filter=""
  for word in irche apelle ünster ynagoge; do
    filter+="<fes:PropertyIsLike wildCard=\"*\" singleChar=\"?\" escapeChar=\"!\">"
    filter+="<fes:ValueReference>info</fes:ValueReference><fes:Literal>*$word*</fes:Literal></fes:PropertyIsLike>"
  done
  "${CURL[@]}" -o "$WORK/de-bw.raw.json" -G \
    https://owsproxy.lgl-bw.de/owsproxy/wfs/WFS_LAD_Kulturdenkmale_Bau_Kunstdenkmalpflege \
    -d service=WFS -d version=2.0.0 -d request=GetFeature -d count=100000 \
    -d typeNames=v_bau_kunstdenkmalpflege_kulturdenkmale -d srsName=EPSG:25832 \
    -d outputFormat=application/json --data-urlencode \
    "filter=<fes:Filter xmlns:fes=\"http://www.opengis.net/fes/2.0\"><fes:Or>$filter</fes:Or></fes:Filter>" &&
    to_degrees de-bw.raw.json "$(basename "$1")"
}

# Schleswig-Holstein's whole list, a new dataset every week (52 MB)
de-sh() {
  local url
  url="$("${CURL[@]}" -G https://opendata.schleswig-holstein.de/api/3/action/package_search \
    --data-urlencode "q=name:geodaten-denkmalliste-sh-*" -d rows=1 \
    --data-urlencode "sort=metadata_created desc" |
    grep -o 'https://[^"]*/geodaten-denkmalliste-sh.geojson' | head -n 1)" &&
    "${CURL[@]}" -o "$WORK/de-sh.raw.json" "$url" &&
    to_degrees de-sh.raw.json "$(basename "$1")"
}

# Flanders' inventory of architectural heritage, the churches by their names (6 MB)
be-vlg() {
  local filter="" word
  for word in kerk kapel synagoge moskee basiliek kathedraal; do
    filter+="${filter:+ OR }naam ILIKE '%$word%'"
  done
  "${CURL[@]}" -o "$1" -G https://www.mercator.vlaanderen.be/raadpleegdienstenmercatorpubliek/wfs \
    -d service=WFS -d version=2.0.0 -d request=GetFeature -d count=100000 \
    -d typeNames=lu:lu_wet_bk_el_pub -d srsName=EPSG:4326 -d outputFormat=application/json \
    --data-urlencode "propertyName=naam,geom" --data-urlencode "CQL_FILTER=$filter"
}

fresh() { [[ ${FORCE:-0} != 1 && -s $1 && -n "$(find "$1" -mtime -"$MAX_AGE_DAYS")" ]]; }
# fetch <file> <least size in bytes> <command …>: a failed or cut short download keeps the
# previous one, and so does a file that is far too small (an error page, an empty answer)
fetch() {
  local file=$1 least=$2
  shift 2
  if fresh "$SOURCES/$file"; then return; fi
  log "$file"
  if "$1" "$WORK/$file" "${@:2}" && (($(stat -c %s "$WORK/$file") >= least)); then
    mv "$WORK/$file" "$SOURCES/$file"
  elif [[ -s $SOURCES/$file ]]; then
    echo "WARNING: $file failed, the previous download stays in use" >&2
  else
    echo "WARNING: $file failed, its names are missing" >&2
  fi
}
fetch wikidata-de.csv 4000000 wikidata Q183
fetch wikidata-at.csv 900000 wikidata Q40
fetch wikidata-ch.csv 300000 wikidata Q39
fetch wikidata-li.csv 1000 wikidata Q347
fetch wikidata-lu.csv 30000 wikidata Q32
fetch wikidata-be.csv 250000 wikidata Q31
fetch wikidata-nl.csv 400000 wikidata Q55
fetch de-bw.json 20000000 de-bw
fetch de-sh.json 10000000 de-sh
fetch be-vlg.json 2000000 be-vlg

log "OSM's places of worship"
run osmium tags-filter /data/valhalla/region.osm.pbf nwr/amenity=place_of_worship \
  -o worship.osm.pbf --overwrite
run osmium export worship.osm.pbf -a type,id -f geojsonseq --geometry-types=point,polygon \
  -o worship.geojsonseq --overwrite
node "$ROOT/scripts/data/worship-names.ts" "$WORK/worship.geojsonseq" "$SOURCES" >"$WORK/names.jsonl"

# far fewer names (a source that changed its format) keep the last result
names="$(wc -l <"$WORK/names.jsonl")"
if [[ -s $OUT/names.jsonl && ${WORSHIP_ALLOW_SHRINK:-0} != 1 ]]; then
  before="$(wc -l <"$OUT/names.jsonl")"
  if ((names * 10 < before * 8)); then
    echo "only $names names, $before before (< 80 %): kept the previous ones (WORSHIP_ALLOW_SHRINK=1)" >&2
    exit 1
  fi
fi
mv "$WORK/names.jsonl" "$OUT/names.jsonl"
rm -rf "$WORK"
log "$names names: $OUT/names.jsonl"
