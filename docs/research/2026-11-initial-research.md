# Initial research (2026-11-19)

Research done before any code was written. It covers the existing apps, where traffic data
comes from, how that data maps onto OpenStreetMap, and hosting. Facts marked _(verify)_ need
checking against the source before we build on them.

## 1. Existing open-source map apps

| Project | Type | Stack / notes | What people like | What people miss |
|---|---|---|---|---|
| **Organic Maps / CoMaps** (CoMaps forked in 2025 over governance) | Mobile, offline | Custom C++ engine, own routing | Simple, fast UI, privacy, offline | **No traffic**, weaker search, no transit |
| **OsmAnd** | Mobile, offline | Java/C++, own routing | Very configurable, GPX, relief, hiking | Complex UI, no live traffic |
| **Magic Earth** (proprietary, built on OSM) | Mobile | Closed | **Has traffic** (from opted-in users' GPS) | Not open source |
| **Headway / maps.earth** | Web, self-hostable | Planetiler + MapLibre + Pelias + Valhalla + OpenTripPlanner | Self-hostable, planet-scale demo | Limited features, no incremental updates, no traffic |
| **OsmAPP** (osmapp.org) | Web | MapLibre | Google-like UX plus OSM editing | Routing and traffic are basic |
| **cartes.app** (FR) | Web | MapLibre, transit | Transit focus, polished | France-focused |
| **Transitous** | Transit routing API | MOTIS, community-run | Free public-transit routing for many countries | Transit only (a good candidate to integrate) |
| **Ferrostar** | Navigation SDK (iOS/Android/web) | Rust core plus Valhalla | Turn-by-turn on open routing | An SDK, not an app (useful for the mobile phase) |

**What users say about all of them:** traffic is the main gap. Organic Maps, CoMaps and OsmAnd
can't route around jams or closures. Among the OSM apps, only Magic Earth can, and it is
proprietary. People who leave Google Maps miss these features, in this order: live traffic,
search quality (fuzzy, "near me", categories), opening hours and "open now", public transit,
photos and reviews, and lane guidance.

## 2. Traffic data: what exists publicly

### Reality check
Public traffic data falls into four tiers. Coverage drops sharply after the first tier:

1. **Events** (closures, roadworks, accidents, warnings): **good coverage** in the EU through the
   National Access Points (NAPs) and in the US through 511 feeds and WZDx. This is the most
   valuable tier for routing, because we avoid closed roads.
2. **Measured speed and flow**: mostly **motorways and some trunk roads**, from loop detectors.
   It's very good in NL, FI and FR, and also available in DE (Mobilithek), UK and NYC.
   **Urban congestion is mostly not covered**, except for a few cities (Cologne, Turin, Madrid,
   NYC…).
3. **Typical speeds by time of day** (historical profiles): we can derive these from tier 2
   archives. They give a "predicted" ETA where we have no live data.
4. **Crowdsourced probe data** from our own users: opt-in, anonymised GPS speeds. This is how
   Google, Waze and Magic Earth do it, and it only works once people use the app.

Commercial sources (TomTom, HERE, INRIX) have free tiers, but their terms restrict storing the
data and using it to build our own database. Waze for Cities is partner-only, and its terms
forbid making the data public. **None of these can be a core source.**

### Legal basis (EU)
The ITS Directive 2010/40/EU and Delegated Regulation 2022/670 (RTTI) require each Member State
to publish traffic data through a National Access Point, in DATEX II (v2.3 and v3 both in use).
NAPCORE coordinates this work until the end of 2027. Coverage is mandated to grow over time.

### Concrete feeds (first candidates)

| Region | Source | Content | Access |
|---|---|---|---|
| DE | **Mobilithek** (replaced MDM/mCLOUD) | Autobahn and federal-road incidents, roadworks, flow; city feeds | **Registration, and some offers need an mTLS client certificate** |
| DE | verkehr.autobahn.de (unofficial "Autobahn API", bundesapi) | Roadworks, closures, warnings, webcams, parking, charging | No key, but undocumented and may change |
| DE | Cologne (flow, CC BY 3.0), Düsseldorf (DL-DE-Zero), NRW, Hamburg WFS | City data | Open |
| NL | **NDW** opendata.ndw.nu | Speed, flow, travel times, incidents, roadworks, bridge openings | Open data _(verify: no-registration claim and licence)_ |
| FI | **Digitraffic** | TMS speeds and volumes, traffic messages (DATEX II/JSON) | Open, CC BY 4.0 |
| FR | transport.data.gouv.fr / Etalab | Speed and flow on national roads (every 6 min), events | Open _(verify licence)_ |
| AT | ASFINAG | DATEX II, plus an open RSS feed of traffic messages | Registration; some data is paid |
| UK | National Highways / NAP TDT | Incidents (DATEX II) | Registration |
| SE / NO / PL / SI / CZ / EE / LV | National NAPs | Various DATEX II | Usually a free registration |
| US | State 511 APIs, **WZDx** feed registry, NYC DOT real-time speeds | Work zones, incidents, NYC speeds | Mostly an API key |

The best index of these feeds: <https://github.com/graphhopper/open-traffic-collection>

## 3. Mapping traffic data onto OSM

Traffic feeds describe locations in one of these ways:

| Referencing method | Found in | How we map it to OSM |
|---|---|---|
| WGS84 point or polyline (`pointByCoordinates`, GML LineString) | Most NAPs | **Map-match** with Valhalla's Meili (`trace_attributes`), which returns Valhalla edge IDs and OSM way IDs |
| **OpenLR** (binary/base64) | Some DATEX II v3 and commercial feeds | Decode against our OSM graph with TomTom's `openlr-dereferencer` (Python) |
| **ALERT-C / TMC** location codes | Older German and other feeds | Needs the national location code table (DE: BASt LCL) _(verify licence)_, then convert the coded points to coordinates and map-match |
| Measurement-site tables (detector ID → location) | NDW, Digitraffic | Map-match each site once, keep the result in a lookup table |
| Road number + kilometre post | Some roadworks feeds | Linear referencing on OSM `ref=` and milestone data. Hard, so this comes last |

**Into routing:** Valhalla has first-class traffic support.
- *Live:* `mjolnir.traffic_extract` points to a memory-mapped `traffic.tar`. A speed is written
  per edge (`0` = closed), and running Valhalla processes pick up the change **without a
  restart** (shown by Valhalla's `test_traffic.cc`; the Rust crate `valhalla-rs` can write it).
- *Historical:* `valhalla_ways_to_edges` maps OSM ways to edges. Then a per-tile CSV
  (`edge_id,freeflow_speed,constrained_speed,historical_speeds` with a DCT-encoded week of
  5-minute buckets) is loaded with `valhalla_add_predicted_traffic`.

OSRM needs a re-customise step after every speed update, and GraphHopper's open-source version
has no live traffic. **That's why the router is Valhalla.**

## 4. Hosting

- **OSM's public tile servers and Nominatim may not be used for a public app** (usage policies).
  We have to self-host tiles, geocoding and routing.
- **Basemap:** PMTiles (Protomaps daily build, planet ≈ 120 GB) in **Cloudflare R2**, which has
  no egress fees. Storage costs ≈ $0.015/GB-month and reads ≈ $0.36 per million. Fallback:
  OpenFreeMap (free) or VersaTiles.
- **Routing:** Valhalla needs roughly 100 GB of disk for the planet. A region is a few GB.
- **Geocoding:** Photon 1.0 (Feb 2026) needs ≈ 95 GB of disk and 64–128 GB of RAM for the
  planet. Country-sized extracts fit in a few GB, and GraphHopper publishes prebuilt country
  dumps _(verify)_.
- **2026 caveat:** DRAM prices spiked. Hetzner raised prices three times in 2026, and the
  cheapest dedicated server (AX42-1) is ≈ €97/month plus setup. **Planet scale ≈ €150–300/month.
  A single country fits on one cloud VPS for ≈ €20–40/month** _(verify current prices)_.

## Sources
- T3 Code repo layout: https://github.com/pingdotgg/t3code
- DATEX II normalisation across 30 NAPs: https://dev.to/road511/normalizing-datex-ii-across-30-european-national-access-points-2g58
- EU SRTI/RTTI guidance: https://transport.ec.europa.eu/transport-themes/smart-mobility/road/its-directive-and-action-plan/safety-related-traffic-information-srti-real-time-traffic-information-rtti_en
- Open traffic collection: https://github.com/graphhopper/open-traffic-collection
- Valhalla historical traffic: https://valhalla.github.io/valhalla/concepts/historical-traffic/
- Valhalla traffic test: https://www.github.com/cvvergara/valhalla/blob/2dca52af084fb29b1a3f33b729e5678ada46ea38/test/gurka/test_traffic.cc
- valhalla-rs: https://rust-digger.code-maven.com/crates/valhalla
- OSMLR / Open Traffic (Mapzen): https://github.com/valhalla/osmlr/blob/master/docs/intro.md , https://mapzen.com/blog/speed-tiles/
- OpenLR dereferencer: https://github.com/tomtom-international/openlr-dereferencer-python
- Digitraffic: https://www.digitraffic.fi/en/road-traffic/ , https://www.fintraffic.fi/en/fintraffic/digitraffic
- NDW: https://english.ndw.nu/our-data , https://docs.ndw.nu/en/
- France real-time traffic: https://api.store/france-api/etalab-api/real-time-traffic-status-on-the-unlicensed-national-road-network-api
- Mobilithek / Bayern: https://bayerninfo.de/en/about-bayerninfo-1/data-offer/private-transport-data
- Autobahn API (unofficial): https://awesome.ecosyste.ms/projects/github.com%2Fbundesapi%2Fautobahn-api
- WZDx registry: https://catalog.data.gov/dataset/work-zone-data-exchange-wzdx-feed-registry
- Waze for Cities: https://support.google.com/waze/partners/answer/10618047
- TomTom pricing: https://developer.tomtom.com/pricing
- Headway: https://wiki.openstreetmap.org/wiki/Headway
- App comparisons: https://kevinboone.me/maps_after_google.html , https://alternativeto.net/news/2025/11/leaving-google-maps-and-waze-behind-my-journey-to-find-my-way-around-the-world
- Protomaps: https://docs.protomaps.com/basemaps/downloads , https://docs.protomaps.com/pmtiles/cloud-storage
- Photon 1.0: https://nominatim.org/2026/02/11/photon-1.0-released.html
- Hetzner 2026 prices: https://heise.de/-11185981 , https://docs.hetzner.com/general/infrastructure-and-availability/faq-standardization-and-price-adjustment/
