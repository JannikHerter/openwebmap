# Expansion audit: what assumes four countries (2026-12-10)

The region is Germany, the Netherlands, Belgium and Luxembourg. Next could be Austria,
Switzerland, France, Denmark, Czechia and Poland, later all of Europe. Other notes measure
and shrink the heavy parts (offline regions, search index, routing build, elevation,
timetable import, traffic service). This note covers **everything else**: every place in
the repository that assumes the four countries or a small region, and everything that grows
with the number of countries. It ends with a [checklist](#how-to-add-a-country) of the
files to touch, in order.

Method: reading the whole repository (scripts, the four services, the web app, the Android
app, CI, docs) on `main` at 18d97c8a, plus `pmtiles extract --dry-run` against the Protomaps
build 20261210 and Mapterhorn's planet (they read only the archives' directories). Facts
marked _(verify)_ come from memory or a secondary source.

Labels used below:

- **breaks**: an error, a refusal, or a feature that stops working.
- **wrong**: works, but silently gives a wrong answer.
- **missing**: the feature is just not there in the new country.
- **scales**: fine for one more country, a problem for many.

Effort: **S** a few lines, **M** a day or two with tests, **L** a project of its own.

## Short answer

1. **Installed Android apps refuse routes outside the built-in rectangle**
   (`REGION_BOUNDS` in `Region.kt`), before they ask the server. After the server adds
   Austria, every installed app keeps saying "outside the region" for Vienna until it is
   updated. The region should come from the server.
2. **Anything outside NL, BE and LU counts as Germany** (`countryAt`, web and Android). In
   Austria the route's traffic summary says "no delays known" because Germany has feeds, and
   opening hours use German holidays.
3. **The region is a rectangle in eleven places**, copied by hand (web, Android, the exported
   Android styles, regions.sh, reviews, weather, radar, imagery coverage, offline regions,
   camera bounds). Forgetting one is silent.
4. **One time zone is hard-coded in about 15 files** (`Europe/Berlin`, `Europe/Brussels`,
   `+01:00`). Fine for AT, CH, FR, DK, CZ and PL (all CET). Breaks for the UK, Ireland,
   Portugal (one hour earlier) and Finland, the Baltics, Romania, Bulgaria, Greece (one hour
   later): departure times sent to Valhalla, "open now", forecasts and parking charts shift
   by an hour.
5. **Search assumes 4- or 5-digit postcodes** (and Dutch `1234 AB`). Czech/Slovak
   `110 00`, Polish `00-950`, Swedish `114 55`, Portuguese `1000-001` and British postcodes
   are read as house numbers. Search languages are `de,nl,en,fr` in five places.
6. **The car route limit is 1 500 km.** Brest → Białystok is about 2 100 km by road _(verify)_:
   "route too far" once France and Poland are both in.
7. **The rectangle costs about 30–45 % of the basemap and terrain** once the set isn't
   rectangular: for + FR DK CZ PL, 28 → 19 GB basemap and 6.9 → 3.9 GB terrain with an
   outline. Six boxes get three quarters of that (21 GB, 4.6 GB) and are much easier for
   the apps ([below](#the-single-rectangle-what-it-costs)).
8. Most live features are per country and **missing** in new countries until someone adds
   feeds: traffic, charging, parking, fuel, air quality, weather warnings, address
   registers, aerial imagery, fares, road shields. The [checklist](#how-to-add-a-country)
   lists them. EU-wide sources exist for warnings and air quality.

_(2026-12-23: 1, 2, 3, 6 and 9 are fixed for any set of European countries. The server says
what it has, see [region.json](../architecture.md#the-region) and the checklist.)_

Two bugs that exist today, unrelated to new countries, are listed
[at the end](#bugs-found-on-the-way).

## The single rectangle: what it costs

`TILES_BBOX` (scripts/data/regions.sh) cuts the basemap and the terrain;
`REGION_BOUNDS` (apps/web/src/config.ts, Region.kt on Android) must be the same box.
`TILES_REGION=<GeoJSON>` already exists as an opt-in for the extracts, but the apps only
know the box.

Dry runs, Protomaps build 20261210 (z0–15) and Mapterhorn z0–12, 2026-12-10. The outline is
Natural Earth 1:50 m countries grown by ~10 km (European parts only); the boxes are the
union of a few rectangles (2 for + AT CH, 6 for + FR DK CZ PL).

| Region | Box | Basemap: box | outline | boxes | Terrain: box | outline | boxes |
|---|---|---|---|---|---|---|---|
| DE NL BE LU | 2.5,47.2,15.1,55.1 | 9.4 GB | 7.5 GB | – | 1.5 GB | 1.1 GB | – |
| + AT CH (+ LI) | 2.5,45.8,17.2,55.1 | 13 GB | 9.2 GB | 11 GB | 2.4 GB | 1.6 GB | 2.1 GB |
| + FR DK CZ PL (+ MC) | −5.2,41.3,24.2,57.8 | 28 GB | 19 GB | 21 GB | 6.9 GB | 3.9 GB | 4.6 GB |
| Europe | −25,34,45,72 | 50 GB | 47 GB | – | 26 GB | 23 GB | – |

- The four-country outline reproduces regions.sh's note (7.6 GB with the countries + 10 km),
  so the method matches.
- The Europe box here includes Iceland and European Russia up to 45° E; the 43 GB / 18 GB
  measured earlier used a smaller box. For all of Europe the outline barely helps: the box is
  mostly Europe and sea tiles are cheap.
- What the box buys: for + AT CH it holds Prague, Brno, Bratislava, Ljubljana and the
  north of Croatia; for + FR DK CZ PL the north of Spain and Italy, Slovakia, Hungary, the
  south of Sweden and England's south-east. Those areas get full map detail but no
  routing, search or transit, and the apps' "inside the region" tests say yes there
  (finding 8).
- Outside an outline only the zoom 0–8 world overview remains, which is what regions.sh
  warns about: less detail across the border. With an outline grown by 10–30 km the border
  towns stay in.

**Recommendation:** keep one box for DE NL BE LU (+ AT CH): 2–4 GB isn't worth the app
work yet. Before France, switch to a few boxes (or an outline) shared by the data scripts
and the apps through one file the server publishes: for + FR DK CZ PL, six boxes save 7 of
the outline's 9 GB of basemap and 2.3 of its 3 GB of terrain, and a box test stays a box
test in every reader. An outline is worth it when it is also what the apps use for
"inside the region" (finding 8).

### What the apps need for several boxes or an outline

_(2026-12-23: built for one box: `region_json` in regions.sh, without `outline`, `inner` and
`firstView`. For an outline, add its polygon to the file: the apps skip fields they don't know.
Then `regionPolygon` in the web app's `style.ts` and `styleForRegion` on Android take it.)_

Today each app compiles the box in. Proposal: the data scripts write
`data/tiles/region.json` next to `basemap.pmtiles`, from the same `TILES_REGION`/`TILES_BBOX`
the extracts used, and the gateway serves it with the tiles:

```json
{ "version": "<build>", "bounds": [w, s, e, n], "firstView": [w, s, e, n],
  "countries": ["de", "nl", "be", "lu"],
  "outline": { "type": "MultiPolygon", "coordinates": [] },
  "inner": [[w, s, e, n]] }
```

`outline` is the extract's own area (simplified to a few hundred points), `inner` a few
rectangles well inside it (the generator exists: `innerBoxes` in
apps/web/scripts/native-shields.ts does exactly this for the shields). Then each reader changes like this:

| Reader | Today | With region.json | Effort |
|---|---|---|---|
| web `style.ts:528` imagery source `bounds` | box | `bounds` (a raster source only takes a box) | S |
| web `style.ts:660` `REGION_POLYGON`, backdrop layers `["!", ["within", …]]` | box polygon | `outline`. Must be the extract's area, not bigger: where the world overview is hidden and the regional tiles are missing the map is empty. `within` cost grows with the points: keep it small | S |
| web `style.ts:683` `syncBackdrop` (view inside the region?) | box test | view inside one of `inner`; else show the backdrop (a false "outside" only costs the world tiles) | S |
| web `lib/region.ts:102` `inCountries` (area card, transit fares, "outside the region" message) | box test | point in `outline` (`insideRing` exists) | S |
| web `config.ts` `CAMERA_BOUNDS`, `COUNTRIES_BOUNDS`, embed | box ± 1° | `bounds` ± 1°, `firstView` | S |
| web `config.ts:23` `PHONE_CAMERA_BOUNDS` | fixed −20…35° E, 25…70° N | from `bounds` (Iceland, Nordkapp are outside today's) | S |
| web: when to read it | compile time | the style is built before the map shows: load region.json with the app shell (tiny, cacheable), fall back to a compiled default | M |
| Android `Region.kt` `REGION_BOUNDS` checks before routing (`AppViewModel.kt:2908`, `RoutePreviewScreen.kt:126`) | box, **refuses** | ask the server and show its error, or use region.json (cached, refreshed with the offline region list) | M |
| Android `MapController.kt:1193` backdrop | box | `inner` | S |
| Android exported styles (`assets/style/*.json`, 13 layers) | the box polygon baked into `within` | set the backdrop filter at runtime from region.json, or re-export per region change (then old APKs draw wrong) | M |
| Android `COUNTRIES_BOUNDS` (first view, car screen, fares) | box | `firstView` | S |
| places `reviews.ts:177` `REVIEW_BOUNDS`, `radar.ts` `RADAR_BOUNDS` | own boxes | read region.json (the places container mounts only `data/places-cache` today: one more read-only mount) or an env setting | S |

Offline regions are already listed by the server (`regions.json`), so they need nothing.

## Findings

Sorted by severity: first what breaks or is silently wrong for AT, CH and FR, then what
only bites further out, then missing features, then what scales badly.

### 1. Android refuses routes outside the compiled rectangle — breaks, M

`apps/android/app/src/main/java/org/openwebmap/app/ui/AppViewModel.kt:2908` and
`car/RoutePreviewScreen.kt:126` check `REGION_BOUNDS` (`core/geo/Region.kt:8`) before
asking the router and show "outside the region". When the server adds Austria and
Switzerland, every installed app (box edges 15.1° E, 47.2° N) refuses Vienna, Graz,
Klagenfurt, Bern, Geneva and Lugano until the user updates; the web app only uses its box
for the error message and isn't affected. Fix: let
the server decide (route, then explain a failure), or read the region from the server
(above). Do this one release **before** the first expansion, so most installs have it.

### 2. Everything outside NL, BE, LU is Germany — wrong, S–M

`apps/web/src/lib/region.ts:108` `countryAt` returns `"de"` for any point not in the three
rough outlines; Kotlin port `core/geo/Region.kt:107`. With Austria, Switzerland or France
in the region:

- **Traffic summary** (`directions/DirectionsPanel.tsx:469`, `core/model/TrafficSummary.kt:35`):
  a route through Austria counts as covered because "de" has live feeds, so the panel says
  "no delays known" for roads no feed reports on.
- **Opening hours** (`place/openingHours.ts:15`): a place without a country from search
  gets German public holidays.
- **Fuel caps** (`fuel/fuel.ts:141`, `core/api/Fuel.kt:198`): harmless today (no cap for
  "de"), wrong as soon as a country with caps borders one without.
- **Fares** (`transit/fares.ts:56`, `core/api/TransitFares.kt:51`): a stop without an IFOPT
  id in a new country is "de" and may get the Deutschlandticket.

Fix: `countryAt` returns undefined outside known outlines; generate the outlines
from OSM's borders (`packages/shared/src/borders.ts`, since 2026-12-23) instead of hand-drawn rings, and prefer the search result's `countrycode` where
there is one (the area card already does).

### 3. Region rectangle copied in eleven places — wrong when one is missed, S each

| Where | What | If forgotten |
|---|---|---|
| `scripts/data/regions.sh:32` `TILES_BBOX` | basemap, terrain extract | no map |
| `apps/web/src/config.ts:5` `REGION_BOUNDS`, `:29` `COUNTRIES_BOUNDS` | backdrop, area card, messages, first view | world overview drawn over the new country's own lines and labels (`within` says "outside"), area card hidden there |
| `apps/web/src/config.ts:23` `PHONE_CAMERA_BOUNDS` | phone camera limit | Iceland, Lapland can't be shown (Europe only) |
| `apps/android/.../core/geo/Region.kt:8,11` | routing check, backdrop, first view | finding 1 |
| `apps/android/app/src/main/assets/style/*.json` | backdrop `within` (generated by `export-native-style`) | as the web, on Android |
| `apps/places/src/reviews.ts:177` `REVIEW_BOUNDS` | Mangrove mirror, review writes | no reviews in the new country, writing one is refused |
| `apps/places/src/radar.ts` `RADAR_BOUNDS` (1.5–18.5° E, 45.5–56° N) | rain radar frame | radar cut (it is DWD's composite: it ends a little beyond Germany anyway) |
| `scripts/data/imagery-coverage.py:21` `CLIP` | coverage of imagery sources | a polygon not wholly inside 2–16° E, 47–56° N was dropped without a word: all of France's regions, most of Austria's (**fixed** in this branch: Europe's box with the Atlantic islands, −32…45° E, 27…72° N; today's output is the same) |
| `scripts/data/offline-regions.tsv` | Android offline regions | the country can't be downloaded |
| `apps/geocoder/eval/gen.ts`, `eval/common.ts` | eval query sets (finding 18) | the new country isn't evaluated |

Comments name only some of the others (regions.sh named one, now points to the checklist).
Fix: derive from regions.sh (region.json above) where possible; until then, the checklist.

### 4. One time zone, hard-coded — breaks beyond CET, M

**Fixed 2026-12-23** for all of Europe: [time-zones.md](../data-sources/time-zones.md). As it was:

Fine for AT, CH, FR, DK, CZ, PL (all Europe/Berlin rules). Wrong for GB, IE, PT (UTC+0),
FI, EE, LV, LT, RO, BG, GR, CY (UTC+2) and the Canaries:

| Where | Effect beyond CET |
|---|---|
| `apps/web/src/directions/valhalla.ts:407` `valhallaDateTime`, Android `core/api/Router.kt:522,551` | Valhalla reads `date_time` as local time at the start; we send Berlin's wall clock: "depart at 9:00" from Lisbon plans 10:00, live traffic slots shift by an hour |
| `apps/web/src/place/openingHours.ts:33`, Android `core/text/SimpleHours.kt:129`, `ui/PlaceExtras.kt:92` | "open now" and closing times an hour off |
| `packages/shared/src/week.ts:5` `REGION_TIME_ZONE` (web parking chart, places `occupancy-history.ts:70`), Android `core/api/Parking.kt:171` | the "usually busy" hours shift |
| `apps/web/src/weather/Forecast.tsx:26`, places `weather/mosmix.ts:170,176` | forecast hours shown in Berlin time |
| `apps/web/src/transit/fares.ts:70,75`, Android `TransitFares.kt:33,61` | fare tables' start dates (NL only: harmless) |
| `apps/places/src/fuel/official.ts:128`, `air/uba.ts:62,98`, `apps/traffic/src/schedule.ts:10` | per-source, correct for their own country |
| `scripts/data/bench-transit.py:82` | benchmark only |

Transit times are shown in the device's zone (`lib/format.ts:24`), the weather in Berlin's:
two different rules already. Fix: the zone of the place. Valhalla already has
`timezones.sqlite` (global, build-routing.sh) and gives the locations' zone in a route
answered with `date_time` _(verify)_; a small zone lookup (timezone-boundary-builder, simplified) would serve the web
app and the places service.

### 5. Postcodes and search languages — wrong for CZ, SK, PL, SE, PT, UK; M

**Done** (2026-12-23, [European addresses](2026-12-european-addresses.md)): one table,
`engine/crates/owm-search/src/countries.json`, a row per country. The rest of this section is how it was.

- `apps/geocoder/src/search.rs:224` `is_postcode_word`: 4 or 5 digits, or Dutch 4 digits +
  2 letters (Android port: `core/offline/search/OfflineSearch.kt:171`). AT, CH, DK (4), FR
  (5) fit. `110 00` (CZ, SK), `114 55` (SE), `00-950` (PL), `1000-001` (PT), `SW1A 1AA` (UK)
  don't: their parts are read as house numbers (`is_hn_word`) and `"18/2", "15-17"` joining
  makes `00-950` a house number. Street dedupe special-cases `cc == "NL"`
  (`search.rs:1818`, `OfflineSearch.kt:1283`).
- Search languages `de,nl,en,fr`: `scripts/data/import-geocoder.sh:51`,
  `apps/geocoder/src/main.rs:75` (default), `scripts/data/import-photon.sh:16`,
  `apps/web/src/search/photon.ts:115`, Android `core/api/Geocoder.kt:67`. Italian
  (Ticino, and Italian exonyms), Polish, Czech, Danish names aren't indexed; neither are
  Turkish and Arabic, two of the UI languages. Each language adds names to the index (size:
  the search-index thread).
- `STREET_WORDS` (`search.rs:234`) knows German street words written apart ("Rastatter
  Straße"). Danish `-vej`/`-gade` and Dutch `-straat` aren't split. Missing, S.
- German digraph folding (`text.rs`, "ue" → "u") applies to all languages, as in Photon:
  consistent on both sides, so only a precision loss.

Fix: country-aware postcode patterns (the index knows each document's country), ported to
`OfflineSearch.kt`, with eval queries per country (AGENTS.md: the port must match).

### 6. Car routes over 1 500 km — breaks for FR + PL, S

`scripts/data/valhalla-limits.sh:18` sets `auto` (and truck, motorcycle) `max_distance` to
1 500 km. Flensburg → Konstanz is ~900 km. Brest → Białystok or Calais → Kraków are around
2 000 km: Valhalla refuses with "too far". Raise with the region (check one long request's
time and memory first; time-dependent A* over 500 km is the bidirectional one already).

### 7. Address format "street number, postcode city" — wrong for FR, LU, UK; S–M

**Done** (2026-12-23): `packages/shared/src/addresses.ts` and Android `core/text/AddressOrder.kt`.

`apps/web/src/search/photon.ts:72` and Android `core/api/Geocoder.kt:72` write
`<street> <number>, <postcode> <city>`. France and Luxembourg write the number first
("12 rue de la Paix", "12, rue Goethe"); so does the UK. Luxembourg is wrong today
already (minor). Fix: a per-country template by `countrycode`.

### 8. The rectangle's "inside" holds other countries — wrong, S (with an outline: free)

`inCountries` (`lib/region.ts:102`) is the box. With + AT CH it includes Prague, Bratislava
and Ljubljana: a failed route there says "No route" instead of "outside the region"
(`DirectionsPanel.tsx:758`), the area card appears there (`AreaCard.tsx:349`) with the
nearest covered place's name. Already documented for Basel and Strasbourg today; the
bigger the box, the more of it. Fixed by the outline (above).

### 9. Region-specific texts — scales, S each

- `outsideRegion` names the four countries: web `lib/locales/*.json:46` (6 languages),
  Android `res/values*/strings.xml:173` (4). Better: build the list from region.json's
  `countries` with `Intl.DisplayNames` (the web app already does that for addresses).
- `transitNotInBelgium` / `transitPartlyBelgium` and `transit/coverage.ts:10`,
  Android `core/api/TransitCoverage.kt:11`: only Belgium is "known to be missing". Austria
  or France without timetables give a bare "No route". Generalize to a list of countries
  without timetables (from the transit service, as traffic does with `/v1/sources`).
- `fuelMaxNoteBe`/`fuelMaxNoteLu`, `FuelMaxPrices.country: "be" | "lu"`
  (`packages/shared/src/index.ts:538`): one string per country.
- README, AGENTS.md ("Current region"), docs/architecture.md, docs/development.md:16.

### 10. Opening hours: only German states have regional holidays — wrong (partly), S

`place/openingHours.ts:16` passes a state only for Germany (`germanStateCode`,
`lib/region.ts`). The opening_hours library knows Austrian states and Swiss cantons (by
name), but gets only the country: cantonal holidays (many) and Austrian regional ones are
missed. Android's `SimpleHours.kt` has no holidays at all. Fix: pass the state for every
country the library knows.

### 11. Feeds per country — missing until added

| Feature | Today | AT / CH / FR (and EU-wide) |
|---|---|---|
| Live traffic (apps/traffic) | DE, NL, LU, Flanders | FR: Bison Futé DATEX II (open, not the toll motorways); CH: opentransportdata.swiss (key); AT: ASFINAG needs a contract. Details: 2026-11-region-expansion.md |
| Address registers (download-addresses.sh, `apps/geocoder/addresses/registers.ts`) | LU, BE, 5 German states | AT: BEV Adressregister (CC BY 4.0) _(verify)_; CH: swisstopo building address directory (open) _(verify)_; FR: BAN (Licence Ouverte) _(verify)_; DK: DAR; CZ: RÚIAN; PL: PRG _(verify each)_ |
| Weather warnings (places `weather/dwd.ts`) | DE (DWD) | MeteoAlarm (EUMETNET) covers Europe: check its licence _(verify)_ |
| Forecast (MOSMIX) | ~3 000 stations around the region | done: every station worldwide is in the list, MET Norway where none is near ([weather.md](../data-sources/weather.md#forecast-far-from-every-station-met-norway)) |
| Rain radar (DWD composite) | DE + border | France, Austria not covered; national radars differ per country |
| Air quality (places `air/`) | DE (UBA), BE (IRCEL) | EEA's European air quality data covers the EU _(verify licence and API)_ |
| Fuel prices (places `fuel/`) | BE, LU caps; DE pending MTS-K | FR: prix-carburants (Licence Ouverte) _(verify)_; AT: E-Control price API _(verify)_ |
| EV charging live (places `charging/`) | NL, LU, DE, BE | per country |
| Parking (places `parking.ts`) | DE (MobiData BW), NL, Ghent | per city |
| Aerial imagery (places `imagery.ts`) | NL, BE, LU, all German states | AT basemap.at orthofoto, CH swisstopo SWISSIMAGE, FR IGN BD ORTHO (open licences, check each, docs/data-sources/imagery.md) _(verify)_ |
| Transit timetables (transit-feeds.sh) | DE, NL, LU (BE needs registration) | CH opentransportdata.swiss GTFS; FR transport.data.gouv.fr (hundreds of feeds); AT needs registration _(verify each)_ |
| Fares (`transit/fares.ts`, `TransitFares.kt`) | DE, NL, LU | hand-written rules per country, M each |
| Low-emission zones (`packages/shared/src/lez.ts`) | OSM + NDW | OSM covers zones; France's Crit'Air classes and Austria's IG-L zones don't fit the model's `sticker?: "green"` |
| Road shields (`map/basemap/shield-table.ts`) | all of Europe but AD, GE, GI, MD, MT (since 2026-12-23) | neutral shield; a country is one table row |
| Fuel-price, traffic, imagery attribution | per source | finding 16 |

### 12. Photon and Geofabrik name countries differently — wrong if copied blindly, S

GraphHopper's Photon dumps (download1.graphhopper.com/public/europe/) use `luxemburg`,
`france-monacco`, `switzerland-liechtenstein`, `czech-republic`, `british-islands`,
`baltics`, `iceland-faroe`; Geofabrik uses `luxembourg`, `france`, `switzerland`,
`czech-republic` and has Liechtenstein and Monaco as extracts of their own. Adding
"switzerland" to both lists fails the Photon download (404); adding
`switzerland-liechtenstein` to PHOTON and only `switzerland` to Geofabrik gives Vaduz in
search but no map routing there. Add `europe/liechtenstein` and `europe/monaco` to the
Geofabrik list. Geofabrik's France extract may include the overseas departments
_(verify)_: then the graph, search and boundaries include Réunion and Guadeloupe.

### 13. Health checks only probe Berlin — wrong after a broken build, S

`scripts/data/swap-staged.sh:57`, `scripts/monitor/check.sh:26`, `scripts/dev/wait-stack.sh:28`
(route Berlin Hbf → Potsdam Hbf), `import-geocoder.sh:196-197` (search "Berlin", reverse in
Berlin). Nothing checks that the new country is in the graph or the index. The index check
(`import-geocoder.sh:192`, new ≥ 90 % of the old document count) doesn't notice a small
country missing: Luxembourg, or Austria (~8 % of today's index) _(estimate)_. Fix: a
per-country probe list in regions.sh (one search and one short route each).

### 14. Memory guards with fixed numbers — scales, S each (re-measure)

`monthly-update.sh:45-46` (peak 12/18 GB), `remote-build.sh` `SEARCH_MIN_MEM_GB` 7,
`GEOCODER_BUILD_MEMORY` 6g, `TRANSIT_IMPORT_MEM` 20g (build host) and 13g in CI
(`.github/workflows/transit-import.yml:61`, runner 16 GB, import 8.7 GB for DE NL LU),
the compose memory limits in `infra/compose.*gb.yml`, and every size in docs/hosting.md and
script headers ("~7.2 GB OSM", "94 elevation tiles"). They don't fail when exceeded, they let
a job start and run out. The disk checks are size-derived (`extract_fits`, the geocoder's
`5 × index`) and grow by themselves. Owned by the other measuring threads; listed so the
checklist names them.

### 15. Transit realtime: one request per host at a time — scales, S–M

`apps/transit/src/realtime.ts` fetches the feeds of one host one after another, ≥ 30 s apart
(`hostGapS`, needed for OpenOV's rate limit). A host with N feeds refreshes each every
N × 30 s. France publishes many GTFS-RT feeds behind one proxy host
(proxy.transport.data.gouv.fr) _(verify)_: 40 feeds would be 20 minutes old. Fix: the gap per
publisher (in transit-feeds.sh), not one rule for all.

The GBFS poller (`apps/transit/src/gbfs/poller.ts`: 4 feeds at a time, each at most every
60 s) is fine for today's 66 feeds; hundreds (France's cities) need a look at the
concurrency.

### 16. Every source needs 16+ hand edits of attributions — scales, M

A traffic source: `SourceId` (packages/shared), `SOURCE_NAMES` (`traffic/TrafficLayer.tsx`),
`aboutTraffic` in 4 Android string files, the legal notice in 6 languages
(`apps/web/public/{,nl/,fr/,tr/,ar/}legal-notice.html`, `impressum.html`), the data-source
doc. An address register: the same plus `aboutAddresses`. Per country that's several
sources. Fix: one table (id, publisher, licence, URL) generating the legal-notice list and
the Android strings, or at least a test that every `SourceId` appears in each legal page.

### 17. Daily transit import fails when any feed is missing — scales, S

`.github/workflows/transit-import.yml:79-83` stops the day's import when one listed feed file
is missing ("the import would leave its country out"). Right for three national feeds; with
France's regional feeds one publisher being down for a day stops all countries. Mark feeds
optional (an old copy is fine, a missing optional one is a warning). The CI runner's 16 GB
is also the ceiling for the import (finding 14).

### 18. Eval query sets are four countries — missing, S–M

**Done** for addresses, postcodes and names (2026-12-23): `apps/geocoder/eval/gen-europe.ts`
works for every country with a dump.

`apps/geocoder/eval/gen.ts:47` `FILES`, `:149` `LANGS`, `:518` `MAIN_LANG`, `:527`
`CITIES`, `eval/common.ts` `COUNTRIES`. AGENTS.md requires every category to stay at least
as good after a ranking change; for a new country there's no query to check. Add the
country's dump name, main language(s) (Switzerland: de/fr/it by area, like Belgium's
`langAt`), a few cities.

### 19. UI languages and units — missing for the next countries, L / S

Web: en, de, nl, fr, tr, ar; Android: en, de, nl, fr. Polish, Czech, Danish and Italian
speakers get English (docs/research/2026-12-interface-languages.md ranks them). Distances
are km only (`lib/format.ts`, `valhalla.ts:458` `units: "kilometers"`, `km/h` in navigation):
fine everywhere on the continent, wrong for the UK. **Fixed** for navigation: speed limits and the
driver's speed are in mph where the signs are (`roadRules.ts`, Android's `RoadRules.kt`: the whole
world), and distances in miles are a setting.

### 20. Things loaded whole that grow with the region — scales, low

`/tiles/junctions-{cycling,hiking}.json` (0.28 / 0.47 MB gzipped, loaded for a junction
trip), `/tiles/lez.geojson` (0.19 MB gzipped, loaded for route warnings), the forecast
station list (`mosmix-stations.json`, 100 kB, server side). Node networks exist mostly in
NL, BE and parts of DE/FR, so the junction files grow slowly; for Europe, tile them or ask
by bbox.

### Smaller notes

- `scripts/data/regions.sh` said "append it to the four lists"; there are three (Geofabrik,
  Photon, boundary relations) plus the box. **Fixed** (points to the checklist).
- `scripts/data/download.sh` keeps old extracts and `data/valhalla-elevation` keeps old
  tiles when a country is removed: disk only.
- Valhalla's country rules come from `COUNTRY_RELATIONS` (admins.sqlite: driving side,
  access defaults). A missing relation is silent: for the UK, Ireland, Malta or Cyprus
  Valhalla would assume right-hand traffic.
- Android `core/api/TransitFares.kt:55` tests `COUNTRIES_BOUNDS` where the web
  (`fares.ts:64`) tests `inCountries` (REGION_BOUNDS): a port drift, harmless today (only
  stops without an id reach it).
- The traffic service, timetable import, offline regions, search index and routing build
  sizes are other threads' topics and not repeated here.

## How to add a country

For country XX (examples: Austria, Switzerland). Data scripts run in the main checkout only
(AGENTS.md); build and deploy with `scripts/data/update-region.sh` / `remote-build.sh`.

**0. Before**

1. Feeds and licences: docs/research/2026-11-region-expansion.md and the table in
   [finding 11](#11-feeds-per-country--missing-until-added); owner sign-ups where needed.
2. Ship an Android release that doesn't refuse routes outside its built-in box
   ([finding 1](#1-android-refuses-routes-outside-the-compiled-rectangle--breaks-m)), a few
   weeks ahead.
3. Measure: `scripts/bench/footprint.py` projection, `pmtiles extract --dry-run` for the new
   box/outline; check disk and RAM on the serve and build hosts (docs/hosting.md).
4. Time zone: nothing to do in Europe ([time-zones.md](../data-sources/time-zones.md)).

**1. Region definition (data)**

5. Add the country's code to `SERVED` in `scripts/data/regions.sh`. Its table has every
   European country's OSM relation, Geofabrik extract, Photon dump and box, so the map's
   box, the downloads and the offline regions follow. Add microstates by their own codes.
   `OWM_COUNTRIES="de nl fr" bash -c 'source scripts/data/regions.sh; echo $TILES_BBOX'`
   previews another set.
6. The longest drive is 5,000 km for any set of countries (`ROAD_ROUTE_LIMIT_M`, the sum of the
   straight-line legs), as long as the graph has its lower bounds (`build-routing.sh`,
   [ADR 0023](../decisions/0023-lower-bounds-for-long-routes.md)). Check the longest journeys on
   the new graph before publishing it.
7. Offline regions are in `scripts/data/offline-regions.tsv` for every country in the table;
   `build-offline.sh` builds those of the countries we serve. `offline-areas.ts` writes them
   again from Geofabrik's index (only after a change of the table or of Geofabrik's parts).
8. Weather: nothing to do. The forecast's stations are the whole world's, and the warnings of a
   country without a feed of its own come from MeteoAlarm if its service sends outlines
   ([weather.md](../data-sources/weather.md)).

**2. Apps: region and countries**

9. Nothing has to change for the apps to know the country: `download.sh tiles` writes
   `data/tiles/region.json` (countries, box, route limit) and the web app, the Android app and
   the places service read it from the server. Which country a point is in, they know for all of
   Europe (`packages/shared/src/borders.ts`).
10. In the same commit as the new line, renew the values the apps start with before a server
    has answered: `node scripts/data/region-clients.ts` and `node scripts/data/transit-credits.ts`
    (tests fail while they are stale).
    Installed apps don't need them. Check border towns and that trips across the region fit beside and above the panel.
11. Check holidays, fuel and fares. Add countries to `TIMETABLES` in web
    `transit/coverage.ts` and Android `core/api/TransitCoverage.kt` only when their
    local timetables are available. Road coverage alone leaves the warning in place.
12. The places service takes its region from region.json too. Check `RADAR_BOUNDS`
    in `apps/places/src/radar.ts` if the radar source changes.
13. Texts: README.md, AGENTS.md "Current region", docs/architecture.md, docs/development.md.

Driving on the left needs nothing for the directions: `apps/web/src/lib/roadRules.ts` and Android's
`core/geo/RoadRules.kt` have the whole world, and the router's answer says the country of each
turn. The web's live traffic lines are still drawn on the right of a road (`FLOW_OFFSET` in
`TrafficLayer.tsx`): change that with the first traffic feed of such a country.

**3. Search**

14. Languages: `scripts/data/import-geocoder.sh` `LANGUAGES`, `apps/geocoder/src/main.rs`
    default, `scripts/data/import-photon.sh`, `apps/web/src/search/photon.ts` `photonLang`,
    Android `core/api/Geocoder.kt` `SEARCH_LANGUAGES`.
15. Postcodes, house numbers, street words and the order of an address: the country's row in
    `engine/crates/owm-search/src/countries.json` (53 countries are there). Android's offline search gets
    the rows with the region files.
16. The order of a shown address: `packages/shared/src/addresses.ts` and Android
    `core/text/AddressOrder.kt`.
17. Address register (optional): parser in `apps/geocoder/addresses/registers.ts` + test +
    fixture, a line in `download-addresses.sh` `SOURCES`, docs/data-sources/addresses.md,
    the legal notice (6 languages) and Android `aboutAddresses` (4).
    Church names (`scripts/data/build-worship-names.sh`): one Wikidata query per country, with its
    languages. FR, MC, DK, CZ and SI have none yet.
18. Eval: `apps/geocoder/eval/gen.ts` (`FILES`, `MAIN_LANG`/`langAt`, `CITIES`) and
    `eval/common.ts` `COUNTRIES`; regenerate the query set, run it against Photon.

**4. Map**

19. Road shields (optional): the country's row in `map/basemap/shield-table.ts` if it has none or
    a source for a neutral one turned up, docs/map-style.md#road-shields; then
    `export-native-style` and `build-shields.sh`.
20. Aerial imagery (optional): a source in `apps/places/src/imagery.ts` and its country in
    `scripts/data/imagery-coverage-land.ts` `COUNTRIES`; the steps are in
    docs/data-sources/imagery.md#adding-a-source.
21. Low-emission zones: OSM comes with the extract; an official source like NDW's goes into
    `download.sh lez` and `packages/shared/src/lez.ts`.

**5. Live data and transit**

22. Traffic: AGENTS.md "Adding a traffic source", plus `SOURCE_NAMES`
    (`traffic/TrafficLayer.tsx`), Android `aboutTraffic`, legal notice.
23. Places feeds (charging, parking, fuel, air, warnings): one store each in `apps/places/src`,
    registered in `main.ts`, attribution in the UI and the legal notice.
24. Transit: the country's timetables in `scripts/data/transit-feeds.jsonl` come with its code in
    `TIMETABLES` (regions.sh), every one that isn't `off`
    ([which country when](../rollout-europe.md#timetables)). Sharing feeds (GBFS): `transit-feeds.sh`. docs/data-sources/transit.md, fares (`transit/fares.ts`, `TransitFares.kt`),
    the transit import memory (`.github/workflows/transit-import.yml`, `TRANSIT_IMPORT_MEM`).

**6. Hosting and checks**

25. Memory limits (`infra/compose.*gb.yml`, `.env.example`), `MIN_FREE_GB`,
    `SEARCH_MIN_MEM_GB`, `GEOCODER_BUILD_MEMORY`; the sizes in docs/hosting.md and the
    script headers.
26. A probe for the new country in the health checks (finding 13), or at least run one search
    and one route there by hand after the swap.
27. `pnpm check`, the web e2e tests, the Android checks (AGENTS.md "Verifying changes").

**7. Deploy order**

28. Data build and swap (routing, search, tiles, terrain, overlays, offline). The apps follow
    by themselves: region.json is swapped in with the tiles, open web apps read it at their next
    start. The web app and the Android release can come before or after.

## Bugs found on the way

These existed when the audit was made, with the current four countries:

1. _(fixed on main since, PR #111)_ **The area card says "No live speeds measured here" in
   Luxembourg, Flanders and Hamburg.** `apps/web/src/ui/area.ts:116` `flowAt` keeps the measured flow only where the
   country is `nl` ("only the Netherlands publishes live speeds"). PR #46 (merged
   2026-12-10) added live flow from CITA (all of Luxembourg's motorways), Meten-in-Vlaanderen
   and Verkehrslage Hamburg, but didn't change the area card; docs/architecture.md ("Where no
   speeds are measured (Germany, Belgium, Luxembourg)") is out of date too. Reproduce: web
   app at zoom ≥ 9 over Luxembourg City: the card says `areaNoFlow` although
   `/api/traffic/v1/summary` for that view returns measured segments. A fix needs per-area
   knowledge (Flanders yes, Wallonia no; Hamburg yes, the rest of Germany no), e.g. the
   summary saying whether the segments come from the place's own country/area.
2. _(nit)_ The Android fares port tests `COUNTRIES_BOUNDS` where the web tests
   `REGION_BOUNDS` (Smaller notes above).

## Measurements

Scratch files: `/home/jannikh/.t3/projects/openwebmap/data/research/scale-2026-12/audit/`
(`scripts/outlines.mjs` builds the outlines from Natural Earth's
`ne_50m_admin_0_countries.geojson`, `scripts/dryruns*.sh` runs the dry runs,
`results.tsv` has the raw sizes).

```bash
data/bin/pmtiles extract https://build.protomaps.com/20261210.pmtiles /dev/null \
  --region=plus-at-ch.geojson --dry-run           # "… for an archive size of 9.2 GB"
data/bin/pmtiles extract https://download.mapterhorn.com/planet.pmtiles /dev/null \
  --bbox=2.5,45.8,17.2,55.1 --maxzoom=12 --dry-run
```
