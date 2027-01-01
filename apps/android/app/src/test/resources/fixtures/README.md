# Fixtures of the Android unit tests

The [offline replays](../../../../../../../docs/development.md#replaying-a-closure-missed-train-import-or-drive)
also use four made-up inputs shared with the web tests.

- `two-tracks.gpx` has two independent tracks and no waypoints. The points are synthetic test coordinates.
- `takeout.zip` is a synthetic DEFLATE archive. `Takeout/Saved/Ausflüge.csv` is UTF-8 with a BOM
  and CRLF, two identical Café pins and a malformed link. `Takeout/Photos/ignore.txt` is unrelated.
- `route/missed-turn.csv` is seconds since entering overview, longitude, latitude. The last fix
  is the start of the recorded reroute below.
- `transit/updates.json` changes the first ride of the recorded plan below, once a minute.
  The timestamps and trip ids anchor the simulation to that timetable.

Real answers of a local OpenWebMap stack (gateway on `localhost:8080`), recorded on 2026-11-27
with `curl` and trimmed to the fields the app reads (plus a few it must ignore). The requests
are the ones the app sends (`core/api`). Formatted with Biome (`pnpm fix`), like all JSON here.

| File | Request |
|---|---|
| `route/zuerich-bregenz.json` | OpenWebMap gateway, 2026-12-20, Zürich HB → Bregenz Bahnhof by car with `admin_crossings: true`. Austria has a blank country code. Shape simplified to 500 m, turns and canton changes trimmed and indices adjusted for the preview. The motorway's time is made up (2100 s), for its fuel estimate. |
| `route/koeln-car.json` | `POST /api/route/route`, car, Köln-Ehrenfeld (6.9183, 50.9512) → Koelnmesse, Deutz (6.9805, 50.9423), live traffic, English. The route of the navigation scenarios. The request without live traffic gave the same answer. |
| `route/koeln-car-reroute.json` | the same destination from where the simulated car is after leaving that route (6.921276, 50.952444) |
| `route/koeln-car-via-innenstadt.json` | the same trip from 30 m along the route through the city centre (a `through` point at 6.9620, 50.9360): another way to the same destination |
| `route/koeln-car-stop.json` | the same trip with a stop at the main station (6.9573, 50.9430): two legs |
| `route/berlin-walk-stop.json` | OpenWebMap's public Valhalla, 2026-12-20, walk from Alexanderplatz via Brandenburg Gate to Berlin Zoo ([© OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright)). Kept each leg's summary, shape, first instruction, last turn and arrival. |
| `route/koeln-duesseldorf-alternatives.json` | car, Köln-Ehrenfeld → Düsseldorf (6.7735, 51.2277), `alternates: 2`, **without** `date_time`: with `date_time: {type: 0}`, as the apps send it, this Valhalla answers one route and no alternatives |
| `route/koeln-bike.json`, `route/koeln-walk-de.json` | bicycle (English) and pedestrian (German, with alternatives), Kölner Dom → Rheinpark. Elevation samples recorded on 2026-12-20 at 30 m intervals on the same four shapes. |
| `route/geisingen-reutlingen-alternatives.json` | the web app's fixture (`apps/web/src/directions/fixtures`, recorded on 2026-12-04): car, Geisingen (9.402225, 48.234986) → Reutlingen (9.211414, 48.491951), live traffic, English. `trip`: the one route Valhalla gives (`alternates: 2`); `holzelfingen`, `loop`, `trochtelfingen`: the same request with one spot of it in `exclude_locations` (no `alternates`), as `exclusionSpots` picks them |
| `route/error-154.json` | walking Köln → Amsterdam |
| `route/error-171.json` | car to a point in the North Sea |
| `route/error-443.json` | `trace_attributes` with `shape_match: edge_walk` on a line that is no road |
| `route/error-442.json` | **not recorded**: no "no path" could be provoked on the local data. Valhalla's message in the format of the recorded errors. |
| `trace/koeln-car-names.json`, `…-speed-limits.json`, `…-congestion.json` | `POST /api/route/trace_attributes` on the shape of `koeln-car.json` (no live speeds on these roads at the time) |
| `trace/koeln-car-time.json` | `POST /api/route/trace_route`, `directions_type: none`, same shape |
| `trace/duesseldorf-speed-limits.json` | speed limits along the first route of `koeln-duesseldorf-alternatives.json` (19 km of the A 57 without a limit) |
| `trace/utrecht-a27-congestion.json` | congestion attributes of two measured stretches of the A27 north of Utrecht (flow segments 4421 and 4422) during the evening jam |
| `search/koelner-dom-*.json` | the four requests of a search for "Kölner Dom" in an English UI with the map on Amsterdam at zoom 12: local (biased), global, native names (`lang=default`), airports |
| `search/reverse-koelner-dom-en.json`, `nearby-pharmacies-en.json`, `lookup-cologne-cathedral-en.json` | `GET /api/search/reverse` at the cathedral; the same with `osm_tag=amenity:pharmacy&osm_tag=shop:chemist`; the lookup of the cathedral by name |
| `search/amsterdam-de.json` | `GET /api/search/api?q=Amsterdam&limit=2&lang=de` (a city with an extent) |
| `traffic/events-brief-utrecht.json` | `GET /api/traffic/v1/events?bbox=4.5703,52.0313,5.2734,52.5586&zoom=10&brief=1`, one event of each kind |
| `traffic/event-ndw-closure.json`, `event-autobahn-closure.json` | `GET /api/traffic/v1/events/{id}` |
| `traffic/events-along-a44.json` | `GET /api/traffic/v1/events/along?within=100&active=1` with the line of the closed slip road at Düsseldorf Reichswaldallee (A44) |
| `traffic/flow-shapes-utrecht.json`, `flow-speeds-utrecht.json` | `GET /api/traffic/v1/flow/shapes?…&format=polyline` and `/flow/speeds` for `bbox=4.9219,52.0313,5.2734,52.2070&zoom=11`, seven segments |
| `transit/plan-*.json`, `transit/stoptimes-*.json` | the web app's fixtures (`apps/web/src/transit/fixtures`): MOTIS answers for Köln Hbf → Düsseldorf Hbf, Amsterdam Centraal → Utrecht Centraal, and the departure boards of Köln Hbf and Amsterdam Centraal, recorded on 2026-11-20 |

`androidTest/assets/fixtures/transit-plan.json` adds both `"steps": true` and an example
`nearbyExit` to the last walk of the first Köln → Düsseldorf connection to check that the
exit hint leaves the warning visible. The service omits exit hints on step-free plans.
The first walk has `"stepsUnchecked": true` so the card must distinguish the two warnings.
The connection's first train has a synthetic second-class forecast to test its placement
(real forecasts are available in Switzerland only).

`androidTest/assets/fixtures/transit-berlin.json` contains the first two journeys from
OpenWebMap’s `/api/transit/v6/plan` for Berlin Hauptbahnhof to Alexanderplatz on 2026-12-20
at 09:38 UTC, trimmed to the times, walks, lines and stops. Timetables from
[DELFI e.V.](https://www.opendata-oepnv.de) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)),
walks from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

`offline/route.pmtiles.base64` combines excerpts from OpenWebMap's
`/tiles/offline/corridor/20499b179c1f53b7/` files `h1xa.pmtiles` and `hasy.pmtiles`.
It keeps the geometry, kind and name of München and Frankfurt am Main at zoom 9
(including München's `name:en` and `name:it` from basemap tile 9/272/177),
their main stations, Marienplatz and a hotel by Frankfurt station at zoom 14.
© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
([ODbL](https://opendatacommons.org/licenses/odbl/1-0/)).

`androidTest/assets/fixtures/transit-berlin-metro.json` keeps the first S5 and U5 trips from
OpenWebMap’s `/api/transit/v6/plan` for Berlin Alexanderplatz → Hauptbahnhof on 2026-12-20
at 10:53 UTC, trimmed to compare modes. Timetable by DELFI e.V. ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

`offline/tuebingen-mitte.search.sqlite` is a region search index (ADR 0014), cut on 2026-12-02
by `geocoder offline --bbox 9.045,48.515,9.065,48.525 --region tuebingen-mitte` from the search
index of the Photon dumps of 2026-11-15 (Tübingen's old town, 1,521 places), with Wikipedia's
texts added by `scripts/data/offline-wiki-texts.py`, then stored with 4 KB pages instead of
64 KB (`PRAGMA page_size=4096; VACUUM`: 430 KB instead of 1.1 MB; the app reads either).

`offline/hn-city.search.sqlite` is a region search index made by hand: `offline/hn-city.jsonl`
(the dump of the geocoder's test `house_whose_city_is_not_its_streets`: 41 streets of Mersch's
district Rollingen and a shop and a house on one of them whose address city is Rollingen),
built with `geocoder build --out <dir> < hn-city.jsonl`, cut with `geocoder offline --index
<dir> --bbox 6.09,49.72,6.19,49.75 --region hn-city` and stored with 4 KB pages (57 KB).

`offline/country.search.sqlite` is made the same way from `offline/country.jsonl` (the places of the
geocoder's test `the_nearest_in_the_country`), with `--bbox 3,35,25,55 --region country`.

`offline/other-town.search.sqlite` is made the same way from `offline/other-town.jsonl` (the dump of
the geocoder's test `a_street_without_the_number_in_the_town_typed`: Tübingen and a village of its
district with streets of the same names, numbers made up; box 8.8,48.4,9.2,48.7).

`offline/number-addition.search.sqlite` is made the same way from `offline/number-addition.jsonl` (the
dump of the geocoder's test `a_dash_after_the_house_number`: streets of the same names in two towns,
numbers made up; box 2,48,8,53).

`offline/municipality.search.sqlite` is made the same way from `offline/municipality.jsonl` (the dump of
the geocoder's test `the_municipality_of_a_village_is_typed`: villages and towns of Belgium with made-up
streets; box 3,50,6,51.5).

`offline/near-village.search.sqlite` is made the same way from `offline/near-village.jsonl` (the dump of
the geocoder's test `addresses_with_a_village_the_address_does_not_have`: villages, their
towns and the next ones with made-up streets; box 2,50,8,52), and `offline/near-village-2.search.sqlite`
from the same dump: the region next to it (box 8,50,10,52).

`offline/postcode-halves.search.sqlite` is made the same way from `offline/postcode-halves.jsonl` (the dump of
the geocoder's test `a_postcode_in_two_halves_before_the_houses_of_its_numbers`: five postcodes and five
made-up houses, most in Czech towns; box 14,50,15,51).

`offline/postcode-area.search.sqlite` is made the same way from `offline/postcode-area.jsonl` (the dumps of
the geocoder's tests `a_postcode_with_a_place_around_it` and `a_house_before_its_street_in_other_words`,
moved together: postcodes, areas and made-up houses; box 14,50,15,51).

`offline/canton-letters.search.sqlite` is made the same way from `offline/canton-letters.jsonl` (the dump of
the geocoder's test `letters_of_the_canton_behind_a_town`: streets of Swiss towns, Mauren and a made-up
German town, numbers made up; box 7,47,12,49).

`offline/street-names.search.sqlite` is made the same way from `offline/street-names.jsonl` (the same file as
`apps/geocoder/testdata/street-names.jsonl` of the geocoder's test `streets_by_their_names_abroad`: streets of
Tbilisi and Athens and places on them, simplified, and one of Malta for its abbreviations; box -4,35,46,43).

`offline/sights-and-stops.search.sqlite` is made the same way from `offline/sights-and-stops.jsonl` (the same file
as `apps/geocoder/testdata/sights-and-stops.jsonl` of the geocoder's test `a_sight_before_its_stops_in_the_town_typed`:
a sight, its stops, and made-up shops and streets in Berlin, plus sights and distant places with
similar names for `distant_shop_does_not_hide_a_nearby_sight_spelled_almost_the_same`; box 4,47,22,54).

`offline/towns-and-areas.search.sqlite` is made the same way from `offline/towns-and-areas.jsonl` (the same file as
`apps/geocoder/testdata/towns-and-areas.jsonl` of the geocoder's test `a_town_before_the_province_of_its_name`:
towns and the provinces and regions of their names, simplified, and Malta's island, some extents and numbers made up; box 9,35,36,46).

`offline/sight-town.search.sqlite` is made the same way from `apps/geocoder/testdata/sight-town.jsonl`
for `a_sight_named_with_its_town`. It includes simplified names of sights and made-up namesakes
in the same town and county. Use `--bbox 3,49,14,53 --region sight-town`.

`offline/only-houses.search.sqlite` is made the same way from `offline/only-houses.jsonl` (Tübingen
and 40 villages from the dump of the geocoder's test `only_houses_asked_for`: a street of the same
name with a number 5 in each, and a street with a number in its name, made up; box 7.9,48,9.2,48.7).
