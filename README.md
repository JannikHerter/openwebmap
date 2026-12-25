<img src="apps/web/public/icon.svg" width="64" height="64" alt="">

# OpenWebMap

An open-source, web-first alternative to Google Maps, built on OpenStreetMap, with
**live traffic from public open data**.

**Try it at [openwebmap.org](https://openwebmap.org)** · Android app:
[releases](https://github.com/JannikHerter/openwebmap/releases?q=apk)

- **Map**: fast vector map (light/dark), self-hosted tiles, no tracking.
- **Search**: addresses and places with autocomplete, categories ("cafés nearby"),
  place details with opening hours ("open now · closes 18:00"), phone, website.
- **Directions**: car, motorcycle, moped, truck (height/weight), bike (city, road, mountain,
  e-bike) and walking (incl. a wheelchair option that avoids steps); alternative routes; stops with
  "optimise stop order"; avoid tolls, motorways or ferries; drag waypoints on the map;
  shareable links.
- **Public transport**: connections and departures, in some countries for everything that runs, in
  others for some cities or railways only ([where](https://openwebmap.org/coverage)). Live delays
  only where the operators publish them openly, and their feeds often fail.
- **Trip tools**: round trips of a chosen length, a fair meeting point for several people,
  routes along a GPX track.
- **Reachable within**: the area you can reach from a place in 10–60 min, per mode.
- **Live traffic**: closures, roadworks, jams and measured speeds from road authorities,
  shown on the map *and used by the router*. Every report shows where it came from and how
  old it is.
- **Navigation**: turn-by-turn in the browser with voice prompts, automatic rerouting,
  speed limit and speedometer, lane guidance and exit signs.
- **Android app**: a native app with Android Auto and no Google Play Services; downloaded
  regions keep map, search and routing working without a connection
  ([docs/android.md](docs/android.md)).
- **3D**: tilt the map for 3D buildings (OSM heights and building parts) and 3D relief.
- **Map layers**: aerial photos from the official mapping agencies (8–40 cm, open data,
  served through our own cache), terrain shading and contour lines.
- **Place cards**: photos (Wikimedia Commons), Wikipedia and Wikivoyage, open reviews
  (Mangrove: read and write, signed on your device, no account), air quality, street-level
  pictures from Panoramax and free spaces in car parks.
- **Weather**: rain radar (DWD; MeteoSwiss and GeoSphere Austria in Switzerland, Liechtenstein
  and Austria; EUMETNET OPERA in the rest of Europe) and official weather warnings (DWD, KNMI,
  GeoSphere Austria, MeteoLux; MeteoSwiss through EUMETNET's MeteoAlarm), also along your route,
  and a forecast on every place card (DWD, and MET Norway where DWD has no station near). (KNMI
  needs a free API key in production: the anonymous one's quota is shared.)
- **EV charging**: live availability (NL, LU, DE, CH, FR, FI, LT, IE, GR), the German charger register, Belgium's
  charge points and prices, filters for
  plug type and fast charging, and charging stops planned on long drives.
- **Outdoors and indoors**: hiking and cycling route networks, indoor floor plans with a
  floor picker, historic aerial photos (NL), where street photos exist, and a globe view.
- **Sharing**: combine public transport with
  [shared bikes and scooters](docs/data-sources/transit.md#bike-and-scooter-sharing-gbfs).
- **Offline maps**: save an area; the map opens and draws without a connection.
- **Live location sharing**: end-to-end encrypted link that expires; the relay can't read
  the positions it passes on (map tiles still show the area being looked at, like any map;
  see [ADR 0009](docs/decisions/0009-live-location-relay.md)).
- **Plan ahead**: depart at / arrive by for car and public transport, with the roadworks
  and closures scheduled for that time.
- **Private by design**: no account; saved places and history stay in your browser (move
  them to another device with a QR code). All map data, photos and feeds come through our
  own servers, so your browser talks to no one else.
- **Languages**: English, German, Dutch, French, Turkish, Arabic (right-to-left), Spanish,
  Italian, Polish, Portuguese, Czech, Danish and Swedish; the Android app has all but Turkish
  and Arabic.

Current coverage: 48 countries of Europe, all but Belarus, Georgia, Russia, Türkiye and Ukraine
([why](docs/rollout-europe.md#which-countries)), without overseas territories. Map, search, and
routing by car, bike and on foot work everywhere. The rest depends on
what each country publishes: **[openwebmap.org/coverage](https://openwebmap.org/coverage)** says what
works where, only on motorways or in some cities included, and how fresh it is.

<details>
<summary>Timetables, traffic, charging, fuel prices and warnings by country</summary>

✅ the whole country, ◐ a part of it, – nothing. Written from the code
([all columns, and what they mean](docs/data-sources/coverage.md)). Trains and coaches across a
border also run where a country has no timetables of its own.

<!-- table: node scripts/data/coverage.ts -->

<table>
<tr>
<th>Country</th><th>Timetables</th><th>Delays</th><th>Closures</th><th>Speeds</th><th>Charging</th><th>Fuel prices</th><th>Warnings</th>
</tr>
<tr>
<td>Albania</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Andorra</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Austria</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Belgium</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td>
</tr>
<tr>
<td>Bosnia &amp; Herzegovina</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Bulgaria</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Croatia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Cyprus</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Czechia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Denmark</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Estonia</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Faroe Islands</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Finland</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>France</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">◐</td>
</tr>
<tr>
<td>Germany</td><td align="center">✅</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Gibraltar</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Greece</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Guernsey</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Hungary</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Iceland</td><td align="center">◐</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Ireland</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Isle of Man</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Italy</td><td align="center">◐</td><td align="center">–</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td>
</tr>
<tr>
<td>Jersey</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Kosovo</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Latvia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">◐</td>
</tr>
<tr>
<td>Liechtenstein</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Lithuania</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Luxembourg</td><td align="center">✅</td><td align="center">–</td><td align="center">◐</td><td align="center">◐</td><td align="center">✅</td><td align="center">◐</td><td align="center">✅</td>
</tr>
<tr>
<td>Malta</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Moldova</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Monaco</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Montenegro</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Netherlands</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>North Macedonia</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Norway</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Poland</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Portugal</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td>
</tr>
<tr>
<td>Romania</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>San Marino</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Serbia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Slovakia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
<tr>
<td>Slovenia</td><td align="center">◐</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Spain</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">◐</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td>
</tr>
<tr>
<td>Sweden</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Switzerland</td><td align="center">✅</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>United Kingdom</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">✅</td>
</tr>
<tr>
<td>Vatican City</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td><td align="center">–</td>
</tr>
</table>

<!-- /table -->

</details>

## How the traffic works

There is no "network effect" to copy Google's traffic from. Instead, OpenWebMap collects
what road authorities are legally required to publish (EU ITS Directive / Delegated
Regulation 2022/670) and similar open feeds, matches every report onto the OSM road network
with Valhalla's map matching, and writes the resulting speeds and closures straight into
the routing engine's live traffic memory.

The main sources (all of them: [docs/data-sources/traffic.md](docs/data-sources/traffic.md)):

| Source | Country | What |
|---|---|---|
| Die Autobahn GmbH des Bundes | DE | Closures and roadworks on motorways (no formal licence: see [ADR 0010](docs/decisions/0010-autobahn-traffic-feed.md); INRIX jam warnings off by default) |
| NDW loop detectors | NL | Measured speeds every minute (~20k sites, mostly motorways) |
| NDW travel times | NL | Travel times vs. free flow (~68k segments, incl. urban roads) |
| NDW temporary closures | NL | Road and carriageway closures (Rijkswaterstaat, provinces, municipalities) |
| NDW bridge openings | NL | Movable bridges open for shipping right now, every minute |
| CITA | LU | Works, obstructions and closures on the motorways; measured speeds of ~250 motorway detectors every 5 minutes (CC0) |
| Verkeerscentrum Vlaanderen | BE (Flanders) | Queues, accidents, roadworks on motorways and regional roads |
| Meten-in-Vlaanderen | BE (Flanders) | Measured speeds of ~1,250 loop detector cross-sections on the motorways, every minute (Modellicentie Gratis Hergebruik) |
| GIPOD | BE (Flanders) | Planned closures of municipal and regional roads (roadworks, markets, events) |
| MobiData BW | DE (Baden-Württemberg) | Roadworks and closures on federal, state, district and municipal roads; the police's traffic reports (closures, jams, accidents) (dl-de/by-2-0) |
| Baustelleninformationssystem Sachsen | DE (Saxony) | Closures and roadworks on federal, state, district and municipal roads (CC BY 4.0) |
| Landesbetrieb Straßenwesen Brandenburg | DE (Brandenburg) | Closures and roadworks on federal, state and some district roads (dl-de/by-2-0) |
| LBV.SH | DE (Schleswig-Holstein) | Closures and roadworks on federal, state, district and municipal roads (CC BY 4.0) |
| Polizei Hamburg | DE (Hamburg) | The police's traffic reports: closures, roadworks, jams, accidents in Hamburg and on the motorways around it (dl-de/by-2-0) |
| Freie und Hansestadt Hamburg (BVM) | DE (Hamburg and the north) | Verkehrslage: the traffic state (four levels) of ~20,000 road segments every 5 minutes, Hamburg's streets and the motorways to Bremen, Hannover, Lübeck and Flensburg (dl-de/by-2-0) |

**What this means in practice:**

| | 🇳🇱 Netherlands | 🇩🇪 Germany |
|---|---|---|
| Closures avoided by routing | ✅ national + municipal | ✅ motorways (Autobahn GmbH); also other roads in Baden-Württemberg, Brandenburg, Hamburg, Saxony and Schleswig-Holstein |
| Live speeds / jams on the map | ✅ ~57,000 road segments, incl. cities (2026-11-20) | ⚠️ traffic levels (four classes, km/h estimated) only for Hamburg and the motorways from it to Bremen, Hannover, Lübeck and Flensburg (~20,000 segments in the feed, 2026-12-06); jam reports from the police in Baden-Württemberg and Hamburg; no measured flow elsewhere yet (the few motorway jam warnings from INRIX are off by default, ADR 0010) |
| City streets | ✅ travel times + municipal closures | ⚠️ Hamburg's traffic state; closures and police reports in Baden-Württemberg and Hamburg |

Belgium (Flanders) and Luxembourg have measured speeds on their motorways (Meten-in-Vlaanderen,
CITA) and closures from their road authorities.

More German traffic data (jams with delay times on all motorways, flow in some cities and
regions) is published as DATEX II on [Mobilithek](https://mobilithek.info), which needs an
approved organisation and a client certificate. That is the main missing piece for German
coverage (status in [docs/roadmap.md](docs/roadmap.md)).

See [docs/data-sources/traffic.md](docs/data-sources/traffic.md) for details and the list
of sources we want to add next.

## Architecture in one picture

```
 Browser (apps/web)  ──►  Gateway (Caddy)  ──►  /tiles   PMTiles basemap (Protomaps)
                                           ├──►  /api/search   geocoder (apps/geocoder)
                                           ├──►  /api/route    Valhalla (routing)
                                           ├──►  /api/transit  MOTIS (public transport)
                                           ├──►  /api/places   places service (apps/places):
                                           │                   photos, reviews, imagery, radar,
                                           │                   EV, air, live-location relay
                                           └──►  /api/traffic  traffic service (apps/traffic)
                                                                   │
                         public traffic feeds ──► map-match ──► Valhalla traffic.tar (live speeds)
```

More in [docs/architecture.md](docs/architecture.md).

## Getting started

**To change the web app** you need Node ≥ 24 and pnpm, no Docker and no map data. The app on your
machine asks openwebmap.org for the map, search and routes:

```bash
pnpm install
OWM_GATEWAY=https://openwebmap.org pnpm dev:web   # http://localhost:5173
```

It is one small server for everybody: fine for looking at your change, not for load tests or
downloads in bulk.

**To run all of it yourself, start with one small country.** This needs Linux on x86-64, Docker with
Compose, 5 GB of free disk and 4 GB of free memory for Luxembourg. It downloads 2 GB and takes about
5 minutes on four cores with a fast connection:

```bash
scripts/quickstart.sh lu        # http://localhost:8080
```

It says first how much it will download, and stops when disk or memory are too small. Any country in
[scripts/data/regions.sh](scripts/data/regions.sh) works (`si`, `be`, …); add `--dry-run` to see only the sizes.
Public transport isn't part of it ([what is, and how to go on](docs/development.md#one-country)).

**All 48 countries** are more than 100 GB of downloads and several times that on the disk while the data
is built: too much for most PCs. `scripts/data/download.sh` without `OWM_COUNTRIES` starts exactly that
([several countries, step by step](docs/development.md#first-time-setup)).

Full guide: [docs/development.md](docs/development.md). Hosting it publicly:
[docs/hosting.md](docs/hosting.md).

## Documentation

- [AGENTS.md](AGENTS.md): conventions and commands (for humans and coding agents)
- [docs/architecture.md](docs/architecture.md): components and data flow
- [docs/data-sources/traffic.md](docs/data-sources/traffic.md): traffic feeds and how they are mapped to OSM
- [docs/hosting.md](docs/hosting.md): cheap and scalable deployment
- [docs/android.md](docs/android.md): the Android app with Android Auto
- [docs/decisions/](docs/decisions/): architecture decision records
- [docs/roadmap.md](docs/roadmap.md): what's next

## License

[AGPL-3.0](LICENSE). If you run a modified version as a public service, you must publish
your changes.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
Basemap tiles by [Protomaps](https://protomaps.com). Traffic data © the respective
publishers (see the in-app source list).

The test fixtures contain small samples of OpenStreetMap data (ODbL) and of open feeds, under
those feeds' licences ([docs/data-sources/](docs/data-sources/)). Samples of feeds without a
stated licence are hand-written.
