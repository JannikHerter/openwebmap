# Terrain (hillshade, 3D relief, contour lines)

| | |
|---|---|
| Data | [Mapterhorn](https://mapterhorn.com) terrain tiles (code BSD-3), release v0.0.13 |
| File | `data/tiles/terrain.pmtiles`, served by the gateway at `/tiles/terrain.pmtiles` (range requests) |
| Download | `scripts/data/download-terrain.sh` (also `download.sh terrain`, a step of `update-region.sh`) |
| Extract | `pmtiles extract https://download.mapterhorn.com/planet.pmtiles --bbox=$TILES_BBOX --maxzoom=12`, then [coarser height steps](#coarser-height-steps) at z12 |
| Encoding | Terrarium RGB, 512 px WebP tiles |
| Refresh | Mapterhorn releases every few months; the extract is kept for 90 days (`FORCE=1` refreshes) |

## Size vs. zoom (bbox 2.5,45.8,17.2,55.1)

| max zoom | size | ground resolution at 51° N |
|---|---|---|
| 10 | 210 MB | ~48 m/px |
| 11 | 606 MB | ~24 m/px |
| **12 (default)** | **1.9 GB** (2.4 GB as Mapterhorn has it) | **~12 m/px** |

`planet.pmtiles` stops at z12; Mapterhorn's z13–17 archives (1 m DGM, AHN) would add tens of
GB for the region. For hillshade, contour lines and 3D relief at street zoom, z12 is enough
(MapLibre overzooms). `TERRAIN_MAXZOOM=11` gives a 606 MB file for small deployments.
The download took ~19 min from home for 1.5 GB (Mapterhorn's server gave ~1.5 MB/s), and 12 s for
2.4 GB from a GitHub runner.

## Coarser height steps

Mapterhorn rounds heights by zoom: z12 has steps of 0.5 m, z11 and above of 1 m and more. Three
quarters of the archive are z12, and much of that is the half metre, which is mostly noise.
`download-terrain.sh` therefore rewrites z12 with `owm-tiles terrain` (`apps/tiles/src/terrain.rs`,
run by `convert-tiles.sh`). The format stays the same, so every client reads it. All other zooms
keep their bytes.

- **Flat blocks** (16 × 16 px where a quarter of the pixels slope less than ~4 %): the heights 0
  and 0.5 m above and 0.5 m below a multiple of 5 m stay exact, with steps of a metre between
  them. No height moves by more than 0.5 m.
- **Elsewhere**: a whole metre and the half metre below it become the height between them (99.5
  and 100 → 99.75). No height moves by more than 0.25 m.

Every contour line is at a multiple of 5 m, and no pixel changes its side of one. So a new contour
interval that isn't a multiple of 5 m needs other rules here first.

| Measured 2026-12-23 | Mapterhorn's | Coarser steps |
|---|---|---|
| Archive, today's region | 2,402 MB | 1,901 MB (−20.9 %) |
| of that z12 | 1,796 MB | 1,296 MB (−27.9 %) |
| Download per z12 tile, mean / p90 | 65.6 / 115.2 kB | 47.3 / 75.6 kB |
| Archive, all of Europe (-11,34.5,32,71.5) | 18.0 GB | 14.2 GB (−20.9 %) |
| Download per z12 tile there, mean / p90 | 43.8 / 97.4 kB | 31.6 / 63.9 kB |

The conversion takes about 14 minutes on a GitHub runner's 4 cores, for Europe just under 2 hours
(6.6 CPU hours for the last 65 % of the tiles, after a kill), and about 100 MB of memory. While it runs, the extract and
the new file are both on the disk (Europe: 32 GB).

What was compared (December 2026, before → after; the reference is Mapterhorn's z14 with its
0.125 m steps, averaged onto the z12 grid). Nine places from polder and moor to the Alps, drawn
with our style at zooms 12.5–16; five areas for the heights:

| Reader | Difference |
|---|---|
| Hillshade, light and dark | mean below 0.6 of 255, no pixel by more than 11 |
| 3D relief with hillshade and contours | below 1.2 % of the pixels by more than 8 of 255 (the contour lines, by less than a pixel) |
| Contours, flat land (z14) | the same lines: as far from the reference as before (moor 0.8 px, Rhine plain 0.4 → 0.5 px, median) |
| Contours, hills (z14) | median 0.09 → 0.13 px from the reference in Luxembourg, 0.01 → 0.09 px in the Black Forest |
| Contours, shape (z14) | as many short pieces and specks as before (710 → 712 in nine places, 740 in the reference), single ones come and go; in hills the lines bend a little more (Luxembourg 7.3 → 9.7 rad per 100 px, Black Forest 5.6 → 6.7, Alps 6.8 → 7.2) |
| Climb of hikes (transit service) | 300 real routes: total +0.04 to +0.16 % in hills and mountains, +49 m on 662 km in the north German plain, +28 m on 663 km in Holland; per route median 0–2 m, at most 25 m; walking time at most 2.1 % |
| Climb of bike routes (same code) | 75 real routes: total −0.5 to +0.4 % in hills and mountains, +29 m on 452 km and +5 m on 460 km in the plains; per route at most 17 m |
| Climb on very flat walks | about 1 m more in 8 km (21 → 22 m), the rule ignores steps below 5 m |
| Forecast station (weather card) | the same at all 2,000 random points |
| Highest pixel of a tile | at most 0.5 m |

Tried and rejected: whole metres everywhere (z12 −36 %, but on flat land the contour lines run
2.5 px instead of 0.8 px from the reference), 2 m steps on steep slopes (another 3–4 % of z12,
visible in the hillshade), libwebp's highest efforts (1–2 % for three times the CPU time).

The archive's metadata has `owm:height_steps` when it was rewritten. A run that was killed goes on
where it was.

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
