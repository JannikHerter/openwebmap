# Aerial imagery ("Satellite" layer)

The satellite layer shows **official orthophotos** of the national and state mapping
agencies — open data, no Esri/Google/Bing. The browser never contacts them: it loads
`/api/places/v1/imagery/{z}/{x}/{y}` from our places service (ADR 0008), which picks the
publisher whose area contains the tile, fetches it from their WMTS/WMS and caches it.

Code: `apps/places/src/imagery.ts` (source list, tile → source, URL building),
`apps/places/src/imagery-cache.ts` (disk cache + rate limits),
`apps/web/src/map/style.ts` (hybrid style), `apps/web/src/ui/LayersPanel.tsx` (picker, credit line).

## Sources

All checked 2026-11-20 on the publisher's metadata (WMS/WMTS capabilities `Fees` /
`AccessConstraints`, dataset catalogue). "Attribution" is the source note the map shows while
the source is in view (`{year}` = current year, as some publishers ask for the year the data
was obtained). Resolution is the nominal ground resolution; we request 256 px tiles in
EPSG:3857 up to z19 (~0.2 m/px here) and the app overzooms beyond.

| id | Area | Publisher | Service | Licence | Attribution | Resolution |
|---|---|---|---|---|---|---|
| `nl` | Netherlands | Beeldmateriaal Nederland / PDOK (Kadaster) | WMTS `service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0`, layer `Actueel_orthoHR`, EPSG:3857 | CC BY 4.0 ([PDOK](https://www.pdok.nl/introductie/-/article/pdok-luchtfoto-rgb-open-)) | Luchtfoto: Beeldmateriaal Nederland / PDOK | 8 cm |
| `be-vlg` | Flanders + Brussels | Digitaal Vlaanderen | WMTS `geo.api.vlaanderen.be/OMWRGBMRVL/wmts`, `omwrgbmrvl`, `GoogleMapsVL` (PNG only) | [Modellicentie gratis hergebruik v1.0](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0) (dataset metadata) | Bron: Luchtopnamen Digitaal Vlaanderen | 25 cm, winter flights |
| `be-wal` | Wallonia | Service public de Wallonie (SPW) | WMS `geoservices.wallonie.be/arcgis/services/IMAGERIE/ORTHO_LAST/MapServer/WMSServer`, layer `0` | CC BY 4.0 (Metawal record dfc9f3a2-…); service terms: no disproportionate use | Orthophotos: Service public de Wallonie (SPW) | ~25 cm |
| `lu` | Luxembourg | Administration du cadastre et de la topographie (ACT) | WMTS `wmts1.geoportail.lu/opendata/wmts/ortho_latest/GLOBAL_WEBMERCATOR_4_V3` | CC0 ([data.public.lu, édition été 2025](https://data.public.lu/fr/datasets/orthophoto-officielle-du-grand-duche-de-luxembourg-edition-ete-2025/)) | Orthophoto: ACT Luxembourg | 20 cm |
| `de-be` | Berlin | Geoportal Berlin | WMS `gdi.berlin.de/services/wms/truedop_2024`, `truedop_2024` | dl-de/zero-2-0 | Geoportal Berlin / TrueDOP 2024 | 20 cm |
| `de-hb` | Bremen | Landesamt GeoInformation Bremen | WMS `geodienste.bremen.de/wms_dop20_2023`, `DOP20_2023_HB,DOP20_2023_BHV` | CC BY (Fees: "Creative Commons Namensnennung (CC-BY)") | Landesamt GeoInformation Bremen | 20 cm |
| `de-hh` | Hamburg | LGV Hamburg | WMS `geodienste.hamburg.de/wms_dop_zeitreihe_unbelaubt`, `dop_zeitreihe_unbelaubt`, default year (see below) | dl-de/by-2-0 (confirmed by LGV, 2026-12-08) | Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV); dl-de/by-2-0 | 20–30 cm, leaf-off flights |
| `de-nw` | Nordrhein-Westfalen | Geobasis NRW | WMS `www.wms.nrw.de/geobasis/wms_nw_dop`, `nw_dop_rgb` | dl-de/zero-2-0 | Land NRW ({year}), dl-de/zero-2-0 | 10–20 cm |
| `de-ni` | Niedersachsen | LGLN | WMS `opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms`, `ni_dop20` | CC BY 4.0 | LGLN ({year}), CC BY 4.0 | 20 cm |
| `de-sh` | Schleswig-Holstein | LVermGeo SH | WMS `dienste.gdi-sh.de/WMS_SH_DOP20col_OpenGBD`, `sh_dop20_rgb` | CC BY 4.0 | © GeoBasis-DE/LVermGeo SH/CC BY 4.0 | 20 cm |
| `de-mv` | Mecklenburg-Vorpommern | LAiV M-V | WMS `www.geodaten-mv.de/dienste/adv_dop`, `mv_dop` | free, with visible source note (AccessConstraints) | © GeoBasis-DE/M-V {year} | 20 cm (tiles carry a small watermark) |
| `de-bb` | Brandenburg | LGB | WMS `isk.geobasis-bb.de/mapproxy/dop20c/service/wms`, `bebb_dop20c` | dl-de/by-2-0 | © GeoBasis-DE/LGB, dl-de/by-2-0 | 20 cm |
| `de-st` | Sachsen-Anhalt | LVermGeo ST | WMS `www.geodatenportal.sachsen-anhalt.de/wss/service/ST_LVermGeo_DOP_WMS_OpenData/guest`, `lsa_lvermgeo_dop20_2` | dl-de/by-2-0 ([open data page](https://www.lvermgeo.sachsen-anhalt.de/de/gdp-open-data.html)) | © GeoBasis-DE / LVermGeo ST, dl-de/by-2-0 | 20 cm |
| `de-sn` | Sachsen | GeoSN | WMS `geodienste.sachsen.de/wms_geosn_dop-rgb/guest`, `sn_dop_020` | dl-de/by-2-0 ([GeoSN terms](https://geoportal.sachsen.de/nutzungsbedingungen.html)) | Quelle: GeoSN, dl-de/by-2-0 | 20 cm |
| `de-th` | Thüringen | GDI-Th / TLBG | WMS `www.geoproxy.geoportal-th.de/geoproxy/services/DOP`, `th_dop` | CC BY 4.0 | © GDI-Th | 20 cm |
| `de-he` | Hessen | HVBG | WMS `www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows`, `he_dop_rgb` | free use without conditions (§ 24 HVGG); a source note must mention changes (§ 18) | HVBG Hessen (Daten bearbeitet) | 20 cm |
| `de-rp` | Rheinland-Pfalz | LVermGeo RP | WMS `geo4.service24.rlp.de/wms/rp_dop20.fcgi`, `rp_dop20` | dl-de/by-2-0 | ©GeoBasis-DE / LVermGeoRP ({year}), dl-de/by-2-0, www.lvermgeo.rlp.de | 20 cm |
| `de-bw` | Baden-Württemberg | LGL-BW | WMS `owsproxy.lgl-bw.de/owsproxy/ows/WMS_LGL-BW_HIST_DOP_2020-2029`, `2023,2024,2025` (see below) | dl-de/by-2-0 | LGL-BW ({year}) dl-de/by-2-0, www.lgl-bw.de | 20 cm |
| `de-by` | Bayern | Bayerische Vermessungsverwaltung | WMS `geoservices.bayern.de/od/wms/dop/v1/dop40`, `by_dop40c` | CC BY 4.0 ([terms](https://www.geodaten.bayern.de/odd/m/3/html/nutzungsbedingungen.html)) | Bayerische Vermessungsverwaltung – www.geodaten.bayern.de | 40 cm (open DOP40; DOP20 is not open) |

### Baden-Württemberg: the yearly layers

Since 2026-12 LGL's services for the current orthophotos (`WMS_LGL-BW_ATKIS_DOP_20_C`,
`WMTS_LGL-BW_ATKIS_DOP_20_C`, `WMS_INSP_BW_Orthofoto_DOP20`, the greyscale one) advertise
their layers but answer every GetMap with "Dataset … not found in the datastore" (WMTS:
400/500), so the proxy returned 503 for every tile in the state. We use the per-year service
`WMS_LGL-BW_HIST_DOP_2020-2029` instead (same licence and source note): each year's layer
covers the part of the state flown that year — every area is flown every two years — and is
transparent elsewhere. WMS draws the last listed layer on top, so `2023,2024,2025` gives the
newest photo everywhere; 2024+2025 alone leave a gap around Bruchsal/Sinsheim. When LGL
publishes a new year (check the capabilities), add it to `layers` in `imagery.ts` and drop
the oldest one only if the remaining years still cover the state. If the current-DOP
services work again, switching back is optional: they show the same photos.

### Hamburg: the time series

The old WMS `geodienste.hamburg.de/HH_WMS_DOP` is gone (404). LGV replaced it with two time
series, `wms_dop_zeitreihe_unbelaubt` (leaf-off, 2001–2026) and `wms_dop_zeitreihe_belaubt`
(leaf-on, 2005–2024), one layer each with a WMS-Time dimension; without `TIME` they show the
newest year. Their capabilities also name closed satellite licences: LGV confirmed
(2026-12-08, [licence-requests.md](licence-requests.md)) that we may use and embed the
services, that only **2023 leaf-off** (Maxar) and **2022 leaf-on** (Pléiades/Airbus) carry
those licences and their own source notes — the closed licences only rule out downloading the
data — and that all other years are dl-de/by-2-0. We use the leaf-off series without `TIME`
(2026 now), so the credit stays the LGV one. Don't pin `TIME=2023` or switch to the leaf-on
2022 without changing the attribution. Neuwerk (the island in the Elbe estuary) is not in any
year: the service answers white there.

### Historic aerial photos (NL)

The Layers panel's year picker (with the "Satellite" map) shows PDOK's yearly Dutch
orthophotos: `/api/places/v1/imagery/history/{year}/{z}/{x}/{y}`, WMTS
`service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0` layers `{year}_ortho25` (2016–2020, 25 cm) and
`{year}_orthoHR` (2021+, 8 cm), CC BY 4.0, credit "Beeldmateriaal Nederland / PDOK".
Offered years: 2016, 2018, 2020, 2022, 2024 (`HISTORIC_YEARS`), cached and limited like the
current imagery. Germany's states publish historic DOP only as separate services per state
and year, Belgium's and Luxembourg's not as open tiles — not included.

### Not available (yet)

- **Saarland** (`de-sl`, off): `geoportal.saarland.de/freewms/dop2023` works, but neither the
  capabilities (`AccessConstraints: noLimitations`, `Fees: None`) nor a page we found state a
  licence. LVGL publishes its other open data (e.g. DGM1) under dl-de/by-2-0. Enable with
  `IMAGERY_ENABLE=de-sl` once confirmed.
- **Low zooms (< 11)**: no source. State WMS tiles at country scale are expensive for the
  publishers and would show white gaps at every border. The satellite style then shows the
  dark vector basemap and the credit line says "zoom in". A seamless low-zoom mosaic would be
  Sentinel-2 based: EOX's Sentinel-2 cloudless is CC BY-NC-SA after 2016 (not usable) and its
  hosting terms for the 2016 edition are unclear; ESA WorldCover's S2 RGB composite (CC BY 4.0)
  via Terrascope was unreachable when tested. Candidate for later: render our own low-zoom
  PMTiles from the WorldCover composite.
- Outside the region and over sea: no imagery (an empty transparent tile, so the basemap shows; not a 404, which MapLibre would log as an error).

## Proxy behaviour (`apps/places`)

- **Whitelist, not an open proxy**: upstream URLs are built only from the fixed source list;
  the only client input is `z/x/y`. Tiles outside every coverage polygon → empty tile (`x-imagery-source: none`).
- **Tile → source**: the first source whose coverage contains the tile centre. Coverage =
  simplified OSM admin boundaries (`apps/places/src/imagery-coverage.json`, generated by
  `scripts/data/build-imagery-coverage.sh`, ~300 m tolerance, holes dropped — so city states
  are listed before the state around them).
- **Border tiles**: publishers cut their photos at their border (Baden-Württemberg and
  Bavaria exactly) and leave the rest white. When other sources' areas reach into a tile
  (coverage + 0.005°, ~350–550 m; a corner counts for its first source only, so Berlin and
  Bremen aren't border tiles of the state around them), the proxy fetches the tile from each
  WMS source as a transparent PNG (`FORMAT=image/png&TRANSPARENT=TRUE`, cached apart as
  `<z>-<x>-<y>-t.png`), lays the tile's own source on top, the WMS neighbours below and at
  most one opaque WMTS neighbour at the bottom, and answers one JPEG
  (`apps/places/src/imagery-stack.ts`, sharp). `x-imagery-source` then names all of them
  (`de-bw+de-by`). If a neighbour fails, its part stays white and the tile is cached for a
  minute only; if the tile's own source fails, the plain tile is served as before (a stale
  copy, or 503). A tile whose centre is in a WMTS source's area (NL, Flanders, Luxembourg) is
  not stacked and still shows that publisher's white beyond the border.
- **Cache**: `data/places-cache/imagery/<source>/<z>-<x>-<y>.<ext>` on disk, TTL 30 days
  (`IMAGERY_TTL_DAYS`), size limit 4 GB (`IMAGERY_CACHE_MAX_MB`, oldest written first out,
  pruned to 90 % every 500 writes and at startup). A stale tile is refetched; if the publisher
  fails, the stale copy is served. Browser cache: 7 days.
- **Politeness**: per publisher at most 6 parallel requests (`IMAGERY_UPSTREAM_CONCURRENCY`)
  and 10 requests/s on average with bursts of 40 (`IMAGERY_UPSTREAM_RPS`, token bucket).
  Requests wait up to 10 s for a slot, then get 503 (also when 200 are waiting) — so a client
  scraping through us can't flood a state WMS. After 5 failures in a row a publisher is paused
  for a minute. Concurrent requests for the same tile share one upstream fetch.
- **Privacy**: only our User-Agent (`PLACES_USER_AGENT`) is sent upstream — no client IP,
  cookies, referrer or other headers.
- **Attribution**: `GET /v1/imagery/sources?bbox=w,s,e,n&zoom=z` lists the publishers in a
  view (sampled grid + coverage borders in view); the web app shows them in a credit line
  while the satellite layer is on. Without `bbox` it lists all sources.
- Responses carry `x-imagery-source: <id>` (debugging, e2e tests).

## Adding a source

1. Find the publisher's WMTS (EPSG:3857 / GoogleMapsCompatible matrix set) or WMS 1.3.0 with
   `EPSG:3857`, and check the licence in the capabilities and on the dataset page.
2. Add it to `IMAGERY_SOURCES` with its region codes; add the region to `WANTED` in
   `scripts/data/imagery-coverage.py` and rerun `scripts/data/build-imagery-coverage.sh`.
3. Add a case to `apps/places/test/imagery.test.ts`, document it in the table above.
