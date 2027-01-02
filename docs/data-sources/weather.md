# Weather warnings, forecasts and air quality

See the [28 December licence review](../research/2026-12-licences-weather.md)
for sources still missing, the evidence for each decision and the remaining coverage gaps.

Place cards and routes show official severe-weather warnings ("Severe weather warning: icy
roads · until Sat 08:00"). The places service polls the feeds every 4 to 10 minutes and answers
`GET /api/places/v1/warnings?points=lon,lat;…&sources=dwd,knmi,…` with 1–200 points (a place, or up to 60
samples along a route). While a place or route is on screen, both apps ask again every
four minutes. Android pauses the repeats while offline. On return the apps catch up
once if due. A warning drops off at its expiry even between requests. A map layer
shows all of them as areas ([below](#on-the-map)).
Browsers never contact the weather services.

The point response has one `coverage` value per point in request order. The service looks
up the country using the shared borders and checks the feeds the client can credit, using
the same freshness limits as the map. Without `sources` the service reports no coverage
and sends no warnings. Only `covered` at every sample and an empty list
means no warnings were reported at those points (moderate or higher). A route is sampled,
so this says nothing about stretches between points. `none` means no data, including
before the first poll. `old` means a feed is overdue. `areas` and `coast` mean some
warnings in that country could not be placed, possibly only at sea or on the coast.
Unexpired warnings still appear with a note about the gap. A failed request or a response
without coverage cannot confirm an empty list. The legacy `fetched` time is DWD’s only.

| Country | Source | Licence | Status |
|---|---|---|---|
| DE | DWD Open Data, GeoServer WFS `dwd:Warnungen_Gemeinden_vereinigt` (merged municipality areas, CAP fields) | GeoNutzV / CC BY 4.0, attribution "Deutscher Wetterdienst" (shown with every warning) | ✅ |
| NL | KNMI Data Platform, dataset `KNMI-public-weather-warnings` v1.0 (JSON, warned area as polygons, texts in Dutch and English) | CC BY 4.0, attribution "KNMI" | ✅ |
| DE | NINA (BBK, `warnung.bund.de/api31`: civil protection alerts, MoWaS/KATWARN/BIWAPP) | **not authorised** | ❌ not included — BBK (2026-12-09): there is no official free interface; `api31` only exists for warnung.bund.de, is undocumented, unauthorised and will change, and part of its data isn't free of copyright. A direct MoWaS connection is only for "Warnmultiplikatoren" that push every warning to people within 60–120 s with a wake-up alert, which a map isn't. They suggest pointing to the NINA app ([licence-requests.md](licence-requests.md)) |
| AT | GeoSphere Austria Warn API `warnungen.zamg.at/wsapp/api/getWarnstatus` (one feature per warning, merged municipality areas in EPSG:31287, no texts) | CC BY 4.0 (data.hub.geosphere.at, dataset `warnungen-v1`, EU high-value dataset), attribution "GeoSphere Austria" | ✅ |
| LU | MeteoLux API `metapi.ana.lu/api/v1/metweb/warnings` (per point: the warnings of its region, texts in fr/de/en/lb) | CC0 (stated by the API; the same warnings are a data.public.lu high-value dataset) | ✅ |
| CH, LI | MeteoSwiss, through [MeteoAlarm](#meteoalarm) (no warnings API on its [roadmap](https://opendatadocs.meteoswiss.ch/general/roadmap), 2026-12-28) | terms equivalent to CC BY 4.0, with conditions | ✅ |
| BE | KMI/IRM, through [MeteoAlarm](#meteoalarm) | same for MeteoAlarm. The separate [RMI archive](https://opendata.meteo.be/geonetwork/srv/eng/catalog.search#/metadata/RMI_DATASET_WARNINGS) is CC BY 4.0 | ◐ [OSM outlines](#outlines-from-openstreetmap) for provinces. Brabant and the coast unresolved |
| ES | [AEMET](#national-publications) national CAP archive | [AEMET reuse terms](https://www.aemet.es/es/nota_legal), Fuente: AEMET and issue date | ✅ |
| FI | [Finnish Meteorological Institute](#national-publications), embedded CAP | CC BY 4.0 | ✅ |
| RO | [ANM](#national-publications) nowcasts alongside MeteoAlarm | CC BY 4.0 | ◐ only corroborated polygons |
| HR | MeteoAlarm with [DHMZ sea areas](#croatian-sea-areas) | MeteoAlarm terms and Croatian open licence | ✅ |
| Other members | MeteoAlarm | same | ✅ where the warning has a polygon or names an administrative area ([which](#outlines-from-openstreetmap)), ⏸ where its area is another code |

### National publications

`weather/national.ts` requests each served country's feed every five minutes, with
`If-Modified-Since` when available. A complete publication replaces the last one, including
when a cancelled warning has disappeared. A failed request, broken archive or older
publication leaves the last good one and its check time. Nothing survives its expiry.
The clients request the sources they credit (`aemet`, `fmi`, `anm`, `dhmz` for the
Croatian sea areas). Older clients get no data from the new sources.

- **Spain.** [AEMET Atom](https://www.aemet.es/es/rss_info/avisos/esp) lists a national
  archive first, then individual changes. Read only the dated national archive on a new
  publication. Read regular XML members in memory, up to 32 MB inflated. On 27 December
  2026 at 07:45 UTC the archive held 225 files, 177 green, 44 yellow and four orange.
  At 09:20 UTC 43 still applied or lay ahead. Use the polygons in the
  [CAP](https://www.aemet.es/documentos/es/eltiempo/prediccion/avisos/plan_meteoalerta/METEOALERTA_ANX3_CAP.pdf)
  even for multi-part coastal areas. All 25 distinct warned zones matched the
  [detailed boundaries](https://www.aemet.es/es/eltiempo/prediccion/avisos/ayuda/)
  by zone ID, with intersection over union of 88–99%. The CAP lines are approximate.
  The apps credit Fuente: AEMET, keep the time of issue and link the terms. No logo in the CAP.
- **Finland.** [FMI Atom](https://alerts.fmi.fi/cap/feed/atom_fi-FI.xml) embeds each
  [CAP message](https://alerts.fmi.fi/cap/profile/current/) with all languages and polygons.
  The [publication guide](https://www.ilmatieteenlaitos.fi/varoitusten-latauspalvelun-pikaohje)
  explains why a cancellation may appear only once. The 06:17 UTC publication had 13
  updates, including five road warnings, one pedestrian warning and sea winds and waves.
  The feed itself specifies [CC BY 4.0](https://en.ilmatieteenlaitos.fi/open-data-licence).
- **Both.** Only Actual, Public alerts and updates. Cancel and Update references supersede
  earlier identifiers, including when a replacement is Minor. Only Moderate, Severe
  and Extreme are drawn. A publication over a day old fails the poll. Use the publisher's
  event code, onset and expiry. Keep the original text and English translation together.
  The apps show English when they lack a translation, then the original.
- **Romania.** [ANM current GeoJSON](https://opendata.geo.meteoromania.ro/catalog/ro.anm.warnings/)
  supplements the general warnings. Its GIS conversion reported level zero with no
  phenomenon even for a yellow fog warning in Timiș on 27 December. Match the raw colour
  and phenomenon, area text and validity interval to one active text notice with a
  consistent colour and level. Use only its matching GIS polygon in WGS84. Keep a gap
  for the other notices (Alba in this sample). Both streams must have been checked within
  ten minutes. [Terms](https://opendata.geo.meteoromania.ro/termeni/) require the portal
  credit and indication of changes. This is supplementary information, always check
  operational warnings.

### Croatian sea areas

The [DHMZ downloads](https://meteo.hr/proizvodi.php?section=podaci&param=xml_korisnici#cap)
include the [code table](https://meteo.hr/upozorenja/Croatia_MA_regions.pdf) and
[WGS84 shapefile](https://meteo.hr/upozorenja/Croatia_Sea_Regions.tar) under the
[Otvorena dozvola](https://data.gov.hr/otvorena-dozvola). The clients link DHMZ and
the licence, give the modification date and keep the MeteoAlarm credits and disclaimer.
The warning must name the sea area and give its HR801–HR806 code. Verified the six names
in the 27 December Atom feed, including South Dalmatia in the linked HR806 CAP.

To rebuild `dhmz.json`, read the six named marine records in code order (English names
in `dhmz.ts`), excluding Croatia_land and Croatia_islands. Repair the self-touching rings
of North and South Dalmatia with GEOS buffer(0), set precision to 0.00001° and check
each result is one valid polygon. Store each ring with `encodePolyline(ring, 5)`, outer
first, keeping all island holes. Each region changed by less than 0.01% in area.
Replace the date in the file and credits when regenerating.

### MeteoAlarm

EUMETNET's MeteoAlarm passes on the warnings of 38 European services in one format. We use it for
the region's countries we have no feed of their own for (`REGION_CODES` minus DE, NL, AT, LU, ES and FI:
a new country in `regions.sh` is polled without a change here).

- **Feeds:** `https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-<country>` (Atom) every
  4 minutes; each entry links a CAP 1.2 file (~8 KB), which is read once while the feed names
  it. The JSON API has the same in 69 MB per poll, so we don't use it. A country that fails is
  asked again after 1, 2 and 4 minutes and keeps its last warnings; one with many files doesn't
  hold up the others (8 requests at once, 4 per country).
- **Which:** `awareness_level` 2 to 4 (yellow, orange, red), public and actual, until `expires`
  (the feeds still name ended ones: on 2026-12-23 that was 416 of 631 files). A file that another
  one's `references` replace is dropped, also when the new one is green (an early end).
- **Areas:** polygons ("lat,lon", swapped) from NO, SE, CH (with Liechtenstein), GB, EE, SI,
  UA, AD, partly FR and LV. Also read Iceland's linked CAP even without a polygon in
  Atom. An [archived IMO warning](https://api.vedur.is/cap/meteoalarm/identifier/2.49.0.0.352.0.IS.261224205002.11260)
  carries a polygon for IS007. No active Icelandic warning on 27 December, so coverage
  remains partial. The others name an area code (`EMMA_ID`, `NUTS2`, `NUTS3`, …). Where that is
  an ordinary administrative area, it gets [OSM's outline](#outlines-from-openstreetmap). The codes' own
  outlines are a file of EUMETNET's whose use the terms don't grant, so the other warnings are
  **left out** (and counted in the log). `PLACES_METEOALARM_AREAS=1` places them too:
  the service then reads the file from the publisher at start and weekly, keeps the region's
  outlines in memory (simplified to 200 m) and never passes them on. Only with permission.
- **At borders:** a place in a country with a feed of its own keeps to it, also where a
  neighbour's area reaches across (`imagery-coverage.json`'s outlines, ~300 m).
- **Languages:** the service's own and, of the others in the file, the apps' six. A card shows
  the UI language's text, else English, else the service's own.
- **Not used:** `altitude`/`ceiling` (a Swiss warning may hold only below 800 m; its text says so). The card and the
  map show such a warning for its whole area, at every height.

**Terms** ([§5](https://meteoalarm.org/en/live/page/terms-and-conditions), last updated
2024-03-15, read 2026-12-23): "All Information on the MeteoAlarm Website may be used and
redistributed under terms equivalent to the Creative Commons Attribution 4.0 International
License (CC BY 4.0), along with the following additional requirements". How we meet them:

| Requirement | Here |
|---|---|
| Modified information only together with the original | our translated type above the service's own text, uncut. With an outline from OSM: the area in the service's own words, and that the outline comes from OpenStreetMap |
| Several countries: source "EUMETNET – MeteoAlarm"; one country: the national service's name | both, with every warning (the service by MeteoAlarm's list of providers, as a file's `senderName` may be a forecaster's name) |
| The time of issue | next to the service (`sent`) |
| A link to www.meteoalarm.org | in the source lines |
| At most ten minutes from MeteoAlarm to the user, five on average | polled every 4 minutes, `max-age=60`, the start card, open places and routes ask every 4 |
| The disclaimer about delays | The source lines keep the exact English text in every language. The [unsent draft](licence-requests.md#meteoalarms-area-outlines) asks whether we may translate it. |

**Memory and CPU** (2026-12-23, `--max-old-space-size=432`, on a loaded machine): the real feeds of that day, all
34 countries without a feed of their own: 69 warnings, 135 ms of CPU for the 39 feeds and 174 ms for 631 files. A
stormy day over all of Europe at once (4,000 warnings with the largest polygons recorded, a
fifth of them replaced at every poll): 20 MB kept, at most 105 MB with the garbage of a poll,
~2.3 s of CPU per poll; with the outlines on, 6,924 warnings: 29 MB. A route's 60 points against
all of them: 16 ms. What is kept from a file must be a copy: V8's substrings keep the whole file
(it was 200 MB before that). Bounds: 5,000 files a country, 3 million points in all.

### Outlines from OpenStreetMap

Many services warn for ordinary administrative areas, and OSM has their borders.
`apps/places/src/weather/osm-areas.json` has 1,077 of them, `osm-areas.ts` finds the one a warning
means. **A wrong or too small outline says "no warning" where there is one**, so an area counts
only if OSM has its official number, or if the warning names it exactly as OSM does. The one exception is
Hungary's old number `HU10`, by its two successors (below). Everything else stays
without an outline, and the map hatches the country, unless it is surely the sea or the coast (`coast` below).

| | Codes | Area in OSM | Found by | Warnings placed, before → after |
|---|---|---|---|---|
| BE | `BE0nn`, `NUTS2` | 10 provinces and Brussels | name | 0 → 7 of 8 (RMI archive, 20 December) |
| BG | `NUTS3` | 28 oblasti | `ref:nuts:3` | 0 → 4 of 4 |
| CY | `CY001` | Cyprus island | name | 0 → 1 |
| CZ | `CISORP`, `CZ0nnnn` | 206 districts of municipalities with extended powers | CISORP number, by the statistical office's list of names | 0 → 1 of 1 |
| FI (historical) | `FI0nn` | 19 regions, 52 municipalities in the north | name, one per code | 0 → 4 of 7 |
| FR | `NUTS3` | 96 départements | name (the feed has the NUTS codes from before 2016, OSM today's) | 1 → 9 of 9 |
| GR | `GR016` | Crete island | Greek name | 0 → 1 |
| HR | `HR0nn` | 21 counties | name | 0 → 5 of 15 |
| HU | `NUTS2` | 8 regions, joined from 20 counties, and the former region `HU10` | beginning of `ref:nuts:3`; `HU10` as `HU11` and `HU12` | 0 → 1 of 1 |
| IE | `EI0nn`, explicit `FIPS` | 26 counties | name or FIPS | none recorded (2 for the sea) |
| IT | `IT0nn` | 20 regions | name | 0 → 31 of 31 |
| LT | `LT0nn` | 10 counties | name | 0 → 1 of 1 |
| MD | `MD0nn` | 37 districts and cities | name | 0 → 1 of 1, 8 of its 42 areas missing |
| PL | `PLnnnn` | 380 powiaty | TERYT number (`teryt:terc`) **and** name | 0 → 152 of 153 |
| PT | `PT0nn` | 18 districts of the mainland | name | 0 → 6 of 8 |
| PT | `PT002`, `PT003` | seven Azorean islands | code and group name | 0 → 2 |
| RS | `RS003` | City of Belgrade | name | 0 → 1 |
| RO | `RO0nn`, `NUTS3` | 41 counties and Bucharest | name | none recorded |
| SK | `SKnnn` | 79 districts, Bratislava, Košice | name | 0 → 12 of 12 |

(Files recorded on 2026-12-23, ended ones too, and for HU and SK on 2026-12-25. A file can have several
warnings or areas.)

- **Belgium.** [Replaying the national CAP files](../research/2026-12-licences-weather.md#countries-with-code-only-or-partial-warnings)
  on 28 December confirmed seven NUTS2 name matches. The eighth, BE004, names
  Brabant without saying which modern areas it covers. No additional geometry
  from the archive, so we keep a single live feed.
- **Samples of 27 December 2026.** Cyprus, Crete and the central and eastern
  [Azores groups](https://jo.azores.gov.pt/pdf/jornais/I-2024-061-S0.pdf#page=12)
  use OSM island outlines, excluding the sea between islands. Only the City of
  Belgrade is confirmed by [RHMZ §4](https://www.meteoalarm.rs/eng/terms_and_conditions2.pdf#page=3)
  and OSM's RS-00. No extension to the rest of Serbia or Kosovo.
  [Met Éireann](https://www.met.ie/Open_Data/Warnings/Met_Eireann_Warning_description_June2020.pdf)
  specifies FIPS codes for grouped counties. No assumption that EMMA numbers are FIPS.
- **Not placed:** most services' marine areas and custom zones, including most of
  Greece, Montenegro, Bosnia, Madeira, the western Azores and Moldova's ambiguous names.
  Malta, North Macedonia and Denmark lack verified warning areas. No use of EUMETNET's
  standalone boundaries. The [WIS2 notifications](https://api.meteoalarm.org/mqtt)
  contain only bounding boxes inline. The sample of retained Serbian geometry links
  had already expired (HTTP 403). A box cannot stand for a warning polygon.
- **By name** means the warning's own `areaDesc` against `name`, `name:en`, `alt_name` and
  `official_name` of one kind of area in that country, without accents, case and words like "county". A name that two areas have
  counts for neither. A renamed or new area therefore gets no outline, never a wrong one.
- **Italy:** its warnings are for whole regions. The text can name a part of it ("expected Alps"),
  and the card shows the text.
- **Hungary's `HU10`:** the service still uses this number of Central Hungary, which OSM no longer has. NUTS 2016 split
  it into `HU11` (Budapest) and `HU12` (Pest), says Eurostat's
  [table of the changes](https://ec.europa.eu/eurostat/documents/345175/629341/NUTS2013-NUTS2016.xlsx) ("discontinued; split
  into new HU11 and HU12"). The new codes are in [Regulation (EU) 2016/2066](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32016R2066),
  which applies from 1 January 2018.
- **Several codes** of one type in an `<area>` are several areas; codes of another type name the same ones again.
- **Numbers in OSM can be wrong:** on 2026-12-25 `ref:cobe` was wrong for three Czech districts (Krnov had
  Kroměříž's). So Czech districts go by their official names, and a Polish warning also has to
  name the powiat of its number. 119 recorded Polish and Bulgarian codes agree with OSM by name, none differs.
- **The file:** 442 kB (279 kB gzipped). Lines are simplified to 200 m, less for small areas, and
  rounded to 0.001°. A line between two areas is stored once for both, so neighbours neither overlap nor
  leave a gap. Islands and exclaves under ~400 m are left out. Compared with OSM's exact lines at 60
  random points per area (all but Hungary's), no point more than 171 m from a border was on the wrong side.
- **Making it again:** `node scripts/data/warning-areas.ts`, after a reform of districts or for another
  country. It asks Overpass three times (~310 MB in all) and the Czech statistical office once, and stops
  if a country has more or fewer areas than expected.
- **Licence:** © OpenStreetMap contributors. The file is a database derived from OSM and is itself available
  under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), as it says at its top. The numbers of
  the Czech districts are the Czech Statistical Office's (ČSÚ, classification CISORP,
  [CC BY 4.0](https://csu.gov.cz/conditions_for_use_and_further_dissemination)).
- **Nothing of EUMETNET's outlines** is in it, and they weren't compared with it either. With
  `PLACES_METEOALARM_AREAS=1` OSM's outline goes first; a warning with one of EUMETNET's is still never sent out.
- **Cost:** 4 ms of CPU at start and 1 MB of memory, at most 5 MB once every area was needed. Warnings for
  one area share its outline.

### GeoSphere Austria (AT)

- **One request every 5 minutes** (~30 kB): every warning with the merged area of its
  municipalities, `wtype` (1 wind, 2 rain, 3 snow, 4 black ice, 5 thunderstorm, 6 heat,
  7 cold; the warning page's own configuration) and `wlevel` (1 yellow, 2 orange, 3 red),
  start and end as Unix times. The automated thunderstorm warnings (`gwa…`, an hour each)
  come with the others, often several back to back over one place: a place gets them as one
  warning from the first start to the last end (`mergeChains`, for every source: same type,
  level and text, times that touch).
- **Projection:** the API answers in EPSG:31287 (MGI / Austria Lambert); `geosphere.ts`
  converts the areas to WGS84 once per poll (checked against GDAL within a metre). GeoSphere
  simplified the outlines by ~375 m.
- **No texts:** `getWarnstatus` has none. The per-point endpoint (`getWarningsForCoords`) has
  the German and English texts (impacts, advice), one request per warning and point; not used
  yet, so a card shows the translated type and the times.
- GeoSphere warns for the settled areas only: high alpine regions get no warning.

### MeteoLux (LU)

- **Two regions.** MeteoLux warns for "north" and "south" (or "all"). Their border is the
  parallel **49.8204° N**: MeteoAlarm's areas "Luxembourg-North" and "Luxembourg-South" (which
  MeteoLux feeds) meet on that line. The service cuts Luxembourg's outline (from
  `imagery-coverage.json`) there.
- **Every 10 minutes six requests**: one point in each region (Clervaux, Luxembourg City) in
  French, German and English. A warning's French text is its own (`lang: "fr"`), the others
  are translations; only weather warnings (`group` 0), not floods or air quality. A point
  needs one answer per poll (a failed translation only leaves that language out); with none
  its region keeps the last warnings.
- `level` 2 yellow, 3 orange, 4 red; `type` as MeteoLux's app names it (2 wind, 3 rain, 4 snow,
  5 black ice, 6 thunderstorm, 9 heat, 10 cold). Times without a zone are read as
  Luxembourg's local time.
- No warning was in force while this was built (2026-12-11): the parser's fixture is
  hand-written in the API's documented structure (OpenAPI `Vigilance`). Check the first real
  warning against it.

Only warnings of severity "moderate" or stronger are shown; "minor" ones (light frost,
light snow) are left out as noise. The colours don't line up across borders: DWD's yellow is
"minor" (left out), its orange "moderate", while KNMI's, GeoSphere's and MeteoLux's yellow
is "moderate" (shown). So at the German–Austrian border a yellow warning shows on the
Austrian side and not on the German one. The publisher's texts are shown when they are in the UI
language — DWD's in German, KNMI's in Dutch and English, MeteoLux's in French, German and
English (GeoSphere sends none, MeteoAlarm's always show); otherwise the card shows the translated warning type and
time only.

### KNMI (NL)

- **Access:** the KNMI Open Data API lists the dataset's files, newest first
  (`/open-data/v1/datasets/KNMI-public-weather-warnings/versions/1.0/files`), then asks for
  a temporary download URL of the newest `.json` file: one request every 10 minutes, three when there is a new file.
  The older `waarschuwingen_nederland_48h` dataset stopped updating on 2026-11-02.
- **Key:** without `KNMI_API_KEY` the service uses KNMI's published **anonymous key**
  (valid until 2027-08-01). Its quota (50 requests/min, 3000/h) is shared by everyone who
  uses it, so it answers 429 at busy times, sometimes for hours; the service then keeps the last
  warnings and logs the hint. The last answer is also on disk with the time it was checked
  (`knmi-warnings.json.gz` in `PLACES_CACHE_DIR`, a few kB), so a restart doesn't lose it: it keeps
  its real age, and from 35 minutes on the map says "not available". Production should set a free registered key
  (<https://developer.dataplatform.knmi.nl/open-data-api#token>) in `infra/.env`.
- **Content:** one warning per phenomenon (`road-ice`, `wind`, `thunderstorm`, …) with
  `onset`/`expires`, `status` and parts per severity (yellow `Moderate`, orange `Severe`,
  red `Extreme`), each with a MultiPolygon area. Only `operational_status: Actual`,
  `warning_type: warning` and parts that aren't expired or cancelled are used.

### On the map

The layer "Weather warnings" (layers menu, off at first) draws the area of every warning in the
colour of its severity, for now, the rest of today, tomorrow or the day after: services rarely
warn further ahead. Web: `weather/WarningsLayer.tsx`, Android: `ui/WarningsLayer.kt`; what a view
shows is `warningsMap.ts` and its port `core/model/WarningsMap.kt`, tested with the same cases
(`packages/shared/src/fixtures/warnings-map.json`).

- **`GET /api/places/v1/warnings/map?sources=…`** (`apps/places/src/weather/map.ts`): all
  warnings in force or ahead, without texts, and their areas simplified as polylines of three
  decimals. An area that several warnings share is sent once. The apps ask every 4 minutes.
- **Size:** areas are simplified to 500 m. If a storm has more than 40,000 points after that, all
  of them get coarser, up to 8 km, before anything is left out. Measured on 2026-12-25: 136 warnings of that
  morning are 81 kB, **35 kB gzipped** (15 kB of it the outlines of the countries without
  areas), built in 27 ms. A made-up storm of 400 warnings (that day's areas, copied and moved):
  **74 kB gzipped**. All of Europe at once, 4,000 warnings: 245 kB, 0.6 s to build at the first
  time and 0.35 s after a poll. An answer is kept for 30 s for all users.
  Live on 2026-12-25 at 12:21 UTC, one poll of all 33 feeds: 363 warnings instead of 104, 259 of them with
  OSM's outlines (215 in Poland), 92 kB gzipped instead of 28, and 9 countries with a gap instead of 14. One of
  the 9 was Hungary, for `HU10`, which had no outline then.

  With OSM's outlines the recorded feeds of 2026-12-23 give 98 warnings instead of 69 and **43 kB gzipped** instead
  of 24. Made-up storms of warnings for these areas alone: 400 for one area each 67 kB gzipped, built in
  0.15 s; 400 for three each 97 kB, 0.3 s; 4,000 for three each (every area several times) 79 kB, 0.5 s of CPU at the first time and
  0.1 s for each later answer, on a very busy machine. Each area is simplified and encoded once, however many warnings share it.
- **`GET /api/places/v1/warnings/areas?id=…`** (1 to 50 ids): the full texts and the areas as
  published, [OSM's outline](#outlines-from-openstreetmap) of a named area or
  [DHMZ's sea area](#croatian-sea-areas). A tap on
  the map asks for them, shows the texts uncut and draws that area as a
  dashed line. A warning with OSM's outline has `osmArea`, the area in the service's own words: the card shows it and says
  where the outline is from. `areasMissing` says that the warning also holds outside the
  outlines in this record. For a Croatian warning that names both land and sea, the land
  record keeps that flag for older clients even when newer ones draw the sea separately.
  An area that several of the warnings share is sent once. From zoom 9 a tap opens the place there,
  whose card has the texts, and draws the
  exact areas the same way.
- **Not available is not "no warning".** `gaps` names the countries whose warnings the map can't
  show, or not all of them. They are hatched in grey (all but `coast`), the legend names those in view, a tap says
  why, and the layer doesn't say "nothing here" while one is in view:

  | `why` | When |
  |---|---|
  | `none` | We read no service for it: small states and neighbours of the region without a feed |
  | `areas` | It has warnings now whose area we don't have, or may not pass on (below), or a warning file couldn't be read |
  | `coast` | The only warnings without an area are for the sea or the coast. On land the map is complete, so the country is not hatched; the legend and a tap say that these warnings are not drawn. Only for clients that ask with `&coast=1`: the Android app up to 0.10.0 gets `areas` |
  | `old` | Its service hasn't answered for 10 min (MeteoAlarm), 20 min (DWD, GeoSphere, AEMET, FMI, ANM) or 35 min (KNMI, MeteoLux) |

  `isCoast` checks both the 8xx codes and the area's names in every language for
  Poland, Finland and Latvia. Met Éireann explicitly lists EI805–EI825 as sea codes.
  Where land may be included (Montenegro's Adriatic coast region), the hatching stays.

  A country whose warnings name their area by a code only is no gap on a day without warnings:
  then the empty map is right. In the recorded feeds of 2026-12-23, 8 countries have some without an area (12 without
  OSM's outlines): Greece, Spain, Croatia, Portugal, Serbia, Moldova, Ireland and Montenegro. A neighbour
  whose outline `countryAt` doesn't know (Russia with Kaliningrad) isn't hatched, but the legend says "no data" there.

  **Open:** a place card in a hatched country says nothing about warnings we can't place. Decided on
  2026-12-25: no line for it, because a notice that is nearly always there teaches people to ignore warnings.
  One week after OSM's outlines are live, count how often each country is still hatched and whether it is
  for a sea area, then decide again. To count: save `GET /api/places/v1/warnings/map?sources=meteoalarm` once an
  hour and list the `gaps` with `why: "areas"` (add `&coast=1` to leave out the sea areas we recognise; for the
  others look at the codes in that country's Atom feed).
- **Age:** "Sources and age" in the legend says when each publisher was last asked with success
  (MeteoAlarm: the oldest of its countries that aren't gaps). An answer older than 10 minutes,
  or MeteoAlarm warnings the server had read more than 10 minutes ago, mark the layer as old.

**May we show the areas?** Read again on 2026-12-25:

| Publisher | Terms | What follows |
|---|---|---|
| DWD, KNMI, GeoSphere Austria | CC BY 4.0: name the source, link the licence, say what was changed | credit on the map and in the legend, "The areas are simplified" |
| MeteoLux | CC0 | credited all the same |
| MeteoAlarm, areas in the warnings | [§5](https://meteoalarm.org/en/live/page/terms-and-conditions) lets everyone redistribute the "Information". Modified, it "must be redistributed along with the same Information without any material change" | the simplified area only together with the exact one and the text, one tap away, with service, time of issue, link and disclaimer |
| MeteoAlarm, areas named by a code, outline from OSM | the warning as above; the outline is ours to give, under the ODbL | the service's text and its own words for the area, with a note that the outline comes from OpenStreetMap, and that not all areas are drawn where one is missing |
| MeteoAlarm, EUMETNET's outlines of the area codes | "Content" of EUMETNET (§4), no licence to pass it on | We **never send the outlines to clients**, even with `PLACES_METEOALARM_AREAS=1`. The country remains a gap (`areas`). The [permission request](licence-requests.md#meteoalarms-area-outlines) is still an unsent draft. |

MeteoAlarm's "at most ten minutes, five on average" holds: 4 minutes for our poll, 30 s for the
kept answer, `max-age=30`, 4 minutes until an open map asks again.

## Forecast (DWD MOSMIX)

- **Product:** MOSMIX_L, DWD's statistical point forecast: hourly values for 10 days for about
  5,600 stations worldwide, issued four times a day (03, 09, 15, 21 UTC). One file per station,
  `https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/<id>/kml/MOSMIX_L_LATEST_<id>.kmz`
  (a ZIP with one KML, ~17 kB; 340 kB unpacked).
- **Licence:** DWD Open Data, GeoNutzV / CC BY 4.0, attribution "Deutscher Wetterdienst"
  (shown under the forecast with the station's name and distance).
- **Stations:** `apps/places/src/weather/mosmix-stations.json`, all 5,649 of DWD's station
  catalogue (234 kB), built by
  `node scripts/data/mosmix-stations.ts` (`[id, name, lon, lat, height m]`; positions there are
  degrees and minutes). Committed:
  it changes rarely, and the service needs no second site at runtime. The list has no box:
  the service answers within the region's (`apps/places/src/region.ts`, 1.5° around it
  included), so a new country needs nothing here. Germany, Austria, Switzerland and
  Luxembourg have a station within 40 km everywhere, the Netherlands and Belgium but for small
  parts (1 % and 4 % of their land), Spain for 39 % of its land, Romania 27 %, Bulgaria 16 %
  (grids of 0.1° and 0.3°, 2026-12-23): a place farther than 40 km from every
  station gets [MET Norway's forecast](#forecast-far-from-every-station-met-norway).
- **How we use it:** `GET /api/places/v1/forecast?lon=&lat=` (`apps/places/src/weather/mosmix.ts`)
  takes the station best suited to the place (the next one if its file is missing), fetches
  its file when first asked and keeps it for an hour (at most 1,500 stations in memory, as
  numbers, 2.5 kB each: `hours.ts`), and answers the next 24
  hours (temperature `TTT`, precipitation `RR1c`, wind `FF`, sky from the significant
  weather `ww` and cloud cover `N`) and up to 7 days (min/max, rain, the day's most notable
  weather between 07 and 21 h, dates on the place's clock, [time-zones.md](time-zones.md)). Rain and sky belong to the hour before
  the time stamp, temperature and wind are at it. Place cards show it under "Weather": now, on a tap each of the 24 hours with
  its rain and wind, and the days. People read "15:00" as the hour from three to four, so the
  apps label an hour by its beginning: rain and sky from the value at its end, temperature and
  wind from the one at its beginning (`hoursAhead`, web `weather/hours.ts`, Android
  `core/model/ForecastHours.kt`). Wind is in mph for those who chose miles.
- **Which station:** the nearest, unless it lies far above or below the place. Many stations
  are on summits (Brocken 1,142 m, Großer Arber 1,446 m, Hornisgrinde 1,119 m …), and a summit
  is several degrees colder and much windier than the villages below it. So the place's
  ground height comes from the terrain archive the map's hillshade uses
  (`data/tiles/terrain.pmtiles`, `PLACES_TERRAIN_FILE`, `packages/shared/src/terrain`; Valhalla's
  `/height` only where it has none, ADR 0017), and a height difference beyond 100 m counts
  like distance: every
  20 m like one km more. Torfhaus (790 m) then gets Schierke (609 m, 8 km) instead of the
  Brocken (5 km), Sasbachwalden (280 m) Achern instead of the Hornisgrinde. On the summit
  itself, and in flat country, the nearest station still wins. Without a height (no terrain
  archive, outside it, and no answer from Valhalla within 2 s) it is the nearest station.
  On 1,529 random points the terrain picks the same station as the SRTM tiles Valhalla had
  before in 99.1 %; the rest are mostly the Rhenish open-pit mines, which SRTM (2000) shows
  up to 300 m too high (research/2026-12-elevation.md).

## Forecast far from every station (MET Norway)

- **Product:** Locationforecast 2.0 of the Norwegian Meteorological Institute, for any point on
  Earth: `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=40.3&lon=-1.1&altitude=900`
  (JSON, 60 kB, 4.6 kB gzipped; no key). Hourly for two to three days, then a value every six
  hours, ten days in all. `complete` and not `compact`: only it has the six hours' lowest and
  highest temperature.
- **Licence:** "all data and products are licensed under the Norwegian Licence for Open
  Government Data (NLOD) 2.0 and Creative Commons 4.0 BY International licences"
  ([licence](https://api.met.no/doc/License), read 2026-12-23), credit "Based on data from MET
  Norway". Shown under the forecast, linked to CC BY 4.0.
- **When:** only where no MOSMIX station is within 40 km, inside the region's box, and only for
  clients that can credit it (`&sources=dwd,metno`). An app from before this names no sources
  and would print DWD's name under it: it gets a 404 there, as before. A station whose file is
  missing is not replaced by MET Norway.
- **What it is sent:** the nearest point of a 0.1° grid (up to about 7 km away) and the place's
  height rounded to 100 m (it corrects the temperature), never the place, nothing about who
  asks. The privacy pages say so. Outside the Nordic countries this costs nothing: MET
  Norway's own grid there is 0.1° too, and on 12 of 12 places in Spain, Portugal, France,
  Romania, Bulgaria, Iceland and on Norway's coast the rounded point gave the same 48 hours as
  the exact one. Inland in the north, where its model is finer, the temperature differed by
  0.7 °C (Røros) and 0.4 °C (Kuusamo) on average (2026-12-23).
- **Its [terms](https://api.met.no/doc/TermsOfService)** (revision of 2026-11-05) and how
  `apps/places/src/weather/metno.ts` keeps them: a User-Agent with a contact
  (`PLACES_USER_AGENT`); fewer than 20 requests a second in all (ours: 5, four at a time; with
  40 waiting the next is refused); nothing asked again before `Expires` (about 30 minutes
  ahead), then with `If-Modified-Since`; after a 429 or 403 it is left alone for 15 minutes.
  At most 1,500 points in memory, 2.5 kB each. While it fails, the last forecast answers for
  up to a day.
- **Reading it:** its rain and symbol are for the hour that follows a time stamp, MOSMIX's for
  the hour before; ours is MOSMIX's way. The six-hour values become hours too (temperature
  between the two, with the six hours' lowest and highest in it, a sixth of the rain each), only
  for the days: the next 24 hours are always its hourly ones.

## Wind and temperature on the map

Two layers of the layer picker, one at a time: temperature or wind in Europe for the next five
days, every three hours. The colours lie under the roads and the numbers under the place names, so
the map stays readable. The card has the time (a slider that plays), the scale, the value in the
middle of the map, and how old the forecast is.

- **Product:** ICON-EU, DWD's weather model for Europe (6.5 km), parameters `T_2M` (two metres
  above the ground), `U_10M` and `V_10M` (the mean wind at ten metres, from the west and from the south).
  One GRIB2 file per parameter and hour, ~1 MB:
  `https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/<PARAMETER>/r/<YYYY-MM-DDTHH%3A00>/s/PT<hhh>H00M.grib2`
  (the older `weather/nwp/icon-eu/grib/` is gone, checked 2026-12-25). The runs of 00, 06, 12 and
  18 UTC reach 120 hours ahead; those between them 51, we leave them out. A run is complete about
  3 hours 10 minutes after its start, and DWD keeps a day of them. From hour 78 on there is a
  temperature every three hours only: hence our steps.
- **Licence:** CC BY 4.0 ([dwd.de/copyright](https://www.dwd.de/copyright), checked 2026-12-25).
  We change the data, so the credit is "Based on data from Deutscher Wetterdienst", on the card and among
  the map's credits.
- **Why not MOSMIX,** which the place cards use: it has values for stations only, and between two of
  them nothing. The map says that it is a model and that a place's own forecast is closer. The two differ
  little: at 160 stations, 24 hours ahead (2026-12-25), the temperature by 0.6 °C in the median (90 %
  within 1.4 °C, 7.6 °C on a summit of 2,200 m, which a cell of 6.5 km doesn't have) and the wind by 2 km/h
  (90 % within 6 km/h).
- **A picture's colours are its values** (`WeatherMapResponse` in `packages/shared`). The service
  (`apps/places/src/weather/weather-map.ts`) sends PNGs with a palette whose index is the value: °C + 100,
  m/s + 1, tens of degrees + 1 for where the wind comes from, 0 for no data. The map draws the file as it
  is, and the apps read the numbers out of the same file (`forecastMap.ts`, Android
  `core/model/ForecastMap.kt`, same test cases), so colour and number can't contradict each other
  and no request is needed for a value.
  `GET /v1/weather-map` has the hours, the area and the scale,
  `GET /v1/weather-map/<run>-<hour>/<temperature|wind|direction>` a picture (1200 × 1173 pixels of 1/16°
  in Web Mercator, 190, 220 and 33 kB; the direction a quarter as wide and high).
- **GRIB2 without a library:** `grib.ts` reads just what DWD writes, the triangular grid with CCSDS (AEC)
  packing, in ~35 ms per file. Compared with ecCodes on five whole files and two trimmed ones: every
  value identical. Anything else is an error, not a guess. The grid is the model's own triangles:
  a table says which cell is nearest to a pixel (made once from `CLAT` and `CLON`, 0.9 s, 5.6 MB). 0.4 % of
  the area, its corners, is farther than 0.1° from every cell and stays clear; Iceland, the North Cape,
  Crete, Lisbon and Tbilisi are covered.
- **Costs:** nothing is fetched until somebody looks. An hour then takes 1 MB (temperature) or 2 MB (wind) from
  DWD and ~0.25 s of CPU per picture, in pieces of at most ~0.1 s, and stays on disk
  (`data/places-cache/weather-map`, 18 MB per run, two runs kept). The eight hours after it are made ahead, two at a
  time. The process grew by 45–70 MB while it made them (measured 2026-12-25). That is too close to
  the 448 MB of `compose.8gb.yml`, which turns the layers off; `PLACES_WEATHER_MAP=0` does so elsewhere. The
  apps then say that the layer can't be loaded, as with a server older than this.
- **When DWD is down** the last run stays for up to 36 hours. A run older than 14 hours is said to be old
  on the card (all being well it is at most ten).

## Rain radar (DWD)

- **Layer:** `dwd:Niederschlagsradar` from the DWD GeoServer WMS (`https://maps.dwd.de/geoserver/dwd/wms`),
  the German radar composite (RV product): 1 km, every 5 minutes, measured values plus a
  two-hour nowcast. The time dimension's end is the last forecast step, two hours after the
  last measurement.
- **Licence:** DWD Open Data, GeoNutzV / CC BY 4.0. Attribution "Deutscher Wetterdienst"
  (shown in the map attribution while the layer is on, with MeteoSwiss, GeoSphere Austria and
  EUMETNET OPERA, see below).
- **Coverage:** Germany and the border areas of NL, BE and LU; Switzerland, Liechtenstein and
  Austria from their own products, the rest of Europe from OPERA (both below). Where none of
  them measures the image is grey, with DWD's magenta coverage line where OPERA has nothing
  either — that is DWD's rendering, not an error.
- **How we use it:** `apps/places/src/radar.ts` reads the layer's own capabilities (37 KB,
  every 2 minutes) and offers 13 frames (last hour and the forecast, 15-minute steps). Each
  frame is **one image of the whole radar area** (1200 px wide, Web Mercator, ~80 KB),
  fetched once for all users and cached in memory (measurements for good, forecast frames for
  5 minutes); the map shows it as an image source. While someone has the radar open, the
  service fetches the missing frames ahead, two at a time. Only frames in the product's window
  can be requested, so the proxy can't be used for arbitrary DWD requests.
- **Speed:** DWD renders the whole-area image in about 8 s (tile by tile, at 0.4–4 s each, the
  overlay took ~20 s to appear); cached frames come back in milliseconds.

### Switzerland, Liechtenstein and Austria

DWD's composite has no data south of the Alps and east of about 14° E (grey). The places
service draws the two countries' own products into DWD's frames (`apps/places/src/radar/`), in
DWD's colours, so the map stays one image per frame:

| | MeteoSwiss radar composite (CH, LI) | GeoSphere Austria nowcast (AT) |
|---|---|---|
| Product | RZC, precipitation rate of the five Swiss radars (STAC collection `ch.meteoschweiz.ogd-radar-precip`) | `nowcast-v1-15min-1km` (INCA: radar and stations), precipitation sum of 15 minutes |
| Grid | 710 × 640 cells of 1 km, LV95 (EPSG:2056) | 701 × 431 cells of 1 km, Austria Lambert (EPSG:31287), 8.1–17.7° E, 45.5–49.5° N |
| Times | every 5 minutes, ~2 minutes late, measurements only | a run every 15 minutes: its analysis (the 15 minutes before its time), then 3 hours ahead; the last six runs can be asked for |
| File | ODIM HDF5, ~90 kB, named by its time (no catalogue request) | NetCDF (HDF5), a whole run ~1.3 MB, one step ~0.7 MB |
| Licence | CC BY 4.0, "Source: MeteoSwiss" ([terms of use](https://opendatadocs.meteoswiss.ch/general/terms-of-use)) | CC BY 4.0, "GeoSphere Austria" |
| Limits | none published | 5 requests a second, 240 an hour |

- **Where which:** in Switzerland and Liechtenstein MeteoSwiss's measurement, else (forecast
  frames, cells it has no value for) GeoSphere's nowcast where its grid reaches (eastern
  Switzerland); in Austria GeoSphere's; elsewhere DWD, and where DWD has no data (its grey,
  126/126/126 at 30 %, and its magenta coverage line) MeteoSwiss's or GeoSphere's. Country
  areas come from the imagery coverage outlines (`apps/places/src/imagery-coverage.json`).
  A measured frame gets the analysis of the GeoSphere run of its time, never a forecast in
  place of DWD's measurement: a frame newer than GeoSphere's newest run (the "now" frame,
  mostly: GeoSphere's analysis comes ~15 minutes after DWD's) keeps DWD's data in Austria and
  gets the newest run's forecast only where DWD has none, until the analysis is out (it is
  made again every 5 minutes until then). Frames more
  than 75 minutes before the newest run have none (six runs are kept). Asked without a
  `start`, the API leaves out a run's steps that are already past (the newest run's analysis
  too), so every request names its times.
  Forecast frames have no MeteoSwiss (it measures only): they show GeoSphere's nowcast in
  Austria and its grid's part of Switzerland (east of 8.1° E), DWD's own forecast in the rest
  of northern Switzerland, and DWD's grey south of the Alps west of 8.1° E.
  South of DWD's own grid (below ~45.7–45.95° N: Como, Bergamo, Trieste) DWD's image is
  transparent, not grey, which reads as "no rain": with OPERA (below) the frame shows its rain
  or grey there. Without it the rain of the two ends at that line.
- **Credit:** the frames with the two drawn in are only for clients that name them in the
  credit line: `GET /v1/radar/<frame>/image?sources=meteoswiss,geosphere`.
  The service leaves out products whose publishers the client does not name.
- **Reading the files:** [jsfive](https://github.com/usnistgov/jsfive) (pure JavaScript HDF5
  reader, no native code; 1.7 MB in node_modules and pako's 1.7 MB, the places service only), for both
  formats. GeoSphere's `rr` is int16 in units of 0.01 kg m⁻² (0.01 mm) per 15 minutes, ×4
  for mm/h; negative values (−999) are no data. The file says so in `scale_factor` and
  `missing_value`, but jsfive doesn't show rr's attributes, so both are assumed (checked
  against the API's point series). jsfive logs "Attribute REFERENCE_LIST type not
  implemented" for NetCDF's dimension scales: harmless.
- **Coordinates:** LV95 by swisstopo's approximate formulas (about a metre), Austria Lambert
  through MGI (EPSG:1618's Helmert, inverted) and LCC on Bessel; checked against the cell
  centres GeoSphere's file gives (within half a metre). The pixel → cell lookup is
  built once per image size (~1.4 M pixels, well under a second).
- **Requests:** only while someone has the radar open (the frames are made then): one
  MeteoSwiss file per measured frame (the one 5 minutes before or after where it is missing:
  the composite has gaps, 9 of the files from 16:40 to 19:20 on 2026-12-11, two of them in a
  row; the storage answers 403 for a missing file; a frame with a neighbour's file is made
  again until its own is 10 minutes overdue, it may just be late, and for as long as asking
  for its own failed otherwise; a frame whose file and both neighbours are missing stays
  incomplete, made again every 5 minutes while watched), GeoSphere two requests at a time
  (its limit is 5 a second), GeoSphere's newest run once per run (its metadata every
  5 minutes), one step for a past frame; each file once, a failed one again after 2 minutes
  (60 s timeout; no frame waits for it, below). GeoSphere's first answer for a run took
  20–47 s on 2026-12-11 (the same address again: under a second, it caches by address; one
  step: under a second); the service asks for each run once, so it always waits that long.
  When the metadata is behind a new run (the run's answer then starts after the frame), it is
  read again once; a measured frame whose analysis is kept needs no metadata. A run's offset
  is its place in the metadata's `available_forecast_reftimes` (a run GeoSphere skipped isn't
  there: that frame gets no GeoSphere, and won't later), and a step counts as a run's analysis
  only if its `leadtime` says 0 (else it is used only where DWD has no data, like the "now"
  frame's).
- **Never slower than DWD:** each of the two gets at most 6 s, or until DWD's image is there
  if that takes longer (what came by then is drawn in); the one not there in time is left out
  (MeteoSwiss's file comes in about a second, so a frame that needs GeoSphere's new run has
  Switzerland at once), and the frame is made again as soon as it is there (if it brought a
  grid; after a make of the frame that is running then, not joined to it, and once for all
  products that come meanwhile). A frame made before with both isn't replaced by one
  without them for 15 minutes: it is served (with the short `max-age`) while the new one is
  tried again, at most once a minute. Such a frame (or one a source failed for) goes out with
  `max-age=15` instead of 300, and the web app asks again 15 and 60 s after a frame that took
  over 5 s, or after any frame in the first minute after the radar was turned on (one made
  from memory may be a partial one), while it stays on screen (`&again=1`, `&again=2`: new
  addresses for the browser's cache; no loading sign meanwhile). The Android app gets the full frame
  the next time it shows it. A frame a source was missing in is made again after 5 minutes,
  not kept for good; until then (and a forecast frame until its new version is made) the one
  made before is served at once. DWD's images are kept apart from the composites, so a frame
  made again once a late product came doesn't download DWD's (one made again after 5 minutes
  does: a forecast frame's DWD image may have changed).
  Measured on 2026-12-11: a frame composited in ~1.7 s once its files are there, nearly all
  of it waiting for the network: ~70 ms of CPU per frame, ~0.2 s once for the pixel lookup,
  0.2–0.45 s per GeoSphere run parsed.
- **Memory:** the grids are kept as one byte per cell (the colour it gets): at most 12
  MeteoSwiss grids (0.45 MB each) and 24 GeoSphere steps (0.3 MB each: a run and the past
  hour's analyses), the pixel lookup (~13 MB) and 40 composites (~0.1 MB each): ~30 MB,
  dropped (but the composites) when nobody has looked at the radar for 10 minutes. Measured
  2026-12-11 against the real publishers (`--max-old-space-size=384`, 25 minutes of all 13
  frames every minute, then 11 idle): RSS 87 → at most 200 MB, 143 MB at the end; the V8
  heap stayed at 11–12 MB between parses (the grids and images are outside it); parsing a
  GeoSphere run takes ~33 MB of heap and ~23 MB of buffers for a moment (measured on two real
  runs of 1.2 MB). Off in `compose.8gb.yml`.
- **Off switch:** `PLACES_RADAR_FOREIGN=0` (in the shell or `infra/.env`, compose passes it to
  the places container) serves DWD's frames as they are. The apps still credit MeteoSwiss and
  GeoSphere then (they don't ask the server what it draws in): more credit than needed,
  harmless for the licences.

### The rest of Europe (EUMETNET OPERA)

OPERA is the radar programme of the European weather services. Its composite shows the rain
where DWD, MeteoSwiss and GeoSphere measure nothing (`apps/places/src/radar/opera.ts`).

- **Product:** `RATE`, the rain rate in 1900 × 2200 cells of 2 km (Lambert azimuthal
  equal-area, WGS84, centre 55° N 10° E), every 15 minutes, measurements only. A GeoTIFF of
  ~1.8 MB (float32 in deflated tiles), named by its time:
  `https://s3.r1.cloud.eumetsat.int/openradar-24h/YYYY/MM/DD/OPERA/COMP/OPERA@YYYYMMDDTHHMM@0@RATE.tiff`.
  No key and no catalogue request, a missing file is a 404, the store keeps 24 hours. On
  2026-12-23 the files came ~13 minutes after their time.
- **Licence:** CC BY 4.0, credit "EUMETNET OPERA". The
  [documentation](https://eumetnet.github.io/openradardata-documentation/1-ORD-API-overview/)
  says: "The property rights of OPERA composite products are held by EUMETNET, which has
  decided to distribute these products under the CC BY 4.0 license." The files name the same
  licence. No request limit is published for the store.
- **No data is not dry:** −9999000 is a cell no radar sees (grey on our map), NaN one that is
  measured and dry. On 2026-12-23 Greece, Turkey, Cyprus and parts of Italy had none.
- **Two images a frame.** DWD's frame keeps its size and its data. OPERA fills in only its
  grey, its coverage line and the corners beyond DWD's own grid. Around it lies a second,
  coarser image (`GET /v1/radar/<frame>/around`, its area is `around` in the frame list): as far
  around the region as the region is wide and high, where OPERA measures
  (`radar/area.ts`; for 51 countries, 1985 × 1991 px, about 30° W–45° E, 32–73° N). DWD's part of it is left
  out, so no rain is drawn twice. Both images' edges lie where MapLibre draws them (it rounds
  corners to 1/8192 of a map tile), or a line would show between them. A small region
  with everything around it in DWD's area (Luxembourg) has no second image.
- **Forecast:** only where DWD and GeoSphere forecast. Around DWD's image every forecast frame
  has the same grey image (`/v1/radar/forecast/around`), and the time bar says "central Europe
  only".
- **The "now" frame** is newer than OPERA's newest composite. It shows that one, at most 30
  minutes older than the frame, until its own is out (never a newer one: the rain would move
  backwards). The answer goes out with `max-age=15` until then. A composite still missing
  45 minutes after its time won't come: the frame stays with the one before.
- **Credit:** only for clients that name it, `?sources=meteoswiss,geosphere,opera`. Older
  versions of the apps get the same bytes as before: on a recording of 2026-12-23, 26 of 26
  images. In the new images, none of the 11.1 million pixels that DWD or a national product
  measured changed.
- **Requests:** one per composite, only while someone has the radar open. A missing one is
  asked for again after 2 minutes.
- **Reading it** (`radar/tiff.ts`, no dependency): ~0.3 s of CPU per composite on a busy
  machine, tile by tile, inflated on zlib's threads. The composites are kept deflated (at most
  8, ~0.2 MB each), one open at a time (4.2 MB, a byte per cell). Frames are drawn one after
  the other, in steps, so other requests get their turn.
- **Memory:** see [hosting.md](../hosting.md#places-memory).
- **Off switch:** `PLACES_RADAR_OPERA=0`. Off in `compose.8gb.yml`.

### Rain in gaps in Italy and Vatican City (Radar-DPC)

The [Dipartimento della Protezione Civile](https://dpc-radar.readthedocs.io/it/latest/)
combines Italian radar and gauges into Surface Rainfall Intensity (SRI), an estimate in mm/h
every five minutes. It adds rain in central and southern Italy and over Vatican City.
Coverage remains partial. On 2026-12-27 the station status files for two different days
contained timestamps from November 2025, so a zero cannot establish that a site was up.

- **Where drawn.** Only in the outer image and only where OPERA has no value. A rate below
  0.1 mm/h or a missing cell (−9999) leaves the grey in place. If OPERA is unavailable,
  there is no mask to fill. No changes inside DWD's frame or to forecasts.
- **Access.** [REST API](https://dpc-radar.readthedocs.io/it/latest/api.html),
  `POST /downloadProduct` with Origin, productType SRI and the UTC frame time in milliseconds.
  Follow only the expected signed S3 object. Check the observation time in the TIFF's
  DocumentName too. The file's creation time was about seven minutes later in our samples.
  The newest frame uses the latest five-minute slot at least eight minutes old, never newer
  than the frame and at most ten minutes earlier. One download at a time, retry after five
  minutes, with the usual hourly check when idle. A late file can join the next rendering.
  A 404 allows an earlier slot within the same ten-minute limit. After 45 minutes a missing
  file is treated as a gap. On other failures only cached grids can stand in.
- **Grid.** 1200 × 1400 cells of 1 km, WGS84 transverse Mercator centred at 42° N, 12.5° E,
  upper left (−600 km, 650 km). Read one LZW strip per row. Keep at most eight grids of
  colour classes (13.44 MB), dropped on idle. Disabled with OPERA.
- **Reuse.** Radar-DPC permits commercial use, copying, modification and redistribution
  under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The reprojected,
  recoloured OPERA + Radar-DPC image is shared under that licence. EUMETNET OPERA's input
  remains CC BY 4.0. Web and Android name both sources, the adaptation and the licences.
  Only `/around?sources=opera,dpc` gets this version, cached separately.
- **Check.** At 03:50 UTC on 19 December and 10:50 UTC on 22 December 2026 the four SRI cells
  around Vatican City reported 20.845–27.705 and 0.315–0.465 mm/h respectively. Both Rome
  airports reported rain at both times (METAR, LIRA and LIRF). The coarser map samples the
  centre of each pixel, so a small shower can fall between samples.

## Air quality

- **API:** Luftdaten API v4, `https://luftdaten.umweltbundesamt.de/api/air-data/v4`
  (`/stations/json` daily, `/airquality/json` for the last four hours, hourly). v3 is being
  switched off (410 "brownout" responses since November 2026).
- **Licence:** Datenlizenz Deutschland – Namensnennung – 2.0. Attribution "Umweltbundesamt mit
  Daten der Messnetze der Länder und des Bundes".
- **What we show:** the UBA air quality index (0 very good … 4 very poor) and the measured
  components of the nearest active station within 15 km, if its reading is at most 4 h old.
  Times in the API are German local time.
- **Belgium: IRCEL-CELINE**, SOS REST API `https://geo.irceline.be/sos/api/v1/timeseries?phenomenon=…&expanded=true`
  (latest value of every station for NO2 `8`, O3 `7`, PM10 `5`, PM2.5 `6001`; four
  requests an hour). Licence CC BY 4.0 ("All data on this website is published via open
  data endpoints under the Creative Commons Attribution 4.0 license",
  irceline.be/en/documentation/open-data). IRCEL's own index (BelAQI) has ten levels;
  for Belgium, EEA and other networks we apply [UBA's hourly thresholds](https://luftdaten.umweltbundesamt.de/api/air-data/v4/thresholds/json?use=airquality)
  to concentrations rounded to whole µg/m³. The highest component level sets the colour.
  This matched all 5,335 published component levels for the four pollutants in the German trial.
- The nearest indexed station within 15 km wins. On both the place card
  (`/api/places/v1/air`) and the map the apps send `eea=1&national=1`. With only
  `eea=1` the service adds just E2a to UBA and IRCEL. Older clients without either
  flag understand only UBA and IRCEL credits.
- An open place card checks for a reading every 15 minutes while visible and online,
  even with the map layer off. On return it checks once if due. The card shows the date
  and time at the place. An empty answer clears the reading. If a request fails, the
  reading stays only until it is more than four hours old, even offline.
- [Luchtmeetnet](https://www.luchtmeetnet.nl/informatie/download-data/open-data) lists
  CC BY-ND. We use E2a for Dutch observations because we process the values.

### European Environment Agency (EEA)

**Credits.** [E2a measurements](https://sdi.eea.europa.eu/catalogue/datahub/api/records/fe809728-9cec-41c0-a9be-3a8f04600974/formatters/xsl-view?approved=true&language=eng&output=pdf)
© European Environment Agency and [station metadata, data flow D](https://sdi.eea.europa.eu/catalogue/datahub/api/records/83eb503b-d132-4bf4-8f63-df56b7a80370/formatters/xsl-view?approved=true&language=eng&output=pdf)
© European Commission, both [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The apps mark E2a as provisional. OpenWebMap selects, groups and rounds the measurements
and calculates the same five levels as for Belgium, using hourly values for particles too.
The colours are ours. The European Air Quality Index, forecasts and gap-filled data play no part.

**Polling.** One POST per hour to [the download API](https://eeadmz1-downloads-api-appservice.azurewebsites.net/swagger/index.html),
`/ParquetFile/dynamic`, dataset 1, hourly, four pollutants, five hours to include the
four-hour boundary. Only countries in both the [tested list](../../apps/places/src/air/eea-stations.ts)
and the served region. An empty list means all countries to the API, so skip the poll then.
No per-station downloads. The [API guide](https://eeadmz1-downloads-webapp.azurewebsites.net/content/documentation/How_To_Downloads.pdf)
documents a 600 MB limit and HTTP 206 for partial results. We found no published hourly
quota or confirmation from the operator. Keep one poller per server. The service stops
at 210 seconds or 4 MiB compressed. A short-lived worker checks the ZIP and decodes
the Snappy Parquet with `hyparquet` (pure JS, no native library or subprocess).
Limits are 8 MiB of Parquet, 32 MiB declared row groups, 60,000 rows and 30 seconds in the
worker. A failed, partial or empty download leaves the last good snapshot to age out.
Check `eea` in `/api/places/v1/sources`. Set `PLACES_AIR_EEA=0` to disable just this feed.

**Which values count.** The [download service](https://eeadmz1-downloads-webapp.azurewebsites.net/)
uses fixed UTC+1 for hourly start and end, including summer. Its filters use the same
clock with a literal Z. Subtract one hour from the decoded end to get UTC. Reject future
ends, incomplete hours and readings older than four hours, including at serving time.
Use NO₂ (8), O₃ (7), PM10 (5) and PM2.5 (6001) in `ug.m-3` (µg/m³) only.
Use [EEA validity code 1 or, for ozone only, 4](https://eeadata.github.io/AQ.Documentation.AggregationGuide/chapters/02_raw_data.html)
(CCQM.O3.2019). Codes 2 and 3 indicate values below detection, which we omit because
the apps display numeric concentrations. Require a finite nonnegative concentration
even for valid rows, which can contain negative sentinels. [Verification](https://eeadata.github.io/AQ.Documentation.AggregationGuide/chapters/03_preprocessing.html#application-of-validity-and-verification-flags)
is separate (1 verified, 2 preliminarily verified, 3 unverified).
E2a can carry all three. Use one value per pollutant at the newest usable hour of each station.

**Locations.** The [official register](https://discomap.eea.europa.eu/App/AQViewer/download?fqn=Airquality_Dissem.b2g.measurements&f=csv)
returned HTTP 403 on 2026-12-27. We extracted the EEA columns from
[EEAaq's 2025-11-25 snapshot](https://github.com/PaoloMaranzano/EEAaq_R/blob/521f1f8bfe7ec7864af632638383419d1251bfaf/Support_files/stations.rds)
(2024 reports, 2025 for Austria). Its [conversion](https://github.com/PaoloMaranzano/EEAaq_R/blob/main/R/get_stations.R)
keeps the original coordinates and adds a municipality prefix to each local ID. We use the
reporting country from the station's EoI code instead. The snapshot contains 6,789 selected sampling
points at 2,562 stations, eight of them on the Azores, Madeira and Svalbard. Keep fixed points with a known
opening date, no closure and unambiguous coordinates inside our region. The [EEA reporting guide](https://eeadata.github.io/AQ.Documentation.ReportingGuide/tables/SamplingPoint.html)
requires ending a point on relocation. Demand an exact match on country, sampling point
and pollutant after the opening day. Never infer a site from a station name or a nearby
coordinate. New or renamed points have to wait for a new register. Check for corrections
and regenerate after the annual September reporting round or when the viewer recovers.

To reproduce the checked-in catalogue from the pinned extract (Python is only needed
to read this R file), run from the project root:

```sh
mkdir -p data/eea
curl -fL https://raw.githubusercontent.com/PaoloMaranzano/EEAaq_R/521f1f8bfe7ec7864af632638383419d1251bfaf/Support_files/stations.rds -o data/eea/stations.rds
python -m venv data/eea/venv
data/eea/venv/bin/pip install pyreadr==0.5.9 pandas==3.1.2
data/eea/venv/bin/python -c 'import pyreadr; pyreadr.read_r("data/eea/stations.rds")[None].to_csv("data/eea/stations.csv", index=False)'
node scripts/data/eea-stations.ts data/eea/stations.csv > apps/places/src/air/eea-stations.jsonl
```

**Live check, 2026-12-27 07:54 UTC.** For the 49 countries served at the time, 03:00–09:00 on the
download clock gave 603,351 bytes, 20,816 rows and 5,060 sampling points across 25
countries. After the join and filters, excluding DE and BE, **1,308 additional stations**
(2,808 measurements) were current. Of these, 10 ended at 07:00 UTC, 454 at 06:00, 500 at 05:00
and 344 at 04:00. Without new data the last group expired just after 08:00, including all
twelve in Croatia. Coverage is partial and varies by hour. The other 24 countries and the two
added since the trial (Armenia and Georgia) stay disabled until we verify usable observations.

| Additional stations by country | Count |
|---|---:|
| FR | 373 |
| IT | 275 |
| PL | 106 |
| AT | 83 |
| NL | 77 |
| IE | 67 |
| SK | 52 |
| FI | 39 |
| SE | 35 |
| BG | 31 |
| PT | 27 |
| HU | 26 |
| NO | 19 |
| MK | 17 |
| CH, SI | 16 each |
| HR | 12 |
| IS | 11 |
| LU | 9 |
| LV | 7 |
| MT | 5 |
| CY | 3 |
| AD | 2 |

For comparison, running the same join for DE and BE gave 330 and 77 stations. Within
100 m of a current national station were 329 and 72 respectively. All 514 comparable
German NO₂ and O₃ values matched UBA within 1 µg/m³ at the same UTC end. IRCEL was an
hour ahead at 70 of the 72 sites and two hours ahead at one. UBA and IRCEL supplied
415 and 91 stations respectively. Keep those feeds exclusively in DE and BE to avoid
duplicates.

To measure the current gain on a running places service, compare the three cached
responses. This makes no requests to the publishers.

```sh
for suffix in '' '?eea=1' '?eea=1&national=1'; do
  curl -fsS "http://localhost:8091/v1/air/stations$suffix" |
    jq '.stations | group_by(.source) | map({source: .[0].source, stations: length, latest: map(.measuredAt) | max})'
done
```

### National and local air measurements

See the [28 December licensing review](../research/2026-12-licences-air.md)
for publisher terms, excluded feeds and the evidence for Cyprus's summer clock.

The [poller](../../apps/places/src/air/national.ts) requests hourly station observations
only in served countries. Check `air-no`, `air-si`, etc. in `/api/places/v1/sources`.
`PLACES_AIR_NATIONAL=0` disables the group. Station registers stay in memory for 24 hours.
A failed poll leaves the last successful readings to age out. Each dot shows one publisher
and only the components at its latest usable hour. Times below are interval ends unless
specified. Values are provisional µg/m³. The same rounding and thresholds apply as for E2a.
For the same European station code use the newer hour. At the same hour prefer more
components, then the direct source. Cyprus, Finland and Slovenia use different identifiers and locations can differ by over
a kilometre. There the entire country falls back to E2a once no direct readings remain.

- [Land Oberösterreich](https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29)
  (CC BY 4.0). Join network 04 to `stationen/json` by S-code. Prefix with AT4 for
  the European station ID. Request `messwerte/dat` for the four-hour window
  including both possible Vienna offsets. ODV gives interval ends, control stage
  and validity. Keep channel 01, MW1, validity 3, convert mg/m³ to µg/m³.
  Linz Neue Welt's July ODV ends matched the JSON offsets (+02:00).
- [Amt für Umwelt und Energie Basel-Stadt](https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station)
  (CC BY 4.0). Use `datum_zeit` in UTC. Ignore `timestamp_text`, an hour ahead
  even in summer. The 14 July 2026 E2a export matched 40 readings for datasets
  100049 and 100050 to CH0017A and CH0029A within 0.001 µg/m³. Keep 100048
  under its own ID. The 28 December replay returned three sites with eight
  components in Basel and 18 sites with 61 components in Upper Austria.
- [Miljødirektoratet](https://data.norge.no/nb/data-services/839dd201-bf3f-3275-8845-ca9de645d008/luftkvalitetsmalinger-i-norge-api)
  ([NLOD 2.0](https://data.norge.no/nlod/en/2.0)). Norway's `public/obs/utd` has the
  European code, coordinates, explicit offsets and validity with each observation.
- [ARSO](https://podatki.gov.si/dataset/podatki-o-kakovosti-zunanjega-zraka-in-padavin-pm10-o3-so2-co-nox-voc-sestava-delcev-kakovost-padavi/resource/978f3d54-96d2-4167-a456-da7d9e0b8aec)
  (Slovenia, CC BY 4.0). Read the [hourly XML](https://www.arso.gov.si/zrak/kakovost%20zraka/podatki/opis_ones_zrak_urni_xml.pdf)
  at minute 45. Use Ljubljana civil time and omit detection limits like `<2`.
- [FMI and municipal networks](https://www.ilmatieteenlaitos.fi/liite-2)
  ([CC BY 4.0](https://en.ilmatieteenlaitos.fi/open-data-licence)). Both Finnish WFS
  queries (`urban` and `fmi`) return multi-point coverage. Match each tuple by exact
  coordinates to one named point. Read the fields in document order and times as Unix seconds.
- [Department of Labour Inspection (Cyprus)](https://www.data.gov.cy/index.php/el/dataset/trehoyses-metriseis-atmosfairikon-rypon-api)
  (CC BY-SA 4.0). Only the nine documented stations and listed pollutant IDs. The
  Nicosia traffic observation at 09:00 on 2026-12-27 matched E2a for 07:00 UTC
  (PM10 26.1, O₃ 47.3, NO₂ 15.4 after rounding). The July archive matched all 24 comparable
  measurements at UTC+3. Use Nicosia civil time and skip ambiguous or missing
  local hours, falling back to E2a if there are no usable DLI readings.
  As for [timetables](transit-timetable.md#what-cc-by-sa-asks),
  when these observations are included, OpenWebMap's rights in the combined station
  database are under CC BY-SA 4.0 (`databaseLicense`). Each station's own licence remains.
- [ČHMÚ](https://geoportal.gov.cz/php/micka/record/basic/673f1475-1bac-46d7-baea-10aa96c0a8017c)
  (Czechia, CC BY 4.0). Join `airquality_1h_avg_CZ.csv` by registration to an active,
  authorised hourly measurement, value types 8 and 9. Add one hour to the UTC start.
- [Ayuntamiento de Madrid](https://datos.madrid.es/dataset/212531-0-calidad-aire-tiempo-real/information)
  (CC BY 4.0). Join the sampling point prefix to the [station register](https://datos.madrid.es/dataset/212629-0-estaciones-control-aire/resource/212629-0-estaciones-control-aire-csv).
  Only hours marked V, H01 through H24 in Madrid time. This covers the city.
- [Arpae Emilia-Romagna](https://apps.arpae.it/data-hub/aria-hub?embed=1)
  (CC BY 4.0). Match the latest 500 public readings to the active fixed network by
  station ID. Only NO₂ and O₃. The particle series include daily readings.
- [Naturvårdsverket / SMHI](https://datavardluft.smhi.se/52North/api/)
  ([CC0](https://geodatakatalogen.naturvardsverket.se/geonetwork/srv/api/records/64f3850f-fa1a-4cbf-a2b5-a58fb85f8ff3/formatters/xml)).
  Four sequential requests per hour. Use the latest hourly value and group the Swedish
  instruments by the European station code in the procedure name.
- [SEPA / Košava](https://opendata.kosava.cloud/api-docs)
  ([Serbian Open Data Licence](https://opendata.kosava.cloud/legal/license?language=sr-Latn)).
  Use preliminary hourly means at active stations, excluding mobile labs. On 2026-12-27 the snapshot updated
  from 10:00 to 10:10 before 09:19 UTC. Despite the Z suffix both publication and
  observation times were Belgrade time. Seven readings at Krnjača and Zemun TB matched
  [Beoeko](https://www.beoeko.com/) at that local hour. Reject snapshots unless the
  publication time still exhibits this offset. Skip ambiguous clock changes here and
  in every feed without offsets.
- [Federalni hidrometeorološki zavod (FHMZ)](https://zrak.fhmzbih.gov.ba/)
  permits [automatic downloads and publication with credit and a link](https://zrak.fhmzbih.gov.ba/export_service.htm).
  Federation of Bosnia and Herzegovina only. Discover fixed stations and type 0 series.
  Request at most two calendar days, one call per series, at least one second apart
  (publisher minimum half a second). Use only Valid rows in Sarajevo time. Skip an
  unavailable station or series. Stop on a refusal or if three consecutive stations are unavailable.
- [LCSQA / Geod’air](https://www.data.gouv.fr/datasets/donnees-temps-reel-de-mesure-des-concentrations-de-polluants-atmospheriques-reglementes-1)
  (Licence Ouverte 2.0, update date from Last-Modified). Stream today's CSV and, while its readings
  can still be current after midnight UTC, yesterday's too. Cap each at 16 MiB. Mainland France including Corsica uses UTC. Match fixed measurements by
  site and pollutant, quality A, validity 1 or 4 for ozone only. Skip overseas local
  times and estimates. In the 2026-12-27 trial, 388 sites had recent observations,
  including 81 absent from E2a. All 1,107 comparable readings agreed within 0.1 µg/m³.
- [Defra UK-AIR](https://uk-air.defra.gov.uk/about-these-pages) (United Kingdom, `air-gb`).
  Four sequential [expanded SOS requests](https://uk-air.defra.gov.uk/sos-ukair/api/v1/timeseries?phenomenon=8&expanded=true)
  per hour, one per pollutant. The [service capabilities](https://uk-air.defra.gov.uk/sos-ukair/service?service=SOS&request=GetCapabilities)
  specify [OGL v3](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
  in AccessConstraints. Defra [expressly permits commercial use, adaptation and redistribution](https://uk-air.defra.gov.uk/data/so/about/)
  of observations and spatial objects, including monitoring sites. The coordinates come
  from SOS sampling features. All 525 located series matched a feature ID in the capabilities
  on 28 December, and the coordinates checked against the register at
  [Liverpool Speke](https://environment.data.gov.uk/air-quality/so/GB_SamplingFeature_1005)
  and [Belfast Centre](https://environment.data.gov.uk/air-quality/so/GB_SamplingFeature_759).
  No separate [GIS products](https://uk-air.defra.gov.uk/data/gis-licences) are used.
  © Crown 2026 copyright Defra via uk-air.defra.gov.uk, licenced under the Open Government Licence (OGL).
  API responses, station popups, place cards and Android’s map credits include the
  current year. The web map links to the list of sources in the legal notice.
  - Use the latest hourly concentration in `ug.m-3`, excluding −99 and other negative values.
    As elsewhere, colours use UBA thresholds. The UK DAQI uses different averaging periods.
  - SOS assigns separate station and procedure IDs per pollutant. Match station names after
    removing the pollutant suffix. Require each series to have its own point (latitude first),
    with exactly one position across all series of a name. On 28 December 2026 this excluded
    conflicting positions at Camden Kerbside and London N. Kensington. Replay at 14:24 UTC
    gave 173 distinct sites and 474 components ending at 13:00 UTC across the four UK nations.
  - [Defra’s hourly CSV](https://uk-air.defra.gov.uk/data/flat_files?site_id=MY1) uses GMT
    hour ends all year. SOS interprets those as London local time. For example, on 14 July 2026
    Marylebone Road PM10 of 39.614 µg/m³ ends at 01:00 GMT in the CSV and
    [00:00 UTC in SOS](https://uk-air.defra.gov.uk/sos-ukair/api/v1/timeseries/2212/getData?timespan=2026-07-14T00:00:00Z/2026-07-15T00:00:00Z).
    Add one hour in summer. Skip the duplicated 01:00 UTC at the spring change.
    In autumn SOS skips 00:00 UTC. If summer ends start landing in the future,
    compare the two sources again before changing the correction.

**Replay, 2026-12-27 09:19 UTC.** With the same four-hour cutoff on all the downloads,
the map route returned 504 stations with UBA and IRCEL, 1,475 with E2a and 1,938
with the direct networks too (73,961 bytes gzipped). The last count includes only
four sampled FHMZ stations. We replayed the other requests with empty series to
avoid asking the publisher for all 120 series. All 1,938 IDs were distinct.

To refresh the French station coordinates, extract the SamplingPoints sheet of Dataset D
(LCSQA, Licence Ouverte 2.0, published 2026-08-25). Keep unambiguous active fixed points
in WGS84. The script also records the later of the two start dates.

```sh
mkdir -p data/air-fr
curl -fL https://static.data.gouv.fr/resources/donnees-temps-reel-de-mesure-des-concentrations-de-polluants-atmospheriques-reglementes-1/20260825-125844/fr-2026-d-07082026-1.xls -o data/air-fr/points.xls
python3 -m venv data/air-fr/venv
data/air-fr/venv/bin/pip install xlrd==2.0.2
data/air-fr/venv/bin/python -c 'import xlrd,csv,sys
s=xlrd.open_workbook("data/air-fr/points.xls").sheet_by_name("SamplingPoints")
csv.writer(sys.stdout).writerows(s.row_values(i) for i in range(s.nrows))' > data/air-fr/points.csv
node scripts/data/air-france.ts data/air-fr/points.csv > apps/places/src/air/france.jsonl
```

### Outdoor sensors in Armenia

The [AirGradient Map API](https://www.airgradient.com/air-quality-api/) supplies outdoor
PM2.5 in µg/m³. Purple dots are indicative measurements at the sensor. Both apps show
the hour ending in local time, the reading, contributor when supplied, a link to the
monitor and the licence. Only the map asks for `sensors=1`, which adds a separate
`sensors` array. These points have no index, warning, interpolation or place rating.

**Rights.** [AirGradient](https://www.airgradient.com/map/data-sources) allows public API
access and requires a separate licence check per monitor. The [location record](https://map-data.airgradient.com/map/api/v1/locations/1181)
and [public monitor page](https://www.airgradient.com/map/locations/1181) identify the
source, contributor and licence. We require AirGradient as both provider and source and
only [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), which permits
commercial use and redistribution. We filter the readings and convert bucket starts to
ends. As with Cyprus, OpenWebMap licenses its rights in the combined database under
CC BY-SA 4.0. Other publishers and the AirQuality.am pool are excluded.

**Poll.** The [reader](../../apps/places/src/air/airgradient.ts) runs hourly in regions
serving Armenia (`airgradient-am` in `/v1/sources`, disabled with `PLACES_AIR_SENSORS=0`).
It requests current outdoor PM2.5 in the country box and checks the border, provider,
sensor type and a reading from the last 15 minutes. It takes up to eight distinct IDs
in ascending order, rechecks location and licence, then requests one day of hourly and
15-minute buckets. At most 25 serial requests per hour, 64 KiB each and two minutes
in total. On failure it keeps only monitors already checked in that poll and waits for
the next poll. The service expires readings after two hours and ten minutes to allow
for publication delay and the next poll in progress.

**Quality check.** Allow five minutes for publication. Require the latest closed UTC hour
and at least 18 complete hours in the last 24 so a newly connected sensor cannot appear
on a single reading. Each hour needs four distinct quarters within the [catalogue](https://map-data.airgradient.com/map/api/v1/catalog/measurements)
range of 0–1,000 µg/m³. Keep the published hour only if it lies within their range.
Use UTC bucket starts from [history](https://map-data.airgradient.com/map/api/v1/docs)
and geographic time zones for display. The metadata said Asia/Dubai for all seven sites.

From 25 December 2026 00:00 to 28 December 14:00 UTC, six monitors supplied all 516
hourly rows, but five lacked at least one quarter. A seventh supplied four hours, only
three complete. Across the 514 complete hours the published value differed from the
simple quarter mean by up to 3.95 µg/m³. The live poll at 15:00 UTC returned six points
for the hour ending 14:00 UTC in 22 requests. Completeness cannot establish calibration,
continuous sampling or how well a reading represents a neighbourhood.

### Map layer ("Air quality" in the layer picker)

A dot per measuring station in the index colour, the five levels as a legend
([its parts](map-layers.md#legends-and-states)), and on click
what was measured there (time, components, publisher, licence). `GET
/api/places/v1/air/stations?eea=1&national=1&sensors=1` lists every station with a reading of at most 4 h
(`max-age=600`). It comes from the hourly polls above, so
the layer adds **no requests to the publishers**; the browser refreshes it every 15 minutes
while the layer is on and the tab is visible (the Android app: every 15 minutes while it is
on, not offline). A reading older than 2 hours is drawn faded, and the legend then says
so. Publishers report at different times.

**Measured, not modelled.** Nothing is drawn between stations, and the legend says so
("Nothing is estimated between them"). Google's layer is a coloured surface everywhere; a
surface is a model's estimate (interpolation or a chemistry-transport model), and drawn in
the same colours as the measurements it reads as if it were measured. A surface would need
to be a separate, labelled mode. Options checked on 2026-12-06:

| Source | What | Licence / access | Fit |
|---|---|---|---|
| **CAMS European air quality** (Copernicus, ECMWF) | Ensemble median, 0.1° (~10 km), hourly, analysis (assimilates the station data) + 4-day forecast; NO2, O3, PM10, PM2.5, … | The ADS dataset page says CC BY; numerical data from the **Atmosphere Data Store needs a free account** and API key. ECMWF's WMS (`eccharts.ecmwf.int/wms/?token=public`) has `composition_europe_{no2,o3,pm10,pm2p5}_{analysis,forecast}_surface`, but its capabilities say "Registered users only": don't build on the public token | The only surface covering all four countries. Needs a daily ADS download (region subset, a few MB) rendered to images by the places service like the radar. Phase 2, after registration |
| **IRCEL-CELINE RIO** | Interpolated 4 × 4 km, hourly (`https://geo.irceline.be/rio/wms`, layers `no2_hmean`, `o3_hmean`, `pm10_hmean`, `pm25_hmean`, `*_belaqi_rio_value`) | CC BY 4.0 (WMS AccessConstraints) | Belgium only: a surface that stops at the border |
| **Luxembourg** (Administration de l'environnement, data.public.lu) | "Air Quality – Telemetric network": 8 stations, hourly values, its own index; "Geostatistical interpolation": 1 km grid | CC0 | Uploaded **once a day** (~22:00 UTC; monthly JSON whose URL changes with each upload, coordinates in LUREF/EPSG:2169), so up to a day old: not "now". The live stations come from E2a |
| **UBA maps** | Assessment maps (optimal interpolation of RCG model + stations) on umweltbundesamt.de | No live open service found | — |
| **Luchtmeetnet** (NL) | Stations, hourly; also Luchtmeetnet's own model maps | CC BY-ND | Use E2a for adapted data |
