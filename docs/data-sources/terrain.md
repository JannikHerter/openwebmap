# Terrain (hillshade, 3D relief, contour lines)

| | |
|---|---|
| Data | [Mapterhorn](https://mapterhorn.com) terrain tiles (code BSD-3), release v0.0.13 |
| File | `data/tiles/terrain.pmtiles`, served by the gateway at `/tiles/terrain.pmtiles` (range requests) |
| Download | `scripts/data/download-terrain.sh` (also `download.sh terrain`, a step of `update-region.sh`) |
| Extract | `pmtiles extract https://download.mapterhorn.com/planet.pmtiles --bbox=$TILES_BBOX --maxzoom=12` |
| Encoding | Terrarium RGB, 512 px WebP tiles |
| Refresh | Mapterhorn releases every few months; the extract is kept for 90 days (`FORCE=1` refreshes) |

## Size vs. zoom (bbox 2.5,47.2,15.1,55.1)

| max zoom | size | ground resolution at 51° N |
|---|---|---|
| 10 | 134 MB | ~48 m/px |
| 11 | 380 MB | ~24 m/px |
| **12 (default)** | **1.5 GB** | **~12 m/px** |

`planet.pmtiles` stops at z12; Mapterhorn's z13–17 archives (1 m DGM, AHN) would add tens of
GB for the region. For hillshade, contour lines and 3D relief at street zoom, z12 is enough
(MapLibre overzooms). `TERRAIN_MAXZOOM=11` gives a 380 MB file for small deployments.
The download took ~19 min (Mapterhorn's server gave ~1.5 MB/s).

## In the web app

- **Terrain** layer: `hillshade` (multidirectional) right above the land/water fills, below
  roads and labels; softer over aerial photos.
- **3D relief**: while the Terrain layer is on and the map is tilted (the "3D view" button or
  a pitch gesture), the style gets `terrain: {source: "owm-terrain", exaggeration: 1.3}` (its
  own raster-dem source, as MapLibre recommends). Switched after the camera settles
  (`pitchend`), so it doesn't interrupt the tilt animation. With Terrain on, the 3D button
  doesn't zoom to street level (that's for the buildings).
- **Contour lines** use [maplibre-contour](https://github.com/onthegomap/maplibre-contour)
  (BSD-3, ~11 kB gzip), loaded when the layer is first switched on. Up to two workers
  decode the terrain, trace the lines and encode the vector tiles. They ask the page for the
  compressed terrain tiles so they share the hillshade's PMTiles cache and archive version.
  Browsers without worker image decoding run the same generator on the page. Minor and index
  lines are spaced 50/250 m at z11, 20/100 m at z12, 10/50 m at z13 and 5/25 m at z14 and up.
  Index lines have labels from z13.

## Sources and licences

From Mapterhorn's [attribution.json](https://download.mapterhorn.com/attribution.json) for our
region (each source's LICENSE.pdf is in Mapterhorn's `source-catalog/`). The map attribution
names Mapterhorn, AHN, Digitaal Vlaanderen, SPW, ACT, GeoBasis-DE / Länder (linking here) and
Copernicus.

| Mapterhorn id | Dataset | Producer | Licence | Resolution (m) |
|---|---|---|---|---|
| `beflanders` | Digitaal Hoogtemodel Vlaanderen II, DTM, raster, 1 m | agentschap Digitaal Vlaanderen | Model license for free reuse | 1.0 |
| `bewallonie` | Relief de la Wallonie - Modèle Numérique de Terrain (MNT) 2021-2022 | Service public de Wallonie (SPW) | CC-BY 4.0 | 0.5 |
| `debayern` | Digitales Geländemodell 1m (DGM1) | Bayerische Vermessungsverwaltung | CC BY 4.0 | 1.0 |
| `deberlin` | Digitale Geländemodelle - ATKIS DGM | Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin | Datenlizenz Deutschland - Zero - Version 2.0 | 1.0 |
| `debrandenburg` | Digitales Geländemodell 1m Brandenburg | GeoBasis-DE / LGB | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `debremen` | ATKIS - DGM1 Land Bremen | Landesamt GeoInformation Bremen | CC-BY-4.0 | 1.0 |
| `debw` | DGM 1 Baden-Württemberg | LGL, www.lgl-bw.de, dl-de/by-2-0 | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `debw025` | Baden-Württemberg DGM ALS_3 | LGL, www.lgl-bw.de, dl-de/by-2-0 | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 0.25 |
| `dehamburg` | Digitales Höhenmodell Hamburg DGM 1 | Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV) | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `dehessen` | ATKIS-DGM 1 | Hessisches Ministerium für Umwelt, Klimaschutz, Landwirtschaft und Verbraucherschutz | Datenlizenz Deutschland - Zero - Version 2.0 | 1.0 |
| `demv` | Digitales Geländemodell 1m (DGM1) Mecklenburg-Vorpommern | © GeoBasis-DE/M-V 2025 | CC BY 4.0 | 1.0 |
| `deniedersachsen` | Digitales Geländemodell 1m (DGM1) | Landesamtes für Geoinformation und Landesvermessung Niedersachsen (LGLN) | CC BY 4.0 | 1.0 |
| `denrw` | Digitales Geländemodell - Rasterweite 1 m | Ministerium des Innern des Landes Nordrhein-Westfalen | Datenlizenz Deutschland - Zero - Version 2.0 | 1.0 |
| `derlp` | Digitales Geländemodell Gitterweite 1 m | ©GeoBasis-DE / LVermGeoRP 2025 | DL-DE->BY-2.0 | 1.0 |
| `desaarland` | DGM 1 Saarland | GeoBasis DE/LVGL-SL 2025 | Datenlizenz Deutschland – Namensnennung – Version 2.0 | 1.0 |
| `desachsen` | Digitales Geländemodell (DGM1) | GeoSN, dl-de/by-2-0 | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `desachsenanhalt` | DGM - Digitales Geländemodell | Landesamt für Vermessung und Geoinformation Sachsen-Anhalt (LVermGeo) | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `desh` | DGM 1 Schleswig-Holstein | © GeoBasis-DE/LVermGeo SH/CC BY 4.0 | CC BY 4.0 | 1.0 |
| `dethueringen` | DGM 1 Thüringen | © GDI-Th | Datenlizenz Deutschland - Namensnennung - Version 2.0 | 1.0 |
| `glo30` | COPERNICUS GLO-30 | DLR e.V. 2010-2014, Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA. All rights reserved. Accessed via OpenTopography and AWS Open Data. | COPERNICUS full, free and open license | 30.0 |
| `lu` | LiDAR 2019 - Modèle numérique de terrain (MNT) | Administration du cadastre et de la topographie Luxembourg | CC0 | 0.5 |
| `nlahn5lowresfilled` | Actueel Hoogtebestand Nederland, AHN5 5m | AHN.nl | CC BY 4.0 | 5.0 |

Copernicus GLO-30 fills the gaps (and the sea/bordering countries in the bbox): "© DLR e.V.
2010–2014 and © Airbus Defence and Space GmbH 2014–2018 provided under COPERNICUS by the
European Union and ESA; all rights reserved", under the Copernicus DEM licence (free use with
this notice). The routing graph's elevation (`data/valhalla-elevation`, SRTM Skadi tiles) is
separate from this: the build host only, the heights are built into the graph (ADR 0017).

## On the server

The places service reads ground heights from the same archive for the weather card's
station choice, the transit service for the climb of a hiking Stage
(`packages/shared/src/terrain`: its own lossless WebP decoder and PMTiles reader, ~10 ms CPU
for a whole tile, a lookup decodes down to its row and further down at least twice as far as
before; the last 16 tiles kept; ADR 0017).
