<img src="apps/web/public/icon.svg" width="64" height="64" alt="">

# OpenWebMap

OpenWebMap is an open-source alternative to Google Maps for the web and Android.
Find places, plan routes and get turn-by-turn directions **across Europe**. The map
is built on OpenStreetMap. The router uses **live traffic from road authorities** to
avoid closures and delays.

**[Open the map](https://openwebmap.org)** · [Download for Android](https://github.com/JannikHerter/openwebmap/releases?q=apk) · [Coverage by country](docs/data-sources/coverage.md)

Map, search and directions by car, by bike or on foot work throughout the
[European region](docs/rollout-europe.md#which-countries). Public transport, live traffic,
aerial photos and other local data vary by country and sometimes by city.

## Features

- **Search** for addresses, places and nearby businesses. Check opening hours, read or write
  reviews and explore photos, Wikipedia articles and Wikivoyage guides.
- **Plan a route** on foot or by bike, car, motorcycle, moped or truck. A wheelchair option
  avoids steps. Compare alternatives, drag stops on the map, optimise their order and share a link. Set a departure
  or arrival time to account for scheduled closures.
- **Take public transport** by train, coach or local services. Check departures and live
  delays where available. Include [shared bikes and scooters](docs/data-sources/transit.md#bike-and-scooter-sharing-gbfs)
  or [park and ride](docs/data-sources/transit.md#park-and-ride).
- **Navigate** with voice prompts, lane guidance, exit signs, speed limits and automatic
  rerouting. Tap a traffic report to see its source and age.
- **Plan a day out** with a round trip of a chosen length, a GPX track or a meeting point
  for several people. See how far you can travel in 10–60 minutes, or in 30–90 by public
  transport at a time you choose.
- **Find fuel and chargers.** Check [fuel prices](docs/data-sources/fuel.md), filter chargers by
  plug type and power, see live availability and [plan charging stops](docs/data-sources/charging.md#charging-stops-on-long-drives).
- **Explore the map** in light or dark mode with 3D terrain and buildings, aerial photos,
  hiking and cycling networks, indoor floor plans and street photos from Panoramax.
- **Check the weather** with forecasts on place cards, rain radar and official warnings
  along your route.
- **Go offline.** Save a map area in your browser. The [Android app](docs/android.md#offline)
  also lets you search and get directions within a downloaded region. It supports Android Auto
  and runs without Google Play Services.
- **Share your live location** with an [end-to-end encrypted link](docs/decisions/0009-live-location-relay.md)
  that expires. The relay can't read the positions it passes on.

No account or tracking. Saved places and history stay on your device. The browser gets
map data, photos and feeds through OpenWebMap's own servers.

The [interface](docs/i18n.md) supports 13 languages on the web and 11 on Android.

## How the traffic works

Road authorities publish closures, roadworks, travel times and measured speeds. OpenWebMap
uses Valhalla to match reports to roads on OpenStreetMap. It writes closures and speeds
to the routing graph's live traffic file so the router can avoid a closed road or find
a faster way around a queue.

What that means for a trip depends on the local feeds. In the Netherlands, the router
can account for slow traffic on city streets and bridges currently open for shipping.
In Germany, it knows about motorway closures nationwide. Live speed data is more local.
Hamburg publishes traffic levels for city streets and nearby motorways.

See the [traffic sources](docs/data-sources/traffic.md) for what each publisher provides
and the [live feed status](https://openwebmap.org/api/traffic/v1/sources) for the latest
update and match counts.

## Architecture in one picture

```
 Browser (apps/web)  ──►  Gateway (Caddy)  ──►  /tiles   PMTiles basemap (Protomaps)
                                           ├──►  /api/search   geocoder (apps/geocoder)
                                           ├──►  /api/route    Valhalla (routing)
                                           ├──►  /api/transit  Transit service + MOTIS (public transport)
                                           ├──►  /api/places   places service (apps/places):
                                           │                   photos, reviews, imagery, radar,
                                           │                   EV, air, live-location relay
                                           ├──►  /api/ask      questions (apps/ask, optional)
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

**The full European region** needs more than 100 GB of downloads and several times that on disk
during the build. Without [`OWM_COUNTRIES`](docs/development.md#first-time-setup),
`scripts/data/download.sh` downloads the whole region.

Full guide: [docs/development.md](docs/development.md). Hosting it publicly:
[docs/hosting.md](docs/hosting.md).

## Documentation

- [Documentation index](docs/README.md)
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
