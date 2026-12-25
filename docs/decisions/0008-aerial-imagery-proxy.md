# 0008 — Aerial imagery from open government orthophotos, through our places service

Status: accepted (2026-11-20)

## Context
A "Satellite" view is one of the most requested features of open map apps. Commercial
imagery (Esri, Google, Bing, Mapbox) can't be used under our constraints (licence, and the
browser would send every user's location to them — ADR 0004). Sentinel-2 mosaics are either
non-commercial (EOX cloudless after 2016) or only 10 m. In our region, however, almost every
national/state mapping agency publishes 8–40 cm orthophotos as open data through WMS/WMTS.

## Decision
- The web app loads `/api/places/v1/imagery/{z}/{x}/{y}`. The places service (ADR 0005)
  picks the publisher whose area contains the tile (simplified OSM boundaries), fetches the
  tile from a **fixed whitelist** of WMTS/WMS endpoints and caches it on disk (30 days,
  size-limited). Only `z/x/y` comes from the client, so it is not an open proxy.
- Per publisher we limit parallel requests and the request rate, and pause a failing
  publisher; nothing of the user's request is forwarded. Tiles that wait next to each other
  are asked for in one image where the WMS draws it just the same (amended 2026-12-20).
- The UI shows the source note of every publisher in view (`/v1/imagery/sources`).
- Where no open source exists (Saarland for now) the satellite style falls back to the dark
  vector basemap. Below z11 (amended 2026-12-10): BKG's Sen2Europe, a seamless Sentinel-2
  mosaic of Europe (Copernicus, free with source note), through the same proxy, from z5;
  state-sized tiles of the state services would show white gaps at every border.
- Terrain (Mapterhorn) is a static PMTiles extract next to the basemap — no service needed.

## Consequences
- 28 publishers (2026-12-25) with their own availability and licences; details and the per-source
  status are in `docs/data-sources/imagery.md`. A changed service URL means a code change.
- A country is one entry in the source table and one in the script that writes its outline. It
  can be there before we serve the country: the apps ask only for tiles in the served region.
  Only sources whose own terms allow passing the photos on are added (amended 2026-12-23).
- Disk use for the cache (default ≤ 4 GB for all publishers together, however many there are)
  and some upstream traffic on first views; the browser and our cache absorb repeated views.
- A publisher that ends before zoom 19 needs no change in the apps: the service cuts its last zoom's
  tile (amended 2026-12-25).
- At borders the publishers' transparent tiles are stacked into one. Those that only send JPEG
  can't be: beside their photos the map shows.
