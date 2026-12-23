# Which countries next? (2026-12-09)

Follow-up to [2026-11-region-expansion.md](2026-11-region-expansion.md). That note looked
only at live traffic, and its step 1 (Luxembourg + Belgium) is done. Since then the app has
grown a lot of per-country features, so this note compares candidates on all of them, plus
what they cost in hardware.

**Update 2026-12-23:** France, Monaco, Denmark, Czechia and Slovenia are in the region: map,
search and routing, no feeds yet. Czechia's traffic events can now be pulled, and the Danish
events and timetables are listed as CC BY 4.0. Both are described below as they looked on
2026-12-09; the current state and the sign-ups are in
[licence-requests.md](../data-sources/licence-requests.md). France's
[events](https://www.data.gouv.fr/datasets/62558686864eeafd3af07eac) and
[speeds](https://www.data.gouv.fr/datasets/626113a9e7a3010e25422e7f) need no sign-up.

| Input | Seven countries | Twelve |
|---|---|---|
| OSM extracts | 8.5 GB | 15.4 GB |
| Photon dumps | 4.0 GB | 6.1 GB |
| Basemap, terrain, shields | 12.6 + 2.4 + 0.25 GB | 24 + 5.5 + 0.54 GB |
| Routing graph | 7.5 GB | at most 16 GB _(estimate: the tiles of a 20-country test graph inside the box)_ |

Sizes of 16 December's data. Go live in this order: build and swap the data from this version's
`regions.sh` ([monthly update](../hosting.md#the-monthly-update)), check a route and a search in
each new country, then deploy the web app, then release the Android app. The other way round the
apps offer countries the server knows nothing about.

Facts marked _(verify)_ come from search results or secondary sources, not from the
publisher's own terms.

## What a country brings, and what it costs

Adding a country to `scripts/data/regions.sh` gives it the map, search and routing (OSM is
worldwide). Everything else is per country and has to be found, licensed and integrated
again:

| Feature | Per-country source needed | Where it's documented |
|---|---|---|
| Live traffic (our differentiator) | DATEX II / road authority feed | `data-sources/traffic.md` |
| Public transport + realtime | GTFS (+ GTFS-RT) | `data-sources/transit.md` |
| Aerial imagery | Government WMS/WMTS | `data-sources/imagery.md` |
| EV charging (live) | AFIR national access point | `data-sources/charging.md` |
| Weather warnings | National weather service | `data-sources/weather.md` |
| Low-emission zones | OSM or national API | `data-sources/lez.md` |
| UI language | `apps/web/src/lib/i18n.ts`, Android `strings.xml`, geocoder `--languages` | en, de, nl, fr today |

Hardware today (four countries, 6.6 GB of Geofabrik extracts): the serving box (netcup,
16 GB RAM, 8 cores, 314 GB disk) has ~10 GB RAM available and 236 GB disk free. Valhalla
uses ~5.3 GB of its limit. Disk and RAM grow roughly with the extract size
(`hosting.md#growing`). The builds run on the developer's machine (31 GB RAM, ~100 GB free
on `/home` on 2026-12-09), and the build peak for four countries is ~18 GB.

### Update 2026-12-10: what changed since

[2026-12-server-limits.md](2026-12-server-limits.md) measured the box and found what
actually limits growth. Its open points, checked against `main` and the box:

| Limit | Status (2026-12-10) | Left for AT/CH/LI |
|---|---|---|
| Daily MOTIS import on the box (8.7 GB of a 9 GB cap) | **Solved.** Runs on GitHub Actions (`transit-import.yml`, 16 GB runner, `TRANSIT_IMPORT_MEM=13g`); the box only swaps the upload in. First run on main: success, 5 min, peak 8.2 GB | The new feeds add to the import: see below |
| Monthly upload from the home PC (19–27 GB) | **Mostly solved.** The box downloads basemap and terrain itself and builds the search index itself (`remote-build.sh`, `monthly-update.sh`) | Only the routing graph is built elsewhere |
| ~3 GB of Valhalla memory is allocator waste | **In progress**: a benchmark (default, jemalloc, no THP, arena 8/4) is running on the box (`owm-vbench`, thread "Valhalla Allocator Memory Waste"). On the box Valhalla still has 3.6 GB anonymous, THP `always` | Not needed for AT/CH/LI (the box has 8.4 GB available), needed for France |
| Disk | 83 of 314 GB used | +20 % is fine |

The timetable import is now the closest limit. The Swiss GTFS
(`GTFS_FP2026_20261209.zip`) is **276 MB**, as big as the Dutch feed; today's feeds total
~850 MB and peak at 8.2 GB. Scaled by feed size, adding CH gives ~10.9 GB, and with Austria
(size unknown: downloads need an account) about **12–13 GB** _(estimate)_: close to the
13 GB cap on a 16 GB runner. Run the import once with the new feeds before relying on it.
If it doesn't fit, the hourly build server or a larger runner takes over.

The routing graph is still built on the home PC (31 GB, in swap, 91 GB free on `/home` on
2026-12-10). +20 % is likely fine there _(estimate)_; for France use the hourly server.

Geofabrik extract sizes (2026-12-09) and the growth they mean:

| Extract | Size | vs. today (6.6 GB) |
|---|---|---|
| Liechtenstein | 3.4 MB | – |
| Slovenia | 301 MB | +5 % |
| Denmark | 476 MB | +7 % |
| Switzerland | 528 MB | +8 % |
| Austria | 780 MB | +12 % |
| Czechia | 911 MB | +14 % |
| Poland | 2.0 GB | +30 % |
| France | 4.8 GB | **+73 %** |
| (France: Alsace + Lorraine + Champagne-Ardenne) | 392 MB | +6 % |

## Candidates

### Austria + Switzerland + Liechtenstein ("rest of DACH") — recommended next

- **Size:** +1.3 GB (+20 %). Fits the current box; the timetable import gets tight (see the update above).
- **Language:** German everywhere, French in western Switzerland. Both are UI languages
  already. Italian (Ticino, ~8 % of CH) is not: place names still show, the UI falls back.
- **Cross-border trips that fail today:** Freiburg → Basel, Konstanz → Zürich, München →
  Salzburg/Innsbruck, Lindau → Bregenz, and anything over the Alps.
- **Public transport:** Switzerland publishes a national GTFS on opentransportdata.swiss
  (direct download, no account; terms "Commercial Allowed / Reference Not Required",
  checked 2026-12-10), GTFS-RT with a free API key. Austria: see below.
- **Austrian timetables** (data.mobilitaetsverbuende.at, checked in a browser 2026-12-10):
  - Not one national file but **one rail feed** ("Railway Timetable Data (GTFS) – Current
    Reference Data": ÖBB incl. Intercity bus, GYSEV, Montafonerbahn, WESTbahn, ÖGEG) plus
    **one GTFS per transport authority**: Eastern Region (VOR: Vienna, Lower Austria,
    Burgenland), Upper Austria, Linz AG, Salzburg, Styria, Carinthia, Tyrol, Vorarlberg.
    "Flex" feeds (on-demand services) exist separately. Most update daily. That's about ten
    `TRANSIT_FEEDS` entries.
  - Licence "Data License Mobilitätsverbünde Österreich": reproduce, distribute, use
    commercially and modify, with the attribution "Data source: Mobilitätsverbünde
    Österreich OG - data.mobilitaetsverbuende.at" (the clause numbering is CC BY 4.0's).
    They ask users to tell `services@mobilitaetsverbuende.at` where the app is, and may
    list it on their site.
  - **Downloading needs an account and accepting the licence once** ("To download data
    sets, it is mandatory to register and accept the license terms"). The pages don't say
    whether a script can download with that account (API token or a session only). That
    matters: the daily import runs unattended on GitHub Actions. Ask them when signing up.
  - Cross-border rail: "not all stopovers abroad may be included" (legal reasons). DELFI
    and the Swiss feed cover the other side.
- **Imagery:** basemap.at orthophoto (WMTS, EPSG:3857, CC BY 4.0, "Datenquelle: basemap.at",
  15–29 cm) covers all of Austria in one source. swisstopo SWISSIMAGE has been free OGD
  since 2021 (attribution, FSDI fair-use terms) _(verify the exact WMTS terms)_.
- **Charging:** Switzerland has one of the best open live feeds in Europe (BFE,
  ich-tanke-strom.ch, static + real-time status, "Open use. Must provide the source").
  Austria: E-Control's Ladestellenverzeichnis, live free/occupied since 2025, free personal
  API key _(verify the reuse terms)_.
- **Weather:** MeteoSwiss is OGD since 2025, but a warnings API was announced for Q2 2026 at
  the earliest _(verify whether it exists now)_. GeoSphere Austria not checked. The DWD
  forecast (MOSMIX) works for both.
- **Live traffic: the weak point.** ASFINAG wants a contract, some packages are paid.
  Switzerland's traffic messages go through opentransportdata.swiss with an API key, terms
  not checked yet. So these countries would launch with routing, transit and imagery, but
  without the feature that sets us apart.

### France — the best data, but it doubles the hardware

- **Data:** the most open country of all the candidates. Traffic on the national
  non-conceded network (Licence Ouverte, but no toll motorways, see the November note),
  a national SNCF GTFS + GTFS-RT (trip updates every 2 min) on transport.data.gouv.fr plus
  hundreds of regional feeds, IGN orthophotos (open), the IRVE charging register. French is
  a UI language already.
- **Users:** roughly 120,000 people commute from France to Luxembourg every day _(from memory, verify)_, and Strasbourg,
  Lille–Brussels and Saarbrücken–Metz are daily cross-border trips. Today we cover
  Luxembourg but not the people who drive there.
- **Cost:** +73 %. Valhalla would need ~9 GB _(extrapolated)_, so the 16 GB box gets tight, and the build
  peak (~18 GB × 1.7 ≈ 30 GB) doesn't fit the 31 GB local machine while other things run.
  The local disk (100 GB free) is too small for a France build too. Plan a bigger box or the
  hourly build server (`hosting.md`) first.
- **Partial France** (Grand Est only, +6 %) would solve the commuter case cheaply, but the
  scripts assume whole countries: Photon dumps are per country (the geocoder would need a
  bbox/polygon filter on import), `COUNTRY_RELATIONS` lists countries, and the French feeds
  are national (we'd filter by bbox). Doable, but it's a design change, not a list entry.

### Denmark — small, but most data is unclear

- +7 %, a neighbour (Flensburg, the ferries, Fehmarn belt later).
- Traffic events need a free API key, licence not found. Rejseplanen's GTFS is "free on
  request", and older terms were CC BY-ND (not usable for us) _(verify the current
  terms)_. Orthophotos need a free Dataforsyningen token. No Danish UI.
- Worth it only after the terms are clear; the owner sign-ups are cheap, so start them.

### Czechia, Poland

- Czechia's traffic feed is push-only (we'd need a public receiver), Poland's needs a
  client certificate, licences not found. No UI language. Not now.

### Nordics (Finland, Sweden, Norway)

- The best traffic data in Europe (Digitraffic CC BY 4.0, Trafikverket CC0), but far away and
  not connected to the current region without Denmark. A separate region on its own server
  later (`hosting.md#growing`, point 3).

## Before adding any country

Belgium is not finished: public transport is missing (SNCB, De Lijn, STIB, TEC need
registrations), and Flanders' traffic licence is still pending (`licence-requests.md`).
Germany itself lacks measured flow and transit delays until Mobilithek approves the
organisation. Each new country adds such a list. It's worth asking whether finishing
DE/BE gives users more than a new country does.

## Status (2026-12-10)

Step 2 below is done in code (regions.sh, the app's region and country outlines, imagery `at`
and `ch`, forecast stations, offline regions; PR #131). It goes live with the next data
rebuild (`monthly-update.sh`), which needs ~20 % more disk and build memory.

The Swiss timetables are not in it: with DE + NL + LU the CI import of the national GTFS took
87 min instead of 1, hit its 13 GB limit and wrote 6.9 GB instead of 2.1 GB, far more than
the ~10.9 GB estimated above. The feed (2.6 M trips, 1.05 M trip-to-trip transfers, 9.4 M
`calendar_dates` rows) needed trimming first (data-sources/transit.md, "Not included").
That run imported the zip. Since then the import unpacks each feed and leaves out trips
outside its 60 days (PR #127): measured that way, CH + DE + NL + LU finished at 5.80 GB in
124 s (docs/research/2026-12-transit-import-scaling.md), so the feed is worth another try in
a PR of its own. That PR (2026-12-11) adds it back: data-sources/transit.md, "opentransportdata.swiss (CH)".

## Suggested order

1. **Start the free sign-ups now** (they take weeks, cost nothing): Mobilitätsverbünde
   Österreich (GTFS), opentransportdata.swiss (GTFS-RT, traffic messages), E-Control
   (charging), Vejdirektoratet + Rejseplanen (DK). Add them to `licence-requests.md`.
2. **Austria + Switzerland + Liechtenstein** as one step: cheap, same languages, open
   transit, imagery and Swiss charging. Live traffic follows when the terms are clear.
3. **France** once the hosting can carry it, or **Grand Est** first if the geocoder import
   learns to cut a country dump to a polygon.
4. Denmark when its terms are known.

## What adding AT/CH/LI touches

- `scripts/data/regions.sh`: three Geofabrik extracts (`europe/austria`,
  `europe/switzerland`, `europe/liechtenstein`), the Photon dumps, the boundary relations
  (look them up), `TILES_BBOX` to about `2.5,45.8,17.2,55.1`.
- `REGION_BOUNDS` in `apps/web/src/config.ts` and `apps/android/.../core/geo/Region.kt`.
- Offline regions for the Android app: `scripts/data/offline-regions.tsv`.
- Transit feeds in `TRANSIT_FEEDS`, imagery sources in `apps/places`, attribution texts.
- A full rebuild (tiles, search index, routing graph, terrain); the match cache resets
  itself.

## Sources

- Geofabrik: https://download.geofabrik.de/europe.html , https://download.geofabrik.de/europe/france.html
- Austria GTFS: https://www.transit.land/feeds/f-oebb~at , https://wiki.openstreetmap.org/wiki/List_of_GTFS_feeds , https://mobilitaetsverbuende.atlassian.net/wiki/x/CgBZCw
- Switzerland GTFS: https://opendata.swiss/en/dataset/fahrplan-2026-gtfs2020 , https://opendata.swiss/en/perma/gtfs-sa@oevch
- basemap.at: https://basemap.at/en/category/products/basemap-at-orthofofo/ , https://www.basemap.at/wmts/1.0.0/WMTSCapabilities.xml
- swisstopo: https://www.swisstopo.admin.ch/ogd-conditions , https://www.geo.admin.ch/en/general-terms-of-use-fsdi , https://docs.geo.admin.ch/visualize-data/wmts.html
- Swiss charging: https://opendata.swiss/en/dataset/ladestationen , https://www.bfe.admin.ch/bfe/en/home/supply/digitalization-and-geoinformation/programming-interfaces/recharge-my-car-api.html
- Austrian charging: https://www.electrive.net/2025/06/25/neue-ladepunkt-daten-verordnung-sorgt-in-oesterreich-fuer-mehr-transparenz-beim-laden/ , https://community.openstreetmap.org/t/neue-datenfreigabe-das-ladestellenverzeichnis-der-e-control-austria/106181/13
- MeteoSwiss: https://opendatadocs.meteoswiss.ch/ , https://www.meteoswiss.admin.ch/about-us/media/press-releases/2025/weather-and-climate-data-freely-available.html
- France transit: https://transport.data.gouv.fr/datasets/horaires-sncf , https://www.data.gouv.fr/datasets/horaires-des-lignes-ter/informations
- Denmark: https://labs.rejseplanen.dk/hc/da/articles/21553298043165 , https://lists.openstreetmap.org/pipermail/talk-dk/2017-October/004895.html , https://plugins.qgis.org/plugins/Dataforsyningen/
