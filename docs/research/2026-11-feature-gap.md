# Feature gap analysis (2026-11-20)

What other map apps offer that OpenWebMap doesn't, and whether each feature can be rebuilt
with open data under our constraints (no accounts, no tracking, no third-party requests from
the browser, open licences only; the one exception, the Autobahn GmbH feed, is recorded in
[ADR 0010](../decisions/0010-autobahn-traffic-feed.md)).

Compared: Google Maps (app + web), Apple Maps (iOS 26/27 + web beta), HERE WeGo, Magic Earth,
Waze, Mapy.com, Komoot; open apps Organic Maps, CoMaps, OsmAnd (incl. osmand.net/map);
open web apps Cartes.app, Headway/maps.earth, OsmAPP, openstreetmap.org, GraphHopper Maps,
BRouter-Web, openrouteservice, Transitous. We also tested the local stack (Valhalla 3.9.3,
Photon, PMTiles) to see what the backend can already do.

Builds on [2026-11-ux-benchmark.md](2026-11-ux-benchmark.md) (place card, nearby list).

> **Snapshot of 2026-11-20.** The key findings and the gateway/app state they describe are
> the starting point, not today's state: most of the A and B items have shipped since. The
> tables below mark them ✅; [docs/roadmap.md](../roadmap.md) has what's next.

**Feasibility:** **A** = backend/data we already have · **B** = extra open data or a
self-hosted service · **C** = needs crowdsourcing from our users · **D** = not feasible
openly · **N** = native app only.

## Key findings

1. **Much of the gap is UI work.** The stack test showed that Valhalla already returns lane
   data, speed limits (on 93 % of edges), exit signs, toll/tunnel/surface details,
   isochrones, stop-order optimisation, truck/wheelchair/e-bike/MTB costing and
   depart-at/arrive-by. The web app uses almost none of it. The gateway also blocks it:
   Caddy only forwards `/route`, `/status` and `/trace_attributes`.
2. **Elevation, transit and historical speeds are the hard gaps.** The graph was built with
   `build_elevation=False`, so `/height` returns `null`, `use_hills` does nothing and there
   are no elevation profiles. There are no transit tiles. Depart-at returns the same
   duration at 03:00 and 08:00.
3. **Live traffic is still our differentiator.** Organic Maps and OsmAnd have none (it is
   the top-voted request in both trackers). CoMaps is building a TraFF server for DE, NL
   and LU right now, which makes it a potential partner rather than a competitor.
4. **The open apps all ask for the same missing things:** transit, traffic, speed limits,
   sync, satellite, indoor maps, reviews. We already have traffic and alternative routes.
   The open-data situation in our region is unusually good: 0.5–5 m terrain everywhere,
   CC0/CC-BY aerial photos in NL, Flanders and LU, AFIR-mandated EV data, NDW emission
   zones.
5. **Google's lead is its user network**, and that part can't be copied: popular times,
   review volume, photo volume, reservations, hotel prices, Live View/Lens, photoreal 3D.
   Its AI features (Ask Maps, reached DE in Nov 2026) are cloud-only and hallucinate. Apple
   is adding ads to Maps. "Ad-free, private, open, with real traffic" is a clear position.

## Bugs found during the stack test

- **The Netherlands is missing from `admins.sqlite`.** It contains only Deutschland,
  België and Lëtzebuerg at admin level 2. NL edges come back as `country_text: "None"`, so
  country-specific defaults (e.g. speed defaults, `country_crossing`) don't apply. The
  cause is probably an incomplete Kingdom/NL boundary relation in the extract; check
  `build_admins` input.
- **CITA (LU) matches 0 of 21 items** (`/v1/sources`).
- **Don't expose `/centroid` publicly.** A 3-city car centroid took 113 s and +6 GB RAM.
  Isochrones and matrices are fast; centroid between cities is a DoS vector.

## Gap matrix

### Search & discovery

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Search along route ("fuel on the way") | G, A, W, K | A | Route shape buffer + Photon `osm_tag` / tile POIs |
| Better category search in 3 languages ("Apotheke", "pinautomaat") | all | A | iD tagging-schema preset `terms` (ISC) → `osm_tag` filters; no LLM needed |
| Natural-language search ("quiet café with terrace open now") | G Ask Maps, A, W | B | ✅ rule-based query understanding in both apps: "pizza near me", "Apotheke mit Notdienst", "café met terras in Utrecht" → category + filters + place ([2026-12-natural-language-search.md](2026-12-natural-language-search.md)). Open: an optional self-hosted open-weights LLM for free phrasing, more categories (ice cream, playgrounds) |
| Isochrones, "reachable in 15 min" | none of the big ones | A | Valhalla `/isochrone`, 0.1–0.3 s; gateway route needed |
| Explore / trending / guides | G, A | B / D | Trending needs telemetry (D). Wikivoyage + Wikidata "notable" (B) |
| Meeting point for several people | – | A | ✅ fair meeting place (lowest longest journey) for everyone on the trip. Matrix over candidate POIs or isochrone intersection (not `/centroid`) |

### Place info

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Ratings & reviews | G, A, H, Mapy, CoMaps | C | ✅ reading and writing Mangrove reviews on place cards (signed on the device, no account; [places.md](../data-sources/places.md#writing-reviews)). Mangrove Reviews (CC BY 4.0, keypair on device, no account). Use the REST API: the TS SDK is GPL-2.0-only, incompatible with AGPL-3.0. Very sparse data: about 1.5 % of central places have one review (measured 2026-12, [2026-12-ratings-reviews.md](2026-12-ratings-reviews.md)) |
| Popular times / live busyness | G | D | Needs location telemetry. ✅ for car parks: "usually" chart + "fuller than usual" learnt from the operators' open live counts ([2026-12-popular-times.md](2026-12-popular-times.md)); no open live feeds for pools, libraries or footfall in the region |
| Reservations, hotel prices, booking | G | D | Commercial partners; link OSM `reservation` / website instead. ✅ menu link (`website:menu`), "Reservation recommended/required", delivery and takeaway chips on food cards, and "Add the menu" (a note to OSM) where the link is missing ([2026-12-menus.md](2026-12-menus.md)) |
| Street-level imagery | G, A, Mapy | B | ✅ Panoramax viewer on the place card, through `apps/places`. 360° photos are shown flat (no extra dependency). ✅ coverage layer on the map. ✅ 360° sphere viewer with walking, dates and heading on the map; search and allow list fixed ([2026-12-street-imagery.md](2026-12-street-imagery.md)). Coverage is the gap now |
| Suggest an edit / report a problem | G, A, H, ME | A | OSM Notes API. Anonymous notes are rate-limited per browser since Dec 2025; proxying shares one IP. Needs an ADR |
| Structured attributes, translated | OsmAPP | A | iD tagging schema fields |
| Wikivoyage travel snippets | OsmAnd | A | ✅ on place cards with a Wikivoyage article. Through `apps/places` (CC BY-SA) |
| Indoor maps (stations, malls) | G, A | B | ✅ our own indoor tiles with a floor picker ([map-layers.md](../data-sources/map-layers.md)). OSM Simple Indoor Tagging; sparse. Top request in every open tracker |
| Station elevator/escalator status | – | B | DB FaSta (CC BY 4.0, free key). NL/BE: not available |

### Map display & layers

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| 3D buildings | G, A, Mapy, OsmAnd, OM | A | Tiles already have `height`/`min_height` → `fill-extrusion` at z15+. Later 3D BAG (NL), LoD2 (DE) |
| Globe view | G, A, OsmAnd | A | ✅ MapLibre globe projection |
| Terrain, hillshade, contour lines | G, Mapy, OsmAnd, OM (Nov 2026) | B | Mapterhorn PMTiles extract (1 m DGM for DE states, Flanders, 0.5 m Wallonia/LU, AHN5 NL) + `maplibre-contour` |
| Satellite / aerial | G, A, H, Mapy, OM (bring your own URL) | B | PDOK Luchtfoto (NL, CC BY 4.0, 8 cm), Flanders OMWRGBMRVL, Wallonia ORTHO, LU ACT (CC0), German DOP20 per Land. Sentinel-2 cloudless after 2016 is NC → not usable |
| Transit / cycling / hiking route overlays | G, A, Mapy, K, OM, OsmAnd | B | ✅ hiking and cycling. OSM route relations → our own PMTiles layer (Planetiler) |
| Rain radar, weather warnings | Mapy, OsmAnd | B | ✅ DWD radar with forecast slider and DWD warnings. ✅ KNMI warnings. NINA left out (no stated licence). DWD Open Data (radar, CAP), NINA warnings (DE), KNMI (NL, key), MeteoLux. BE radar is not open |
| Air quality | G | B | ✅ Germany (UBA, dl-de/by-2-0) and Belgium (IRCEL-CELINE, CC BY 4.0). NL left out: Luchtmeetnet states no licence. Map layer (2026-12-06): station dots with the index colour, measured only, old readings faded, web and Android (weather.md#map-layer). UBA, Luchtmeetnet, IRCEL-CELINE (CC BY 4.0) |
| Historic maps / photos | – | B | ✅ PDOK yearly orthophotos (NL, 2016–2024). Open: German and Flemish historic imagery. PDOK yearly orthophotos, NRW historical DOP, Flanders historical WMTS |
| Measure distance, print, embed, send to phone (QR) | G web | A | terra-draw / Turf; `uqr` for QR (few KB) |

### Routing & directions

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Bike profiles: road, e-bike, MTB, quiet | GraphHopper, BRouter, K | A | `bicycle_type` + `cycling_speed` (tested: different speeds and routes) |
| Avoid hills, elevation profile | K, Mapy, GraphHopper | B | Rebuild graph with elevation (Mapterhorn or SRTM via `valhalla_build_elevation`) |
| Surface / road-class breakdown | K, GraphHopper, BRouter | A | `trace_attributes` (already called for `roadsAlong`) |
| Wheelchair routing | G (transit/walk) | A | `pedestrian.type: "wheelchair"` (tested: distinct route) |
| Truck / camper with dimensions | H | A | `truck` costing; height/weight restrictions work |
| Motorcycle / scooter | G (not DE/NL), W, ME | A | `motorcycle`, `motor_scooter` costing |
| Optimise stop order, reverse route | OM (Sep/Nov 2026), OsmAnd | A | `optimized_route` (0.6 s for 6 stops) |
| Depart at / arrive by | G, A, H, Mapy | A (UI) / B (value) | ✅ done for car and transit. Car durations stay constant until we have historical speeds from our own archived feeds (roadmap) |
| Low-emission zone warnings | G, ME | B | NDW emission zones API (NL, CC0, incl. 2025 ZE zones), OSM `boundary=low_emission_zone` (DE/BE). UBA data is from 2010 |
| Planned roadworks for a date | – | B | ✅ listed for the chosen departure time from the feeds we already poll (Autobahn, NDW Melvin), and optionally avoided (`exclude_locations`). ✅ GIPOD (Flanders) closures in routing |
| Eco / fuel-efficient routing | G (DE since 2022) | B | ✅ "Eco" option (speed capped at 100 km/h) and a fuel/energy estimate. Consumption model + DEM |
| Toll costs | G | B / D | Few car tolls here. NL truck toll network is CC0 (started Jul 2026); BE toll network not published |
| GPX import / export, follow a GPX track | K, Mapy, OsmAnd; top OM request | A | ✅ export, import of places, following a track (trace_route). `@tmcw/togeojson`; Valhalla `trace_route` |
| Round-trip generator | K, ORS | A | ✅ loops of a chosen length for car, bike and foot. Valhalla with via points / isochrone |

### Navigation

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Speed limit + speedometer | all | A | `edge.speed_limit` via `trace_attributes`; `maxspeed:conditional` with `date_time` |
| Lane guidance | all | A | Only with `format: "osrm"` (`intersections[].lanes`, banner `sub`) |
| Exit number / branch / "toward" | all | A | `maneuver.sign.*` already in our responses |
| Speed camera alerts | W, ME, H, A, OsmAnd | A, legally restricted | **Illegal to use while driving in DE** (§23 Abs. 1c StVO; CoMaps removed it for DE). NL/BE apps OK. LU publishes an official list |
| Landmark-based instructions | G (US) | A | ✅ OSM POIs near maneuvers (heuristic) |
| Arrival guidance: entrance, side of street, parking | G, A | A | ✅ side of street spoken and shown; parking occupancy on car parks. OSM `entrance`, parking; side of street is in Valhalla output |
| Remember where I parked | G, A, OsmAnd | A | Set by hand or when car navigation ends, with a note and an end time; the Android app reminds; localStorage |
| Voice in the right language per street (BE) | – (pitfall in OM/OsmAnd) | A | ✅ bilingual "Rue … - …straat" names spoken in one language. `name:nl` / `name:fr` per maneuver |
| Immersive 3D navigation | G (US) | A / B | 3D buildings + OSM crossings/signals |
| Traffic lights on route | CoMaps | A | ✅ count and map markers from Valhalla. `highway=traffic_signals` |
| Incident reports by users | W, G, A, ME | C | Roadmap "Later"; needs moderation |
| CarPlay / Android Auto / watch | all big apps, OM, CoMaps, OsmAnd | N | Ferrostar (BSD-3) + MapLibre Native; Gadgetbridge for watches |
| Live View AR, Lens | G | D | Needs Google's visual positioning |

### Transit & shared mobility

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Transit routing with live departures/delays | G, A, H, Mapy, OM (2026, no live yet) | B | ✅ done 2026-11-20 (DE/NL/LU; BE and DE delays need registrations, see data-sources/transit.md). **Self-host MOTIS 2** (MIT) with Transitous' feed lists: DELFI GTFS + RT (DE, CC BY 4.0, registration), OVapi (NL, CC0 static), SNCB/De Lijn/STIB/TEC (BE, CC BY 4.0, keys; SNCB licence agreement), ATP (LU, no open realtime). The public Transitous API is limited to 720 plan requests/day, non-commercial, and would be a third-party dependency |
| Bike share / scooters | G, A, H | B | ✅ 62 GBFS systems in transit trips ([transit.md](../data-sources/transit.md#bike-and-scooter-sharing-gbfs)). GBFS via the transit service (was MOTIS until 2026-11-27) (nextbike, Dott, Lime, Donkey, Bolt; OV-fiets via community GBFS) |
| Crowding | G | D | GTFS-RT occupancy is rare |
| One routing API for all modes | Headway (travelmux) | A | Small Hono service in front of Valhalla + MOTIS |

### EV, fuel & parking

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Charger plug/power filters | G, A, H | A | ✅ plug and fast-charging filters in the charging list. OSM `socket:*`, `charging_station:output` (already in Photon `extra`) |
| Live charger availability + ad-hoc price | G (predicted) | B | AFIR obliges operators to publish this on national access points. NL: NDW DOT-NL (OCPI, incl. tariffs). LU: Chargy (CC0, live). DE: ✅ live states and ad-hoc prices from MobiData BW's OCPDB (the operators' Mobilithek AFIR feeds, CC0/CC BY 4.0; ~60 % of charge points, 82 % of ≥ 50 kW), the rest from the BNetzA register (static). BE: no openly licensed live feed yet (charging.md#belgium) |
| EV route planning with charging stops | G, A (built-in cars) | B | ✅ charging stops from DOT-NL, Chargy and the BNetzA register. Valhalla + AFIR data + consumption model |
| Fuel prices | G (DE app), W, ME | B / D | ✅ BE/LU official maximum prices (Statbel, STATEC) on station cards and in the list (2026-12-06). DE: parser and UI ready, needs the MTS-K approval as a consumer information service (Tankerkönig's terms don't allow a public proxy). NL: no open per-station prices ([fuel.md](../data-sources/fuel.md)) |
| Parking occupancy | G, A | B | ✅ MobiData BW and RDW. MobiData BW ParkAPI, Mobilithek DATEX II, RDW SPDP (NL, CC0; ~500 live), Toll Collect truck parking |

### Personal & platform

| Feature | Who has it | Feasibility | How / notes |
|---|---|---|---|
| Import/export saved places (backup) | OM, OsmAnd | A | GPX/KML/GeoJSON file; our substitute for sync |
| Sync between devices without accounts | G, A, OsmAnd Cloud | C | ✅ one-off transfer of saved places by link or QR code (data in the URL fragment, no server). Continuous sync open |
| Live location / ETA sharing | G, A, W, H | C | ✅ location sharing through an end-to-end encrypted relay in `apps/places` (ADR 0009). ETA sharing open |
| Shared and collaborative lists | G | C | ✅ a list shared read-only by link, the list in the link's fragment (2026-12-06). Lists that stay up to date and collaborative lists: encrypted store + client-side merge, designed in [2026-12-shared-lists.md](2026-12-shared-lists.md), [encrypted store proposal](../decisions/0017-encrypted-list-store.md) deferred (snapshots only for now) |
| Offline maps | G, A, H, ME, Mapy, OM, OsmAnd | B | ✅ save the current view (basemap tiles, labels, icons) via a service worker; installable app shell. Offline routing and search open |
| Track recording | OM, OsmAnd, K | N | The browser stops GPS when the screen is off |
| Timeline / visited places | G, A (on-device) | N | Background location is native only. Android app: prototype, recorded and kept on the phone (research/2026-12-timeline.md) |
| Commute learning, proactive delay alerts | A, G | N | On-device, native; web push goes through Google/Apple servers |
| AI assistant / trip itineraries | G Ask Maps, W | B | Only self-hosted and grounded in OSM/Photon; GPU cost; low priority |

## Second round (2026-11-27)

A check of the code against this list found gaps the matrix above didn't name. All shipped
on 2026-11-27:

| Gap | What shipped |
|---|---|
| No French, though Wallonia, Brussels and Luxembourg mostly use it | ✅ French dictionary (UI, place types, attributes, category words), `fr-FR` for Valhalla's instructions and the voice; Belgian street names spoken in French |
| Navigation ignored live traffic | ✅ reports on the route refreshed every 2 min, the next one ahead shown and announced; every 3 min a faster way is looked for and taken (≥ 3 min and ≥ 10 % faster, other roads), with a spoken notice |
| Route line not coloured by traffic (roadmap "Next") | ✅ from Valhalla's live vs usual speed per road (`trace_attributes`) |
| No wheelchair option for public transport | ✅ step-free walks to and from the stops (Valhalla wheelchair costing). Transfers, stations and vehicles: no data (all GTFS trips "no information"), the app says so |
| No cycling/walking node networks | ✅ junction numbers on the cycling and hiking layers, trips by junction numbers (up to 40) |
| Saved places a flat list | ✅ home and work (one tap to directions), notes, named lists; kept by export/import/transfer |
| Installed app not connected to the phone | ✅ share target, `geo:` protocol handler, shortcuts |
| Theme only from the system; only warnings and radar for weather | ✅ light/dark/automatic setting; DWD MOSMIX forecast on place cards |
| Bridge openings (NL) | ✅ NDW `actueel_beeld` bridge openings close the bridge road in routing while open |

Found on the way: hiking and cycling routes vanished from zoom 15 on (the overlay archive's
z15 tiles held only indoor data); fixed by building every overlay layer up to z15.

Still open from the list above: offline routing and search, ETA sharing, collaborative
lists and continuous sync, predicted speeds, DB elevator status, fuel prices, Belgian
transit, German traffic flow (the last four need registrations, see below), speed cameras
in NL/BE/LU, translated attributes from the iD schema, more search categories, historic
aerial photos for DE and Flanders.

## Not feasible with open data

Popular times and live busyness, review and photo volume, reservations and hotel prices,
crowding predictions, Live View and Lens, photoreal 3D (Immersive View), review summaries,
traffic on German city streets until we have probe data (roadmap "Later").

## Recommended order

### 1. Use what the backend already returns (days each, no new data)

1. ✅ Gateway: forward `/isochrone`, `/optimized_route`, `/sources_to_targets`, `/height`,
   `/trace_route`. Keep `/centroid` closed.
2. ✅ Navigation: speed limit sign + speedometer, lane guidance (OSRM format), exit signs.
3. ✅ Route profiles: bike type (road / e-bike / MTB), wheelchair, motorcycle/scooter, truck
   with dimensions.
4. ✅ Route details: surface and road-class breakdown, toll/ferry badges.
5. ✅ "Optimise stop order" (reverse = the existing swap button).
6. ✅ Isochrones: "reachable in 10/15/30/60 min" for every mode.
7. ✅ 3D buildings (building parts respected). ✅ Globe view (Layers panel).
8. ✅ Remember parked car, measure distance, QR send-to-phone, print.
9. ✅ Import/export saved places (GeoJSON/GPX, KML import), routes as GPX.
10. ✅ Category words in EN/DE/NL for 11 categories (curated list, not iD presets); ✅ search along route.

### 2. Add open data (weeks each)

1. **Elevation**: graph rebuild with elevation + elevation profile for bike/walk (✅ in the
   app, shown once the graph has DEM data); ✅ Mapterhorn hillshade, contours, 3D terrain.
2. ✅ **Transit**: self-hosted MOTIS 2 with Transitous' feed configs. ✅ GBFS sharing.
3. ✅ **Satellite**: PDOK, Flanders, Wallonia, LU and 14 German states through the places
   service (Hamburg, Saarland and zoom < 11 open).
4. ✅ **EV charging**: live availability in NL (DOT-NL), LU (Chargy) and DE (MobiData BW OCPDB, with ad-hoc prices). Open: BE (no open licence yet).
5. ✅ **Low-emission zones** on the route: NDW API + OSM boundaries.
6. ✅ **Weather**: DWD warnings and rain radar. ✅ KNMI; NINA left out (no licence).
7. ✅ **Planned roadworks**: Autobahn roadworks, NDW Melvin. ✅ GIPOD.
8. ✅ **Street-level imagery**: Panoramax viewer behind `apps/places`.
9. ✅ **Report a problem** as an OSM note (ADR 0006).
10. ✅ **Offline region** download (basemap tiles, labels, icons).

Since shipped as well: ✅ reading open reviews (Mangrove) on place cards, ✅ Wikivoyage
guides, ✅ air quality (UBA), ✅ trip tools (round trips, meeting point, GPX). Since then (2026-11-25): ✅ hiking/cycling
and indoor layers, GBFS sharing in transit trips, EV charging stops (with the BNetzA
register), eco routing, parking occupancy, landmarks/side of street/traffic lights/one
language per street in navigation, globe view, historic orthophotos (NL), street-photo
coverage, KNMI warnings, GIPOD closures, Belgian air quality and writing reviews. Still to
come: DB elevator status, fuel prices.

### 3. Later / native

CarPlay/Android Auto via Ferrostar, track recording, on-device timeline, watch support,
user incident reports. (✅ End-to-end encrypted live location sharing shipped in the web app,
ADR 0009.)

## Registrations the project owner would need

| For | Where | Notes |
|---|---|---|
| German traffic flow (existing blocker) | Mobilithek | Also gives AFIR charging, parking, truck parking |
| German transit realtime | DELFI / opendata-oepnv.de | Token |
| Belgian rail | SNCB open data | Licence agreement |
| De Lijn, STIB, TEC | Operator portals | API keys |
| Fuel prices (DE) | Bundeskartellamt MTS-K | Register as a consumer information service |
| Station elevators (DE) | DB API Marketplace | Free key |
| Weather (NL) | KNMI Data Platform | Registered key (the anonymous one expires yearly) |

## Lessons from the other projects

- **Closures can clash with OSM.** If OSM already tags a road `highway=construction` or
  `access=no`, matching a closure onto it can fail or mark the detour closed (CoMaps #2460).
  Match closures ignoring access restrictions.
- **Stop matching matters for transit.** GTFS stops without matching to OSM stops create
  duplicates on the map (Organic Maps built `gtfs-osm-matcher` for this).
- **Imagery licensing is the blocker, not the code.** Organic Maps ships satellite as
  "bring your own URL". We are lucky: NL, Flanders and LU are CC BY / CC0.
- **Qwant Maps shut down in 2024** after its sponsor changed priorities; it ran many custom
  services. Our lean stack (Photon, Valhalla, PMTiles, thin services) is the cheaper path.
- **Träwelling lost access to an unofficial DB API** and moved to Transitous. Use only
  official, licensed feeds.
- **Headway publishes a VALUES.md** (no user data on the backend, no features that
  encourage distracted driving). Worth copying alongside ADR 0004.
- **Licences to avoid:** Mangrove TS SDK (GPL-2.0-only), Sentinel-2 cloudless after 2016
  (NC), Tankerkönig history (NC) and its no-mirroring rule.

## Sources

Commercial apps:
[Google: Ask Maps and immersive navigation](https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/) ·
[Google: Ask Maps holiday travel / itineraries](https://blog.google/products-and-platforms/products/maps/ask-maps-holiday-travel-features-2026/) ·
[TechCrunch: itineraries (Nov 2026)](https://techcrunch.com/2026/11/16/google-maps-can-now-build-trip-itineraries-with-real-time-details-about-each-stop/) ·
[Google: LEZ and sustainable travel in Europe](https://blog.google/products/maps/new-maps-updates-for-sustainable-travel-europe/) ·
[Google: 20 features](https://blog.google/products-and-platforms/products/maps/20-years-google-maps-20-features/) ·
[Google Q&A retired](https://www.seroundtable.com/google-maps-qa-feature-ask-40594.html) ·
[Apple Maps in iOS 26](https://9to5mac.com/2025/09/18/heres-everything-new-for-apple-maps-in-ios-26/) ·
[Apple Maps in iOS 27](https://9to5mac.com/2026/06/09/heres-everything-new-for-apple-maps-in-ios-27/) ·
[Apple Maps ads](https://www.macrumors.com/2026/04/18/ios-26-5-will-change-apple-maps-in-two-ways/) ·
[Waze 2026 features](https://www.macrumors.com/2026/07/13/five-new-waze-features-rolling-out/) ·
[Komoot what's new](https://komoot.com/whats-new) ·
[Bitkom: traffic info via apps (Jul 2026)](https://www.bitkom.org/Presse/Presseinformation/Stauinfos-per-Radio-und-App-schlagen-Navi) ·
[Bitkom: parking search](https://www.bitkom.org/Presse/Presseinformation/Grosse-Mehrheit-wuenscht-KI-Hilfe-Parkplatzsuche)

Open apps:
[Organic Maps news](https://organicmaps.app/news/) ·
[Organic Maps Jun 2026 (satellite, transit, alternatives)](https://organicmaps.app/news/2026-06-29/satellite-imagery-public-transport-routes-alternate-routes-new-search-and-route-planning-interface-for-android-large-accessibility-fonts/) ·
[Organic Maps Nov 2026 (3D terrain, route reversal)](https://organicmaps.app/news/2026-11-11/3d-terrain-hillshading-ocean-depths-imported-area-polygons-on-the-map-route-reversal-november-2026/) ·
[Organic Maps top issues](https://github.com/organicmaps/organicmaps/issues?q=is%3Aopen+sort%3Areactions-%2B1-desc) ·
[CoMaps news](https://www.comaps.app/news/) ·
[CoMaps traffic server](https://codeberg.org/comaps/traffic-server) ·
[CoMaps place reviews (Mangrove)](https://www.comaps.app/news/2026-10-27/place-reviews/) ·
[CoMaps drops DE speed cameras](https://alternativeto.net/news/2025/11/comaps-updates-to-november-osm-data-drops-germany-speed-cameras) ·
[OsmAnd 5.3](https://alternativeto.net/news/2026/4/osmand-5-3-for-android-adds-astronomy-plugin-3d-buildings-globe-view-new-widgets-and-more/) ·
[OsmAnd top issues](https://github.com/osmandapp/OsmAnd/issues?q=is%3Aopen+sort%3Areactions-%2B1-desc) ·
[Cartes.app](https://codeberg.org/cartes/web) ·
[Headway](https://github.com/headwaymaps/headway) ·
[OsmAPP](https://github.com/zbycz/osmapp) ·
[GraphHopper: Mapterhorn elevation](https://www.graphhopper.com/blog/2026/03/23/more-precise-elevation-data-for-graphhopper/) ·
[Qwant Maps](https://wiki.openstreetmap.org/wiki/Qwant_Maps) ·
[Ferrostar](https://github.com/stadiamaps/ferrostar) ·
[MOTIS](https://github.com/motis-project/motis)

Open data:
[Transitous API policy](https://transitous.org/api/) ·
[Transitous sources](https://transitous.org/sources/) ·
[Mapterhorn](https://github.com/mapterhorn/mapterhorn) ·
[PDOK Luchtfoto WMTS](https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0?request=GetCapabilities&service=wmts) ·
[LU ortho 2025](https://data.public.lu/en/datasets/inspire-annex-ii-theme-orthoimagery-orthoimagecoverage-2025-summer/) ·
[EOX cloudless licence](https://cloudless.eox.at/documentation/license) ·
[3D BAG](https://3dbag.nl) ·
[NDW emission zones](https://docs.ndw.nu/en/producten/emissiezones/) ·
[NDW DOT-NL](https://docs.ndw.nu/en/faq/DOT-NL/) ·
[AFIR in Germany](https://nationale-leitstelle.de/en/bestand-ausbau/afir/) ·
[BNetzA Ladesäulenregister](https://www.bundesnetzagentur.de/ladesaeulenkarte) ·
[Chargy](https://data.public.lu/en/organizations/chargy) ·
[Tankerkönig terms](https://creativecommons.tankerkoenig.de) ·
[DWD Open Data](https://opendata.dwd.de) ·
[NINA API](https://github.com/bundesAPI/nina-api) ·
[KNMI fair use](https://developer.dataplatform.knmi.nl/fair-use) ·
[Toll Collect SID](https://company.toll-collect.de/static/media/dokumente/sid/sid-overview-en.pdf) ·
[NL truck toll network](https://data.overheid.nl/dataset/73748-wegkenmerkendatabase-voor-vrachtwagentolheffingsnetwerk) ·
[Overture Places](https://docs.overturemaps.org/guides/places)
