# What each country is missing, and where to get it (2026-12-11)

Since PR #131 the region has seven countries. Map, search, routing, terrain, aerial photos,
forecasts, street photos, reviews and offline regions work in all of them. The live and
per-country features don't: each one comes from a national feed, and most were added for
Germany and Benelux only. This note lists what is missing per country, and for each gap the
source that could fill it, its licence, what it needs from the owner (sign-up, request) and
the effort.

Method: the coverage tables in `docs/data-sources/*.md`, the code that reads each feed
(`apps/traffic/src/sources`, `apps/places/src/*`, `scripts/data/download-*.sh`,
`transit-feeds.sh`) on `main` at b0e31a9e, and web searches on 2026-12-11 for the AT/CH/BE/LU
sources. Facts marked _(verify)_ come from secondary sources (third-party clients, catalogue
mirrors) and need a look at the publisher's own page before building on them.

## Progress

- **Built (2026-12-11):** Swiss live charging (BFE), Austrian weather warnings (GeoSphere),
  Luxembourg weather warnings (MeteoLux); the sign-ups and questions of sections 2 and 3 are
  in `docs/data-sources/licence-requests.md`. The table below is the state before that.
- **In their own PRs:** Swiss timetables, rain radar for CH and AT, house numbers for AT and CH.

## Coverage today

✅ = whole country, ◐ = part of it, ❌ = nothing. LI follows CH unless noted.

| Feature | DE | NL | BE | LU | AT | CH | LI |
|---|---|---|---|---|---|---|---|
| Map, search, routing, terrain, aerial photos, forecast | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Live traffic: closures / roadworks | ✅ Autobahn, BW, Hamburg | ✅ NDW | ◐ Flanders | ✅ CITA | ❌ | ❌ | ❌ |
| Live traffic: measured speeds | ◐ Hamburg | ✅ | ◐ Flanders | ✅ | ❌ | ❌ | ❌ |
| Public transport timetables | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ |
| Public transport realtime | ❌ (Mobilithek) | ✅ | ❌ | ❌ (mobiliteit.lu key) | ❌ | ❌ | ❌ |
| Fares | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ |
| EV charging, live | ✅ OCPDB | ✅ | ❌ (sites and prices: Eco-Movement) | ✅ | ❌ | ❌ | ❌ |
| Fuel prices | ❌ (MTS-K approval) | ❌ | ✅ caps | ✅ caps | ❌ | ❌ | ❌ |
| Parking occupancy | ◐ MobiData BW | ✅ RDW | ◐ Ghent | ❌ | ❌ | ❌ | ❌ |
| Weather warnings | ✅ DWD | ✅ KNMI | ❌ | ❌ | ❌ | ❌ | ❌ |
| Rain radar | ✅ | ◐ border | ◐ border | ◐ border | ◐ border | ◐ border | ◐ |
| Air quality | ✅ UBA | ❌ | ✅ IRCEL | ❌ | ❌ | ❌ | ❌ |
| Address registers (house numbers beyond OSM) | ◐ 5 of 16 states | — not needed | ✅ | ✅ | ❌ | ❌ | ❌ |
| Road shields | ✅ | ✅ | ✅ | ✅ | neutral | neutral | neutral |
| Regional holidays (opening hours) | ✅ states | ✅ | ✅ | ✅ | ◐ country only | ◐ country only | AT's |
| Low-emission zones | ✅ OSM | ✅ NDW | ✅ OSM | — none exist | ◐ OSM, IG-L doesn't fit | ◐ OSM | — |

Austria, Switzerland and Liechtenstein are the biggest gap: they have the base map and
nothing live. Belgium misses transit, charging and warnings. Germany's gaps all wait on the
Mobilithek and the MTS-K approval, which are already in `licence-requests.md`.

## What can fill each gap

Sorted by what it needs: first what we can build today, then what waits on a sign-up, then
what needs a question to the publisher, then what doesn't exist.

### 1. Open, no sign-up: can be built now

| Gap | Source | Licence | Effort | Notes |
|---|---|---|---|---|
| **CH/LI timetables** | opentransportdata.swiss national GTFS | open, free download | M | Taken out of #131 (the zip import blew up). Since #127 the import unpacks feeds and keeps 60 days: CH + DE + NL + LU measured 124 s at 5.8 GB, `tt.bin` 2.09 GB. Retry in its own PR and check the box's 2 GB MOTIS limit (data-sources/transit.md, "Not included"). Also gives CH fares a reason to exist |
| **CH live charging** | BFE "ich-tanke-strom" / recharge-my-car: static and status JSON (OICP) on `data.geo.admin.ch/ch.bfe.ladestellen-elektromobilitaet/…` | geocat.ch metadata: "Opendata BY ASK", free use with the source named, **commercial use only with permission** (fine while OpenWebMap is non-commercial) | S–M | Built: charging.md#switzerland |
| **AT weather warnings** | GeoSphere Austria Warn API (`warnungen-v1` on data.hub.geosphere.at) | CC BY 4.0 (checked on the Data Hub's dataset record), no key | S | Built: weather.md#geosphere-austria-at. No warnings for high alpine areas (GeoSphere only warns for settled areas) |
| **LU weather warnings** | MeteoLux API (`metapi.ana.lu/api/v1/metweb/warnings`) | CC0 (stated by the API) | S | Built: weather.md#meteolux-lu |
| **AT house numbers** | BEV Adressregister, "Relationale Tabelle Stichtagsdaten" | CC BY 4.0, credit "© Österreichisches Adressregister, Stichtagsdaten vom TT.MM.JJJJ" | S | The register pipeline exists (`download-addresses.sh`, `registers.ts`). Measure OSM's gap first with `addresses/coverage.ts`: it is only worth it if, like BW, OSM misses ~10 % |
| **CH house numbers** | swisstopo "Amtliches Verzeichnis der Gebäudeadressen" (STAC collection `ch.swisstopo.amtliches-gebaeudeadressverzeichnis`, CSV) | swisstopo OGD (free, source required) | S | Same: measure first. Coordinates in LV95 (EPSG:2056), needs that projection in `convert.ts` |
| **More German states' house numbers** | Hessen, Schleswig-Holstein (HK-DE files), Thüringen (portal was down), Niedersachsen (GeoPackages) | dl-de/by-2.0, CC BY 4.0 | S each, Niedersachsen M | Listed in addresses.md as "not yet". Bayern sells its data: OSM only |
| **CH rain radar** | MeteoSwiss OGD radar (STAC collection `ch.meteoschweiz.ogd-radar-precip`: PRECIP, CombiPrecip; every 5 min, 14 days) | free, "Source: MeteoSwiss" | M | HDF5 files, not a WMS: the places service would have to render them to images itself (today's radar only proxies DWD's WMS images). That renderer is the real work, and it serves AT too |
| **AT rain** | GeoSphere `nowcast-v1-15min-1km` (and INCA analysis) | CC BY 4.0 | M | A nowcast/analysis built on radar, not raw radar: label it. Same renderer as CH |
| **Swiss cantonal holidays** | `opening_hours` already knows the cantons by name | — | S | `openingHours.ts` passes a state only for Germany. Needs the canton at the place: the reverse geocoder's `state` is enough, no new outlines. Android's `SimpleHours.kt` has no holidays at all |
| **Zürich parking** | Stadt Zürich Parkleitsystem (opendata.swiss, continuous) | open (Zürich publishes almost everything CC0) _(verify: one listing says last updated 2015)_ | S | Like Ghent: one city's feed |

### 2. Needs a sign-up or key (owner)

Most of these are already in `licence-requests.md`. Nothing here needs a contract or money.

| Gap | Where | Status | Then |
|---|---|---|---|
| **AT timetables** (rail + 8 transport authorities) | Mobilitätsverbünde Österreich account, `data.mobilitaetsverbuende.at` | not started | About ten GTFS feeds; ask whether a script may download them with the account. Then AT fares |
| **CH transit realtime, CH traffic messages** | opentransportdata.swiss API key | not started | GTFS-RT, and the traffic situations (DATEX II). The road counters there are "NonCommercialAllowed-CommercialAllowed-ReferenceRequired": fine for us |
| **AT live charging** | E-Control Ladestellenverzeichnis, personal API key (`admin.ladestellen.at`) | not started | Live free/occupied since 2025. The only reuse statements found are E-Control's CC BY 4.0 waiver and consent **for OSM**; ask `support@ladestellen.at` whether an app may show it |
| **BE live charging** | transportdata.be (Belgian AFIR access point): Eco-Movement DATEX II static + dynamic for selected operators; Road (E-Flux) OCPI; Monta | Eco-Movement answered 2026-12-14: CC BY 4.0, no bulk status. Its sites, plugs and prices are in (`ecomovement`, charging.md#belgium) | Live states: only per charge point, too slow for a map |
| **BE timetables** | SNCB, De Lijn, STIB, TEC registrations | not started (on the roadmap) | — |
| **DE traffic flow, DE transit realtime** | Mobilithek | organisation in review | roadmap "Next" |
| **LU transit realtime** | mobiliteit.lu API key | not started | data-sources/transit.md, "Not included" |
| **DE fuel prices** | MTS-K approval via Mobilithek | waiting | parser and UI ready |
| **Air quality everywhere (a surface)** | CAMS European air quality (Copernicus ADS account) | not started | One source for all seven countries, but modelled, not measured (weather.md explains why that needs a separate, labelled mode) |

### 3. Needs a question to the publisher

| Gap | Source | Why not yet |
|---|---|---|
| **AT fuel prices** | E-Control Spritpreisrechner API (`api.e-control.at/sprit/1.0`, public, no key) | Public and widely used, but no licence or reuse terms published; stations report by law (PreistransparenzVO, extended to 2028). Ask `support@spritpreisrechner.at` |
| **AT air quality** | Umweltbundesamt Austria (and the Länder's networks) | Current values on its map; no documented API or licence found. Ask |
| **CH air quality** | BAFU NABEL (16 national stations) + cantonal/city networks | Query page and "current situation" tables, no live API found; the station list is on opendata.swiss. Ask BAFU, or Cercl'Air for the cantonal data |
| **NL air quality** | Luchtmeetnet | Asked RIVM on 2026-12-05 |
| **CH weather warnings** | MeteoSwiss | OGD since 2025, but a warnings API isn't confirmed (it was announced for Q2 2026 at the earliest). Check opendatadocs.meteoswiss.ch again |
| **BE (and fallback for CH/AT) weather warnings** | MeteoAlarm Atom/CAP feeds per country (`feeds.meteoalarm.org`) | KMI/IRM's own data isn't open. MeteoAlarm's reuse terms live in its "Redistribution Hub" (guide, SLAs), not found in a search; each national service may add its own terms. Read them before using it as the EU-wide source the expansion audit hoped for |
| **AT traffic** | ASFINAG content portal | Registration **and a contract**, some packages paid. Only the text RSS is open. Austrian Länder/cities (Vienna, Tyrol) not checked yet |

### 4. Nothing open found

- Measured traffic in Wallonia and Brussels (SPW: no data set exists; Brussels' counts API
  stopped 2026-10-19), and in German cities outside Hamburg (traffic-flow-gap.md). Only our
  own probe data would cover them.
- Station fuel prices in NL (only national averages), CH and LI.
- Parking occupancy in LU and Belgium outside Ghent (Antwerp publishes its own: a candidate).

### 5. Gaps that need code, not data

- **Road shields for AT and CH** (`map/basemap/shields.ts`, `countries.ts`): neutral shields
  today. Each country is one more `within` per road label: measure with `perf`.
- **Fares for AT and CH** (`transit/fares.ts`, `TransitFares.kt`): only after their
  timetables. Hand-written rules, M each (Klimaticket, Halbtax/GA).
- **Austrian IG-L zones** don't fit the LEZ model's `sticker?: "green"`; they are mostly
  speed limits and truck bans. Low priority.
- **Italian in search** (`--languages de,nl,en,fr` in `import-geocoder.sh`,
  `import-photon.sh`, `photon.ts`, Android `SEARCH_LANGUAGES`): Ticino's `name` is Italian
  already, so places are found, but `name:it` ("Zurigo", "Ginevra") isn't indexed. Small,
  but it grows the index: measure.
- **Liechtenstein's holidays**: the parser has none, AT's are used.

## Suggested order

1. **No owner action, biggest effect:** Swiss timetables (retry), Swiss live charging,
   Austrian and Luxembourg weather warnings. Each is one PR.
2. **Owner sign-ups, all free, one afternoon:** Mobilitätsverbünde Österreich,
   opentransportdata.swiss key, E-Control charging key (with the reuse question),
   Eco-Movement token for Belgium (with the licence question). Plus three e-mails:
   E-Control fuel prices, Umweltbundesamt AT air quality, BAFU air quality.
3. **One radar renderer** for MeteoSwiss and GeoSphere (HDF5/NetCDF → image frames), then
   rain radar covers all seven countries.
4. **House numbers:** measure OSM's gap in AT and CH with `coverage.ts`, import only where
   it's worth it; finish the German states with files (HE, SH, TH).
5. Shields, cantonal holidays, Italian search: small code PRs whenever convenient.

## Sources

- GeoSphere warnings: https://data.hub.geosphere.at/en/dataset/warnungen-v1 ,
  https://www.home-assistant.io/integrations/geosphere_austria_warnings ,
  https://pypi.org/project/pygeosphere-warnings/
- GeoSphere nowcast / INCA: https://data.hub.geosphere.at/en/dataset/nowcast-v1-15min-1km ,
  https://data.hub.geosphere.at/en/dataset/inca-v1-1h-1km , https://data.hub.geosphere.at/en/about
- MeteoSwiss: https://opendatadocs.meteoswiss.ch/ ,
  https://opendatadocs.meteoswiss.ch/d-radar-data/d1-precipitation-radar-products ,
  https://data.geo.admin.ch/api/stac/v1/collections/ch.meteoschweiz.ogd-radar-precip
- BFE charging: https://opendata.swiss/de/dataset/ladestationen-fuer-elektroautos ,
  https://www.bfe.admin.ch/bfe/en/home/supply/digitalization-and-geoinformation/programming-interfaces/recharge-my-car-api.html
- BEV addresses: https://www.bev.gv.at/Services/Downloads/Produktbezogene-Downloads/Unentgeltliche-Produkte/Adressregister.html
- swisstopo addresses: https://www.swisstopo.admin.ch/en/official-directory-of-building-addresses ,
  https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.amtliches-gebaeudeadressverzeichnis
- E-Control: https://www.bmwet.gv.at/Presse/Archiv/BMWET-Pressemeldungen-2025/PA-BMWET-Juli-2025/E-Ladestellenverzeichnis.html ,
  https://wiki.openstreetmap.org/w/images/6/6c/20241120_-_Austria_-_E-Control_-_Einverst%C3%A4ndniserkl%C3%A4rung_Ladestellenverzeichnis.pdf ,
  https://www.wko.at/handel/energiehandel/spritpreistransparenzdatenbank
- Belgian charging: https://transportdata.be/dataset/ae5bd9d5-cb5b-4a15-80af-f10e7a17ffd8 ,
  https://developers.eco-movement.com/docs/belgium-datex-ii-api
- NABEL: https://www.bafu.admin.ch/en/air-quality-data
- Zürich parking: https://ckan.opendata.swiss/dataset/parkleitsystem-echtzeitinformation-zu-freien-parkplatzen-in-verschiedenen-parkhausern
- Swiss traffic: https://www.astra.admin.ch/astra/en/home/themen/intelligente-mobilitaet/mobilitaetsdaten.html ,
  https://ckan.opendata.swiss/en/dataset/verkehrszahler-strassenverkehr-echtzeit
- MeteoAlarm: https://www.eumetnet.eu/ (Redistribution Hub on meteoalarm.org)
