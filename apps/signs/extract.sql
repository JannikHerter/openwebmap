-- Photos with sign boxes of one area out of Panoramax' weekly dump (27 GB, sorted by place: DuckDB
-- reads only the area's part over HTTP), for src/main.ts. Usage: docs/data-sources/street-signs.md
install httpfs; load httpfs; install spatial; load spatial;
set preserve_insertion_order = false;
copy (
  select id, collection, license, list_aggregate([x.name for x in providers], 'string_agg', ', ') as author,
    instance.name as instance, bbox.xmin as lon, bbox.ymin as lat, datetime::varchar as datetime,
    "view:azimuth" as azimuth,
    "pers:interior_orientation".field_of_view as field_of_view,
    "pers:interior_orientation".sensor_array_dimensions as size,
    [{key: x.key, value: x.value, "on": x."on".id, outline: x."on".geometry::varchar}
      for x in semantics if x.key = 'osm|traffic_sign'] as tags
  from read_parquet('https://api.panoramax.xyz/data/geoparquet/panoramax.parquet')
  where bbox.xmin between getvariable('west') and getvariable('east')
    and bbox.ymin between getvariable('south') and getvariable('north')
    and len([1 for x in semantics if x.key = 'osm|traffic_sign']) > 0
) to '/dev/stdout' (format json);
