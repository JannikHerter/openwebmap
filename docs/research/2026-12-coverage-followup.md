# Where new data would change the map (26 December 2026)

The highest return for finding places is to use more of the OSM data we have.
For a new live feed across Europe, start with the EEA's measurements.
The [country table](../data-sources/coverage.md) tracks what the code enables.
A small addition in an already shaded country, such as suburban rail in Spain,
doesn't change the colour of the cell.

## What changes with this update

| Feature | Evidence and limits |
|---|---|
| [Traffic, fuel and charging](2026-12-mobility-followup.md) | 40 of 76 current main-road detectors on Madrid's M-30 matched the local graph with the right direction. All were free-flowing. Check again at rush hour. No new prices or charging states passed the access and quality checks. |
| [Trains](2026-12-transit-followup.md) | After duplicate trains were removed, MOTIS matched 357/361 Renfe suburban updates, including six cancellations, and 378/378 alert targets. The next timetable import needs to pick up the URLs. |
| [Parking](../data-sources/parking.md) | Luxembourg City's one feed adds 24 working counters in two samples. Five others reported a fault and a full car park together. Ignore them. |
| [Images](../data-sources/imagery.md) | All 16 German states now have a source for close-ups. The European overview reaches Iceland, the far north and Cyprus. There are still no close-ups there. |
| [Place photos and missing POIs](2026-12-places-followup.md) | 32 of 153 items had eligible interior or night photos. They fill spare gallery slots. For new places, index unnamed facilities after checking access, then compare food businesses against official registers. |

## Check what is actually running

At about 09:14 UTC, before this change, the public [traffic](https://openwebmap.org/api/traffic/v1/sources)
and [places](https://openwebmap.org/api/places/v1/sources) endpoints listed 33 and 75 sources.
Count unique countries by `provides`, then inspect `itemCount`, `matchedCount`, `dataAt`,
`lastSuccessAt` and `lastError`. Static and dynamic feeds can describe the same sites.
A successful fetch can carry old data, and an empty warnings feed can be correct.

- Speed feeds reported eight countries. Hamburg's incidents endpoint returned 503 while
  its speed feed still matched 19,218 of 19,336 records.
- Four station-price feeds reported 9,701 records in France, 21,457 in Italy, 2,903 in
  Portugal and 11,357 in Spain. Belgium had a price cap. Luxembourg's cap was missing
  (STATEC HTTP 500). Recheck after a successful refresh before counting it as available.
- All 18 charging feeds had records. The 10 publisher countries undercount the reach
  of cross-border sources such as Switzerland's. [Availability](../data-sources/charging.md#national-access-points)
  also depends on freshness per operator and per plug.
- The Dutch warning feed hit the anonymous key limit (429) and the German one timed
  out. Both had earlier successes. These observations describe one poll, not uptime.

## Street photos

Compare the same 150 m circle using [Panoramax](https://api.panoramax.xyz/api/search)
(`bbox`, limit 100, then filter by distance) and [KartaView](https://kartaview.org/doc/faq)
(`https://api.kartaview.org/2.0/photo/?lat=…&lng=…&radius=150`, first page, `shotDate`).
Counts below are camera positions returned, before proxy checks. A sequence can supply
many pictures of one street. These seven points measure neither road length nor the
[Commons fallback](2026-12-street-imagery.md).

| Latitude, longitude | Panoramax (newest year) | KartaView (newest year) |
|---|---:|---:|
| Warsaw 52.231, 21.006 | 4 (2026) | 1 (2021) |
| Bucharest 44.435, 26.102 | 0 | 7 (2021) |
| Tirana 41.328, 19.818 | 45 (2026) | 4 (2022) |
| Riga 56.95, 24.106 | 5 (2026) | 0 |
| Helsinki 60.17, 24.94 | 16 (2026) | 10 (2018) |
| Lisbon 38.71, −9.139 | 22 (2023) | 0 |
| Berlin 52.516, 13.39 | 4 (2026) | 100 (2021) |

Only Bucharest gained a first hit, and even there the newest picture was five years old.
[KartaView §4](https://kartaview.org/terms) requires “© Grab and KartaView Contributors”
and [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The FAQ gives anonymous
clients 100 requests per hour. Keep it out of the default lookup. A future test should
sample uncovered road length and count recent, blurred, usable images. [Mapillary's
answer about navigation](2026-12-mapillary.md) still rules out its API.

## Aerial alternatives

- Global [EOX Cloudless](https://cloudless.eox.at/documentation/faq) offers 2016 under
  CC BY 4.0. Later editions have non-commercial or paid terms. The older data offers
  no close-up detail. Prefer the already credited [BKG mosaic](../data-sources/imagery.md#further-out-sentinel-2-zoom-510).
- National [Slovak WMS](https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html) terms are
  now clear. Test coverage, transparent borders and response success when service resumes.
- City scale matters where national access requires a key. Helsinki's
  [open WMS](https://kartta.hel.fi/ws/geoserver/avoindata/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities)
  lists `Ortoilmakuva_2026_5cm`, but its [linked record](https://kartta.hel.fi/paikkatietohakemisto/metadata/?id=690)
  restricts public access. Clarify reuse of that layer. [HSY's 25 cm regional files](https://www.hsy.fi/en/environmental-information/open-data/avoin-data---sivut/orthophotos-of-the-helsinki-metropolitan-area-/)
  are a different product, distributed in local projection by sheet.

## The next cross-country feed

The European Environment Agency's [download service record](https://sdi.eea.europa.eu/catalogue/datahub/api/records/fe809728-9cec-41c0-a9be-3a8f04600974/formatters/xsl-view?approved=true&language=eng&output=pdf)
explicitly covers unverified E2a observations and names the EEA and
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The indexed PDF was readable
while the catalogue host served a disruption page directly. The separate
[download API](https://eeadmz1-downloads-api-appservice.azurewebsites.net/swagger/index.html)
worked. Use observations, not the [index map](https://airindex.eea.europa.eu/AQI/),
which also uses forecasts.

1. POST JSON to `/ParquetFile/urls` with `dataset: 1`, `aggregationType: "hour"`, the
   49 served country codes in capitals, `cities: []`, and `pollutants` from `/Pollutant`
   (IDs ending in /5, /6001, /7, /8 for PM10, PM2.5, O₃ and NO₂). Use `dateTimeStart`
   2026-12-25T00:00:00Z and `dateTimeEnd` 2026-12-26T09:00:00Z. This gave 9,987 distinct
   file URLs across 38 country codes. These are sampling series, not station counts.
   The first three NO₂ files from LU and NL each went back to January. Don't fetch
   thousands of year-long files every hour.
2. Instead, POST the same fields to `/ParquetFile/dynamic` with countries LU and NL,
   start 2026-12-26T05:00:00Z and `source: "OpenWebMap"`. A 20,385-byte ZIP held one
   `E2a/data.parquet`. DuckDB counted 747 rows across 249 sampling series. 732 rows
   had `Validity = 1` and a nonnegative value. The latest interval ended at 08:00
   as encoded. This check measured data availability, not timezone conversion.
3. Before enabling, join sampling points to dated station coordinates, check timezones,
   exclude invalid values and measure lag against the existing four-hour cutoff. Compare
   overlapping stations with the Belgian and German observations. Test a small scheduled
   conversion outside the request path and confirm acceptable polling volume with EEA.
   The current service has no Parquet reader.
