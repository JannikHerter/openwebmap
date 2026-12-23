-- One country's addresses of Overture's `addresses` theme (docs/data-sources/addresses.md#overture),
-- tab separated on stdout for apps/geocoder/addresses/convert.ts, sorted by town and street: the
-- converter then needs one street at a time, and conflating finds each street once.
--
-- Variables (download-addresses.sh): files (the theme's parquet files), country ("IT"),
-- states (only these of it, the first of the levels: ["HE", …]; empty: the whole country),
-- bbox [west, south, east, north] (France's rows include its overseas departments).
CREATE OR REPLACE TEMP MACRO clean(s) AS trim(regexp_replace(s, '[\t\r\n]+', ' ', 'g'));
COPY (
  SELECT round(bbox.xmin, 6), round(bbox.ymin, 6), clean(street), clean(number), clean(unit),
    clean(postcode), clean(postal_city), clean(address_levels[1].value),
    clean(address_levels[2].value), clean(address_levels[3].value)
  FROM read_parquet(getvariable('files'))
  WHERE country = getvariable('country') AND number IS NOT NULL
    AND (len(getvariable('states')) = 0 OR list_contains(getvariable('states'), address_levels[1].value))
    AND bbox.xmin BETWEEN getvariable('bbox')[1] AND getvariable('bbox')[3]
    AND bbox.ymin BETWEEN getvariable('bbox')[2] AND getvariable('bbox')[4]
  ORDER BY address_levels, postal_city, street, postcode, number, bbox.ymin, bbox.xmin, unit
) TO '/dev/stdout' (FORMAT csv, DELIMITER E'\t', QUOTE '', ESCAPE '', HEADER false, NULLSTR '');
