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
  publisher; nothing of the user's request is forwarded.
- The UI shows the source note of every publisher in view (`/v1/imagery/sources`).
- No imagery below z11 and where no open source exists (Hamburg, Saarland for now): the
  satellite style falls back to the dark vector basemap there.
- Terrain (Mapterhorn) is a static PMTiles extract next to the basemap — no service needed.

## Consequences
- 18 publishers with their own availability and licences; details and the per-source status
  are in `docs/data-sources/imagery.md`. A changed service URL means a code change.
- Disk use for the cache (default ≤ 4 GB) and some upstream traffic on first views; the
  browser and our cache absorb repeated views.
- Borders between publishers can show white strips on tiles that straddle them.
  (2026-12: for WMS publishers the proxy now puts such tiles together from both sides,
  `docs/data-sources/imagery.md#proxy-behaviour-appsplaces`.)
