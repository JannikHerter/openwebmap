-- Overture Maps places that OpenStreetMap doesn't have, for our map and search
-- (docs/data-sources/overture-places.md, ADR 0020). Run by build-overture.sh with DuckDB,
-- which sets these variables:
--   places      the release's place files (parquet, a glob; S3 or local)
--   osm         OSM's named places of the region as points, one JSON object a line
--               (overture-osm.ts)
--   categories  CSV category,key,value,detail,search_only (overture-categories.ts)
--   countries   the region's country codes ['DE', …]
--   boxes       [[west, south, east, north], …]: the region and its islands
--   out         the folder for places.geojsonl (tippecanoe), places.jsonl (geocoder) and stats.csv
SET preserve_insertion_order = false;

-- folded names: lower case, no accents, umlauts as German writes them without, words only
-- Lower case first, so ÖZLEM is Oezlem too. Keep letters from every script,
-- otherwise Пекара 1 and Апотека 1 both become just "1".
CREATE MACRO norm(s) AS trim(regexp_replace(regexp_replace(strip_accents(
  replace(replace(replace(replace(lower(coalesce(s, '')), 'ß', 'ss'), 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue')),
  '[^\p{L}0-9]+', ' ', 'g'), ' +', ' ', 'g'));
CREATE MACRO words(s) AS list_filter(string_split(norm(s), ' '), lambda t: length(t) >= 3);
-- words that say what a place is or its legal form, not which one it is
CREATE TABLE generic AS SELECT unnest(string_split(
  'gmbh mbh ohg gbr ltd inc the der die das und and des het een van fuer praxis praktijk cabinet '
  || 'zahnarzt zahnarztpraxis arzt aerzte restaurant ristorante cafe bar hotel pension apotheke '
  || 'pharmacie apotheek bakkerij baeckerei backerei bakery shop store laden markt salon friseur '
  || 'kapsalon coiffure kosmetik studio center centre zentrum inh inhaber zum zur med dent prof',
  ' ')) AS w;

-- the sources whose licence we checked (docs/data-sources/overture-places.md#licence):
-- CDLA-Permissive-2.0, Foursquare Apache-2.0, AllThePlaces CC0 (the place card names it:
-- overture.ts, Overture.kt). A new source's places are left out, with a warning, until its
-- licence is checked and it is listed here.
CREATE TABLE licensed AS SELECT unnest(['meta', 'BrightQuery', 'Microsoft', 'Foursquare',
  'Uberall', 'AllThePlaces', 'Krick', 'PinMeTo', 'DAC', 'OpenTravel', 'RenderSEO', 'Birdeye']) AS dataset;

CREATE TABLE categories AS
SELECT * FROM read_csv(getvariable('categories'), header = true, all_varchar = true);

-- 1. The region's places Overture is sure of and that are open. Below 0.8 OSM confirms the
--    fewest, and all of Foursquare's have 0.77
--    (docs/data-sources/overture-places.md#the-confidence-limit)
-- (the box around all of them first: DuckDB skips the parts of the files outside it)
SET VARIABLE bbox = [list_min(list_transform(getvariable('boxes'), lambda b: b[1])),
                     list_min(list_transform(getvariable('boxes'), lambda b: b[2])),
                     list_max(list_transform(getvariable('boxes'), lambda b: b[3])),
                     list_max(list_transform(getvariable('boxes'), lambda b: b[4]))];
CREATE TABLE candidates AS
SELECT id, names.primary AS name, brand.wikidata AS brand_wikidata,
       bbox.xmin AS lon, bbox.ymin AS lat, taxonomy.hierarchy AS hierarchy, confidence,
       websites[1] AS website,
       -- German numbers with the country code twice, "+49 49 2203 92610" for 02203 92610
       -- (a fifth of them, mostly Foursquare's and BrightQuery's); only Ostfriesland's area
       -- codes start with 049, and there it stays
       CASE WHEN addresses[1].country = 'DE' AND starts_with(phones[1], '+4949')
             AND NOT (bbox.xmin BETWEEN 6.6 AND 8.4 AND bbox.ymin BETWEEN 52.7 AND 54.0)
            THEN '+49' || phones[1][6:] ELSE phones[1] END AS phone,
       addresses[1] AS address,
       sources[1].dataset AS dataset
FROM read_parquet(getvariable('places'))
WHERE bbox.xmin BETWEEN getvariable('bbox')[1] AND getvariable('bbox')[3]
  AND bbox.ymin BETWEEN getvariable('bbox')[2] AND getvariable('bbox')[4]
  AND len(list_filter(getvariable('boxes'), lambda b:
        bbox.xmin BETWEEN b[1] AND b[3] AND bbox.ymin BETWEEN b[2] AND b[4])) > 0
  AND list_contains(getvariable('countries'), addresses[1].country)
  AND confidence >= 0.8
  AND coalesce(operating_status, 'open') = 'open'
  AND names.primary IS NOT NULL AND taxonomy.hierarchy IS NOT NULL;

-- 2. Our kind: the deepest category of the place's hierarchy that the table knows. A row
--    without a key drops the place (a kind of a mapped parent that isn't worth a map).
CREATE TABLE ov AS
WITH levels AS (
  SELECT id, unnest(hierarchy) AS category, generate_subscripts(hierarchy, 1) AS depth FROM candidates
), picked AS (
  -- (_null: the CSV's empty fields are NULL, and arg_max would skip them, giving a dropped
  -- category its parent's key and a detail-less one its parent's detail)
  SELECT l.id, arg_max_null(c.key, l.depth) AS key, arg_max_null(c.value, l.depth) AS value,
         arg_max_null(c.detail, l.depth) AS detail,
         arg_max_null(c.search_only, l.depth) = 'true' AS search_only
  FROM levels l JOIN categories c USING (category) GROUP BY l.id
)
SELECT c.*, p.key, p.value, nullif(p.detail, '') AS detail, p.search_only, norm(c.name) AS folded,
       words(c.name) AS name_words
FROM candidates c JOIN picked p USING (id)
WHERE p.key IS NOT NULL AND p.key <> '' AND c.dataset IN (SELECT dataset FROM licensed);

-- An OSM place goes by all its names (overture-osm.ts): a renamed shop's old_name is often
-- what Overture still lists. Compare aliases for similarity, but a shop "im Realkauf"
-- needn't be the supermarket once called "Real". Keep current names (or the brand
-- without a name) first so only those can match by containment. The word rules keep
-- their own inputs: the name (a closed shop's last name if needed) and brand.
CREATE TABLE osm AS
SELECT row_number() OVER () AS id, lon, lat, brand_wikidata, brand, website, postcode, street_address,
       len(current_names) AS current_count,
       list_transform(list_concat(current_names, aliases), lambda n: norm(n)) AS folded_names,
       words(concat_ws(' ', name, brand)) AS name_words
FROM (
  SELECT lon, lat, name, brand, brand_wikidata, aliases, website, postcode, street_address,
         CASE WHEN name IS NULL AND brand IS NOT NULL THEN [brand]
              ELSE coalesce(names, []) END AS current_names
  FROM read_json(getvariable('osm'), format = 'newline_delimited',
                 columns = {'lon': 'DOUBLE', 'lat': 'DOUBLE', 'name': 'VARCHAR',
                            'names': 'VARCHAR[]', 'aliases': 'VARCHAR[]',
                            'brand': 'VARCHAR', 'brand_wikidata': 'VARCHAR',
                            'website': 'VARCHAR', 'postcode': 'VARCHAR', 'street_address': 'VARCHAR'})
);

-- 3. Duplicates of OSM places. How common a word is in the region's names: sharing a rare one
--    ("Schwaderlapp") says more than sharing "Köln" or "Dom".
CREATE TABLE word_counts AS
SELECT w, count(*) AS n FROM (
  SELECT unnest(name_words) AS w FROM osm UNION ALL SELECT unnest(name_words) FROM ov
) GROUP BY w;
CREATE MACRO kept_words(tbl) AS TABLE
  SELECT id, list(w) FILTER (WHERE n <= 300) AS rare, list(w) AS plain
  FROM (SELECT id, unnest(name_words) AS w FROM query_table(tbl)) JOIN word_counts USING (w)
  WHERE w NOT IN (SELECT w FROM generic) GROUP BY id;
-- Compare each place with its cell and the eight around it. A 0.0033° longitude
-- cell covers 210 m at 55° N but only 194 m at 58° N. Use the same haversine
-- bound as below at the most poleward place (not the box's edge: Svalbard's is
-- far north of its last shop, and wider cells compare more in all of Europe),
-- including an extra row for its OSM neighbours. Keep the existing width where it fits.
SET VARIABLE max_lat = (SELECT coalesce(max(abs(lat)), 0) FROM ov) + 0.002;
SET VARIABLE cell_width = CASE WHEN getvariable('max_lat') >= 90 THEN 360.0 ELSE greatest(
  0.0033, degrees(2 * asin(least(1.0, sin(100.0 / 6371000) / cos(radians(getvariable('max_lat'))))))
) END;
CREATE MACRO cell_y(lat) AS floor(lat / 0.002)::INT;
CREATE MACRO cell_x(lon) AS floor(lon / getvariable('cell_width'))::INT;
CREATE TABLE ov_cells AS
SELECT o.id, o.folded, o.brand_wikidata, o.lon, o.lat, w.rare, w.plain,
       cell_y(o.lat) AS cy, cell_x(o.lon) AS cx
FROM ov o LEFT JOIN kept_words('ov') w USING (id);
-- Expand neighbouring cells only while joining. Storing all nine copies
-- repeats every name and both word lists in the work database.
CREATE VIEW neighbours AS
SELECT dy, dx FROM (SELECT unnest([-1, 0, 1]) AS dy), (SELECT unnest([-1, 0, 1]) AS dx);
CREATE TABLE osm_cells AS
SELECT m.id, unnest(m.folded_names) AS folded, m.brand_wikidata, m.lon, m.lat, w.rare, w.plain,
       generate_subscripts(m.folded_names, 1) > m.current_count AS is_alias,
       cell_y(m.lat) AS cy, cell_x(m.lon) AS cx
FROM osm m LEFT JOIN kept_words('osm') w USING (id);
-- Count each listing once, using its strongest evidence across all names and OSM objects.
-- 1: other evidence, 2: similar alias, 3: containment alone on an alias.
CREATE TABLE osm_matches AS
WITH nearby AS (
  SELECT o.id, o.folded AS a, m.folded AS b, m.is_alias, o.brand_wikidata = m.brand_wikidata AS same_brand,
         len(list_intersect(o.rare, m.rare)) AS rare_shared,
         len(list_intersect(o.plain, m.plain)) AS shared,
         6371000 * 2 * asin(sqrt(pow(sin(radians(m.lat - o.lat) / 2), 2)
           + cos(radians(o.lat)) * cos(radians(m.lat)) * pow(sin(radians(m.lon - o.lon) / 2), 2))) AS d
  FROM ov_cells o CROSS JOIN neighbours
  JOIN osm_cells m ON m.cy = o.cy + dy AND m.cx = o.cx + dx
), matches AS (
  SELECT id, CASE
    WHEN same_brand OR (d < 150 AND rare_shared > 0) OR (d < 30 AND shared > 0) THEN 1
    WHEN jaro_winkler_similarity(a, b) >= 0.9 THEN IF(is_alias, 2, 1)
    WHEN d < 150 AND length(a) >= 4 AND length(b) >= 4 AND (contains(a, b) OR contains(b, a))
      THEN IF(is_alias, 3, 1)
  END AS priority
  FROM nearby WHERE d < 200
  UNION ALL
  -- A listing can have the right address and a point kilometres away. Match without the
  -- grid only on the full website, postcode, street and number, and an OSM name or brand.
  -- Overture sometimes gives a range where OSM has its first number ("5-9" and "5"), and the
  -- number first in France, Monaco and Luxembourg ("5 Rue Haute", "5, Rue Haute").
  SELECT o.id, 1 FROM ov o JOIN osm m
    ON rtrim(o.website, '/') = rtrim(m.website, '/')
   AND o.address.postcode = m.postcode
   AND (o.address.freeform = m.street_address
        OR regexp_replace(o.address.freeform, ' ([0-9]+)-[0-9]+$', ' \1') = m.street_address
        OR regexp_replace(o.address.freeform, '^([0-9]+(?: ?(?:[a-z]|bis|ter|quater))?),? (.+)$', '\2 \1', 'i') = m.street_address)
  WHERE o.folded <> '' AND (list_contains(m.folded_names, o.folded) OR o.folded = norm(m.brand))
)
SELECT id, min(priority) AS priority FROM matches WHERE priority IS NOT NULL GROUP BY id;
CREATE VIEW duplicates AS SELECT id FROM osm_matches WHERE priority <= 2;

-- 4. Overture's own doubles: its sources describe one place twice now and then (the same
--    dentist from Meta and BrightQuery). The one of a narrow category stays (a bank, not the
--    same bank as a search-only "financial service"), else the surer one.
CREATE TABLE not_in_osm AS SELECT * FROM ov ANTI JOIN duplicates USING (id);
CREATE TABLE doubles AS
SELECT DISTINCT b.id FROM (
  SELECT id, folded, search_only, confidence, lon, lat, cell_y(lat) + dy AS cy, cell_x(lon) + dx AS cx
  FROM not_in_osm CROSS JOIN neighbours
) a JOIN (
  SELECT id, folded, search_only, confidence, lon, lat, cell_y(lat) AS cy, cell_x(lon) AS cx
  FROM not_in_osm
) b USING (cy, cx)
WHERE a.id <> b.id
  AND (NOT a.search_only, a.confidence, b.id) > (NOT b.search_only, b.confidence, a.id)
  AND jaro_winkler_similarity(a.folded, b.folded) >= 0.9
  AND 6371000 * 2 * asin(sqrt(pow(sin(radians(b.lat - a.lat) / 2), 2)
        + cos(radians(a.lat)) * cos(radians(b.lat)) * pow(sin(radians(b.lon - a.lon) / 2), 2))) < 50;
CREATE TABLE new_places AS SELECT * FROM not_in_osm ANTI JOIN doubles USING (id);

-- 5. Outputs. Tiles: kind as in the basemap's POI layer; the source for the credit. The feature
--    id (for feature state) is a hash of Overture's id × 10 + 4: the OSM places of the same
--    layer end in 1–3 (extra-pois.ts), and it stays below 2^53.
COPY (
  SELECT 'Feature' AS type, (hash(id) % 281474976710656)::BIGINT * 10 + 4 AS id,
         {'type': 'Point', 'coordinates': [round(lon, 6), round(lat, 6)]} AS geometry,
         map_from_entries(list_filter([
           {'k': 'kind', 'v': value}, {'k': 'kind_detail', 'v': detail}, {'k': 'name', 'v': name},
           {'k': 'overture', 'v': dataset}], lambda e: e.v IS NOT NULL)) AS properties
  -- (the broad categories only in search: SEARCH_ONLY in overture-categories.ts)
  FROM new_places WHERE NOT search_only ORDER BY id
) TO (getvariable('out') || '/places.geojsonl') (FORMAT json);

-- Search: Photon dump lines without an OSM id (like the register house numbers). Overture's
-- one-line address ("Hauptstraße 5a") goes in as the street: a street and number of its own
-- would be filed as a house number under that street, and Overture's spellings ("Venloer
-- Str.") would become hidden streets of their own (+142,000 in a test build).
COPY (
  SELECT 'Place' AS type, [{
    'osm_key': key, 'osm_value': value,
    'name': {'name': name},
    'address': map_from_entries(list_filter([
      {'k': 'street', 'v': address.freeform},
      {'k': 'city', 'v': address.locality}], lambda e: e.v IS NOT NULL)),
    'postcode': address.postcode,
    'country_code': lower(address.country),
    'centroid': [round(lon, 6), round(lat, 6)],
    'importance': 0.0,
    'extra': map_from_entries(list_filter([
      {'k': 'website', 'v': website}, {'k': 'phone', 'v': phone}, {'k': 'cuisine', 'v': CASE WHEN key = 'amenity' THEN detail END},
      {'k': 'overture:id', 'v': id}, {'k': 'overture:source', 'v': dataset}], lambda e: e.v IS NOT NULL))
  }] AS content
  FROM new_places ORDER BY id
) TO (getvariable('out') || '/places.jsonl') (FORMAT json);

-- counts for the log (and docs/data-sources/overture-places.md); a source not listed above
-- with none added (its candidates: all its places, of any category)
COPY (
  SELECT dataset, count(*) AS candidates,
         count(*) FILTER (WHERE priority <= 2) AS in_osm,
         count(*) FILTER (WHERE id IN (SELECT id FROM doubles)) AS doubles,
         count(*) FILTER (WHERE id IN (SELECT id FROM new_places)) AS added,
         count(*) FILTER (WHERE id IN (SELECT id FROM new_places WHERE search_only)) AS search_only,
         count(*) FILTER (WHERE priority = 2) AS alias_only,
         count(*) FILTER (WHERE priority = 3) AS alias_fragment_only
  FROM ov LEFT JOIN osm_matches USING (id) GROUP BY ALL
  UNION ALL
  SELECT dataset, count(*), 0, 0, 0, 0, 0, 0 FROM candidates
  WHERE dataset NOT IN (SELECT dataset FROM licensed) GROUP BY ALL
  ORDER BY candidates DESC
) TO (getvariable('out') || '/stats.csv') (HEADER);
.mode list
.headers off
SELECT 'WARNING: left out the places of sources whose licence is unchecked: '
       || string_agg(DISTINCT coalesce(dataset, '(none)'), ', ')
FROM candidates WHERE dataset IS NULL OR dataset NOT IN (SELECT dataset FROM licensed)
HAVING count(*) > 0;
