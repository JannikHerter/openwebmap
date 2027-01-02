# Traffic data sources

OpenWebMap only uses traffic data that is **publicly available**. This file documents every
source: who publishes it, the licence, how often it changes, how locations are referenced
and how we map them onto OSM. The [December reuse check](../research/2026-12-licences-traffic.md)
also covers feeds we leave out, including the two opt-ins below.

## In use

### Die Autobahn GmbH des Bundes (DE) — `autobahn`

| | |
|---|---|
| Endpoint | `https://verkehr.autobahn.de/o/autobahn/{road}/services/{warning,closure,roadworks}` |
| Format | JSON (undocumented; community docs: [bundesAPI/autobahn-api](https://github.com/bundesAPI/autobahn-api)) |
| Content | Roadworks, closures (carriageway, entry/exit), traffic warnings with average speed and delay |
| Locations | GeoJSON LineString **in driving direction** + point |
| Refresh | Warnings change every few minutes. We poll warnings + closures every 3 min, roadworks every 15 min |
| Licence | Published on verkehr.autobahn.de; no formal open-data licence stated — see [ADR 0010](../decisions/0010-autobahn-traffic-feed.md): closures and roadworks on, INRIX warnings off by default (`TRAFFIC_AUTOBAHN_INRIX=1`) |

Quirks:
- `isBlocked` is always `"false"` and `future` is unreliable. Whether a closure is active is
  derived from the German validity text (`schedule.ts`), e.g.
  `Jeden Montag … zwischen dem 17.11.26 und dem 28.11.26 von 20:00 bis 05:00 Uhr.`
- Some closed slip roads come as `CLOSURE`, not `CLOSURE_ENTRY_EXIT` (2 of 17 on 2026-12-28). Their
  place, the paragraph after the times, says so: "Auffahrt auf die A…", "Abfahrt von der A…", "Von
  Auffahrt auf die A… nach A…" (`closesSlipRoad`). A closed carriageway's is "A59: Köln ->
  Düsseldorf, zwischen …".
- Warnings with `source: "inrix"` are produced by INRIX for Autobahn GmbH. ⚠️ Redistribution
  [terms for these remain unclear](../research/2026-12-licences-traffic.md#germany-and-commercial-traffic), so they are left out unless `TRAFFIC_AUTOBAHN_INRIX=1`.
- `CLOSURE_ENTRY_EXIT` describes ramps; only matched edges with `use = ramp` are closed, so a
  bad match can't close the main carriageway. Some slip roads come as plain `CLOSURE`. For every
  source, a closure matched mostly to ramps is marked `rampOnly` (`mostlyRamps`), so that the apps'
  voice doesn't call the motorway closed.

**Official alternative:** Autobahn GmbH publishes the same data as DATEX II on
[Mobilithek](https://mobilithek.info). That needs a (free) registration and, for some offers,
an mTLS client certificate. Once we have access, this source should move to it.

### NDW loop detectors (NL) — `ndw-speed`

| | |
|---|---|
| Endpoint | `https://opendata.ndw.nu/snelheden_en_intensiteiten_meetgegevens.xml.gz` (values, 1.1 MB, 71 MB unpacked) + `snelheden_en_intensiteiten_configuratie_meetlocaties.xml.gz` (site table, 2.1 MB, 164 MB unpacked: streamed, once a day) |
| Format | DATEX II 3.6, profile "Verkeersdata NL" (`MeasuredDataPublication`, `MeasurementSiteTablePublication`) |
| Content | Average speed and flow per lane and vehicle length, every minute, 20,770 sites |
| Locations | A point on the road's axis with the driving direction in degrees (`pointByCoordinates/bearing`), and the kind of carriageway |
| Licence | NDW open data, free reuse ([terms](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden)) |

Rules (`src/sources/ndw.ts`, `src/road-point.ts`):
- **Placing**: the nearest edge within 15 m that heads the same way (±30°), from Valhalla's `/locate`.
  The bearing tells the two carriageways apart. On 2026-12-24 that placed 20,588 of 20,770 sites, a
  median of 0.3 m and 0.6° from their edge. One site has no bearing and is left out.
- The line drawn is that edge up to 400 m before and after the site. It ends at the next junction,
  where the traffic may differ.
- **Values have only an index.** Its lane and vehicles are in the site table
  (`measurementSpecificCharacteristics`). We take each lane's speed of `anyVehicle`, weighted with the
  lane's flow. The other values are the same vehicles again by length, and Rijkswaterstaat's sites
  don't say how many each is from (`numberOfInputValuesUsed`): averaging them all is up to
  8 km/h off, and far more at single sites (91.57 km/h for all, 243 for the one van).
- A lane without vehicles has the speed `-1` or `0`, so a standstill gives no value.
- **Routing** needs 3 vehicles in the minute, as for `miv`: slow detectors on main roads with fewer
  read a median of 22 km/h less than the travel times over the same road (often one truck).
  They are still drawn. Nor is a detector on an exit or entry (`carriageway`) routed when its edge is the
  main road itself: near the junction OSM has the exit as a lane of it, and the queue there would
  slow the whole motorway edge.
- Several detectors on one edge: it gets the mean of their paces (1 / speed), because a motorway edge is
  often kilometres long and the slowest detector alone would stretch a short jam to all of it.
  An edge longer than 3 km per detector gets nothing. Only slow-downs (< 85 % of the speed limit, and below
  the speed Valhalla plans with anyway: on a link road that is often far below the limit) are written.

### NDW travel times (NL) — `ndw-traveltime`

| | |
|---|---|
| Endpoint | `https://opendata.ndw.nu/reistijden_meetgegevens.xml.gz` (values, 1.8 MB) + `reistijden_configuratie_meetlocaties.xml.gz` (site table, 11 MB, 143 MB unpacked, once a day) |
| Format | DATEX II 3.6, as above |
| Content | Travel time + free-flow reference (`normallyExpectedTravelTime`) per stretch, every minute, 67,122 stretches (incl. urban roads, partly floating-car data) |
| Locations | The road's line (`gmlLineString`, "lat lon") and its length (`lengthAffected`) |

Mapping: the line is matched as a trace. Stretches over 20 km are left out (some 1,000 routes over whole
motorways, up to 196 km: their mean says nothing about any place, and shorter ones cover the same
roads). Some 75 lines cover only a part of their stretch, so a match is compared with the shorter of
the line and `lengthAffected`. A stretch without a current time has `-1`.

A stretch gets a live speed only when it is slower than usual (`reference / current` below 0.85).
Its edges are then slowed by one factor, so that together they take the time measured. Until
2026-12 the factor was `reference / current` itself, which counted the usual waits in town
twice: Valhalla's speeds there are averages that already hold them. The time Valhalla adds for
turns and crossings still comes on top. Where several stretches run over an edge, the one that covers most of
it decides, slow or not: a stretch that ends at a light would otherwise slow the whole street behind it.

The number plate cameras in Rotterdam, which routing doesn't use, judged both on 2026-12-24 (42 stretches, one to
four minutes each, on a quiet morning; edge speeds only, without Valhalla's time for turns):

| Our time against the cameras | Bias (median) | Typical miss (median) | Off by more than 25 % |
|---|---|---|---|
| Without live traffic | +3 % | 18 % | 40 % |
| Scaled by `reference / current` | +24 % | 30 % | 52 % |
| As long as measured, only when slower than usual | +6 % | 17 % | 38 % |

So on a quiet morning live traffic hardly makes the time through a town better; a rush hour wasn't measured.

**The old files.** Until 2026-12 we read the same data in DATEX II 2.3 (`measurement_current`,
`trafficspeed`, `traveltime`), which NDW switches off on **9 February 2027**. Site ids, speeds and reference
times are the same in both (compared site by site on 2026-12-24). v2.3 had only the ends of a stretch, and
an OpenLR line for 1,832 of the detectors instead of a bearing for all.

**Old values (both NDW flow sources).** A measurement whose `measurementTimeDefault` is more
than 15 minutes older than our clock is dropped (`MAX_VALUE_AGE_MS` in
`apps/traffic/src/sources/ndw.ts`), the same rule as the point-detector sources. In a snapshot
of 2026-12-09 every value was 1–3 minutes old (trafficspeed: 17,410 sites with a speed, 42–162 s
behind `publicationTime`; traveltime: 66,423 itineraries, 42–102 s; none older than 15 min):
NDW re-stamps every site each minute and gives a broken detector `-1` instead of its last
speed. So the rule guards against a file that keeps being served but stops updating; a
successful poll of it would otherwise keep the last jam in routing, since a source only
expires after failed polls. We compare with our own clock, not `publicationTime`, because that
freezes along with the rest of the file. The log says how many values a poll dropped.

### NDW temporary closures (NL) — `ndw-closures`

| | |
|---|---|
| Endpoint | `https://opendata.ndw.nu/tijdelijke_verkeersmaatregelen_afsluitingen.xml.gz` |
| Format | DATEX II **v3** `SituationPublication` |
| Content | Road/carriageway/lane closures from Rijkswaterstaat, provinces and municipalities (~730 records) |
| Locations | GML LineString `posList` ("lat lon lat lon …") |
| Validity | `overallStartTime` / `overallEndTime` + optional `validPeriod`s; `validityStatus=suspended` = inactive |
| Refresh | File regenerated every few minutes; we poll every 5 min |
| Licence | NDW open data, free reuse with attribution ([terms](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden)) |

Rules:
- Only `complianceOption=mandatory` `carriagewayClosures` / `roadClosed` affect routing.
  `laneClosures` are shown as roadworks; advisory records (e.g. `ReroutingManagement`) are
  shown or ignored, never applied.
- **Trust levels.** Rijkswaterstaat records (incl. open-ended incident closures) and other
  records shorter than a year are **hard** closures. Municipal records lasting ≥ 1 year (or
  open-ended), and `publicEvent` records lasting ≥ 7 days, are **soft**: edges get 5 km/h, so
  routing avoids them but addresses stay reachable. Reason: spot checks (2026-11-20) found
  e.g. *Raadhuisplein, Drimmelen — publicEvent until 2040* and *Rijksweg, Beesel (secondary
  through-road) — publicEvent until 2029*: recurring markets/events entered as one permanent
  record. (Long-term RWS records such as the Afsluitdijk works only close ramps; measured
  NDW speeds on the A7 itself confirmed it is open.)
- **Both directions.** Matching yields edges in the `posList` direction only; the reversed
  line is matched too and closed when it lies on the same OSM ways (two-way street). On dual
  carriageways the reverse snaps to other ways and is ignored.
- Records on `entrySlipRoad`/`exitSlipRoad` only close ramp edges.

### NDW bridge openings (NL) — `ndw-bridges`

| | |
|---|---|
| Endpoint | `https://opendata.ndw.nu/actueel_beeld.xml.gz` (all current NDW situations, ~320 kB gz, ~1200 records) |
| Format | DATEX II **v3** `SituationPublication` |
| Content | Used: `GeneralNetworkManagement` records with `generalNetworkManagementType=bridgeSwingInOperation`, one per movable bridge open for shipping right now (15 on 2026-11-27 14:00 UTC) |
| Locations | `PointLocation`: `pointByCoordinates` (WGS84) plus the bridge's RIS-index code (`externalLocationCode`, e.g. `NLLRU002120533900259`); no road names |
| Validity | `overallStartTime`, usually no end time: the record disappears when the bridge is down again |
| Refresh | File regenerated every minute; we poll every 60 s |
| Licence | NDW open data, free reuse with attribution ([terms](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden)) |

Rules:
- Counts only while in force (`validityStatus`, start/end time), with
  `probabilityOfOccurrence=certain` and `operatorActionStatus` `implemented` or
  `beingImplemented` (the bridge is opening). Events: `kind: "closure"`, `measure: "bridgeOpen"`
  (translated by the app), Dutch fallback title "Brug open – <street>".
- **Hard** closure (both directions) while the record is younger than 2 h. Openings take
  5–20 minutes; a record open for hours is more likely a leftover (or a bridge out of order)
  and only gets the 5 km/h penalty, so it can't make a road unroutable for good. (On
  2026-11-27 one record, Uithoorn, had been "open" since 00:11 — it is not near a road anyway.)
- Planned trips don't avoid bridges (`routable` is not set): openings last minutes.

Placing a point on the road network (`bridgeEdges` in `apps/traffic/src/sources/ndw-bridges.ts`):
Valhalla `/locate` (radius 30 m, `auto`, `verbose` for the GraphIds), cached per point in the
match cache (`locates` table, cleared with the matches after a graph rebuild), then:
1. the nearest edge, at most 15 m from the point — nothing that close (rail or cycle bridges):
   **unmatched**, no guessing;
2. if that way is one-way, its partner: the nearest other one-way way within 25 m with a name
   in common whose nearest point lies inside the edge, not at a junction (dual carriageways:
   N207 at Leimuiden, A15 Botlekbrug, Haagweg in Leiden);
3. other ways crossing within 4 m more than the nearest (parallel bridges at the same point:
   Appingedam, Woldweg + Kanaalweg 6 m apart);
4. of each chosen way, the edges at its nearest point (both directions of a two-way road).

Quirks:
- **Valhalla's `edge.bridge` is useless here.** Its OSM tag parser only accepts `bridge=yes`/`1`;
  most movable bridges are mapped as `bridge=movable` (12 of the 14 placed on 2026-11-27) and
  are `false` in `/locate`. Closing the flagged edges near a point would pick fixed bridges nearby: at the
  Euvelgunnerbrug in Groningen (Osloweg, 0.3 m) the only flagged edges are the N7 viaduct 27 m
  away. On 2026-11-27, 14 of the 15 points were placed this way, every one on the way OSM tags
  as the (movable) bridge.
- The RIS-index also covers railway bridges; their points are far from car roads and stay
  unmatched (step 1). A railway bridge right next to a road bridge can't be told apart by
  position alone — the RIS code could, with a list of road bridges (not built).
- `/v1/sources` → `matcher.located` / `locateCacheHits` count `/locate` calls and cache hits.
- Possible follow-up: `https://opendata.ndw.nu/planningsfeed_brugopeningen.xml.gz` (planned
  openings, `probabilityOfOccurrence=riskOf`, 5–15 minute windows, 71 bridges) — e.g. to warn
  on a route about an opening expected when the driver gets there.

### CITA events (LU) — `cita`

| | |
|---|---|
| Endpoint | `https://cita.lu/info_trafic/datex/situationrecord36` |
| Format | DATEX II **v3.6** `SituationPublication` (~20 records, ~80 KB) |
| Content | Works, obstructions, equipment faults on Luxembourg motorways, active and planned |
| Locations | `LocationGroupByList`: a `LinearLocation` with GML LineString (EPSG:4326, "lat lon", driving direction) + road name (`A13`) + destination text, and a `PointLocation` with bearing |
| Impact | `numberOfOperationalLanes` / `numberOfLanesRestricted`, `trafficConstrictionType` |
| Refresh | Updated every minute; we poll every 2 min |
| Licence | **CC0** ([data.public.lu](https://data.public.lu/en/datasets/cita-evenements-trafic-en-datex-ii-v3-6/)) |

Rules: a record closes the road (hard) only when it is active, fully blocked
(0 operational lanes, or `carriagewayBlocked`/`roadBlocked`) and **at most 30 days old**
(start → end, or start → now when open-ended). Older ones are shown as closures but don't
affect routing: the live feed has e.g. *A3 Leudelange, 0 operational lanes since 2023*, a
temporary layout of the motorway works (traffic on a crossover), not a 3-year closure.
The area card's summary (`/v1/summary`) counts such display-only records as works, not
closures (`LAYOUT_CLOSURES` in `state.ts`).
Trips planned ahead follow the same rule: only reports marked `routable` (the router would
close the road while they are in force) are avoided, in every source.
Comments are road-crew notes in Luxembourgish/French; phone numbers in them are removed.

### Verkeerscentrum Vlaanderen (BE, Flanders) — `verkeerscentrum`

| | |
|---|---|
| Endpoint | `https://www.verkeerscentrum.be/uitwisseling/datex2v3full` (`/situations` needs auth) |
| Format | DATEX II **v3** `SituationPublication` (~500 records, ~1.2 MB, not compressed) |
| Content | Queues (with length), accidents, broken-down vehicles, roadworks, lane layouts and temporary traffic lights on the Flemish motorways and AWV's regional roads (N roads) |
| Locations | **Lambert 72 (EPSG:31370)** everywhere — GML `posList` "x y", and even inside `<latitude>`/`<longitude>` of points (y/x). Converted in `packages/shared/src/lambert72.ts` (verified against PROJ). ALERT-C codes (table 601) are ignored |
| Refresh | Live; we poll every 2 min |
| Licence | **[Modellicentie Gratis Hergebruik v1.0](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0)**: free reuse, also commercial, with attribution (AWV named none, so we name the publisher: "Vlaams Verkeerscentrum", AWV in the sources list); no impression of acting for AWV (confirmed by AWV 2026-12-09, [licence-requests.md](licence-requests.md)) |

`…/uitwisseling/datex2v3` is the same feed limited to the motorways (verkeerscentrum.be,
2022-01-27). On 2026-12-09 the full feed had all of its 187 records plus 307 more, nearly all
on regional roads: mostly lane closures and roadworks (display only), 11 road closures (2
short enough to be penalised), 3 queues, 18 temporary traffic lights. Only 8 of them lay
within 100 m of a GIPOD zone, so the two sources rarely show the same works twice.

Quirks and rules:
- No road names or comments; titles are generic (File, Wegenwerken, …).
- Every record is `complianceOption=advisory`, even `roadClosed`. So closures are only
  **soft** (5 km/h penalty), and only when they last ≤ 60 days. The long `roadClosed`
  records (months to years) are display-only: on motorways they belong to big works with
  changed layouts; on regional roads some are real closures (e.g. both directions of a
  secondary road until 2030), which routes then still cross.
- Lines are drawn **against the direction of traffic**, from the head of the queue or works
  back upstream (2026-12-09: of 35 queue and closure lines ≥ 150 m, 29 matched only reversed,
  0.2–1.7 m from the line; forward they landed 10–24 m away on the opposite carriageway or
  failed; the other 6 are on two-way roads). They are reversed for matching and in the events
  sent to the apps, whose on-route check compares directions. A closure of both directions
  comes as two records, so each closes only its own direction (`oneWay`).
- Queues (`AbnormalTraffic`) are written as slow edges: stationary 10, queuing 20, slow
  40 km/h (capped at the edge's own speed). The feed has queue lengths but no speeds.
- Some records are `validityStatus=active` with an `overallEndTime` in the past — treated as
  inactive. Empty `ReroutingManagement` stubs (no location) are skipped.

### GIPOD planned closures (BE, Flanders) — `gipod`

| | |
|---|---|
| Endpoint | WFS `https://geo.api.vlaanderen.be/GIPOD/wfs`, layer `GIPOD:HINDERGEVOLG` (consequences of planned mobility hindrance), GeoJSON in EPSG:4326 |
| Content | Planned closures on municipal and regional roads: roadworks, markets, events — ~1,800 zones in force on a weekday (1,400 full closures to motor traffic) |
| Locations | Polygons around the street (zones), not lines |
| Refresh | Planned measures; we poll every 15 min (~4–5 MB) |
| Licence | **Modellicentie Gratis Hergebruik v1.0** (service metadata `2b4b3bb7-cadc-41a0-b5ae-796a84a20b52`), free reuse with attribution "Digitaal Vlaanderen – GIPOD" |

Rules:
- The WFS answers at most 10,000 features, so the request filters on the server (FES
  filter): `ConsequenceTreeLevel1` starts with "Geen doorgang voor gemotoriseerd verkeer"
  (closed to motor traffic) or "Afgesloten in 1 rijrichting" (closed one way), and the
  hindrance is in force now.
- **Full closures** block the road (hard). "… uitgezonderd plaatselijk verkeer" (except
  local traffic) and records of a year or more get only the 5 km/h penalty, as for NDW. A
  record of a year or more that is probably real (its zone 1 km long at most, changed within
  half a year, no "fase", "werkuren" or "korter" in its text) gets 2 km/h, the slowest the
  traffic archive holds short of closed: the long periods are often permits for phased works
  along long zones (docs/research/2026-12-long-closures.md).
- **One-way closures** are shown but not routed: the data doesn't say which direction.
- A centre line is derived from each zone (`centreLine` in `src/sources/gipod.ts`): split
  the outline at its two farthest-apart points (the ends of the street) and average the two
  sides. Zones shorter than 30 m or wider than 40 m on average (squares, junctions) get no
  line and are shown as a point. The line is matched like an NDW closure (both directions,
  same OSM ways), and the matcher's length check rejects implausible matches.
- First live run (2026-11-25): 990 routing-relevant closures, 837 placed on the road
  network (7,971 edges); 1.5 s per poll once the match cache is warm.
- The legacy API `api.gipod.vlaanderen.be` was switched off on 2024-07-30.

### Roadworks in Baden-Württemberg (DE) — `bw-roadworks`

| | |
|---|---|
| Endpoint | `https://api.mobidata-bw.de/datasets/traffic/roadworks/roadworks_svzbw.datex2.xml` ([dataset](https://mobidata-bw.de/dataset/baustelleninformationen-baden-wurttemberg)), no registration |
| Format | DATEX II **v2.0** `SituationPublication`, 23 MB of XML, ~0.9 MB gzipped over the wire (no ETag/`If-None-Match` support) |
| Content | Planned and current roadworks and closures on federal (B), state (L), district (K) and municipal roads, from the road works system BEMaS of the Straßenbauverwaltung BW. ~500 situations, ~2,700 records; first live run (2026-12-04): 1,070 reports, 245 closures in force, 222 placed (2,303 edges) |
| Locations | GML `posList` ("lat lon …", WGS84) on every linear record, drawn in the record's driving direction (`directionRelativeOnLinearSection` = aligned); ALERT-C and reference markers are ignored |
| Validity | `overallStartTime` / `overallEndTime` + `validPeriod`s (night closures: one period per night) |
| Refresh | Regenerated during the day; we poll every 15 min |
| Licence | **Datenlizenz Deutschland – Namensnennung 2.0** (dl-de/by-2-0), publisher Ministerium für Verkehr Baden-Württemberg via MobiData BW: attribution in the source list and the apps' about texts |

Rules (`src/sources/bw-roadworks.ts`):
- One `situation` per site; per stretch of road the records `<id>` (MaintenanceWorks /
  ConstructionWorks: texts), `<id>-sperrung` (the closure), `<id>-gegen` and
  `<id>-gegen-sperrung` (the opposite direction). Each closure record is matched along its
  own line only (`closureEdges(…, { oneWay: true })`), so a closure covers exactly the
  directions it has records for — also on dual carriageways. The two directions are one
  report. Many "gegen" lines are drawn like the forward one; they are turned round.
- Only mandatory `roadClosed` / `carriagewayClosures` close a road, and only during their
  `validPeriod`s, however long they run: the long ones are real works (15 of 15 checked,
  docs/research/2026-12-long-closures.md; with the 5 km/h penalty they had before, routes ran
  through the K7359/K7413 closure near Ehingen with a detour only 1.5 min longer).
- Works without a closure and lane layouts (`newRoadworksLayout`) are shown as roadworks, never
  routed. Closures at a point (no line) are shown but can't be placed.
- The texts are the works' name and type ("Erneuerung an der Decke") and the signposted
  detours ("Umleitung: …"); the bare "Bauphase" is left out.
- Motorways are not in this file (the `autobahn` source has them; MobiData BW also mirrors the
  Autobahn GmbH's BW roadworks as DATEX II, not used).
- The same data as GeoJSON (`roadworks_geojson.json`, 0.8 MB) has no `validPeriod`s: a night
  closure would be closed all day. Hence DATEX II.

### Closures of three German states (DE) — `saxony`, `brandenburg`, `schleswig-holstein`

Roadworks and closures on all roads but the motorways, from the systems in which the road
authorities enter them. Asked hourly.

| Source | Publisher and licence, as the publisher states it (2026-12-25) | File |
|---|---|---|
| `saxony` | Baustelleninformationssystem Sachsen, **CC BY 4.0**: "Der Dienst kann gemäß den Nutzungsbestimmungen von Creatice Commons Lizenz - Namensnennung 4.0 International (…) unter Angabe des Quellenvermerks: "Baustelleninformationssystem Sachsen" genutzt werden." ([WMS capabilities](https://geodienste.sachsen.de/wms_list_baustellen/guest?service=wms&request=GetCapabilities)) | [ZIP with GeoJSON](https://www.list.smwa.sachsen.de/gdi/download/baustelleninfo/Baustelleninfo_Sachsen_geojson.zip), written every night, 499 KB, answers conditional requests |
| `brandenburg` | Landesbetrieb Straßenwesen Brandenburg, **dl-de/by-2-0**: "Die Daten können gemäß der "Datenlizenz Deutschland - Namensnennung - Version 2.0" (…) genutzt werden. Namensnennung: "Landesbetrieb Straßenwesen Brandenburg"" ([WFS capabilities](https://isk.geobasis-bb.de/ows/baustelleninfo_wfs?SERVICE=WFS&REQUEST=GetCapabilities)) | [OGC API, GeoJSON](https://ogc-api.geobasis-bb.de/datasets/baustelleninfo), daily, 109 KB gzipped |
| `schleswig-holstein` | LBV.SH, **CC BY 4.0** (`dcat-ap.de/def/licenses/cc-by/4.0` in the record ["Baustellen Schleswig-Holstein"](https://opendata.schleswig-holstein.de/dataset/baustellen-schleswig-holstein)) | WFS `WFS_SH_Baustelleninformationen`, layer `Baustellen_SH` as GeoJSON, 752 KB |

How many closures there are, on 25 December 2026:

| Area | Records | "Vollsperrung" in force, without motorways | Closed for the router (+ penalty only) | Line / only a point | Placed on a road | On another road: not placed |
|---|---|---|---|---|---|---|
| Saxony | 335 | 146 | 107 (+ 15) | 122 / 0 | 90 | 6 |
| Brandenburg | 198 | 60 (30 sections, once per direction) | 19 (+ 2) | 21 / 0 | 17 | 0 |
| Schleswig-Holstein | 545 | 115 current | 61 (+ 20) | 81 / 0 | 56 | 2 |

(The columns behind the second count pieces after joining the two directions of a closure.) The
other 53 that couldn't be placed are mostly roads the map has closed already: 44 have no road open to
cars within 10 m at two of three points along the line (the Carolabrücke in Dresden, the B 5 near
Heide, the B 76 in Plön). Eight lie on a street with another name than the record's
([below](#the-roads-name-and-number)): Hohe Straße, Brandsteig, Ziegenberg, Alte Gohrischer Straße,
Marktsteig and Traugoth-Schmiedgen-Straße in Saxony, Alter Postweg and Alte Dorfstraße in
Schleswig-Holstein, all of them small side streets. The one through road whose street name differs is
the S 45 near Klinga ("Staudnitzstraße"): the record's class is S and its line lies on the S 45, so it
is closed.

What closes a road (`src/closure-text.ts`, `src/sources/{saxony,brandenburg,schleswig-holstein}.ts`,
shared in `src/sources/sites.ts`). The category "Vollsperrung" isn't enough in any of the three:

- **Saxony**: `Sperrung_Art_Klartext` "Vollsperrung" and nothing in the free texts against it. Of
  the ones left open, one had been closed until October and had traffic lights since, one closed a
  street "temporarily", others were about a crane, a car park or a cycle path. "Sperrung einer
  Fahrtrichtung" doesn't say which direction: shown only.
- **Brandenburg**: the section's `Status_Fahrstreifen` "gesperrt", the text's "VOLLSPERRUNG" on the
  record's own road (often it is a side street: "Abzweig von der L863"), and the dates in the
  closure's own paragraph, which end before the works do; the dates above it only where it has none,
  and dates in both places are a doubt.
  The paragraph goes through the same check as Saxony's texts. A penalty only: a sentence
  further down that takes the closure back ("wieder frei", "Anlieger frei", "nur nachts"), and a
  section along which another one of the same road is open (the L 96 in Milow: "offen in positive
  Richtung" on 532 m of 1.9 km). A section with a partial reopening or a provisional road beside it
  stays open, also when a second record on it says otherwise (the L 70 near Sperenberg).
- **Schleswig-Holstein**: "Vollsperrung" and a cross-section code (`Fahrbahnquerschnitt`) in which
  every lane is closed: `x2x` both ways, `2x` one carriageway. The code isn't documented; it was
  read off 545 records. `Aktualität` other than 0 (73 records) is what the publisher no longer
  holds for current: left out.

The free text keeps a road open when it speaks of lorries only, one direction, a one-way street,
one lane, traffic lights, hours, nights, days of the week or school holidays, or says that the closure
is over.

**When** it is closed is read from a few forms only (`src/closure-dates.ts`): the closure and its period
in one clause ("Vollsperrung auf der … vom 12.10.26 bis 23.10.26"), a list of periods ("vom … bis … und
vom … bis …", open between them), the record's own period, and "vstl. bis: …" with an end that isn't
before the record's. They limit the closure where they are narrower than the record's dates. A list ends
with its line, and two different periods in two places are a doubt: one may be another street's.

What else the text says about time casts a doubt, and then the closure gets only the penalty. **Every
number** does that isn't known to be one of a road, a house, a phase or a length ("vom 05.01. bis
09.01.", "KW 2", "7-16 h"), and the **words on a list** (`TIME`): months and weekdays, "danach",
"Baupause", "teilweise", "nicht gesperrt", "entfällt", "nach Ferienende", "abgeschlossen". A list can't be
complete: a word that isn't on it goes unnoticed. In Brandenburg the text's other parts are read for
doubts, too; only the line with the whole project's period isn't. A text over 2,000 characters is cut
and a doubt (the longest had 906).

On 25 December 2026 the doubts cost two of 189 hard closures: Am Glaswerk 3 in Freital (a house number
the rule doesn't know as one) and the Mittelweg in Papstdorf ("HWSB 2021", the name of a programme).
Two that begin in January will only get the penalty: the S 168 near Struppen ("teilweise auf beiden
Seiten" is about the trees) and the L 96 near Böhne (the text has the dates of other works on it).

In all three, only a penalty: open to residents or farmers, a site that moves along the road or is
built in phases, pipe or cable works over more than a kilometre, day sites with hours, a record
nobody has touched for a year. Short pieces (under 50 m) of a longer closure are left out: they are
the mouths of its side roads, and a closed mouth would close the side road to its next junction.

Quirks:

- Lines have no driving direction (`maxSnapM`, [below](#lines-without-a-driving-direction)).
- Dates are local days in Saxony and Brandenburg, UTC in Schleswig-Holstein; the last day counts to
  its end.
- **Motorways are left out**: the `autobahn` source has them, and Saxony's file doesn't say when
  traffic is led over the other carriageway.
- Schleswig-Holstein's service has more layers. `Verkehrsstoerungen` had four reports, all on the A1
  and A23: two works we have from the `autobahn` source, two disturbances minutes old. Lower
  Saxony's and Mecklenburg-Vorpommern's are not what the licence record is about.
- `/v1/sources` has the newest change in the file as `dataAt`, and the monitor reports a source
  after 20 days without one (`maxDataAgeS`; Brandenburg's newest was a week old on 25 December), a
  server that doesn't answer after one. A file without a
  change for three weeks fails the poll (`verifyAlive`), so its closures expire. Dates in the future
  don't count. The older event sources have no `dataAt`: several have nothing new for days
  (`verkeerscentrum` 21, `bw-incidents` 6), and the monitor would take them for dead.

### Verkehrslage Hamburg (DE) — `hamburg-flow`

| | |
|---|---|
| Publisher | Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende (BVM); from INRIX floating car data, provided via TraffGo Road GmbH ([metadata](https://metaver.de/trefferanzeige?docuuid=22E00411-7932-47A6-B2DA-26F6E3E22B5E)) |
| Endpoint | WFS `https://geodienste.hamburg.de/wfs_hh_verkehrslage`, layer `de.hh.up:verkehrslage`, `outputFormat=application/geo+json`, `srsName=EPSG:4326`. No registration |
| Content | The traffic state of ~20,000 directed road segments (~6,400 km, 2026-12-06): Hamburg's streets down to residential ones, the main roads around it, and the motorways south to Lüneburg, Hannover and Bremen and north to Itzehoe, Flensburg and Lübeck (bbox 8.4–12.1° E, 52.5–54.5° N) |
| Values | Four classes of the speed index GI = current / free-flow speed: `fliessend` (GI > 0.7), `dicht` (0.4–0.7), `zäh` (0.2–0.4), `gestaut` (< 0.2). **No speeds** |
| Locations | GeoJSON LineString per segment, **in driving direction** (checked: motorway segments only map-match forwards) |
| Refresh | Every 5 minutes. We download the full set every 30 min and, in between, only the segments that aren't free-flowing (WFS filter `zustandsklasse <> 'fliessend'`) |
| Licence | **Datenlizenz Deutschland – Namensnennung 2.0** (dl-de/by-2-0), attribution "© Freie und Hansestadt Hamburg, BVM (dl-de/by-2-0) [Daten bearbeitet]": the licence asks for a note on changes, and the km/h are estimated from the levels |

Rules (`src/sources/hamburg-flow.ts`):
- Each segment is map-matched as a directed line (like NDW travel times) and drawn with the
  class as its level (`free`, `moderate`, `slow`, `jam`). The popup's km/h value is an
  **estimate**: the middle of the class's GI range (1, 0.55, 0.3, 0.1) times the speed limit.
- Routing: the GI refers to the free-flow speed, which is close to the speed limit, while
  Valhalla's own speed for town streets already includes junction delays. So an edge gets
  `ratio × speed limit` (Valhalla's speed where there is no limit), and only when that is
  below 85% of Valhalla's speed. `dicht` counts only on roads of 70 km/h or more: it slows a
  motorway (55% of 120 = 66 km/h), but in towns it is ordinary daytime traffic that
  Valhalla's speeds already include (and most town streets have no limit in OSM, so the
  reference would be Valhalla's own speed). `zäh` makes a 50 km/h street 15 km/h.
- Between two full downloads, a segment of the last full set that isn't on the jam list
  counts as free-flowing (keeping the full set's time); jam-list segments the full set
  lacks are added. When a full download fails, the last full set stays in use with the jam
  list. Slow segments older than 20 minutes are ignored; where segments overlap, the slowest
  wins.

Quirks (2026-12-06):
- The WFS doesn't compress: ~22 MB per full download, 1.3 MB (Sunday morning) to 5.4 MB
  (weekday afternoon) for the jam list. Hence the two kinds of polls (~1.4–2.4 GB a day
  instead of ~6 GB). An empty jam list while the last full set had 100 or more jams is taken
  for a hiccup: that poll fails and the last snapshot stays.
- Feature ids are **neither unique nor stable**: the `strassenklasse: "unbekannt"` segments
  reuse the other segments' ids (20,430 features, 11,021 ids), and the set of segments
  changes with every refresh (segments without data drop out). Segments are known by their
  geometry (the match cache keys on it anyway).
- The same data on `api.hamburg.de/datasets/v1/verkehrslage` (OGC API, gzipped) has only the
  11,021 features with distinct ids, its lines run **backwards**, and its `zeitstempel` is
  local time marked as UTC. Not used. The police reports of `hamburg` also use WFS.
- `strassenklasse` is unreliable (motorways appear as "Hauptverkehrsstraße"): not used.
- The CSV download (`geodienste.hamburg.de/download?url=…wfs_hh_verkehrslage&f=csv`) is a
  3.5 MB zip with the same 20,430 segments in WGS84 and UTM. It would need a zip reader;
  the WFS needs none.

### Meten-in-Vlaanderen loop detectors (BE, Flanders) — `miv`

| | |
|---|---|
| Publisher | Agentschap Wegen en Verkeer – Vlaams Verkeerscentrum ([catalogue](https://www.vlaanderen.be/datavindplaats/catalogus/meten-in-vlaanderen-minuutwaarden-verkeersmetingen)) |
| Endpoints | `http://miv.opendata.belfla.be/miv/verkeersdata` (values, ~10 MB, 360 KB gzipped) and `/miv/configuratie/xml` (detectors, loaded once a day). Plain http: the https certificate chain lacks its intermediate certificate. No registration |
| Content | 1-minute count and mean speed per lane and vehicle class of 5,113 lane detectors on the Flemish motorways and some regional roads. We use the main carriageways: 1,255 cross-sections with a direction on 73 carriageways |
| Locations | Each lane detector as a point (WGS84 and Lambert 72), with its carriageway (`Ident_8`), lane (`Rijstrook`) and a kilometre point |
| Refresh | Every minute; we poll every 2 min |
| Licence | **Modellicentie Gratis Hergebruik v1.0** (the catalogue's DCAT record; the same licence as GIPOD), attribution "Agentschap Wegen en Verkeer" |

Rules (`src/sources/miv.ts`, the shared point-detector code in `src/sources/detectors.ts`):
- Only main carriageways (`Ident_8` ending in `0001`/`0002`) and normal lanes (`R…`); ramps,
  junction branches, hard shoulders (`S…`), bus and rush-hour lanes are left out. The lanes at
  the same carriageway and kilometre point form a cross-section.
- A lane counts only when `beschikbaar` = 1, `defect` = 0, `geldig` = 0 and
  `actueel_publicatie` ≠ 0. Speeds 251 (initial value), 252 (no vehicles) and 254 (not
  computable) are not speeds. A cross-section's speed is the harmonic mean over the vehicles
  of all its lanes and classes (the space-mean speed); with fewer than 3 vehicles in the
  minute it has no value (one truck at night would otherwise slow the motorway).
- **Direction from the lanes**: R10 is the rightmost lane and higher numbers lie further left,
  so the driving direction is the vector from the rightmost to the leftmost lane turned 90°
  clockwise. `Kmp_Rsys` can't order the detectors: E19 "kmpt 3.3" has 0,335 and "kmpt 13.3"
  1,354.
- Each cross-section is linked to the nearest one downstream on its carriageway (≤ 5 km). The
  link is map-matched as a two-point trace in driving direction, and each cross-section's
  speed covers the road halfway to its neighbours, at most 1.5 km each way. Only slow-downs
  (as for NDW) are written to the router. Values older than 15
  minutes are ignored (a feed that answers but stops updating must not keep a jam), and so
  is a lane more than 5 minutes older than the rest of its cross-section.
- A link's match must pass within 10 m of both of its detectors (`MAX_SNAP_M`). Where the
  lane numbering is reversed in the configuration (11 of 1,255 cross-sections), the heading
  is wrong and a link can snap to the opposite carriageway, 11–20 m away. The limit drops 7
  of 1,082 links; good matches lie at a median of 1.2 m.
- Known limits: a standstill gives no value (fewer than 3 vehicles pass), so the core of a
  stopped queue isn't seen, only its moving tail. Inferring a jam from zero flow at high
  occupancy (`bezettingsgraad`) is possible but untested. 36 cross-sections are on N roads
  with traffic lights, where a red phase may read as a slow-down.

### CITA detector speeds (LU) — `cita-flow`

| | |
|---|---|
| Publisher | Administration des ponts et chaussées – CITA ([data.public.lu](https://data.public.lu/en/datasets/5c701a900f7fb027d89849db/)) |
| Endpoints | `https://www.cita.lu/info_trafic/datex/trafficstatus_{a1,a3,a4,a6,a7,a13,b40}`, one file per road. No registration |
| Format | DATEX II v2 `MeasuredDataPublication`: speed, occupancy and flow of ~250 detectors |
| Locations | A point per detector and direction, with road and metres along it (`distanceAlong`) |
| Refresh | Every 5 minutes; we poll every 5 min |
| Licence | **CC0 1.0** |

Rules (`src/sources/cita-flow.ts`):
- Site ids are `<road>.<carriageway>.<metres>` (`A1.GT.35069`). Main carriageways come in
  pairs with reversed codes (GT/TG, GW/WG, MV/VM, HR/RH, FN/NF, PS/SP); ramps have other
  codes and are left out.
- **Tunnels**: detectors in a tunnel have its name in the code, `<from>T<tunnel><to>`: the
  A7's FTGRN/NTGRF (Grouft), FTGON/NTGOF (Gousselerbierg), FTMEN/NTMEF (Mersch),
  FTSTN/NTSTF (Stafelter), the A1's GTHOT/TTHOG (Howald) and GTCET/TTCEG (Cents), the A13's
  PTxxS/STxxP and the B40's HTMIR/RTMIH (Micheville). They lie on the main carriageway
  `<from><to>` (FTGRN on FN) and join it: their metres continue its kilometre points and
  their ALERT-C direction is its one, on every road (2026-12-09, 42 sites). Map-matched
  against Valhalla, the links of 41 of them follow the motorway in driving direction, at
  most 6% longer than the straight line (a wrong tube would need a detour); A7.FTGRN.6875
  lies 28 m from the mapped tube, outside the 20 m search radius, and stays unmatched.
- Tunnel positions are less exact: the 58 links with a tunnel detector pass a median 1.0 m
  from their detectors, but up to 15.9 m inside the Grouft tunnel, where the opposite tube
  was at least 24 m away. With the 10 m limit of `miv`, the middle of the Grouft would have
  no flow at all, so tunnel detectors allow 20 m (`TUNNEL_SNAP_M`, the search radius); the
  opposite tube stays outside it there. Matching in driving direction makes the one-way
  opposite tube unlikely too, as long as the chain's direction is right.
- **Direction from the opposite carriageway**: with right-hand traffic it lies to the left.
  `directionBoundOnLinearSection` can't be trusted (both directions of the A13 carry the same
  value). Then the same linking and coverage as for `miv`.
- A site without vehicles in the period has no speed and no position: it is left out of that
  poll, and its neighbours link past it.
- Speed, flow and occupancy must fit together: a speed whose implied density (flow / speed)
  is more than 10× what the occupancy allows is dropped. On 2026-12-06 one detector reported
  4 km/h at 801 veh/h and 3 % occupancy, which would have been a 3 km jam in routing; good
  readings stay below 4×.
- Below 36 veh/h (3 vehicles in 5 minutes, as for `miv`) the speed is dropped: one truck at
  night would otherwise slow the motorway. 4 of 236 sites with a speed on a Sunday morning.
  The feed gives `measurementOrCalculationPeriod` 3600 for the flow, so the threshold still
  needs a look at night-time data. A standstill (no vehicles) gives no value, as for `miv`.

### DGT (ES) — `dgt`

| | |
|---|---|
| Publisher | Dirección General de Tráfico, national access point ([dataset](https://nap.dgt.es/en/dataset/incidencias-dgt-datex2-v3-7)) |
| Endpoint | `https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml` (5.3 MB, 180 KB gzipped). No registration |
| Format | DATEX II v3.7 `SituationPublication` with Spanish extensions |
| Content | Closures, slow traffic, lane closures, works, accidents, stranded vehicles, winter equipment. State, regional and provincial roads; not Catalonia and the Basque Country, which run their own services |
| Locations | A stretch by its two ends (`tpegLinearLocation`: WGS84, road number, kilometre points, compass direction and the way the kilometres run), or one point. No line, no text |
| Refresh | Written every minute; we poll every 5 min |
| Licence | **Unconfirmed.** Off unless named in `TRAFFIC_SOURCES` (`optIn`). On 2026-12-28 the v3.7 catalogue pages returned 503 and CKAN returned 403. [What we could verify](../research/2026-12-licences-traffic.md#spain). Confirm the exact grant and credit before changing `license`, `attribution` and `optIn` in `dgt.ts` ([open request](licence-requests.md)). |

Rules (`src/sources/dgt.ts`; placing: [stretches](#stretches-given-by-their-two-ends)):
- `to` comes before `from` in the XML. `from` → `to` is the driving direction: `positive` stretches run
  with the kilometres and `negative` ones against them in all 454 records of 2026-12-23.
- **A closed carriageway isn't a closed road.** Works on a dual carriageway close one side and lead its
  traffic over the other; only the situation's other records say so
  (`useOfSpecifiedLanesOrCarriagewaysAllowed`, lanes closed opposite). A `carriagewayClosures`
  closes the road in routing when the opposite direction of the same road is closed too, or when it
  stands alone and lasts at most 30 days. `roadClosed` always does.
- What lasts longer than 30 days isn't applied where the stretch is mostly motorway: nobody closes a
  motorway for months without leading its traffic past, and the records don't say how. After a
  year, or without an end 30 days after its last update, a closure is a penalty instead of a barrier
  (it may have been forgotten).
- Closures for some vehicles only (`heavyVehicle`, or above a weight, width or length) and on slip
  roads are shown, not applied.
- Slow traffic is a speed of 40 km/h until 4 h after its report. The feed doesn't update a queue: one
  of 2016 was still in it.

### Bison Futé (FR) — `bison-fute`, `bison-fute-flow`

| | |
|---|---|
| Publisher | Bison Futé for the national road directorates (DIR) ([page](https://www.bison-fute.gouv.fr/donnees-sur-la-circulation-du.html)) |
| Endpoints | `https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/`: events `Evenementiel-DIR/grt/RRN/content.xml` (1.6 MB, 85 KB gzipped); speeds `QTV-DIR/qtvDir.xml` + stations `QTV-DIR/refDir.csv`. No registration |
| Format | DATEX II v2: `SituationPublication` in a SOAP envelope, `MeasuredDataPublication` |
| Content | Closures, queues with their length, works, accidents, winter roads; speed and flow of 1,364 counting stations. National roads and motorways **without tolls** only: the toll operators' data needs credentials |
| Locations | Events as for the DGT, with the road number as `linkName` of either end. Stations: start and end in Lambert 93 |
| Refresh | Events: the file is written once an hour (12:24:33, 13:24:33, 14:24:33 on 2026-12-23); polled every 10 min. Speeds: a new file every 6 min; polled as often |
| Licence | Licence Ouverte 2.0: "accessibles sans restrictions à des conditions relevant de la licence 'opendata.fr'", linking Etalab's v2.0 (read 2026-12-23) |

Rules (`src/sources/bison-fute.ts`):
- The records use v3's names, so the v3 reader reads them. Ended records stay in the file
  (`lifeCycleManagement/end`): dropped. Comments of type `internalNote` aren't shown.
- Closures: as for the DGT, but one without an end isn't applied at all from 30 days after its last
  update: records are kept up to date here, and the N22 was still "closed" six weeks after its
  diversion had ended. Hours given in words only ("Uniquement de nuit") aren't applied either.
  A `contraflow` in the situation means its traffic runs on the other carriageway.
- `closedPermanentlyForTheWinter` (Iseran, Mont-Cenis, …) is a point on the pass: shown, not applied.
- A queue's `queueLength` is its length along the road, which checks the match like kilometre points do.
- Queues are updated while they last (at most 93 min before the file was written, 2026-12-23): one counts
  for 2 h after its last update.
- When no record is newer than a day the file is frozen: the poll fails and the last reports expire
  (the same for the DGT).

Rules (`src/sources/bison-fute-flow.ts`):
- The table's header has one column more than its rows, so columns are counted from the end.
- **Start and end follow the road's reference points, not the traffic.** The letter after the reference
  point is the carriageway: `D` drives with rising points, `G` against them. Where the compass column is
  clear it agrees with that for 428 of 430 stretches (2026-12-23).
- Used: stations with two different ends and one carriageway letter (465 of 1,364). 221 have the same
  point twice and 629 none.
- As for the other detectors: only slow-downs reach the router, nothing older than 15 min, nothing
  below 36 vehicles an hour.

### Traffic states of Bordeaux, Rennes and Strasbourg (FR) — `bordeaux-flow`, `rennes-flow`, `strasbourg-flow`

| | `bordeaux-flow` | `rennes-flow` | `strasbourg-flow` |
|---|---|---|---|
| Publisher | Bordeaux Métropole ([dataset](https://opendata.bordeaux-metropole.fr/explore/dataset/ci_trafi_l/)), the ring road from the DIRA | Rennes Métropole ([dataset](https://data.rennesmetropole.fr/explore/dataset/etat-du-trafic-en-temps-reel/information/)), from Autoroutes Trafic | Ville et Eurométropole de Strasbourg ([dataset](https://data.strasbourg.eu/explore/dataset/sirac_flux_trafic/)), from its traffic control SIRAC |
| Endpoint | `/api/explore/v2.1/catalog/datasets/ci_trafi_l/exports/geojson` | the same with `etat-du-trafic-en-temps-reel` | the same with `sirac_flux_trafic`. None needs a registration |
| Content | 687 segments with a state (`FLUIDE`, `DENSE`, `EMBOUTEILLE`, `INCONNU`): ring road and main streets | 2,859 segments with km/h, the number of cars and a state (`freeFlow`, `heavy`, `congested`, `unknown`) | 391 road segments with a line (161 km): a state (1 free, 2 dense, 3 saturated, 0 unknown), vehicles in the last minutes and an hour (over 30 min), occupancy |
| Refresh | Every few minutes | Every few minutes, 3 min old | "toutes les 3 minutes" (dataset page), about 10 min old when read. We poll all three every 5 min |
| Licence | "Licence Ouverte" (dataset API, 2026-12-23) | "Open Database License (ODbL)" (dataset API, 2026-12-23) | "Licence Ouverte (Etalab)" (dataset API, 2026-12-23) |

Rules (`src/sources/french-cities-flow.ts`):
- The states go through the same code as [Hamburg's](#verkehrslage-hamburg-de--hamburg-flow): free = `fliessend`,
  dense / heavy = `dicht`, jammed / congested = `zäh`, below a fifth of the limit `gestaut`. So a dense
  street in town is drawn and not slowed. Rennes' measured km/h replace the estimate.
- The lines run the way the traffic drives. Checked by which carriageway they lie on: 126 of 126 on
  Bordeaux's ring road and motorways, 93 of 95 on Rennes' national roads (the other two unclear).
  Strasbourg's lie beside the middle of the road: 323 of 349 to the right of it, 6 to the left, 20 on it.
- **Rennes: a slow-down needs two cars.** 1,242 of 2,859 values rest on a single car. At full speed it shows
  that the road is free; a slow one may be parking.
- **Strasbourg: over a quarter of its records aren't a road's traffic.** Of 483 with a line, 92 are cycle paths:
  `Cyclistes …`, `Cyc. …`, and some without a telling name, which count but have no speed (`vitessebrp`):
  what has none isn't read. 44 detectors send nothing: their rate is -1, whatever their state says (18 of the
  21 "dense" ones on 2026-12-23, 22:54). That left 331 segments with a state.
- Strasbourg: a slow-down needs vehicles in the last minutes and 100 an hour over the last half hour
  (`debitlisse`). Below that a detector is occupied by someone parked or waiting for green, or hangs.
  All 5 "saturated" readings of two late evening snapshots fell to these rules; a rush hour wasn't looked at yet.
- `etatexp` (closed, works, diversion …) was 0 everywhere and isn't read.
- Half of Rennes' segments are shorter than 76 m, and an edge can be over a kilometre long. So a jam slows
  its edge by the time it costs: the jammed metres at their speed, the rest at Valhalla's. Over all of Rennes
  that adds 1,623 s of delay where the readings have 1,646 s; slowing whole edges added 2,126 s.
- Readings older than 20 min are left out: some of Bordeaux's sensors stopped in 2021. When none is newer,
  the poll fails and the last state expires.
- **What share-alike means for Rennes** (ODbL, the licence of OSM's data, which we build on already): the
  matched segments are a derivative database, so whoever gets them must learn the licence and may use
  them under it. The API is open to everyone: `/v1/flow/shapes` names the source of each segment and
  `/v1/sources` its licence. The Traffic panel (web) and the traffic sources screen (Android) show the
  publisher and link the licence. The method is this repository. In what the API publishes, the other
  sources stay apart by `source` and under their own licences, a collective database (ODbL § 4.5 a);
  the speeds of all sources merged for the router aren't published. Routes and the drawn map are
  Produced Works and need a notice (§ 4.3): today that is the panel's.
- Measured on the graph of France with the feeds of 2026-12-23, 13:15: 545 of 554 current segments placed in
  Bordeaux, 2,177 of 2,182 in Rennes; 99 % of the matches stay within 11 m of the city's line. Strasbourg on a graph
  of Alsace: 388 of 391 (the other 3 lie on a one-way street against its direction), 95 % within 15 m.
- Nantes (ODbL too) isn't used: its speeds are averages of an hour.

### Closures of Zagreb and Charente-Maritime (HR, FR) — `zagreb`, `charente-maritime`

Two publishers, one format: CIFS, the JSON that Waze takes from cities and road authorities
([specification](https://developers.google.com/waze/data-feed/cifs-specification)). It is written for
navigation apps: a closed road comes with its line, its times and whether one or both directions
are closed. One parser (`src/sources/cifs.ts`).

| | `zagreb` | `charente-maritime` |
|---|---|---|
| Publisher | Grad Zagreb, ["Zatvaranje prometnica na području Grada Zagreba"](https://data.zagreb.hr/dataset/prometnice) | Département de la Charente-Maritime, ["Incidents et routes fermées"](https://www.data.gouv.fr/datasets/6a2952bcef9be60f2616f426/) |
| Licence (read 2026-12-25) | **"Otvorena dozvola (OD)"** in the city's record: use for any purpose, naming the source with a link | **Licence Ouverte 2.0** (`lov2` on data.gouv.fr): naming the publisher |
| File | Bare array, 5 KB, written every 3 minutes; asked every 10 | `{incidents: [{incident}]}`, 58 KB, written once a night; asked hourly, an unchanged file is a "304" |

On 25 December 2026:

| Area | Records | Closed now | With a line / only a point | Closed for the router (+ penalty only) | Placed on a road |
|---|---|---|---|---|---|
| Zagreb | 7 | 7 | 7 / 0 | 7 | 7 |
| Charente-Maritime | 65 (54 closures) | 36 | 36 / 0 | 26 (+ 5) | 30 |

(Five of Charente-Maritime's 36 are the same closure a second time, or the mouth of a side road next
to a long closure.) All 37 placed ones were compared by hand with the street or number in the record:
31 have it in OpenStreetMap too, the other six lie on the drawn road, which has no name there or
another number (the Velika cesta twice, the D735eb1, D225e2 and D226e2, the Rue de la Barbotière).
None is on a wrong road. The one that isn't placed is the Rue de Saintonge in Les Églises-d'Argenteuil: its middle is
missing among the map's open roads, a match would lead round it.

What closes a road: `ROAD_CLOSED` with a direction, a line, a start and an end. Shown only: every other type,
a `schedule` (some hours of the day), a direction that is neither `BOTH_DIRECTIONS` nor
`ONE_DIRECTION`. A penalty only: a text with "Phase" and a number (phases 1, 2 and 3 of "Travaux réseaux
eaux potables" had the same dates, though they follow each other), and pipes or cables along more than
a kilometre. What drivers report (`JAM`, `POLICE`, `CHIT_CHAT`) is left out, and so is a malformed record;
when no record can be read, the poll fails. A different street name or road number contradicts a match
(["The road's name and number"](#the-roads-name-and-number)): none of the 37 goes.

Quirks:

- `polyline` is "lat lon lat lon …" and runs in driving direction only for `ONE_DIRECTION`
  (`maxSnapM`, [below](#lines-without-a-driving-direction)). None was in either file.
- Zagreb has no ids and no dates of change: the id is made of the street and the start. The
  file is written every 3 minutes, so the poll fails when its `Last-Modified` is more than a day old. A
  job that keeps writing old content isn't noticed; the closures all have an end, the last one on
  29 March.
- 46 of Charente-Maritime's 65 records have the same `updatetime`, 1 December 2026, though some are
  much older: the penalty for a record untouched for a year hardly works there. The D152e1, closed
  since February 2025, is closed for the router.
- Charente-Maritime's streets carry the part of the road: "D212e2" is a road of its own, "D735eb1"
  a slip road of the D735. Only the number before the "e" is compared with the map's: a D226e2 on
  the "D 226E3" counts as the same road.

### Traffic state of Barcelona (ES) — `barcelona-flow`

| | |
|---|---|
| Publisher | Ajuntament de Barcelona, Open Data BCN: [states](https://opendata-ajuntament.barcelona.cat/data/en/dataset/trams), [sections](https://opendata-ajuntament.barcelona.cat/data/en/dataset/transit-relacio-trams) |
| Endpoint | `https://www.bcn.cat/transit/dades/dadestrams.dat` (`section#time#state#forecast`, 13 KB) and a CSV with the sections' names and lines. No registration |
| Content | 534 sections of the main streets: 0 no data, 1 very fluid, 2 fluid, 3 dense, 4 very dense, 5 congested, 6 closed. No speeds |
| Refresh | "Five minutes" (dataset page; December's archive mostly has one every 10). We poll every 5 min, the sections once a day |
| Licence | CC BY 4.0 (dataset pages, 2026-12-23). The [terms](https://opendata-ajuntament.barcelona.cat/en/condicions-us) ask for "Source of the data: Barcelona City Council" and that changed data is marked as such |

Rules (`src/sources/barcelona-flow.ts`), from the 3,438 files of 1 to 23 December 2026:
- **The lines run in either direction; the names tell which way the traffic goes**: "Numància (Diagonal a
  Travessera de les Corts)". Other sections show where those cross streets are. 476 of 527 sections get a
  direction that way, the rest isn't used. Of 135 pairs of opposite sections, 125 then lie right of each other.
  In most of the others the city's lines look swapped, not the names: they lie on the opposite carriageway.
- A match has to follow the line: 90 % of either within 30 m of the other. Against a one-way street Valhalla
  drives round the block instead of finding nothing.
- 1 and 2 = `fliessend`, 3 = `dicht`, 4 = `zäh`, 5 = `stockend` (a fifth of the limit), through
  [Hamburg's](#verkehrslage-hamburg-de--hamburg-flow) code.
- **A slow state counts only where the street was free within the last 24 h.** Some sections are broken: one on the
  Ronda de Dalt was "very dense" for all of December, others change between "no data" and a jam, at night too.
  This drops 58 % of the jams between 2 and 5 h and 6 % of those between 7 and 21 h. To keep that evidence
  across restarts, `barcelona-free.json` in the traffic state directory holds only the last free time in
  that window for each section. A change to its number, street, endpoints or directed line starts it afresh.
- 6 isn't used: it stays for weeks where nothing is closed. Half of the states are 0.

Measured on a graph of Catalonia (2026-12-23): of the 476 sections 418 find their road the way the names say.
Turned round, 11 of the other 58 would fit, so a name or a one-way street is wrong there; they aren't used. Only
**326 of the 418 (250 km) had a state at all** in December. Of those with one, 12 % were slow at 18 h and 2 to
3 % at night.

### Speeds on Madrid's M-30 (ES) — `madrid-flow`

| | |
|---|---|
| Publisher | Ayuntamiento de Madrid, [Tráfico en tiempo real](https://datos.madrid.es/dataset/202087-0-trafico-intensidad/information) |
| Endpoint | [pm.xml](https://informo.madrid.es/informo/tmadrid/pm.xml), 2.2 MB, no registration |
| Content | Mean speed, flow and occupancy. The city streets give no speeds. |
| Refresh | Every five minutes, polled at that interval. Ignore files more than 15 minutes from the current time. |
| Licence | CC BY 4.0 on the dataset page, checked 2026-12-26. Credit the city and mark the changes. |

The [city's manual, pp. 24–25](https://datos.madrid.es/en/dataset/202539-0-semaforos-avisadores/resource/202539-5-semaforos-avisadores/download/202539-5-semaforos-avisadores.pdf#page=24)
explains the detector code. For example, `PM10091` is on the inner ring (1), at km 0.9 (009),
on the main carriageway (1). Leave out ramps, parallel lanes and roads leading to Madrid.
Some codes are old. Check which side each carriageway is on against the other one, and that
the nearest edge of the road network has the M-30 number and heads within 45° of the
direction from the neighbouring detectors. It must lie within 6 m, with every alternative
at least 8 m farther. The map shows up to 400 m each side along this edge. Only edges up to
800 m can be slowed. A speed of −1 means no reading. Require occupancy in the range 0–100%.
Apply [CITA's](#cita-detector-speeds-lu--cita-flow)
checks for too few vehicles and implausible speeds.

On 26 December 2026 the 08:55 UTC file had 4,903 points. All 253 with positive speed and
`error=N` agreed with the city's November [location table](https://datos.madrid.es/dataset/202468-0-intensidad-trafico/information)
to within a millimetre in UTM zone 30N. In the 09:00 file, 76 main carriageway readings
passed the checks and **40** matched the local graph. All 40 were free flowing.
[Other feeds checked](../research/2026-12-mobility-followup.md).

### Servei Català de Trànsit (ES) — `sct`

| | |
|---|---|
| Publisher | Servei Català de Trànsit, Generalitat de Catalunya ([dataset](https://analisi.transparenciacatalunya.cat/d/uyam-bs37)) |
| Endpoints | `http://www.gencat.cat/transit/opendata/incidenciesGML.xml` (GML, 120 KB) and the same reports as `incidenciesRSS.xml` (50 KB). No registration |
| Content | Queues, closed roads, fog and works on all roads of Catalonia, which the DGT's feed leaves out: 126 to 135 reports on 24 December 2026, about 120 of them works, 4 to 10 queues and closures from noon on |
| Locations | The road's number, two kilometres and one point. Where the kilometres are: the kilometre posts of Spain's transport network ([IGR-RT](https://www.scne.es/productos.php), Instituto Geográfico Nacional), 14,000 of them in `src/sources/catalonia-posts.txt` |
| Refresh | "Contínua" (dataset page); we poll every 5 min |
| Licence | [Llicència oberta d'ús d'informació - Catalunya](https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies), the one the dataset names (read 2026-12-24): reuse, distribution and derived works are allowed; the source has to be named as "Generalitat de Catalunya. Departament de …", with the time of the last update (each report shows it), and the content's meaning must not be changed. Kilometre posts: CC BY 4.0 scne.es |

Rules (`src/sources/sct.ts`), from the readings of 23 and 24 December 2026:
- **Queues and closures are given from their head to their tail**, against the traffic: "C-17, km 33 to 28,
  falling, towards Vic" is about the carriageway to Vic, where the kilometres rise. Works are given in driving
  direction, mostly. Only the RSS has the compass direction ("Sentit Nord cap a VIC"): it agrees with this for
  all 7 queues and closures of one reading, and for 19 of 23 works. A one-way report
  without it isn't placed, nor is a stretch more than 67.5° off it (the coast road runs east to west for long parts,
  where "north" fits neither way).
- The posts have the id of a route, not the road's number. The route is the one that has both kilometres and
  passes the report's point within 250 m: 90 of 141 reports have one within 220 m, then comes none until 430 m.
  Whether it is the right road is checked by its number, as for every
  [stretch](#stretches-given-by-their-two-ends), with the posts in between as `via`.
- Between two posts the road isn't straight, so a stretch begins and ends at a post: queues reach out to the
  next one and get the average speed (20 km/h in the queue, 80 on the rest), closures only back to the last one.
  A closure between two posts (km 85.5 to 85) is shown, not applied.
- A queue counts for 4 h after its last version. A closed road is closed in routing for 12 h, when an accident or a
  breakdown is the cause and its text names no hours, lorries, residents or ramp.
- The RSS also has reports that the GML leaves out (18 of 149, a queue on the B-30 among them). They have no
  coordinates and aren't read.
- **Works that close a road are only shown.** The reports don't say when: the C-28 over the Bonaigua pass is
  closed for [nine hours a day](https://www.3cat.cat/3catinfo/restriccions-al-port-de-la-bonaigua-talls-de-9-hores-al-dia-des-de-dilluns-fins-a-la-primavera/noticia/3431202/)
  and comes as closed since 2 November, another one is from February 2024 and lets residents through.
- `Circulació intensa` (busy, not queued) and fog are only shown.

Measured on a graph of Catalonia (2026-12-24) with the 140 different reports of three readings between 12:30 and
14:18: 115 have a stretch between posts, among them 10 of 11 queues. Per direction 144 of the 192 different stretches
find their road, among them the closure and 6 of the 10 queues. All run within 67.5° of the compass direction, none
shares an edge with a stretch of the other direction, and they are 0.91 to 1.04 times as long as their kilometres (5th to 95th percentile).
The other queues are around Barcelona, where the trace leaves the road at a post or OSM lacks its number for a while
(514 m on the B-10). Three queues and two busy stretches had ended before the RSS was read: their compass directions were filled
in from their destination. How long queues stay in the feed on a normal working day hasn't been seen.

The posts change rarely. `scripts/data/catalonia-posts.ts` makes the file anew and says how to download them.

### Digitraffic messages and roadworks (FI) — `digitraffic`

| | |
|---|---|
| Publisher | Fintraffic ([Digitraffic road traffic](https://www.digitraffic.fi/en/road-traffic/)) |
| Endpoint | `https://tie.digitraffic.fi/api/traffic-message/v1/messages?situationType=…` (`TRAFFIC_ANNOUNCEMENT`, `ROAD_WORK`). No registration, but callers name themselves in a `Digitraffic-User` header |
| Format | GeoJSON, one feature per situation; texts in Finnish. The same situations as the DATEX II feed, and easier to read: all four of its `roadClosed` records are here |
| Content | 11 announcements (accidents, closures, ferries) and 270 roadworks on 2026-12-23 |
| Locations | Points and lines on the road, plus road addresses (road, section, metres) |
| Refresh | Announcements within the minute, we poll every 3 min; roadworks every 15 min |
| Licence | CC BY 4.0: "Fintraffic's open data is licensed under the Creative Commons 4.0 By license" ([terms](https://www.digitraffic.fi/en/terms-of-service/), read 2026-12-23) |

Rules (`src/sources/digitraffic.ts`):
- An announcement closes its road only with the fixed text "Tie on suljettu liikenteeltä" (road closed to
  traffic), and not while it is an unconfirmed observation.
- A roadwork has phases with their own time, working hours, restrictions **and stretch**, but only the
  whole roadwork has a line. The phase's stretch is cut out of it by its road address. If it lies
  outside the line, the closure is shown and not applied.
- Streets have an empty road address (`{}`), so a phase on a street can't be compared with its roadwork
  and is shown only. A closure without a direction (`UNKNOWN`) isn't applied to two carriageways.
- A closure without an end time (an accident) counts for trips now, not for trips planned ahead.
- Night-time working hours mean open by day. Outside daytime hours the road is avoided, not closed: a
  bridge that is being rebuilt isn't there in the evening either.
- Lines don't tell the driving direction: the two carriageways are drawn the same way. See
  [lines without a direction](#lines-without-a-driving-direction).
- A fresh accident is a point. It closes the road there only if that road carries the report's number
  and is one road for both directions; on a dual carriageway the report doesn't say which side.
- A confirmed suspension ("Lauttaliikenne on keskeytetty" or "Lauttaliikenne keskeytetään huoltotyön
  ajaksi") closes both directions of a single car ferry within 25 m of the point. The point can be on
  the pier, 17 m from the ferry in the sample. The approach stays open even when it has the same name.
  This applies to live routes only, from the reported start until the end or the announcement disappears.
  Trips planned ahead would exclude the road nearest the point, which can be the approach.

### Digitraffic measurement stations (FI) — `digitraffic-tms`

| | |
|---|---|
| Publisher | Fintraffic, as above; same licence |
| Endpoints | `https://tie.digitraffic.fi/api/tms/v1/stations` (loaded once a day) and `…/stations/data` |
| Content | 5-minute mean speed, vehicles per hour and share of the free-flow speed, per direction, at ~500 stations |
| Locations | One point for both directions, with a `bearing` |
| Refresh | Every minute; we poll every 5 min |

Rules (`src/sources/digitraffic-tms.ts`):
- Direction 1 follows the road address and `bearing` is that direction, roughly: within 30° of the road at
  83 % of the stations. The road is the edge at the station with the station's road number that
  heads that way.
- **Some bearings are turned around.** Between two stations of a road both bearings must lead the same way:
  1,573 pairs do, 138 don't. The 12 stations most of their neighbours contradict are left out; their
  jams would be on the other carriageway. A station without neighbours can't be checked (57).
- A slow-down is measured against the feed's free-flow speed, or the limit if that is lower. Finland
  lowers its limits in winter, and OSM often has only the summer one: against the limit, every main
  road would be slow from October to April.
- Stations less than 5 km apart cover the road between them, half each, when the way between them is
  certain ([stretches given by their two ends](#stretches-given-by-their-two-ends)): without its check
  of the road number, 31 of 448 halves followed a parallel road, with it 1 of 465. The others cover the
  edge they stand at, drawn up to 1.5 km each way; an edge over 3 km is drawn but not slowed.

### Via Lietuva restrictions and counters (LT) — `eismoinfo`, `eismoinfo-flow`

| | `eismoinfo` | `eismoinfo-flow` |
|---|---|---|
| Publisher | AB Via Lietuva, the state road authority ([dataset](https://data.gov.lt/datasets/1250/)) | the same ([dataset](https://data.gov.lt/datasets/1249/)) |
| Endpoint | `https://restrictions.eismoinfo.lt/`, JSON, no registration | `https://eismoinfo.lt/traffic-intensity-service`, JSON, no registration |
| Content | 225 roadworks, damages and closures (2026-12-23) | 888 counters: mean speed and vehicles of 15 minutes per direction |
| Locations | A polyline "lat lon lat lon …" on the road | Start and end of the ~1 km the counter stands for, in LKS-94 (EPSG:3346) |
| Refresh | A few times a day; we poll every 10 min | Every 15 min; we poll every 10 min |
| Licence | CC BY 4.0 ("Licencija Creative Commons Attribution 4.0") | CC BY 4.0, the same words |

Rules (`src/sources/eismoinfo.ts`, `src/sources/eismoinfo-flow.ts`):
- **`roadClosed` often isn't.** Next to a speed or width limit it is a closed lane or a phase of the works,
  and traffic runs. Only a record with nothing but `roadClosed` for all vehicles and both directions
  closes the road, and not if its text mentions traffic lights, alternating traffic or dates of its own.
- Closed border crossings to Belarus and Russia stay for years: applied, however long. The road authority
  itself closes them.
- The texts carry the contractor's phone number: removed.
- Counters: start → end follows the road's kilometres; `FORWARD` drives that way, `BACKWARD` against it.
- A third of the counters don't measure speed and send 0. Nothing older than 45 minutes and nothing below
  36 vehicles an hour is used.
- The feed's limits are the road class's, not the place's (90 at a counter in a village). Slow is
  below 85 % of the lowest limit there is: the feed's two and OSM's along the stretch.

### Attiki Odos motorway detectors around Athens (GR) — `attiki-odos`

[Attiki Odos via Greece’s National Access Point](https://data.nap.gov.gr/dataset/traffic-data-from-vehicle-detection-sensors-in-attiki-odos)
publishes a minute of loop readings as XML and a table of 590 detectors (CKAN, refreshed daily).
The readings, the table and the matched data are under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
As for Rennes above, the API identifies the matched data by source, the apps credit and link
the licence, and the conversion is public in `src/sources/attiki-odos.ts` and `packages/shared/src/projections.ts`.

- Join `unitID` to `Device ID`. The table’s X/Y are consistent with Greek Grid (EPSG:2100),
  including the datum shift. The direction comes from adjacent kilometre posts in the same
  carriageway series, including where the eastbound motorway goes south. Leave out ramps,
  unnumbered points and EWPM, whose post order disagrees with the road.
- The closest drivable edge must be a motorway mainline within 10 m, at least 3 m closer than
  any other edge, heading within 30° of the series. On 2026-12-27, 219 of 408 numbered positions
  passed. All 219 matched the nearest way in a separate OSM extract of motorways and ramps.
- Use only working detectors with plausible speed (km/h), occupancy and flow. A minute can
  represent just 20 seconds, so require at least 540 vehicles/h (three in 20 seconds). The
  minute ends in Athens local time. Drop future, ambiguous and over-three-minute-old values.
  At 09:08 UTC 144 readings passed on the graph. As for NDW, combine their paces per edge and
  only slow edges covering at most 3 km per reading.

### Statens vegvesen travel times (NO) — `vegvesen-flow`

[Reisetider](https://dataut.vegvesen.no/dataset/reisetider) covers selected Norwegian main roads.
Statens vegvesen publishes the directed lines and times every five minutes via public WFS
(`TravelTimeSimple_v2` GeoJSON), under [NLOD 2.0](https://data.norge.no/nlod/en/2.0).
The agency is [retiring the antennas through 2027](https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/datex/informasjon-og-nyheter/planlagt-sanering-av-reisetidsdata/).

- Use the stable `REFERENCE_ID`, not the changing feature id. Reject missing data, unknown
  status, inconsistent seconds or implausible speeds, and publications older than ten minutes.
  Publication time advances for every section together. After the first observation require
  a change within 15 minutes. Never slow a road before its first change.
- A free-flow report can take nearly twice the expected time. Require the status and the ratio
  to agree before showing a speed. A slow or queuing report below 80% of expected speed scales
  the router’s own speeds by expected / actual travel time, excluding both partial end edges.
- Follow the directed line, up to 20 km, within 5% of its length and 20 m of its course.
  From 2026-12-27 09:05 to 09:15 UTC the three publications each had 202 sections. The replay
  placed 161, 162 and 161. The single slow report had no confirmed change. Its trace would
  also have been 31% too short.

### Vegagerðin road conditions (IS) — `vegagerdin`

| | |
|---|---|
| Publisher | Vegagerðin, the Icelandic Road and Coastal Administration ([DATEX II services](https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/datex-ii)) |
| Endpoints | `https://datex.vegagerdin.is/situationpublication3_1/{RoadConditionService,SituationService}/pullsnapshotdata`, lines: `…/predefinedlocationspublication3_1/PredefinedLocationsPublicationService/pullsnapshotdata` (4.4 MB, once a day). No registration |
| Format | DATEX II v3.1, texts in Icelandic and English |
| Content | The winter state of ~590 stretches of road; ~60 incidents and works as points |
| Locations | A reference to one of 708 stretches, whose lines are in ISN93 (EPSG:3057) |
| Refresh | Within the minute, but an answer takes the server 7–9 s; we poll every 5 min |
| Licence | CC BY 4.0: "All IRCA data made available for reuse is licensed under the international Creative Commons Attribution 4.0 International licence (CC BY 4.0)" ([terms](https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/terms-and-conditions), read 2026-12-23). The attribution names the licensor, the dataset, the licence and the time of download: the traffic panel shows it as the source's last update |

Rules (`src/sources/vegagerdin.ts`):
- **`closedPermanentlyForTheWinter` doesn't mean closed.** Its text is "Ekki í þjónustu", not serviced. 73
  stretches have it, among them streets in the middle of Reykjavík and the road to Gullfoss. Ignored.
- `roadClosed` closes the road when its text is "Ófært" (impassable) or "Lokað" (closed). Five of 116 are
  axle weight limits.
- A highland road is closed from October to June, and its record starts with this morning's inspection.
  So the age of a record says nothing, and there is no end time: applied while it is in the feed, but
  not to trips planned ahead (a drive in July must not avoid it).
- Of the other states only extremely slippery and heavy going are shown. In winter two of three
  stretches are slippery somewhere.

### A22, the Brenner motorway (IT) — `a22`

| | |
|---|---|
| Publisher | Autostrada del Brennero SpA, through the [Open Data Hub](https://opendatahub.com/) of South Tyrol (NOI Techpark) |
| Endpoint | `https://tourism.api.opendatahub.com/v1/Announcement?source=a22&begin=<now>`, JSON, no registration (without one: 10 requests a second). `begin` leaves out what has ended and keeps what is announced |
| Content | Queues with their length, closed sections and ramps, works, slow traffic, snow and fog on the 313 km from the Brenner to Modena: 2,158 reports from March to December 2026 (none from June), some of them twice |
| Locations | A line or a point, with the kilometres of its ends and the carriageway (`Nord`, `Sud`, `Entrambe`) |
| Refresh | The hub reads the operator's reports every 10 min; we poll every 5 min (3 KB gzipped) |
| Licence | CC0, in the `LicenseInfo` of every record: "The data is in the public domain and can be freely reused without restrictions." ([licensing](https://docs.opendatahub.com/licensing), read 2026-12-23) |

Rules (`src/sources/a22.ts`), from those 2,158 reports:
- What a report says is only in its Italian text, from a small fixed vocabulary.
- **The line runs southwards whatever the carriageway** (kilometre 0 is the Brenner), so its ends are
  swapped for `Nord`. It has a point per kilometre (median 4 m from the motorway, 97 % within 49 m); they
  keep the trace off the state road beside it ([stretches](#stretches-given-by-their-two-ends)).
- "Coda di 2 km" often fills only a part of the section it is reported for (2 of 15.9 km, 100 of 586
  queues): the section gets the average speed of 20 km/h in the queue and 110 on the rest.
- Half of the queues end within 2 h and 95 % within 8. Two stood for weeks, so one counts for 6 h after
  its last change.
- `chiusura tratto stradale` closes the section for a night: the 85 reports (52 different closures) have a planned
  end, at most 9 h after the start, and were usually announced hours before. One without a start or an end, for
  more than a day, for certain hours (`fascia oraria`) or for lorries (`mezzi`, `autocarri`, tonnes …) is only shown.
- Shown, not applied: closed ramps (the report doesn't say where on the interchange), lorry queues, slow
  traffic (sections of 10 to 130 km), works (one carriageway led over the other), weather, `uscita
  obbligatoria`.
- Closed toilets, empty petrol pumps and speed cameras are left out.

Measured with 1,682 reports on a graph of north-eastern Italy (2026-12-23), counted per direction: 68 of 83
closures and 541 of 580 queues are placed. 11 and 23 of the rest lie in Lombardy, which that graph doesn't
have. The 358 different stretches take 887 edges: all motorway, none for both directions. Replayed one at a
time through the service, 14 closures (12 different stretches) sent a trip from before them to after them off
the motorway and back (8 to 38 min and at most 8 km longer), and the other direction stayed open.

### Closures in Berlin (DE) — `berlin`

Closures and roadworks in Berlin's streets, from the city's traffic information centre (VIZ) and the
state's reporting office (Landesmeldestelle, "TIC"). Two files of the same reports, asked hourly
with conditional requests.

| | |
|---|---|
| Files | [`tic3/baustellen_sperrungen_tic.json`](https://api.viz.berlin.de/tic3/baustellen_sperrungen_tic.json) (reporting office, 578 KB), [`daten/baustellen_sperrungen_viz.json`](https://api.viz.berlin.de/daten/baustellen_sperrungen_viz.json) (editors, 356 KB). GeoJSON, no registration, written every few minutes |
| Licence | **dl-de/by-2-0** (`dcat-ap.de/def/licenses/dl-by-de/2.0` on both files in the [official record](https://data.europa.eu/data/datasets/06371f92-ebef-4769-a402-467e036c7a82), read 2026-12-25). The record prescribes the credit "Digitale Plattform Stadtverkehr Berlin / [Titel des Datensatzes]", here "Baustellen, Sperrungen und sonstige Störungen von besonderem verkehrlichem Interesse" |
| Referencing | A point and, for nearly all, lines on the road |

**These are not the dead file.** `daten/baustellen_sperrungen.json` stopped in July 2025. On
25 December 2026:

| File | `Last-Modified` | Newest change | Newest start |
|---|---|---|---|
| `daten/baustellen_sperrungen.json` (not used) | 2025-07-02 13:43 UTC | | |
| `tic3/baustellen_sperrungen_tic.json` | 2026-12-25 08:20 UTC | 2026-12-25 06:59 UTC | 2026-12-23 |
| `daten/baustellen_sperrungen_viz.json` | 2026-12-25 08:05 UTC | **2026-12-08** | 2026-12-08 |

The editors' file is written anew all the time, but nothing in it had changed for 17 days, and it
still had 11 reports the other had dropped. The record explains the pair: the editors' file is "a
subset" of the other, "supplemented with details".

**A road is closed only where both agree** (`src/sources/berlin.ts`), because each lacks what the
other has:

- The reporting office drops a report when it is over, but writes "gesperrt" for one direction as well as for both
  (22 of the 42 closures that both files have are one direction only), and
  "Vollsperrung" on the Heerstraße, one of the city's main roads, without saying which carriageway.
- The editors say which direction (`direction`, "Richtung …" or "in beiden Richtungen", the text),
  but nobody ends their reports in time.

So: the report must still be a `Sperrung` for the reporting office, and all of the editors' fields
must say the same part of the road. The office's own text must still say "gesperrt" and nothing that
speaks against it (lorries only, narrowed, at night, "wieder frei"): its `tstore` is when a report began
(it equals `validity.from` in 87 of 102 reports), so a change since the editors described the closure
shows only there. What either text says about time is read as in the
[German states](#closures-of-three-german-states-de--saxony-brandenburg-schleswig-holstein): a number
or a listed word outside the known forms leaves a penalty (no closure on 25 December 2026). The editors' "Vollsperrung" on a street that their own text calls
narrowed, a closed ramp or turn, and closures on some nights don't count. For one direction the
two files must also draw the line the same way. (Of the editors' 30 such lines, 26 run towards the place
named after "Richtung", a 27th as the other file's "stadtauswärts" says. The other three close
nothing.) The rest is shown on the map and doesn't change routes.

| On 25 December 2026 | |
|---|---|
| Reports, without motorways | 297 |
| Of them closed now ("Sperrung") | 126 |
| … with a line / only a point | 126 / 0 |
| … whose extent the editors give too | 48 |
| … closed for the router | 37, in 43 pieces |
| Pieces placed on a road | 33 |

All 33 were compared by hand with the street in the report and lie on it. One piece lies on another
street, the Margarete-Steffin-Straße beside the Luisenstraße, and isn't placed
([below](#the-roads-name-and-number)). The other 9 are streets that OpenStreetMap has already closed,
or made one-way in the direction that is left.

Quirks:

- A closure ends at the first of the two files' ends and is shown until the reporting office's: they
  differ by up to a year (Johanniterstraße 28 December 2026 and 15 July 2027), and the editors' often
  ends a phase ("Im Anschluss folgen weitere Arbeiten"). On 2 January 2027 that leaves 21 placed.
- Times are local, "05.10.2026 07:00" in one file and "2026-10-05T07:00" in the other. Nothing is
  announced in advance.
- **Motorways are left out**: the `autobahn` source has them.
- The office gets new reports every day: after a week without one the poll fails (`verifyAlive`), so the
  closures expire, however new the editors' file is. The monitor hears of it a day before
  (`maxDataAgeS`), late enough for the holidays; of a server that doesn't answer after a day.

### Traffic reports of the police reporting offices (DE) — `bw-incidents`, `hamburg`

The Landesmeldestellen of the police write the traffic reports radio stations read out
(closures, jams, accidents, hazards, also on city streets). Baden-Württemberg and Hamburg
publish theirs openly, with lines. Both come from the same system and share the text and
rules (`src/sources/lms.ts`): the first text line is the title (road, place, direction), the
rest the description ("zwischen … und …", what happens, until when).

| | `bw-incidents` | `hamburg` |
|---|---|---|
| Publisher | Landesmeldestelle BW + Stuttgart traffic control centre (IVLZ), via MobiData BW | Landesmeldestelle der Polizei Hamburg, via the city's Urban Data Platform |
| Endpoint | `https://api.mobidata-bw.de/datasets/traffic/incidents/incidents_lmsbw.datex2.xml` ([dataset](https://mobidata-bw.de/dataset/meldung)), no registration | WFS 2.0.0 `https://geodienste.hamburg.de/wfs_verkehrsinformation`, layer `de.hh.up:meldungen_linien` ([dataset](https://metaver.de/trefferanzeige?docuuid=4ADDBB29-154D-40FF-B5BC-D6E86D890658)), no registration |
| Format | DATEX II **v2.0** `SituationPublication`, ~1 MB of XML, ~45 KB gzipped | GeoJSON; `art`/`art_detail` are DATEX II record types, `start`/`end` UTC without a zone |
| Content | ~35 reports (2026-12-05): ~25 closures, mostly Stuttgart city streets, and live incidents on B roads and motorways | 255 line reports (2026-12-28), including 81 closures. Covers Hamburg and the motorways around it |
| Locations | `linearByCoordinates` (start, numbered intermediate points, end) on every record, in driving direction; one record per direction (`…_OPP` the opposite one). OpenLR and ALERT-C ignored | One line per report, in driving direction (`srsName=EPSG:4326`, longitude first) |
| Validity | `overallStartTime` + a `validPeriod` with the end; cleared reports stay a while as `suspended` + `cancel` | The layer is an archive. A WFS filter asks for `end` > now and `start` < now + 7 days. `end` is also when a report stopped being sent |
| Refresh | Every few minutes; we poll every 5 min | Every 5 min (~500 KB). No paging advertised, so we request one more than the 5,000 report limit and reject a truncated answer |
| Licence | **dl-de/by-2-0**, Ministerium für Verkehr Baden-Württemberg (MobiData BW) | [**dl-de/by-2-0**](https://www.govdata.de/dl-de/by-2-0), Freie und Hansestadt Hamburg, Polizei Hamburg [Daten bearbeitet] |

Rules:
- One report per `situation` (BW) or report id (Hamburg). Closures (`roadClosed`,
  `carriagewayClosures`) close the road; queues (`stationaryTraffic` / `queuingTraffic` /
  `slowTraffic`) slow it to 10 / 20 / 40 km/h, in their direction. The rest is shown only.
- Directions: BW's records each close their own line's direction. Hamburg's WFS lines already
  run in driving direction. A report naming one direction ("Richtung …", "stadteinwärts")
  closes that one, the others ("in beiden Richtungen", or none named) close the way back too (`closureEdges`).
- Trust: a closure with an end is hard however long it is planned for (as for BW's roadworks;
  an event of a week or more: 5 km/h penalty); a report without an end counts from its start
  until now, and a year of that only gets the penalty, so a fresh accident closure is hard and
  a closure "active" since 2023 is not. Only the penalty when the text limits the closure
  to certain times ("zwischen Fr 17:00 Uhr und Mo 09:00 Uhr", "nachts") or turns the road into
  a one-way street without naming the closed direction up front.
- One lane closed with traffic taking turns ("halbseitig gesperrt, Blockabfertigung",
  "wechselseitig", "einspurig befahrbar"; not "Vollsperrung", not "in beiden Richtungen") is
  roadworks, not a closure: the road stays open (`oneLaneAlternating` in `lms.ts`).
- Ramps: a stretch "Ausfahrt …" / "Einfahrt gesperrt" closes only ramp edges of the line.
- BW's `AbnormalTraffic` records without a type next to closures (the detour traffic) don't
  slow anything.
- Overlap: some Stuttgart closures are also in `bw-roadworks`, Hamburg's motorway reports
  overlap `autobahn`. The router closes the same edges twice; the map shows both reports.
- Hamburg's earlier endpoint (`api.hamburg.de/datasets/v1/verkehrsinformation`) returned
  HTTP 503 on 2026-12-28, even for the landing page. Its lines ran backwards. The same
  reports on WFS run the other way, e.g. Am Dalmannkai eastbound. Keep the WFS order.
- The Hamburg filter requires both dates. This excludes open-ended incidents, including
  some short-lived queues and emergency closures. The times of planned works agree with
  UTC. Some emergency reports in the archive have a start later than the time of
  retrieval in UTC, so don't infer their validity from the start alone.
- Hamburg's points-only reports (`hauptmeldungen_aktuell`, ~30 without a line) are not read.

The DATEX II v3 feeds of CITA and Verkeerscentrum are read by the generic v3 reader `src/datex3.ts` (+ `src/sources/situations.ts` for
fetching, classifying and matching); a new v3 feed with coordinates only needs a classifier.
NDW's closures and BW's roadworks and reports (v2) have their own parsers and share NDW's
validity and matching helpers (`src/sources/ndw-closures.ts`); the police reports hand their
items to the same matching as the v3 feeds (`applyItems` in `situations.ts`).

Idea, not built: veto a closure when NDW loop detectors (real vehicle counts, not
reconstituted travel times) measure free-flowing traffic on the same edges.

### Road notices on the map

The sources below publish useful reports without enough information to choose which
directed edges to close. They provide `events` only. Even a notice marked `closure` has
`blocking: false`, no penalty and no `routable` flag. These sources can't change a route,
including trips planned ahead and offline navigation. The service excludes them
from route warnings, where a nearby point could be on another road. At street level the map shows
the authority's location and the report in its original language.

The dates bracket a report or a construction project. Restrictions can apply to
part of that time, to one direction, or with exceptions in the description. Neither
a lane count nor words like “Vollsperrung” establish a full road closure. Every notice
needs a start and end. The service rechecks them every 30 seconds between polls
and drops a snapshot after two polling intervals or when the publication gets
too old, whichever comes first. A replacement snapshot also withdraws missing
reports. A failed daily download retries after an hour, doubling the delay up
to a day. Daily sources can miss an early reopening.

| Source and publisher | Terms | Poll and selection |
|---|---|---|
| `vegvesen` · [Statens vegvesen](https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/datex/hva-er-datex/) | [NLOD 2.0](https://data.norge.no/nlod/en/2.0), [messages stay in Norwegian](https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/datex/bestille-tilgang-til-datex/) | Every 5 min, [public WFS SituationSimple_v2](https://git.vegvesen.no/projects/DATEX2/repos/datex2-spesifications/raw/3.1/wfs-wms/README.md), GeoJSON. Main record and explicit roadClosed records grouped by situation. Only certain, continuous reports. |
| `copenhagen` · [Københavns Kommune](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/1243) | CC BY 4.0 | Daily [DATEX II 3](https://kbhkort.kk.dk/media/datex2/trafikmelding.xml), published around 14:00 local. Pair the works or event with the measure on the same line and dates. GML EPSG:4258 is latitude first. Only mandatory roadClosed gives a closure. |
| `pch` · Administration des ponts et chaussées, [current](https://data.public.lu/en/datasets/pch-les-chantiers-actuels/) and [future](https://data.public.lu/en/datasets/pch-les-futurs-chantiers/) | CC0 1.0 | Daily DATEX II 2, N and CR roads. Take roadBlocked from impact. TPEG often says direction unknown, exceptions include school buses and residents. Draw a trace only when the road number and endpoints agree, otherwise the first point. CITA covers motorways. |
| `paris` · [Ville de Paris](https://opendata.paris.fr/explore/dataset/circulation_evenement/) | [Licence Ouverte 1.0](https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf), credit and update time on each report | Every 15 min, Paris Data's full JSON export. Keep the CIFS line in the order given, distinguish ONE_DIRECTION and preserve explicit UTC offsets. Some summer dates give +01:00 and one-way ramp closures run for months. |
| `dortmund` · Stadt Dortmund, [current](https://open-data.dortmund.de/explore/dataset/fb66-baustellen-tagesaktuell/) and [planned](https://open-data.dortmund.de/explore/dataset/fb66-baustellen-geplant/) | dl-de/zero-2-0 | Daily JSON exports. Use the city's points and inclusive local dates. Construction polygons can also cover the road above an underpass. |
| `bologna` · [Comune di Bologna, Settore Mobilità](https://opendata.comune.bologna.it/explore/dataset/lavori-pubblici/) | CC BY 4.0 | Daily JSON export. Only dated works marked in progress with a street, point and traffic impact. Most records have no end. |
| `south-tyrol` · [Autonome Provinz Bozen via Open Data Hub](https://tourism.api.opendatahub.com/v1/Announcement?source=PROVINCE_BZ&pagesize=1) | CC0 checked on each record | Every 30 min. Single points with the road-work tag. The separate closure tag includes cycle paths and timed restrictions. |
| `salzburg` · [Stadt Salzburg](https://www.data.gv.at/datasets/468dc562-d99c-4ec1-9edd-8fead87c355e) | [CC BY 3.0 AT](https://creativecommons.org/licenses/by/3.0/at/) | Daily WFS ogdsbg:baustelle, active permits with dates and impact only. Prefer a line to the same permit's intersection. |
| `zurich` · [Tiefbauamt Kanton Zürich, layer 28.2](https://geolion.zh.ch/geodatensatz/1724) | OGD, free use and redistribution | Daily WFS baustellen-detailansicht requested in WGS84. One point on the construction area. The dates are project dates, including intermittent night works. |
| `madrid-works` · [Ayuntamiento de Madrid](https://datos.madrid.es/dataset/208252-0-incidencias-viapublica-mapa) | CC BY 4.0 | Every 5 min, PTINFO KML. Read the plain Nombre value and point. Require both dates. For repeated tunnel maintenance, show the current or next shift in Madrid time. |
| `wales` · [Traffic Wales © Crown copyright](https://traffic.wales/developers) | [OGL 3.0](https://traffic.wales/copyright-statement) | Every 5 min, [roadworks RSS](https://traffic.wales/feeds/roadworks/rss.xml), Welsh Government items with GeoRSS points and local dates. Overnight hours must agree with the date range. No third-party maps or diversion routes. |

On 27 December 2026 the full Norwegian feed gave a useful cross-check. Its nested
GML uses projected metres. The smaller public view gives longitude and latitude and
a publication timestamp in epoch seconds. Its ACTIVE flag is zero even on continuous
works in force. With subperiods the smaller view lacks the actual windows, so those
reports are omitted. Vehicle dimensions are missing too. A roadClosed record applied
only over 15 metres. We require an unqualified closure message as well as a closure
code. Norwegian descriptions are never translated. The apps localise the category.

In Copenhagen 44 current records with zero lanes lacked a roadClosed code, while
five explicit closures did not say zero. In Luxembourg the same record id can
refer to several stretches. With the local graph 66 of 85 notices had a confirmed
road shape. Neither publication establishes which lanes an ordinary car may use.

## How locations are mapped onto OSM

| Referencing in the feed | Approach | Status |
|---|---|---|
| Coordinates (point/line) | Valhalla map matching (`trace_attributes`, `map_snap`) | ✅ used |
| Bridge points (NDW) | Valhalla `/locate`, the road the point lies on (see `ndw-bridges`) | ✅ used |
| Points with a driving direction (NDW detectors) | Valhalla `/locate`, the nearest edge that heads the same way (`src/road-point.ts`) | ✅ used |
| OpenLR | No source needs it now (NDW's detectors did until DATEX II v3). A real decoder would use bearing and FRC | not used |
| ALERT-C / TMC location codes | Needs the national location table (NL: VILD, open; DE: BASt LCL, CC BY 4.0 since checked 2026-12-05, direct download) | ❌ |
| Measurement-site tables | Matched once per site, cached | ✅ used |
| The two ends of a stretch with its road number (TPEG `tpegLinearLocation`, station tables) | [The road between them](#stretches-given-by-their-two-ends), checked | ✅ used |

Matching yields regular edges only. The writer adds the shortcut edges over them (closed if
one of their edges is, otherwise with the speed that keeps their travel time): Valhalla's
bidirectional A*, used for car routes over `max_timedep_distance` (500 km), with
`prioritize_bidirectional` and in matrices, routes over shortcuts and reads only their own
slot. Without them it drove through closures (Brussel → Amsterdam over the closed A27 at
Gorinchem, 2026-12-04; valhalla/valhalla#3774). The shortcuts over an edge are
looked up in `valhalla_tiles.tar` next to `traffic.tar` (`VALHALLA_TILES_TAR`; `off` writes
regular edges only) when the edge first has live data; `/v1/sources` shows the lookups as
`shortcutIndex` (edges looked up, shortcuts recovered, memory; or why there are none,
`shortcutIndexError`, e.g. when the extract and the archive come from different graph
builds) and the counts as `liveTraffic.shortcutsWithTraffic` / `closedShortcuts`. The
lookup was checked against a full index of the DE+NL+BE+LU graph: the same shortcuts, with
the same edges, for all 8.7 M edges of levels 0 and 1
(`docs/research/2026-12-traffic-scaling.md`).

Map-matching results are cached in `data/traffic/match-cache.sqlite` keyed by the input
geometry, packed into a few hundred bytes each (`packed-match.ts`), and read from there on every
poll: the service keeps none in memory. Edge ids change with every graph build, so the service watches for rebuilds
(every 30 s: Valhalla's `tileset_last_modified`, and whether `traffic.tar` was replaced on
disk). On a change it clears the cache, drops all live edge speeds, resets the new archive
and re-polls every source.

### Stretches given by their two ends

Some feeds draw no line: a report has a first and a last point, often kilometres apart (median
1.7 km, up to 67 km in Spain's), with the road's number and a direction. `src/stretch.ts` lets
Valhalla find the road between them (`trace_attributes` with the two points) and then checks the
answer against everything else the report says. A closure on the wrong road is worse than a
missing one, so a stretch that fails one check isn't placed:

- the points aren't against the stated compass direction (otherwise the report contradicts itself);
- both ends are at most 40 m from the road found, and it is driven without a gap or a U-turn;
- at least 90 % of its length carries the road's number in OSM, and no piece of more than 200 m
  lacks it (a way round on other roads);
- its length fits the kilometre points or the stated queue length (± 250 m ± 15 %); without
  either it is at most 1.6 times the straight line, or 4 times on a two-way road that carries
  the number all along (hairpins up a pass);
- at most 40 km.

Some feeds also have points in between (`via`: the A22's, and Catalonia's kilometre posts). The trace then runs through them, and what it
drives at either end without the road's number is cut off: an end at an interchange lies on a ramp as
often as on the road (without this 19 of the A22's 83 closures were placed, with it 68). Each of these points
has to lie within 40 m of what is left, and the ends within 50 m of the trace. An end edge counts from 300 m
on (or half of it) instead of 60, so that a closure up to an interchange leaves the ramp behind it open.

Of the road found, only the edges that carry the number are taken, so a closure can't close a road
it crosses. An edge at either end that the stretch barely touches (less than half of it and less
than 60 m) isn't taken either: a closure doesn't close the junction before it.

Measured on the feeds of 2026-12-23 (Spain without the Canary Islands, and France), per direction:

| | Spain | France |
|---|---|---|
| Closures | 90 of 135 (67 %) | 3 of 4 |
| Queues | 56 of 72 (78 %) | 13 of 13 |
| All events | 565 of 784 (72 %) | 221 of 274 (81 %) |
| Counting stations | – | 437 of 465 (94 %) |

None of the edges taken for the 1,055 different stretches lacks the road's number. In Spain the
length found is 0.94 to 1.05 times the one from the kilometre points (5th to 95th percentile),
and reports for both directions never share an edge. 64 stretches looked at on a map follow the
named road; that check alone had missed that a few led over other roads for 150 to 1,600 m,
hence the rule on the longest piece. With the service running on the recorded Spanish feed, a
route with live traffic avoids 54 of the 55 closures applied; the other one is on a dead end.
The French feed had no closure left to apply, only queues and speeds.

Most of what isn't placed: the shortest way between the ends leaves the road (a service road,
the old road next to it, a bus carriageway), or OSM gives the road another number. A report that isn't
placed is still on the map, as a point.

This needs `breakage_distance` in Valhalla's `meili.customizable` (`scripts/data/valhalla-limits.sh`
sets it): without it every stretch over about 2 km fails to match.

### Which sources run

A source is polled only when its country (`info.country`) is one of the map data's
(`packages/shared/src/region.ts`): the closures of a country without roads in the graph would
cost polls and memory and match nothing. `TRAFFIC_COUNTRIES=ES,FR` overrides the list, for a trial graph.
A source marked `optIn` (its licence isn't confirmed) never runs by itself. Naming a source in
`TRAFFIC_SOURCES` starts it in any case; `all` can stand next to names
(`TRAFFIC_SOURCES=all,dgt`).

### The closed road, for the apps

An app decides itself whether a report is on its route: the report's line within 40 m of the route
and in its direction. The feeds' lines need that much room, but it can't tell a closed road from an
open one beside it. So a closure that is placed carries `closedRoads`: each directed stretch that was
closed, in the road network's own shape (polylines, from the matched edges). A route on that road has
the same shape there, so the apps go by it alone: the route has to run within 3 m of it for 50 m, or
for half of a shorter road (`routeEventMatcher`, Android `eventOnRoute`). Closures that are only
scheduled get it too (`placeScheduled`), for trips planned ahead. Navigation measures the distance to
the closed road as well (`closedStretches`), and a detour leaves out spots on it (`closureSpots`), not on
the report's line: that can lie on a road beside it.

Without it (jams, a closure with a line that couldn't be placed) the report's line decides, within 40 m
and in its direction. The direction is compared where the line comes onto the route. Where the route
turns into the reported road, the road before the turn is just as near there, so it is compared again
100 m along the line.

Where the road is known, the direction of the publisher's line says nothing: a two-way road closed both
ways is one line, drawn from whichever end. The apps wanted it to run with the drive all the same, so
the driver coming from the other end wasn't told. Measured on 2026-12-29 with the 1,207 placed closures
of all sources, a route from end to end of each line in both directions, as many as drive along the
closed road (within 3 m, as above):

| | drive along it | told before | told now |
|---|---|---|---|
| with the line | 1,133 | 1,133 | 1,133 |
| against the line | 800 | 0 | 800 |

Compared with the edge ids of a quarter of these routes and of detours round the closures, 3 of 988 are
told without using a closed edge, two of them before too. The third is a closure 2 m long, where the edge
lookup took the road beside it.

Measured 2026-12-24, when the line had to fit too, with that morning's 560 different placed closures and
2,114 routes past or over them, the edges of each route compared with the closed ones:

| | 40 m only | with `closedRoads` |
|---|---|---|
| Routes that use no closed edge, told the road is closed | 165 of 1,685 | 1 (it does drive on the closed ramp, the edge lookup took the motorway beside it) |
| Routes over a closed edge, told so | 390 of 429 | 371 |

The 19 no longer told share 6–41 m with the closure: they pass a closed side street whose line reaches
into the junction.

A smaller radius would not do: open roads run 2–5 m from closed ones (slip roads, junctions), and
one line in ten is at some point more than 6 m (BW) or 50 m (Autobahn) off its road.

### Lines without a driving direction

The lines of `digitraffic`, `eismoinfo` and `vegagerdin` lie on the road, but nothing says which way they run.
The other sources close the line's own direction, and the way back only on the same OSM way. That
fails when a dual carriageway is drawn along one side. With `maxSnapM`, `closureEdges` matches the line
both ways and closes the edges that stay near it (12 m for Finland and Lithuania, 25 m for
Iceland's tracks): both directions of a road, one carriageway of two. An edge that leaves the line
is left out, and so is a match's end that only touches the junction (< 30 m), otherwise a side road's
closure would close the main road up to its next junction.

Measured 2026-12-23 on a routing graph of the three countries, with the feeds of that noon:

| | FI | LT | IS |
|---|---|---|---|
| All lines of the feed matched, as if each closed its road | 240 of 242 | 219 of 225 | 118 of 118 (every sixth) |
| Closures in force placed | 3 of 7 | 16 of 19 | 112 of 112 |
| Speeds placed (current directions) | 851 of 889 | 509 of 509 | – |

Of 4,390 km of closed carriageway, 0.13 km belongs to a road with another number (junctions).
Of 438 test routes that ran over a closed road without live traffic, none did with it. The closures not
placed: a tunnel OSM already has as closed (Vuosaari, twice), a street drawn as a straight line 44 m
from the road (Tampere), a phase outside its roadwork's line (Pori), and three ends of roads at the
Lithuanian border.

### The road's name and number

A closure's line can lie on another road than the one the record names: drawn over a side street, or
snapped to it because the map has the closed road closed already. `contradicts` (`src/road-names.ts`)
compares the matched edges with the record, and a closure on another road is shown but not placed
(`notPlaced`):

- **A different road number** always contradicts. For `bw-roadworks`, `bw-incidents`, `hamburg` and the
  three German states, Berlin and Charente-Maritime. In Baden-Württemberg none of 107 placed closures goes (25 December 2026);
  Hamburg's service was down that day. Not for `autobahn`: 72 of its 79 lie mostly on ramps, which have
  no number or the other road's. A ramp in the other sources can only speak for a closure.
- **A different street name** contradicts for the three states, Berlin, Zagreb and Charente-Maritime, unless the number, or its letter where
  the record has only that, agrees or any edge of the line carries the name. The comparison is loose:
  case, accents, spaces and hyphens, "Str.", "Alte" and "Verlängerte" don't matter, nor do initials
  beside a whole word, or one wrong letter in a longer one ("Moorchausee"). A record without a street
  name or with "div. Straßen", or a road without a name, contradicts nothing; numbers ("S 46", "E 55")
  are no names. Of Berlin's reports only the street itself counts, not the cross streets and the
  destination ("Richtung Attilastraße zwischen Prellerweg und Marienhöher Weg").

## Observability

`/v1/sources` reports per source `matchedCount`, `unmatchedCount` and `unmatchedSample`
(event ids of closures/jams that could not be placed on the network). Typical reasons:
- the road is **already closed in OSM** (`access=no`): e.g. the A565 Nordbrücke in Bonn and the
  A23 near Heide (checked 2026-11-20). Routing already avoids them; nothing to do.
- the feed geometry runs off the road, or a ramp record matches no ramp edge.

Both counters only cover **routing-relevant** items (closures that block or penalise the
road, queues); informational items (lane restrictions, works with open lanes, equipment
faults) are shown on the map but never matched. So `matchedCount: 0, unmatchedCount: 0`
means "nothing to apply right now", not a matching failure. That is CITA's normal state:
on 2026-11-20 its 22 records were all informational (the one "0 operational lanes" record
is the years-old A3 layout, see above), and all 22 lines map-match cleanly when tried
directly (matched length within 1 % of the feed geometry).

`lastError` has the reason of a failed fetch: `fetch failed (UND_ERR_CONNECT_TIMEOUT)` is a host that
doesn't answer. Node gives each address of a host but the last only 250 ms, too little for
www.gencat.cat (IPv4 after 1.4 s from the server, IPv6 never), so the service waits 4 s
(`src/connect.ts`). It was the only one with that problem among 153 hosts of our services (2026-12-24).

## Verifying

```bash
# per-source status, match counts, how many edges have live speeds
curl -s localhost:8090/v1/sources | jq

# shortcuts: a route with prioritize_bidirectional (the search of car routes over 500 km, and of
# shorter ones the other search gave up on)
# must avoid the same closures as one without; compare both on a road with an active closure
curl -s localhost:8002/route -d '{"locations":[{"lon":4.3571,"lat":50.8466},{"lon":4.9003,"lat":52.3784}],
  "costing":"auto","date_time":{"type":0},"prioritize_bidirectional":true,
  "costing_options":{"auto":{"speed_types":["freeflow","constrained","predicted","current"]}}}' | jq .trip.summary

# what Valhalla currently assumes for a road (current_flow = live traffic)
curl -s localhost:8002/trace_attributes -d '{"shape":[{"lat":51.0159,"lon":6.9242},{"lat":51.0359,"lon":6.9633}],
  "costing":"auto","shape_match":"map_snap","filters":{"attributes":["edge.speeds_faded","edge.id"],"action":"include"}}' | jq
```

## Candidate sources (next)

See also [the region expansion research](../research/2026-11-region-expansion.md).

| Country | Source | Content | Access |
|---|---|---|---|
| BE (Wallonia) | SPW Mobilité et Infrastructures | Events as DATEX II on transportdata.be; **no open real-time counts or speeds** (the SPW told the CADA in 2026 that no such data set exists) | — |
| BE (Brussels) | Brussels Mobility counts API `data.mobility.brussels/traffic/api/counts/` | 1-minute counts and speeds of 89 detectors, mostly in the tunnels | CC0, no registration; **stale**: no value newer than 2026-10-19 (checked 2026-12-06) |
| BE (Flanders) | GIPOD | Planned closures (municipal roads) | ✅ in use (`gipod`) |
| BE (Flanders) | Meten-in-Vlaanderen | Loop detector speeds on the motorways | ✅ in use (`miv`) |
| LU | CITA trafficstatus | Motorway detector speeds | ✅ in use (`cita-flow`) |
| DE | Mobilithek (Autobahn GmbH, Länder) | DATEX II incidents, roadworks; flow: see the next rows | Registration, partly mTLS |
| DE (HH) | Verkehrslage Hamburg | Traffic state of ~20,000 segments, Hamburg and the motorways of the north | ✅ in use (`hamburg-flow`) |
| DE (NI, HB, SH, HH) | Mobilithek: Autobahn GmbH "Fahrstreifendaten (q und v) von Messstellen auf BAB im Bereich der NL Nord" (`781571665935880192`) + its "Verortung" offer | Raw lane counts and speeds of the motorway detectors of the Nord branch | Mobilithek, GeoNutzV; the only Autobahn GmbH detector offer found (GovData, 2026-12-06) |
| DE (Köln) | Mobilithek: Stadt Köln "Verkehrslage Strecke / Streckenabschnitte dynamisch" (`110000000002900001`, `…2900003`) + static network; "Detektordaten dynamisch" (`110000000002899003`) | Level of service (3 levels) on the city's main roads every 5 min; detector speeds and counts | Mobilithek, **dl-zero-de/2.0** |
| DE (Potsdam) | Mobilithek: "Verkehrslage Potsdam" (`1059538226858844160`) + Stammdaten (`1059534705187004416`) | DATEX II v3.6 traffic state | Mobilithek, CC0 (Stammdaten CC BY 4.0) |
| DE (BE) | Berlin "Verkehrsdetektion" (`api.viz.berlin.de/daten/verkehrsdetektion`) | Counts and speeds of 240+ detector sites, **hourly archives** only; live values only on viz.berlin.de | dl-de/by-2-0; not live, so useful for typical speeds at most |
| DE (HH) | Hamburg "Verkehrsdaten Kfz (Infrarotdetektoren)" (iot.hamburg.de SensorThings) | Vehicle counts every 5–15 min | dl-de/by-2-0; counts only, Verkehrslage covers the same streets |
| DE (BW) | MobiData BW "Verkehrsmeldungen" (Landesmeldestelle BW) | Closures, jams, accidents | ✅ in use (`bw-incidents`) |
| DE (BW) | MobiData BW roadworks | Roadworks and closures on B/L/K roads | ✅ in use (`bw-roadworks`) |
| DE (SN, BB, SH) | Closures of Saxony, Brandenburg, Schleswig-Holstein | Closures and roadworks on all roads but the motorways | ✅ in use (`saxony`, `brandenburg`, `schleswig-holstein`) |
| DE (HH) | Polizei Hamburg, `wfs_verkehrsinformation` | Closures, jams, accidents | ✅ in use (`hamburg`) |
| DE (HH) | Hamburg "Baustellen" (Bauweiser, api.hamburg.de `baustellen`) | Planned roadworks (~135, plus ~540 of the grid operator), **points** with texts | Open, dl-de/by-2-0; points only, the closures are in the police reports: not read |
| DE (BW) | MobiData BW `rerouting_management_svzbw.datex2.xml` | The signposted detours of the roadworks (34 MB) | Open; detours are routes, nothing to close |
| DE (BY) | Munich "Baustellen – temporäre Einschränkungen" (geoportal.muenchen.de WFS) | ~2,700 works + ~2,600 parking bans, **polygons**, closure only in the text | Open, dl-de/by-2-0; display only at best |
| DE (BE) | Berlin VIZ, `baustellen_sperrungen_viz.json` and `…_tic.json` | Closures and roadworks | ✅ in use (`berlin`). An earlier note here, "not updated since 2025-07-02", was about the old file `daten/baustellen_sperrungen.json` |
| DE | Düsseldorf, Munich, NRW, Hessen, Bavaria | — | No open live flow found on GovData (2026-12-06): yearly counts only (Düsseldorf, BAYSIS DAUZ) |
| ES | DGT | Closures, queues, works | ✅ written, needs its licence confirmed (`dgt`) |
| ES | Ajuntament de Barcelona | Traffic state of the main streets | ✅ live (`barcelona-flow`) |
| ES | Ayuntamiento de Madrid | Detector speeds on the M-30 | ✅ live (`madrid-flow`) |
| ES (Catalonia) | Servei Català de Trànsit | Queues, closures, works | ✅ live (`sct`) |
| ES (Basque Country) | Trafikoa | Reports outside DGT's area | [Euskadi lists CC BY 4.0](../research/2026-12-licences-traffic.md#spain). REST includes history without reliable expiry, live XML timed out |
| FR | Bison Futé | Events and 6-minute speeds of the toll-free national roads | ✅ live (`bison-fute`, `bison-fute-flow`) |
| FR | Toll motorways (Bison Futé's other feeds) | The same for the toll operators' motorways | Credentials |
| FR | DiaLog (traffic orders of towns and départements, transport.data.gouv.fr) | ~7,000 orders, DATEX II 3 | Licence Ouverte, but **not used: an order in force doesn't mean a closed road** (checked 2026-12-23). End dates are placeholders (a pass "closed" until 25 December had opened on 12 June; the order that lifts it is another one), hours the export can't read are dropped (5 of 13 night closures looked up in the orders themselves were published as round the clock). What passes stricter rules is 5 to 31 closures in all of France. Worth another look when orders get lifted in the feed |
| FR | Bordeaux, Rennes, Strasbourg | Traffic states of city streets, in Rennes with km/h | ✅ live (`bordeaux-flow`, `rennes-flow`, `strasbourg-flow`) |
| FR | Lyon `pvotrafic` | Traffic state of the main streets, every minute | Account (401 without, 2026-12-23) |
| FR, HR | Closures of Charente-Maritime and Zagreb | Closed roads with lines (CIFS) | ✅ in use (`charente-maritime`, `zagreb`) |
| FR | Info route of Loire-Atlantique, works in Sarthe, closed roads in Mayenne | 19, 3 and 11 reports | Licence Ouverte; points only, or too few to be worth a source (2026-12-23) |
| FR | Nantes "Fluidité des axes routiers" | State and speed of 889 segments | ODbL; averages of an hour, not used |
| FI | Digitraffic | TMS speeds, traffic messages | ✅ live (`digitraffic`, `digitraffic-tms`) |
| LT | Via Lietuva (eismoinfo.lt) | Restrictions, counters with speeds | ✅ live (`eismoinfo`, `eismoinfo-flow`) |
| GR | Attiki Odos | Motorway detector speeds around Athens | ✅ live (`attiki-odos`) |
| IS | Vegagerðin | Road conditions, incidents | ✅ live (`vegagerdin`) |
| AT | ASFINAG | DATEX II, traffic message RSS | Registration |
| IT | Autostrada del Brennero | Queues, closures, works on the A22 | ✅ live (`a22`) |
| IT | Open Data Hub: A22 level of service (`lds_leggeri_desc`, 90 sections, every 5 min) | Free, slow or queued | CC0, but **noise**: "slow" in 35 % of the readings at 3 in the morning and 10 % at noon, and free flow in 19 of 25 during a reported queue (5 days, 2026-12-23). The speeds behind it aren't open |
| IT | Open Data Hub: Province of South Tyrol (`PROVINCE_BZ`) | Closures and works on state and provincial roads | Roadwork notices only (`south-tyrol`) |
| UK | National Highways (NTIS), NAP TDT | DATEX II | Registration |
| UK (Wales) | Traffic Wales RSS (`traffic.wales`) | Incidents and roadworks, one point each | Roadwork notices only (`wales`) |
| UK (Northern Ireland) | TrafficwatchNI RSS (`rss.trafficwatchni.com`) | 1,610 roadworks, incidents as text (2026-12-23) | No registration, OGL; **no coordinates**, not usable |
| SK, RO | National access points | — | No open live feed found (2026-12-23). The EU's monitoring page has Slovakia's with "no operations running" |
| NO | Statens vegvesen | Travel times on selected main roads | ✅ live (`vegvesen-flow`) |
| US | 511 APIs, WZDx feed registry, NYC DOT speeds | Work zones, incidents, speeds | Mostly API key |

The best index of open feeds: <https://github.com/graphhopper/open-traffic-collection>.

[Commercial feeds](../research/2026-12-licences-traffic.md#germany-and-commercial-traffic)
remain out. We have no verified grant to build and republish traffic data from TomTom, HERE,
INRIX or Waze for Cities.

## Long term: our own probe data

Public data covers motorways well and cities poorly. The only way to get city-wide live
traffic is anonymous speed data from our own users (opt-in, during navigation): send
`(edge id, speed, 5-minute bucket)` without any identifier, aggregate with k-anonymity
thresholds, never store traces. This is on the roadmap, not built. A fuller design (and why it
needs many navigating users first): [research/2026-12-traffic-flow-gap.md](../research/2026-12-traffic-flow-gap.md#opt-in-probe-data).

## Open questions

- Licence/redistribution of the INRIX-sourced warnings in the Autobahn feed.
- Verkehrslage Hamburg is INRIX floating car data, published by the city under dl-de/by-2-0.
  The licence is explicit (unlike the Autobahn feed's INRIX warnings, ADR 0010), so the source
  is on by default.
- Terms of the unofficial Autobahn JSON endpoints — migrating to Mobilithek resolves this.
