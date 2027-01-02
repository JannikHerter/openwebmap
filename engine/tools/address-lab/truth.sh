#!/usr/bin/env bash
# Downloads an official address register and writes it in the judge's form: lon, lat, number, street, place,
# municipality, postcode, with tabs between and | between spellings. Sources and licences:
# docs/data-sources/addresses.md.
#
#   truth.sh <region> <out.tsv> [<folder for downloads>]      regions: see the case below
#
# DUCKDB: the program (scripts/data/duckdb.sh installs it).
set -euo pipefail
region=$1 out=$2 raw=${3:-$(mktemp -d)}/$1
mkdir -p "$raw"
DUCKDB=${DUCKDB:-duckdb}
get() { [[ -s $raw/$2 ]] || curl -fsSL --retry 5 --retry-all-errors --connect-timeout 30 -o "$raw/$2" "$1"; }
sql() { "$DUCKDB" -no-agent -c "SET memory_limit='4GB'; SET preserve_insertion_order=false; INSTALL spatial; LOAD spatial; COPY ($1) TO '$out' (DELIMITER '\t', HEADER false, QUOTE '');"; }
# a point of the register's grid, as longitude and latitude
wgs() { echo "ST_Transform(ST_Point($1), '$2', 'EPSG:4326', always_xy := true)"; }
# several spellings as one text, without the empty ones
names() { local IFS=,; echo "array_to_string(list_distinct(list_filter([$*], lambda x: x IS NOT NULL AND trim(x) <> '')), '|')"; }
# "Cuesmes (7033)", "Liège_": the Belgian register tells post offices of one name apart
post() { echo "regexp_replace(replace($1, '/', '|'), '(\s*\([^)]*\)|_)\$', '')"; }
csv() { echo "read_csv('$1', delim='$2', header=$3, all_varchar=true, quote='\"', ignore_errors=true, union_by_name=true)"; }

hauskoordinaten() { # the German states' common format, without a header; the coordinates' zone
  local f="read_csv('$1', delim=';', header=false, all_varchar=true, quote='', ignore_errors=true, null_padding=true)"
  sql "WITH a AS (SELECT *, replace(column18, ',', '.')::DOUBLE e, replace(column19, ',', '.')::DOUBLE n FROM $f
      WHERE column02 IN ('A', 'B') AND column14 <> 'Pseudostraße' AND regexp_matches(trim(column15), '^[0-9]{1,5}\$')),
    p AS (SELECT *, $(wgs "CASE WHEN e > 1e7 THEN e % 1e6 ELSE e END, n" "EPSG:$2") g FROM a)
    SELECT ST_X(g), ST_Y(g), ltrim(trim(column15), '0') || lower(trim(coalesce(column16, ''))),
      $(names column14 "regexp_replace(column14, '\s*\([^)]*\)\$', '')"),
      $(names "regexp_replace(column12, '\s*\([^)]*\)\$', '')"),
      $(names column10 "regexp_replace(column10, '^(Stadt|Gemeinde) |,.*\$|\s*\([^)]*\)\$', '', 'g')"),
      $3 FROM p"
}

case $region in
  lu)
    url=$(curl -fsS "https://data.public.lu/api/1/datasets/adresses-georeferencees-bd-adresses/" |
      jq -r '.resources[] | select(.title == "addresses.csv") | .url')
    get "$url" lu.csv
    sql "SELECT lon_wgs84, lat_wgs84, numero, rue, localite, commune, code_postal FROM $(csv "$raw/lu.csv" ';' true)
      WHERE numero <> '' AND rue <> ''" ;;
  be-wal | be-bru | be-vlg)
    get "https://opendata.bosa.be/download/best/openaddress-${region/-/}.zip" be.zip
    unzip -qo "$raw/be.zip" -d "$raw"
    sql "SELECT DISTINCT \"EPSG:4326_lon\", \"EPSG:4326_lat\", house_number,
        $(names "regexp_replace(streetname_fr, '\s*\([^)]*\)\$', '')" "regexp_replace(streetname_nl, '\s*\([^)]*\)\$', '')" "regexp_replace(streetname_de, '\s*\([^)]*\)\$', '')"),
        $(names "$(post postname_fr)" "$(post postname_nl)"),
        $(names municipality_name_fr municipality_name_nl municipality_name_de), postcode
      FROM $(csv "$raw/openaddress-${region/-/}.csv" , true) WHERE status = 'current' AND house_number <> ''" ;;
  de-nw)
    get https://www.opengeodata.nrw.de/produkte/geobasis/lk/akt/gebref_txt/gebref_EPSG25832_ASCII.zip nw.zip
    unzip -qo "$raw/nw.zip" -d "$raw"
    hauskoordinaten "$raw/gebref.txt" 25832 "''" ;;
  de-rp)
    get https://geobasis-rlp.de/data/hk/current/zip/HAUSKOORDINATEN_RP.zip rp.zip
    unzip -qo "$raw/rp.zip" -d "$raw"
    hauskoordinaten "$raw/HAUSKOORDINATEN_RP_hk.csv" 25832 "''" ;;
  at)
    get https://data.bev.gv.at/download/Adressregister/Adresse_Relationale_Tabellen_Stichtagsdaten.zip at.zip
    unzip -qo "$raw/at.zip" -d "$raw"
    # "Welten, Hauptstraße" is the street of a village; "Graz,12.Bez.:Andritz" a district of a city
    sql "WITH a AS (SELECT a.*, coalesce(nullif(s.STRASSENNAME, ''), o.ORTSNAME) street, o.ORTSNAME, g.GEMEINDENAME,
          CASE EPSG WHEN '31254' THEN $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31254) WHEN '31255' THEN $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31255)
            ELSE $(wgs 'RW::DOUBLE, HW::DOUBLE' EPSG:31256) END p
        FROM $(csv "$raw/ADRESSE.csv" ';' true) a LEFT JOIN $(csv "$raw/STRASSE.csv" ';' true) s USING (SKZ)
        JOIN $(csv "$raw/GEMEINDE.csv" ';' true) g ON a.GKZ = g.GKZ
        LEFT JOIN $(csv "$raw/ORTSCHAFT.csv" ';' true) o ON a.GKZ = o.GKZ AND a.OKZ = o.OKZ
        WHERE GNRADRESSE <> '1' AND regexp_matches(HNR_ADR_ZUSAMMEN, '^[0-9]') AND RW <> '')
      SELECT ST_X(p), ST_Y(p), HNR_ADR_ZUSAMMEN,
        $(names street "regexp_replace(street, '^[^,]*, *', '')" "regexp_replace(street, ',.*\$|\s*\([^)]*\)\$', '')"),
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
        $(names nom_ancienne_commune nom_commune), $(names nom_commune "regexp_replace(nom_commune, ' [0-9]+er? Arrondissement', '')"), code_postal
      FROM $(csv "$raw/*.csv.gz" ';' true) WHERE numero NOT IN ('', '0') AND nom_voie <> ''" ;;
  *) echo "no register for $region" >&2; exit 2 ;;
esac
wc -l "$out"
