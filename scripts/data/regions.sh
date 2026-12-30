# shellcheck shell=bash
# Region shared by the data scripts.
#
# To add a country, add a line here, run `node scripts/data/region-clients.ts` and
# `node scripts/data/transit-credits.ts` (the values new apps start with, tests compare them)
# and update the data (docs/research/2026-12-expansion-audit.md#how-to-add-a-country).
# Everything else follows from the table below: the map's box, the downloads,
# the offline regions and data/tiles/region.json, which tells the apps and the places service.
# The country's traffic feeds start with it too, its timetables don't (TIMETABLES below).
# In import order.
SERVED="
de
nl
be
lu
at
ch
li
fr
mc
dk
cz
si
ad
al
am
ba
bg
cy
ee
es
fi
fo
gb
ge
gg
gi
gr
hr
hu
ie
im
is
it
je
lt
lv
md
me
mk
mt
no
pl
pt
ro
rs
se
sk
sm
tr
va
xk
"
# The served countries whose timetables (transit-feeds.jsonl) the daily import takes. A list of its
# own, because every feed makes every trip search slower, also the ones elsewhere: add countries
# one after the other (docs/rollout-europe.md#timetables), then run transit-credits.ts and add
# them to TIMETABLES in the apps (transit/coverage.ts, TransitCoverage.kt).
# "eu" is one of them: the coaches across borders (FlixBus, BlaBlaCar Bus), in all of Europe. They
# come in with the first import after it is added here.
# TRANSIT_COUNTRIES="de fr" previews another set.
TIMETABLES="de nl be lu at ch li cz fr eu sk si hr rs al lv is fi no se ie es pt it pl dk lt bg cy hu ee gr mc ro gb"
# Every country of Europe that Geofabrik and Photon have, one per line:
#
#   ISO code | OSM relation | Geofabrik extract | Photon dump | west,south,east,north[;islands]
#
# - The relation is the complete admin_level=2 one, for Valhalla's admins.sqlite (e.g. NL
#   2323309, not the European part 47796). XK is OSM's (and Overture's) code for Kosovo.
# - Extracts and dumps are below /europe/ of their servers, which spell some names differently. One
#   from another folder has it in front: asia/armenia. Several extracts have a comma between them:
#   Geofabrik keeps the Canaries apart from Spain, in africa/.
#   One can serve several countries (Italy's has San Marino and the Vatican, Spain's Gibraltar):
#   it is on each one's row and imported once. Ireland's extract has Northern Ireland too.
# - The box is the land in Europe, rounded out to 0.1°. Islands far from it have boxes of their own
#   after a semicolon (the Canaries, the Azores, Madeira with the Selvagens, Svalbard with
#   Bjørnøya): one box around everything would add half an ocean, the Sahara and Arctic Russia,
#   9.9 GB of map and terrain instead of 1.0 (docs/rollout-europe.md#remote-islands). Left out is
#   what the extracts don't have, French and Dutch overseas territories, and Rockall.
# - Not here: Kaliningrad (Photon has it only in the 1.5 GB dump of all of Russia, and its border
#   relation is Russia's). Azerbaijan. Belarus, Türkiye and Georgia are on both servers' Europe
#   pages, Armenia is on their Asia pages.
#
# Checked on 2026-12-23 (Armenia 2026-12-25) against Overpass, Geofabrik's index and the dumps themselves.
# scripts/data/test/regions.test.ts checks the table.
EUROPE_TABLE="
ad 9407    andorra                      andorra                   1.4,42.4,1.8,42.7
al 53292   albania                      albania                   19.2,39.6,21.1,42.7
am 364066  asia/armenia                 asia/armenia              43.4,38.8,46.7,41.4
at 16239   austria                      austria                   9.5,46.3,17.2,49.1
ba 2528142 bosnia-herzegovina           bosnia-herzegovina        15.7,42.5,19.7,45.3
be 52411   belgium                      belgium                   2.5,49.4,6.5,51.6
bg 186382  bulgaria                     bulgaria                  22.3,41.2,28.7,44.3
by 59065   belarus                      belarus                   23.1,51.2,32.8,56.2
ch 51701   switzerland                  switzerland-liechtenstein 5.9,45.8,10.5,47.9
cy 307787  cyprus                       cyprus                    32.2,34.5,34.7,35.8
cz 51684   czech-republic               czech-republic            12.0,48.5,18.9,51.1
de 51477   germany                      germany                   5.8,47.2,15.1,55.1
dk 50046   denmark                      denmark                   8.0,54.5,15.3,57.8
ee 79510   estonia                      baltics                   21.7,57.5,28.3,59.9
es 1311341 spain,africa/canary-islands  spain                     -9.4,35.2,4.4,43.9;-18.2,27.6,-13.3,29.5
fi 54224   finland                      finland                   19.1,59.5,31.6,70.1
fo 52939   faroe-islands                iceland-faroe             -7.7,61.3,-6.2,62.4
fr 2202162 france                       france-monacco            -5.2,41.3,9.6,51.1
gb 62149   united-kingdom               british-islands           -8.7,49.8,1.8,60.9
ge 28699   georgia                      georgia                   39.9,41.0,46.8,43.6
gg 270009  guernsey-jersey              british-islands           -2.7,49.4,-2.1,49.8
gi 1278736 spain                        spain                     -5.4,36.1,-5.3,36.2
gr 192307  greece                       greece                    19.3,34.7,29.7,41.8
hr 214885  croatia                      croatia                   13.4,42.3,19.5,46.6
hu 21335   hungary                      hungary                   16.1,45.7,22.9,48.6
ie 62273   ireland-and-northern-ireland ireland                   -10.7,51.4,-5.9,55.5
im 62269   isle-of-man                  british-islands           -4.9,54.0,-4.3,54.5
is 299133  iceland                      iceland-faroe             -24.6,63.2,-13.4,66.6
it 365331  italy                        italy                     6.6,35.4,18.6,47.1
je 367988  guernsey-jersey              british-islands           -2.3,49.0,-1.9,49.3
li 1155955 liechtenstein                switzerland-liechtenstein 9.4,47.0,9.7,47.3
lt 72596   lithuania                    baltics                   20.9,53.8,26.9,56.5
lu 2171347 luxembourg                   luxemburg                 5.7,49.4,6.6,50.2
lv 72594   latvia                       baltics                   20.9,55.6,28.3,58.1
mc 1124039 monaco                       france-monacco            7.4,43.7,7.5,43.8
md 58974   moldova                      moldova                   26.6,45.4,30.2,48.5
me 53296   montenegro                   montenegro                18.4,41.8,20.4,43.6
mk 53293   macedonia                    macedonia                 20.4,40.8,23.1,42.4
mt 365307  malta                        malta                     14.1,35.7,14.6,36.1
nl 2323309 netherlands                  netherlands               3.3,50.7,7.3,53.6
no 2978650 norway                       norway                    4.4,57.9,31.2,71.2;10.4,74.3,33.6,80.9
pl 49715   poland                       poland                    14.1,48.9,24.2,54.9
pt 295480  portugal                     portugal                  -9.6,36.9,-6.1,42.2;-31.3,36.9,-24.7,39.8;-17.3,30.0,-15.8,33.2
ro 90689   romania                      romania                   20.2,43.6,29.8,48.3
rs 1741311 serbia                       serbia                    18.8,42.2,23.1,46.2
se 52822   sweden                       sweden                    10.9,55.3,24.2,69.1
si 218657  slovenia                     slovenia                  13.3,45.4,16.7,46.9
sk 14296   slovakia                     slovakia                  16.8,47.7,22.6,49.7
sm 54624   italy                        italy                     12.4,43.8,12.6,44.0
tr 174737  turkey                       turkey                    25.6,35.8,44.9,42.2
ua 60199   ukraine                      ukraine                   22.1,44.3,40.3,52.4
va 36989   italy                        italy                     12.4,41.9,12.5,42.0
xk 2088990 kosovo                       kosovo                    20.0,41.8,21.8,43.3
"
# Countries at the edge that get the whole map themselves, but not the land and sea around them that
# only their box adds: there the tiles below zoom 10 are left out, and the apps enlarge the coarser
# ones (docs/map-style.md#tiles-left-out). What the other countries' box covers stays whole. It does
# nothing until such a country is served. COARSE_AROUND="" for the whole map everywhere.
COARSE_AROUND="${COARSE_AROUND-tr ge am}"
# Everything the other scripts read. OWM_COUNTRIES="de fr" (or "all") previews another set
# without editing the list, for tests and checks: set it for every script of a build or for none.
# REGION_COUNTRIES="be lu" does the same for a run of .github/workflows/region-data.yml and the
# update that fetches it (region-update.sh), and REGION_BBOX=w,s,e,n takes another box than the
# countries' own. REGION_ISLANDS="w,s,e,n;…" says which islands far from it a published build has
# (generation.json); empty: none, as in every build from before they came.
eval "$(LC_ALL=C awk -v served="${OWM_COUNTRIES:-${REGION_COUNTRIES:-$SERVED}}" -v around="${COARSE_AROUND//$'\n'/ }" '
  function once(list, item) { return index(" " list " ", " " item " ") ? list : list " " item }
  function min(a, b) { return a < b ? a : b }
  function max(a, b) { return a > b ? a : b }
  function path(name) { return name ~ "/" ? name : "europe/" name }
  function boxed(b) { return sprintf("%.1f,%.1f,%.1f,%.1f", b[1], b[2], b[3], b[4]) }
  NF == 5 { table[$1] = $0; every = every " " $1 }
  END {
    n = split(served == "all" ? every : served, codes, /[ \t\n]+/)
    w = s = w2 = s2 = 999; e = north = e2 = n2 = -999
    for (i = 1; i <= n; i++) {
      if (codes[i] == "") continue
      if (!(codes[i] in table) || codes[i] in seen) {
        print "regions.sh: " (codes[i] in seen ? "listed twice" : "not in EUROPE_TABLE") ": " codes[i] | "cat >&2"
        print "false"; exit
      }
      seen[codes[i]]; split(table[codes[i]], c, " ")
      many = split(c[5], boxes, ";"); split(boxes[1], box, ",")
      for (j = 2; j <= many; j++) apart[++islands] = boxes[j]
      iso = iso " " c[1]; relations = relations " " c[2]
      many = split(c[3], names, ",")
      for (j = 1; j <= many; j++) extracts = once(extracts, path(names[j]))
      dumps = once(dumps, path(c[4]))
      w = min(w, box[1] + 0); s = min(s, box[2] + 0); e = max(e, box[3] + 0); north = max(north, box[4] + 0)
      if (index(" " around " ", " " c[1] " ")) {
        # (half a degree more: no edge right at the border)
        own = own sprintf(";%.1f,%.1f,%.1f,%.1f", box[1] - 0.5, box[2] - 0.5, box[3] + 0.5, box[4] + 0.5)
      } else {
        w2 = min(w2, box[1] + 0); s2 = min(s2, box[2] + 0); e2 = max(e2, box[3] + 0); n2 = max(n2, box[4] + 0)
      }
    }
    if (iso == "") { print "regions.sh: no country" | "cat >&2"; print "false"; exit }
    printf "COUNTRY_CODES=(%s) COUNTRY_RELATIONS=(%s)\n", iso, relations
    printf "GEOFABRIK_EXTRACTS=(%s) PHOTON_COUNTRIES=(%s)\n", extracts, dumps
    # west,south,east,north: the full detail rectangle, including the space between countries
    printf "TILES_BBOX=%.1f,%.1f,%.1f,%.1f\n", w, s, e, north
    # the islands outside it, with a semicolon between them
    for (i = 1; i <= islands; i++) {
      split(apart[i], box, ",")
      if (box[1] < w || box[2] < s || box[3] > e || box[4] > north) far = far (far == "" ? "" : ";") boxed(box)
    }
    printf "TILES_ISLANDS=\"%s\"\n", far
    # <the deepest zoom that is whole>:<the areas with every zoom>, for apps/tiles
    adds = w < w2 || s < s2 || e > e2 || north > n2
    if (own != "" && w2 < e2 && adds) printf "COARSE_OUTSIDE=\"10:%.1f,%.1f,%.1f,%.1f%s%s\"\n", w2, s2, e2, n2, own, far == "" ? "" : ";" far
    else print "COARSE_OUTSIDE="
  }' <<<"$EUROPE_TABLE")"
# (another box than the countries' own is wanted whole, and alone)
[[ ${REGION_BBOX:-$TILES_BBOX} == "$TILES_BBOX" ]] || COARSE_OUTSIDE="" TILES_ISLANDS=""
TILES_BBOX="${REGION_BBOX:-$TILES_BBOX}"
if [[ -n ${REGION_ISLANDS+set} && $REGION_ISLANDS != "$TILES_ISLANDS" ]]; then
  [[ -z $COARSE_OUTSIDE ]] ||
    COARSE_OUTSIDE="${COARSE_OUTSIDE%"${TILES_ISLANDS:+;$TILES_ISLANDS}"}${REGION_ISLANDS:+;$REGION_ISLANDS}"
  TILES_ISLANDS="$REGION_ISLANDS"
fi
# All boxes with full detail, the large one first
TILES_BOXES="$TILES_BBOX${TILES_ISLANDS:+;$TILES_ISLANDS}"
if [[ -z ${TRANSIT_COUNTRIES:-} ]]; then
  TRANSIT_COUNTRIES=""
  for code in $TIMETABLES; do
    [[ " ${COUNTRY_CODES[*]} eu " != *" $code "* ]] || TRANSIT_COUNTRIES+="${TRANSIT_COUNTRIES:+ }$code"
  done
  unset code
fi

# offline_regions <offline-regions.tsv>: the rows of the served countries that are on this map (an
# island's isn't in a build from before the islands): id, name, box, and the countries whose whole
# land it is, if any
offline_regions() {
  awk -F'\t' -v served=" ${COUNTRY_CODES[*]} " -v boxes="$TILES_BOXES" '
    function on_map(row, box, all, i, b) {
      split(row, box, ",")
      for (i = split(boxes, all, ";"); i; i--) {
        split(all[i], b, ",")
        if (box[1] + 0 < b[3] + 0 && box[3] + 0 > b[1] + 0 && box[2] + 0 < b[4] + 0 && box[4] + 0 > b[2] + 0) return 1
      }
      return 0
    }
    /^#/ || !NF { next }
    { n = split($4, codes, ","); for (i = 1; i <= n; i++) if (index(served, " " codes[i] " ")) {
        if (on_map($3)) print $1 "\t" $2 "\t" $3 "\t" $5; next } }' "$1"
}

# <code>: the (first) Geofabrik extract of a served country, nothing for another one
country_extract() {
  [[ " ${COUNTRY_CODES[*]} " == *" $1 "* ]] || return 0
  awk -v a="$1" 'NF == 5 && $1 == a { sub(/,.*/, "", $3); print ($3 ~ "/" ? "" : "europe/") $3 }' <<<"$EUROPE_TABLE"
}

# Pairs of countries ("cy-tr") whose ferries no route takes: the routing graph is built without the
# ferry lines from one to the other (closed-ferries.ts). It does nothing until both are served.
# cy-tr: all ferries from Türkiye to Cyprus go to ports in its north. Cyprus' government counts
# entering there as illegal, and without this Athens – Limassol went that way too
# (docs/rollout-europe.md#türkiye). To open them: CLOSED_FERRIES="", then a new graph.
CLOSED_FERRIES="${CLOSED_FERRIES-cy-tr}"
CLOSED_FERRY_PAIRS=() CLOSED_FERRY_EXTRACTS=()
for pair in $CLOSED_FERRIES; do
  if [[ ! $pair =~ ^[a-z]{2}-[a-z]{2}$ || $(awk -v a="${pair%-*}" -v b="${pair#*-}" \
    'NF == 5 && ($1 == a || $1 == b)' <<<"$EUROPE_TABLE" | wc -l) != 2 ]]; then
    echo "regions.sh: CLOSED_FERRIES has no pair of countries in \"$pair\" (as in \"cy-tr\")" >&2
    false
  fi
  [[ " ${COUNTRY_CODES[*]} " == *" ${pair%-*} "* && " ${COUNTRY_CODES[*]} " == *" ${pair#*-} "* ]] || continue
  CLOSED_FERRY_PAIRS+=("$pair")
  # shellcheck disable=SC2034 # download.sh
  CLOSED_FERRY_EXTRACTS+=("$(country_extract "${pair%-*}")" "$(country_extract "${pair#*-}")")
done
unset pair

# Lines that no route may cross: the routing graph is built without the roads and ferries over them
# (closed-lines.ts, docs/hosting.md#closed-areas-and-borders). Search and map have everything.
# OSM doesn't say reliably whether one can cross there, so each entry is a decision that somebody
# has to look at again before every data update. The number is what OSM had at the last look: with
# any other the build stops. An entry does nothing until its (first) country is served.
#
# CLOSED_AREAS, "ge:2": Georgia has two areas that OSM calls a partially recognized state, Abkhazia and
# South Ossetia. The owner decided on 2026-12-25 that no route goes in, out or through.
# CLOSED_BORDERS, "am-az:3": no road from Armenia to Azerbaijan, nor into its three enclaves in
# Armenia. "am-az:3:trunk:1": but roads of this class and above run through the enclaves, which one
# of them has: the M2, Armenia's main road to the south (the owner's decision of 2026-12-25).
# To open one: take it out, then a new graph.
CLOSED_AREAS="${CLOSED_AREAS-ge:2}"
CLOSED_BORDERS="${CLOSED_BORDERS-am-az:3:trunk:1 am-tr:0}"
CLOSED_LINES=()
for line in $CLOSED_AREAS $CLOSED_BORDERS; do
  form='^[a-z]{2}:[1-9][0-9]*$' name=CLOSED_AREAS
  [[ " $CLOSED_AREAS " == *" $line "* ]] || form='^[a-z]{2}-[a-z]{2}:[0-9]+(:[a-z]+:[0-9]+)?$' name=CLOSED_BORDERS
  code=${line:0:2}
  if [[ ! $line =~ $form || $(awk -v a="$code" 'NF == 5 && $1 == a' <<<"$EUROPE_TABLE" | wc -l) != 1 ]]; then
    echo "regions.sh: $name can't be \"$line\" (as in \"ge:2\" for an area, \"am-az:3\" or \"am-az:3:trunk:1\" for a border)" >&2
    false
  fi
  # shellcheck disable=SC2034 # download.sh
  [[ " ${COUNTRY_CODES[*]} " != *" $code "* ]] || CLOSED_LINES+=("$line")
done
unset line form name code
# What the graph's OSM data was made without: a graph is only built from data with today's settings.
CLOSED_STAMP="${CLOSED_FERRY_PAIRS[*]}${CLOSED_LINES[*]:+ ${CLOSED_LINES[*]}}"
CLOSED_STAMP="${CLOSED_STAMP# }"

# The Overture places use the same list of ISO codes, in upper case.
# shellcheck disable=SC2034 # read by build-overture.sh after sourcing this file
OVERTURE_COUNTRIES=("${COUNTRY_CODES[@]^^}")
# Sum of straight-line legs for cars, trucks and motorcycles, for any set of countries (Lisbon
# to Helsinki: 3,360 km). The router's lower bounds make these fast (build-routing.sh, ADR 0023);
# without them valhalla-limits.sh stops at 1,500 km.
# shellcheck disable=SC2034 # valhalla-limits.sh, region-clients.ts and region_json
ROAD_ROUTE_LIMIT_M=5000000
# Opt-in, off by default: TILES_REGION=<GeoJSON Polygon/MultiPolygon file> makes the basemap
# and terrain extracts (download.sh tiles, download-terrain.sh) follow that outline instead
# of the boxes, e.g. DE, NL, BE and LU + 10 km: basemap 9.4 → 7.6 GB, terrain 1.5 → 1.1 GB.
# Beyond the outline only the zoom 0–8 world overview remains (less detail across the
# border), so keep the bbox unless disk is really short.
TILES_REGION="${TILES_REGION:-}"
[[ -z $TILES_REGION ]] || COARSE_OUTSIDE=""
# coarser_tiles_shown <web app>: whether an archive with left-out tiles may be made. Web apps from
# before 25 December 2026 show an error in their place, so the one that runs has to say that it
# knows them (apps/web/public/coarser-tile.txt). None runs: the next one is this checkout's.
# swap-staged.sh asks again before it puts one into service.
coarser_tiles_shown() {
  [[ -n $COARSE_OUTSIDE ]] || return 0
  local answer code=0
  answer="$(curl -fsS --max-time 20 "$1/coarser-tile.txt" 2>/dev/null)" || code=$?
  [[ $code != 7 && $answer != owm:coarser ]] || return 0 # 7: nothing listens there
  echo "the web app at $1 can't show a map with tiles left out around ${COARSE_AROUND//$'\n'/ }: deploy a newer version first, name the right one (WEB_URL), or make the whole map (COARSE_AROUND=\"\")" >&2
  return 1
}
# pmtiles extract area arguments for the above. It takes one box or a file with an outline: with
# islands the boxes are written into one. Needs DATA.
tiles_area() {
  if [[ -n $TILES_REGION ]]; then
    [[ -s $TILES_REGION ]] || { echo "TILES_REGION: no file $TILES_REGION" >&2; return 1; }
    echo "--region=$TILES_REGION"
  elif [[ -n $TILES_ISLANDS ]]; then
    local file="$DATA/bin/tiles-area.geojson" tmp
    mkdir -p "$DATA/bin" && tmp="$(mktemp "$file.XXXXXX")" &&
      LC_ALL=C awk -v RS=';' -F, 'BEGIN { printf "{\"type\":\"MultiPolygon\",\"coordinates\":[" }
        { $4 += 0
          printf "%s[[[%s,%s],[%s,%s],[%s,%s],[%s,%s],[%s,%s]]]", (NR > 1 ? "," : ""), $1, $2, $3, $2, $3, $4, $1, $4, $1, $2 }
        END { print "]}" }' <<<"$TILES_BOXES" >"$tmp" && mv "$tmp" "$file" || return 1
    echo "--region=$file"
  else
    echo "--bbox=$TILES_BBOX"
  fi
}
# What tiles_area covers, to say it and to compare it with another run's
tiles_area_name() { echo "${TILES_REGION:-$TILES_BOXES}"; }
# region_json <version>: what the apps and the places service need to know about the region
# (packages/shared/src/served-region.ts), served as /tiles/region.json. download.sh writes it
# after the tiles. For tiles from before December 2026, in the checkout:
#   (. scripts/data/regions.sh; region_json 20261208 > data/tiles/region.json)
region_json() {
  local list
  printf -v list '"%s",' "${COUNTRY_CODES[@]}"
  printf '{"format":1,"version":"%s","countries":[%s],"bounds":[%s],"islands":[%s],"roadLimitM":%d}\n' \
    "$1" "${list%,}" "$TILES_BBOX" "${TILES_ISLANDS:+[${TILES_ISLANDS//;/],[}]}" "$ROAD_ROUTE_LIMIT_M"
}
# lean_pmtiles <command> <arguments…>: `pmtiles` in less memory, for region-update.sh's MemoryMax=2G
# (docs/rollout-europe.md). Needs DATA (data/bin/pmtiles).
# - Go lets the heap double before it cleans up: `extract` took more than 2 GB for the 49 countries'
#   box, only to say how large it gets. With these two it peaks at 1.8 GB (1.81 for the 51's). They are no hard limit:
#   a larger box takes more, and longer.
# - `convert` first writes all tile contents to a temporary file, in /tmp unless told otherwise.
#   Where that is a tmpfs, the file is memory too and counts against the limit. So it goes into a
#   folder next to the input, <input>.convert. The next run clears what a killed one left there.
lean_pmtiles() {
  local command=$1 scratch="" code=0
  shift
  if [[ $command == convert ]]; then
    scratch="${1:?}.convert"
    { rm -rf "$scratch" && mkdir "$scratch"; } || return 1
    set -- "$@" --tmpdir="$scratch"
  fi
  GOMEMLIMIT="${GOMEMLIMIT:-1500MiB}" GOGC="${GOGC:-50}" "$DATA/bin/pmtiles" "$command" "$@" || code=$?
  [[ -z $scratch ]] || rm -rf "$scratch"
  return "$code"
}
# drop_built_shields <folder>: the road shields' tiles that build-shields.sh keeps there until they
# are packed. For whoever deletes the basemap they were built from, before that. Not under a build that
# is packing them. One that still reads the basemap has it open and can finish without the file.
drop_built_shields() {
  [[ -d $1/.shields-built ]] || return 0
  (
    exec 7<"$1"
    flock -n 7 || { echo "a build of the road shields is running in $1" >&2; exit 1; }
    rm -rf "$1/.shields-built"
  )
}
# extract_size <pmtiles extract arguments…>: how large that extract gets, "9.4 GB" (SI units), by
# a dry run, which reads only the archive's directories. Needs DATA (data/bin/pmtiles).
extract_size() {
  local out size
  out="$(lean_pmtiles extract "$@" --dry-run 2>&1)" || { echo "$out" >&2; return 1; }
  # "… for an archive size of 9.4 GB"
  size="$(tr '\r' '\n' <<<"$out" | sed -n 's/.*for an archive size of \([0-9.]*\) \([kMGT]\{0,1\}B\).*/\1 \2/p' | tail -n 1)"
  [[ -n $size ]] || { echo "pmtiles extract --dry-run printed no archive size:" >&2; echo "$out" >&2; return 1; }
  echo "$size"
}
# si_bytes "9.4 GB": 9400000000
si_bytes() {
  awk -v n="${1% *}" -v u="${1#* }" 'BEGIN {
    m["B"] = 1; m["kB"] = 1e3; m["MB"] = 1e6; m["GB"] = 1e9; m["TB"] = 1e12; printf "%.0f", n * m[u] }'
}
# extract_fits <dir> <pmtiles extract arguments…>: only with EXTRACT_RESERVE_GB set
# (remote-build.sh's tiles phase on the serve host): the extract must fit into <dir>'s free disk
# with EXTRACT_RESERVE_GB left over (+5 %: the size is rounded and leaves out the archive's
# header and directories). EXTRACT_COPY_PERCENT: a rewritten copy that lies next to the extract
# for a while, in percent of it. EXTRACT_HAVE: a file that is a part of it already.
# EXTRACT_FREED: bytes that will be deleted before it starts. Needs DATA
# (data/bin/pmtiles).
extract_fits() {
  [[ -n ${EXTRACT_RESERVE_GB:-} ]] || return 0
  local dir=$1 size bytes avail
  shift
  size="$(extract_size "$@")" || return 1
  # (+5 %, see above)
  bytes=$(($(si_bytes "$size") * 105 / 100))
  bytes=$((bytes * (100 + ${EXTRACT_COPY_PERCENT:-0}) / 100))
  avail=$(($(df -B1 --output=avail "$dir" | tail -n 1) + ${EXTRACT_FREED:-0}))
  [[ ! -f ${EXTRACT_HAVE:-} ]] || bytes=$((bytes - $(stat -c %s "$EXTRACT_HAVE")))
  echo "==> disk: the extract is $size${EXTRACT_COPY_PERCENT:+ (+$EXTRACT_COPY_PERCENT % while it is rewritten)}, $((avail / 1024 ** 3)) GB free in $dir${EXTRACT_FREED:+ after the deletion} (keeping $EXTRACT_RESERVE_GB GB)"
  if ((bytes + EXTRACT_RESERVE_GB * 1024 ** 3 > avail)); then
    echo "not enough disk for it: delete e.g. data/valhalla-old or an old *.failed, or lower EXTRACT_RESERVE_GB (DISK_MARGIN_GB)" >&2
    return 1
  fi
}
