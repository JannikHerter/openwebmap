#!/usr/bin/env bash
# Downloads an official address register and writes it in the judge's form: lon, lat, number, street, place,
# municipality, postcode, and the post's town where it says one, exactly and in shorter forms, with tabs between and | between spellings. Sources and
# licences: docs/data-sources/addresses.md.
#
#   truth.sh <region> <out.tsv> [<folder for downloads>]      regions: see the case below
#
# DUCKDB: the program (scripts/data/duckdb.sh installs it).
set -euo pipefail
region=$1 out=$2 raw=${3:-$(mktemp -d)}/$1
mkdir -p "$raw"
DUCKDB=${DUCKDB:-duckdb}
OVERTURE=${OVERTURE:-2026-12-16.0}
get() { [[ -s $raw/$2 ]] || curl -fsSL --retry 5 --retry-all-errors --connect-timeout 30 -o "$raw/$2" "$1"; }
sql() { "$DUCKDB" -no-agent -c "SET memory_limit='4GB'; SET preserve_insertion_order=false; INSTALL spatial; LOAD spatial; COPY ($1) TO '$out' (DELIMITER '\t', HEADER false, QUOTE '');"; }
# a point of the register's grid, as longitude and latitude
wgs() { echo "ST_Transform(ST_Point($1), '$2', 'EPSG:4326', always_xy := true)"; }
# several spellings as one text, without the empty ones
names() { local IFS=,; echo "array_to_string(list_distinct(list_filter([$*], lambda x: x IS NOT NULL AND trim(x) <> '')), '|')"; }
# "Cuesmes (7033)", "Liège_": the Belgian register tells post offices of one name apart
post() { echo "regexp_replace(replace($1, '/', '|'), '(\s*\([^)]*\)|_)\$', '')"; }
csv() { echo "read_csv('$1', delim='$2', header=$3, all_varchar=true, quote='\"', ignore_errors=true, union_by_name=true)"; }

overture() { # a country's addresses as Overture hands them on (https://docs.overturemaps.org/guides/addresses/), as a.parquet; $2: which, $3: also those without a street
  [[ -s $raw/a.parquet ]] || "$DUCKDB" -no-agent -c "INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET memory_limit='4GB';
    COPY (SELECT DISTINCT bbox.xmin lon, bbox.ymin lat, street, number, postcode, address_levels[-1].value place, address_levels[-2].value above, postal_city post, len(address_levels) levels
      FROM read_parquet('s3://overturemaps-us-west-2/release/$OVERTURE/theme=addresses/type=address/*')
      WHERE country = '$1' AND (street <> '' OR ${3:-false}) AND number <> '' AND ${2:-true}) TO '$raw/a.parquet'"
}
hauskoordinaten() { # the German states' common format, without a header; the coordinates' zone, the postcode, the municipality, the village
  local f="read_csv('$1', delim=';', header=false, all_varchar=true, quote='', ignore_errors=true, null_padding=true)"
  sql "WITH a AS (SELECT *, replace(column18, ',', '.')::DOUBLE e, replace(column19, ',', '.')::DOUBLE n FROM $f
      WHERE column02 IN ('A', 'B') AND column14 <> 'Pseudostraße' AND regexp_matches(trim(column15), '^[0-9]{1,5}\$')),
    p AS (SELECT *, $(wgs "CASE WHEN e > 1e7 THEN e % 1e6 ELSE e END, n" "EPSG:$2") g FROM a)
    SELECT ST_X(g), ST_Y(g), ltrim(trim(column15), '0') || lower(trim(coalesce(column16, ''))),
      $(names column14 "regexp_replace(column14, '\s*\([^)]*\)\$', '')"),
      $(names "${5:-regexp_replace(column12, '\s*\([^)]*\)\$', '')}"),
      $(names "${4:-column10}" "regexp_replace(${4:-column10}, '^(Stadt|Gemeinde) |,.*\$|\s*\([^)]*\)\$', '', 'g')"),
      $3, ${6:-''} FROM p"
}

case $region in
  lu)
    url=$(curl -fsS "https://data.public.lu/api/1/datasets/adresses-georeferencees-bd-adresses/" |
      jq -r '.resources[] | select(.title == "addresses.csv") | .url')
    get "$url" lu.csv
    sql "SELECT lon_wgs84, lat_wgs84, numero, rue, localite, commune, code_postal, localite FROM $(csv "$raw/lu.csv" ';' true)
      WHERE numero <> '' AND rue <> ''" ;;
  be-wal | be-bru | be-vlg)
    get "https://opendata.bosa.be/download/best/openaddress-${region/-/}.zip" be.zip
    unzip -qo "$raw/be.zip" -d "$raw"
    sql "SELECT DISTINCT \"EPSG:4326_lon\", \"EPSG:4326_lat\", house_number,
        $(names "regexp_replace(streetname_fr, '\s*\([^)]*\)\$', '')" "regexp_replace(streetname_nl, '\s*\([^)]*\)\$', '')" "regexp_replace(streetname_de, '\s*\([^)]*\)\$', '')"),
        $(names "$(post postname_fr)" "$(post postname_nl)"),
        $(names municipality_name_fr municipality_name_nl municipality_name_de), postcode,
        $(names "$(post postname_fr)" "$(post postname_nl)")
      FROM $(csv "$raw/openaddress-${region/-/}.csv" , true) WHERE status = 'current' AND house_number <> ''" ;;
  de-nw)
    if get https://www.opengeodata.nrw.de/produkte/geobasis/lk/akt/gebref_txt/gebref_EPSG25832_ASCII.zip nw.zip; then
      unzip -qo "$raw/nw.zip" -d "$raw"
      hauskoordinaten "$raw/gebref.txt" 25832 "''"
    else # the state's servers don't answer GitHub's runners; Overture's copy lacks 0.25 % of it (docs/data-sources/addresses.md)
      overture DE "address_levels[1].value = 'NW' AND bbox.xmin BETWEEN 5.8 AND 9.5 AND bbox.ymin BETWEEN 50.3 AND 52.6"
      sql "SELECT lon, lat, lower(number), $(names street "regexp_replace(street, '\s*\([^)]*\)\$', '')"), '',
        $(names place "regexp_replace(place, '^(Stadt|Gemeinde) |,.*\$|\s*\([^)]*\)\$', '', 'g')"), ''
        FROM '$raw/a.parquet' WHERE regexp_matches(number, '^1?[0-9]{1,3}[^0-9]*\$')"
    fi ;;
  de-he | de-hh | de-mv | de-ni | de-sh | de-sl | de-th) # as Overture hands them on: street and municipality
    overture DE "address_levels[1].value = '$(tr a-z A-Z <<< "${region#de-}")'"
    sql "SELECT lon, lat, lower(number), $(names street "regexp_replace(street, '\s*\([^)]*\)\$', '')"), '',
      $(names place "regexp_replace(place, '^(Stadt|Gemeinde) |,.*\$|\s*\([^)]*\)\$', '', 'g')"), coalesce(postcode, '')
      FROM '$raw/a.parquet' WHERE regexp_matches(number, '^[0-9]{1,4}[^0-9]*\$')" ;;
  de-rp)
    get https://geobasis-rlp.de/data/hk/current/zip/HAUSKOORDINATEN_RP.zip rp.zip
    unzip -qo "$raw/rp.zip" -d "$raw"
    hauskoordinaten "$raw/HAUSKOORDINATEN_RP_hk.csv" 25832 "''" ;;
  de-st) # says the village only behind a street that its municipality has twice: "Bergstraße (Rübeland)"
    get https://www.lvermgeo.sachsen-anhalt.de/datei/anzeigen/id/258997,501/gebaeudereferenzen.zip st.zip
    unzip -p "$raw/st.zip" '*adressen-st*.txt' > "$raw/st.txt"
    hauskoordinaten "$raw/st.txt" 25832 "''" column10 "regexp_extract(column14, '\(([^)]*[a-z][^)]*)\)\$', 1)" ;;
  de-bb) # as OpenAddresses keeps it: the state hands it out only through a shop, for nothing
    get https://data.openaddresses.io/cache/uploads/jeffdefacto/2026-08-04-8nmor/adressen-bb.txt.zip bb.zip
    unzip -p "$raw/bb.zip" adressen-bb.txt | tail -n +2 > "$raw/bb.txt"
    hauskoordinaten "$raw/bb.txt" 25833 "coalesce(column20, '')" "" "" "trim(concat_ws(' ', column21, column22))" ;; # "Brandenburg", "an der Havel"
  de-bw)
    get https://opengeodata.lgl-bw.de/data/hk/hk_bw.zip bw.zip
    unzip -qo "$raw/bw.zip" adressen-bw.txt -d "$raw"
    hauskoordinaten "$raw/adressen-bw.txt" 25832 "coalesce(column20, '')" ;;
  de-sn)
    get https://geocloud.landesvermessung.sachsen.de/public.php/dav/files/B3HnXbDDgAkw69a/hk_sn_ascii.zip sn.zip
    unzip -p "$raw/sn.zip" '*adressen*.txt' > "$raw/sn.txt"
    hauskoordinaten "$raw/sn.txt" 25833 "coalesce(column20, '')" ;;
  de-be) # (its municipalities are boroughs)
    get https://gdi.berlin.de/data/adressen_berlin/atom/HKO_EPSG25833.zip be.zip
    unzip -p "$raw/be.zip" '*adressen-be.txt' > "$raw/be.txt"
    hauskoordinaten "$raw/be.txt" 25833 "coalesce(column20, '')" "'Berlin'" ;;
  ch | li)
    name=amtliches-gebaeudeadressverzeichnis
    get "https://data.geo.admin.ch/ch.swisstopo.$name/${name}_$region/${name}_${region}_2056.csv.zip" ch.zip
    unzip -p "$raw/ch.zip" '*.csv' > "$raw/ch.csv"
    # "9493 Mauren FL", "8400 Winterthur": the post's town, with the canton where two have one name
    sql "WITH a AS (SELECT *, regexp_replace(ZIP_LABEL, '^[0-9]+ ', '') town,
          $(wgs 'ADR_EASTING::DOUBLE, ADR_NORTHING::DOUBLE' EPSG:2056) p
        FROM $(csv "$raw/ch.csv" ';' true) WHERE ADR_STATUS = 'real' AND ADR_NUMBER <> '' AND ADR_NUMBER NOT LIKE '%.%')
      SELECT ST_X(p), ST_Y(p), ADR_NUMBER, $(names "replace(STN_LABEL, ' / ', '|')"),
        $(names town "regexp_replace(town, ' [A-Z]{2}\$', '')"), $(names COM_NAME "regexp_replace(COM_NAME, ' \([A-Z]{2}\)\$', '')"),
        regexp_extract(ZIP_LABEL, '^[0-9]+'), town FROM a" ;;
  at)
    get https://data.bev.gv.at/download/Adressregister/Adresse_Relationale_Tabellen_Stichtagsdaten.zip at.zip
    unzip -qo "$raw/at.zip" -d "$raw"
    # "Welten, Hauptstraße" is the street of a village, whose name alone is no street; "Graz,12.Bez.:Andritz" a district of a city
    sql "WITH a AS (SELECT a.*, coalesce(nullif(s.STRASSENNAME, ''), o.ORTSNAME) street, o.ORTSNAME, g.GEMEINDENAME,
          CASE EPSG WHEN '31254' THEN $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31254) WHEN '31255' THEN $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31255)
            ELSE $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31256) END p
        FROM $(csv "$raw/ADRESSE.csv" ';' true) a LEFT JOIN $(csv "$raw/STRASSE.csv" ';' true) s USING (SKZ)
        JOIN $(csv "$raw/GEMEINDE.csv" ';' true) g ON a.GKZ = g.GKZ
        LEFT JOIN $(csv "$raw/ORTSCHAFT.csv" ';' true) o ON a.GKZ = o.GKZ AND a.OKZ = o.OKZ
        WHERE GNRADRESSE <> '1' AND regexp_matches(HNR_ADR_ZUSAMMEN, '^[0-9]') AND RW <> '')
      SELECT ST_X(p), ST_Y(p), HNR_ADR_ZUSAMMEN,
        $(names street "regexp_replace(street, '^[^,]*, *', '')" "regexp_replace(street, '\s*\([^)]*\)\$', '')"),
        $(names "regexp_replace(ORTSNAME, '^[^,]*,([0-9]+\.Bez\.:)?', '')"), GEMEINDENAME, PLZ FROM a" ;;
  cz)
    get https://vdp.cuzk.cz/vymenny_format/csv/20261130_OB_ADR_csv.zip cz.zip
    unzip -p "$raw/cz.zip" '*.csv' | iconv -f cp1250 -t utf-8 | awk 'NR == 1 || !/^Kód ADM/' > "$raw/cz.csv"
    # Czech addresses have a number of the village and often one of the street: 123/4a. A village without street
    # names has only the first, and its own name takes the street's place
    sql "WITH a AS (SELECT *, \"Číslo domovní\" d, nullif(\"Číslo orientační\" || coalesce(\"Znak čísla orientačního\", ''), '') o,
          $(wgs '-"Souřadnice Y"::DOUBLE, -"Souřadnice X"::DOUBLE' EPSG:5514) p
        FROM $(csv "$raw/cz.csv" ';' true) WHERE \"Souřadnice Y\" <> '')
      SELECT ST_X(p), ST_Y(p), CASE WHEN o IS NULL THEN d ELSE d || '/' || o || '|' || o || '|' || d END,
        coalesce(nullif(\"Název ulice\", ''), \"Název části obce\"),
        $(names '"Název části obce"'), $(names '"Název obce"'), PSČ FROM a" ;;
  fr-*)
    for d in ${region#fr-}; do get "https://adresse.data.gouv.fr/data/ban/adresses/latest/csv/adresses-$d.csv.gz" "$d.csv.gz"; done
    sql "SELECT lon, lat, numero || coalesce(rep, ''), nom_voie,
        $(names nom_ancienne_commune nom_commune), $(names nom_commune "regexp_replace(nom_commune, ' [0-9]+er? Arrondissement', '')"), code_postal, libelle_acheminement
      FROM $(csv "$raw/*.csv.gz" ';' true) WHERE numero NOT IN ('', '0') AND nom_voie <> ''" ;;
  nl | dk | si)
    overture "${region^^}"
    case $region in
      si) # "Prapreče - del": the part of a village that is in this municipality; "Ljubljana - Polje", "Koper - Capodistria": post offices
        sql "SELECT lon, lat, number, street, regexp_replace(place, ' - del\$', ''), above, postcode,
          coalesce(post, ''), coalesce(regexp_replace(post, ' - .*', ''), '') FROM '$raw/a.parquet'" ;;
      dk) # the post's town, and that without its district ("Esbjerg Ø"); it doesn't say the municipality
        sql "SELECT lon, lat, number, street, $(names place "regexp_replace(place, ' (K|C|[NS]?[VØ]|[NS])\$', '')"), '', postcode, place FROM '$raw/a.parquet'" ;;
      nl) # its municipalities are the land register's areas
        get "https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/gemeentegebied/items?f=json&limit=500" nl.json
        sql "WITH m AS (SELECT naam, geom FROM ST_Read('$raw/nl.json'))
          SELECT lon, lat, number, street, place, coalesce(naam, ''), postcode, place FROM '$raw/a.parquet' LEFT JOIN m ON ST_Contains(geom, ST_Point(lon, lat))" ;;
    esac ;;
  hr) # the place is the settlement; it doesn't say the municipality
    overture HR
    sql "SELECT lon, lat, lower(number), street, place, '', coalesce(postcode, '') FROM '$raw/a.parquet'" ;;
  sk) # numbers as in Czechia, 2627/20: of the municipality and of the street. A village without street names has only the first, and its own
    # name takes the street's place. "Bratislava-Petržalka", "Košice-Juh": districts of the two cities that have some
    overture SK true true
    sql "WITH a AS (SELECT *, if(levels > 2, above, place) town FROM '$raw/a.parquet')
      SELECT lon, lat, CASE WHEN number LIKE '%/%' THEN number || '|' || split_part(number, '/', 2) || '|' || split_part(number, '/', 1) ELSE number END,
        coalesce(nullif(street, ''), regexp_replace(place, '^(Bratislava|Košice)-', '')),
        $(names place "regexp_replace(place, '^(Bratislava|Košice)-', '')"),
        $(names town "regexp_extract(town, '^(Bratislava|Košice)-', 1)"), coalesce(postcode, '') FROM a" ;;
  *) echo "no register for $region" >&2; exit 2 ;;
esac
wc -l "$out"
