# Road traffic, fuel prices and charging beyond the current feeds

Checked 26 December 2026 against [the country table](../data-sources/coverage.md).
A positive finding below means that a specific file or access path exists. Counts are
snapshots, taken on a Saturday over Christmas. A weekday sample is especially important
for commuter traffic and fuel reports.

## Where a source changes the map

- **Spain.** Barcelona already gives traffic states. Madrid's M-30 gives measured speeds
  and a direction we can verify against both the other carriageway and the road graph.
  [Implemented and checked on the local graph](../data-sources/traffic.md#speeds-on-madrids-m-30-es--madrid-flow).
  Spain stays partial. This adds neither nationwide speeds nor closures.
- **Norway.** First choice for a new charging country. Enova's [NOBIL API](https://info.nobil.no/api)
  states CC BY 4.0 and requires a key. The [export specification, p. 14](https://info.nobil.no/images/API-dokumentasjon/API_NOBIL_Documentation_v3_20240603.pdf#page=14)
  supports a JSON dump by country and changes since a date. The [national catalogue](https://data.norge.no/nb/datasets/90c256d6-72f5-3261-ac37-250f65930df2/nobil-ladestasjoner-for-elbiler)
  distinguishes a parking space from the several plugs it can have. Count spaces once and
  measure how many have a recent state before promising live availability.
- **Sweden.** The same [Trafikverket API](https://www.trafikverket.se/e-tjanster/trafikverkets-oppna-api-for-trafikinformation/)
  offers real-time road and rail information. [Registration](https://data.trafikverket.se/oauth2/Account/register)
  says CC0. First measure how many road reports identify both ends and the affected
  carriageway, and whether train references match the timetable. Neither key was requested.

## Fuel

- **Lithuania.** [LEA](https://degalukainos.ena.lt/) requires credit to both LEA and the
  company operating the station. In the [public JSON](https://api-degalukainos.ena.lt/api/v1/public/prices/latest),
  759 distinct coordinate pairs, 75 companies, but only 200 stations with any price at
  10:00 local. Of those, 133 belonged to a single operator. Of 2,072 fuel entries 574 had
  prices (196 petrol, 195 diesel, 183 LPG). All entries, including nulls, bore the same
  time. LEA [collects on working days](https://www.ena.lt/degalu-kainos-degalinese/).
  Compare weekday and weekend returns first. The current store rejects a drop of more
  than half, so it could discard a valid weekend file and retain old prices instead.
  Reuse needs clarification and the list must credit each operator even on OSM matches.
- **United Kingdom.** [Fuel Finder](https://www.gov.uk/guidance/access-the-latest-fuel-prices-and-forecourt-data-via-api-or-email)
  lists a twice-daily CSV and price changes within 30 minutes via the API. The service
  asks for GOV.UK One Login and the API uses OAuth client credentials. Verify the
  data terms at sign-up and add currency and price units to both clients first.
  Today [the fuel service](../data-sources/fuel.md) assumes euros per litre.
- **Cyprus.** The [Consumer Protection Service](https://data.gov.cy/el/dataset/paratiritirio-lianikon-timon-kaysimon-api)
  describes XML covering about 300 stations and five products. Access requires an
  application and a free basic offering to consumers. Confirm redistribution, check
  coordinates, and separate motor diesel from heating oil and kerosene.

## Why these public endpoints stayed out

| Source | Result and next check |
|---|---|
| [València](https://opendata.vlci.valencia.es/es/dataset/estat-transit-temps-real-estado-trafico-tiempo-real), CC BY 4.0, every three minutes | The [GeoJSON](https://geoportal.valencia.es/server/rest/services/OPENDATA/Trafico/MapServer/192/query?where=1%3D1&outFields=*&outSR=4326&f=geojson) had 506 records. All 440 lines with a state were free. Another 65 rows lacked geometry and one line had no state. No observation time or direction field. Look for an independent timestamp and sample the rush hour before interpreting a zero or a closure. |
| [Euskadi](https://opendata.euskadi.eus/catalogo/-/incidencias-trafico-euskadi/) | The [API](https://api.euskadi.eus/traffic/v1.0/incidences) includes history. On its first page, 17 of 20 entries had coordinates 0,0. Two more were open passes. Kilometre posts would need a separate road reference. The linked [notice](https://www.euskadi.eus/informacion/-/informacion-legal/) did not establish the terms for this feed. |
| [Brussels Mobility](https://data.mobility.brussels/traffic/api/counts/) | All 90 keys checked via `?request=live`. The newest one-minute interval still ended on 19 October at 01:11, although the request timestamp was current. |
| Ireland, [TII vehicle detection](https://data.gov.ie/en_GB/dataset/national-road-vehicle-detection-systems) and [Dublin TRIPS](https://data.smartdublin.ie/dataset/journey-times-across-dublin-city-from-dublin-city-council-traffic-departments-trips-system) | TII lists CC BY 4.0 and five-minute updates. Both linked XML paths over HTTPS returned AccessDenied. Dublin lists CC BY and serves the route geometry, but its live CSV returned an HTML service-unavailable message. Check replacement URLs and left-hand traffic rendering before adding either. |
| Italy, [Open Data Hub](https://docs.opendatahub.com/licensing/), time series | For [active charging plugs](https://mobility.api.opendatahub.com/v2/flat/EChargingPlug/echarging-plug-status/latest?where=sactive.eq.true&limit=-1&select=sorigin,mvalidtime,mvalue,scoordinate) only 61 of 84 values were fresh, all from route220. The other 23 were from July 2021, January 2025 and November 2026. A zero covers all unavailable states. Confirm per-operator licence metadata, public access and how plugs share a space before using even the fresh subset. |
| United Kingdom, [charging](https://www.gov.uk/guidance/find-and-use-data-on-public-electric-vehicle-chargepoints) | The national register closed on 28 November 2024. The [current rules](https://www.gov.uk/government/publications/the-public-charge-point-regulations-2023-guidance/public-charge-point-regulations-2023-guidance) specify OCPI fields, but operators can set API access terms. Start with a motorway network such as [GRIDSERVE](https://www.gridserve.com/wp-content/uploads/2024/11/GRIDSERVE-PCPR-API-Developer-Documentation.pdf), then measure the additional charging sites per operator. |
