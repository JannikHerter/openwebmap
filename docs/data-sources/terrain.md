# Terrain (hillshade, 3D relief, contour lines)

| | |
|---|---|
| Data | [Mapterhorn](https://mapterhorn.com) terrain tiles (code BSD-3), release v0.0.13 |
| File | `data/tiles/terrain.pmtiles`, served by the gateway at `/tiles/terrain.pmtiles` (range requests) |
| Download | `scripts/data/download-terrain.sh` (also `download.sh terrain`, a step of `update-region.sh`) |
| Extract | `pmtiles extract https://download.mapterhorn.com/planet.pmtiles --maxzoom=12` for the region: `--bbox=` one box, or `--region=` a file with the boxes of [remote islands](../rollout-europe.md#remote-islands) too, then [coarser height steps](#coarser-height-steps) at z12 |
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

## Heights in a pack

`engine/crates/owm-heights` stores heights instead of tiles and makes the tiles from them
([ADR 0026](../decisions/0026-engine-on-the-device.md); nothing serves them yet). Where Mapterhorn
only has GLO-30, the pack has GLO-30's own samples; where it has a national model, the pixels of
z12, either exactly as we serve them today or in coarser steps. `engine/tools/height-pack` makes a
pack and compares each of its tiles with the published ones.

**Near 50, 60, 70, 80 and 85° north and south** Mapterhorn's tiles are further off GLO-30 than ours.
GLO-30's columns get wider there, and Mapterhorn puts the files of a whole z6 tile (as far as two
places tell) on one grid with the mean of their pixel sizes, by taking the nearest sample. That
moves heights sideways by up to half a column and shows as vertical stripes in the hillshade. In two
z8 tiles across 50 and 70° N (December 2026) that was up to 14 m in the pixels compared with
GLO-30's files, against 2.25 m for ours. `height-pack check` has a row of its own for such tiles.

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

[Mapterhorn](https://mapterhorn.com/attribution) resamples the publishers' elevation models and merges
them into one, and we coarsen the height steps (changed data). Where there is no other model the
heights are Copernicus GLO-30:

> produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH
> 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved

The organisations in charge of the Copernicus programme by law or by delegation do not incur any
liability for any use of the Copernicus WorldDEM-30. (Both texts are what the
[licence](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf),
Article 6 (b) and (c), asks for with changed data. The second one may be translated.)

Who names them:

- **The legal pages** in all six languages (`apps/web/public`, `#terrain`): the Copernicus notice and
  every publisher with its dataset and licence.
- **The map's attribution line** in the web app: Mapterhorn and Copernicus, with a link there.
- **The Android app's** map credits and About page: the Copernicus notice and a link to this page.

`node scripts/data/terrain-credits.ts` writes the lists of the legal pages and the table below from
Mapterhorn's [attribution.json](https://download.mapterhorn.com/attribution.json) (kept in
`scripts/data/terrain-sources.json`). They have all of Mapterhorn's sources, not only those in our
region: the extract's lowest zooms show the whole world. So they stay right when the region grows, and
only change with a Mapterhorn release. `download-terrain.sh` warns after a download when Mapterhorn
lists a source, a publisher or a licence that the list doesn't have. The script stops at a licence
that asks for more than a credit (NC, ND, SA, ODbL). A licence without a page of its own links to
Mapterhorn's copy of it.

<!-- terrain-credits.ts writes this list -->
| Mapterhorn id | Dataset | Producer | Licence | Resolution (m) |
|---|---|---|---|---|
| `aalv` | [Digital terrain model](https://www.lgia.gov.lv/en/Digit%C4%81lais%20reljefa%20modelis) | Latvijas Ģeotelpiskās informācijas aģentūra | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 20 |
| `aatw` | [2024 edition of the 20-meter grid digital terrain model Taiwan](https://data.gov.tw/en/datasets/169807) | Department of Land Administration, MOI | [Open Government Data License, version 1.0](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/aatw/LICENSE.pdf) | 20 |
| `at1` | [Digitales Geländehöhenmodell (ALS-DGM) - Höhenraster](https://www.bev.gv.at/Services/Produkte/Digitales-Gelaendehoehenmodell/ALS-Hoehenraster.html) | BEV - Bundesamt für Eich- und Vermessungswesen | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `at10` | [Digital Elevation Modell (DEM) Austria](https://www.data.gv.at/datasets/b5de6975-417b-4320-afdb-eb2a9e2a1dbf?locale=de) | geoland.at, Land Kärnten. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 10 |
| `atburgenland` | [Digitales Geländemodell 5 Meter - Burgenland](https://www.burgenland.at/service/open-government-data/bestandsliste/detail/digitales-gelaendemodell-5-meter-burgenland/) | burgenland.at. Land Burgenland | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `atkaernten` | [Digitales Gelände- und Oberflächenmodell Kärnten](https://www.data.gv.at/katalog/dataset/c4352e0c-f811-4c59-bdac-4ba199684fc2) | ktn.gv.at. Land Kärnten | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `atoberoesterreich` | [Digitales Geländemodell (DGM) Land Oberösterreich](https://www.data.gv.at/katalog/dataset/d8f39b43-f52b-4387-9b6d-b93b412a2fc2) | land-oberoesterreich.gv.at. Land Oberösterreich | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `atsalzburg` | [Digitales Geländemodell 1 m (DGM) Land Salzburg](https://www.data.gv.at/katalog/dataset/093d4dec-8397-4faf-b690-b8cbe9a9dc31) | salzburg.gv.at. Land Salzburg | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `au5a` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5b` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5c` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5d` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5e` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5f` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5g` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5h` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `au5i` | [Digital Elevation Model (DEM) of Australia derived from LiDAR 5 Metre Grid](https://pid.geoscience.gov.au/dataset/ga/89644) | Geoscience Australia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `autas` | [Tasmanian 2 metre Digital Elevation Model](https://source.coop/alexgleith/tasmania-dem-2m) | The LIST ©State of Tasmania. Downloaded via Source Coop. | [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) | 2 |
| `beflanders` | [Digitaal Hoogtemodel Vlaanderen II, DTM, raster, 1 m](https://www.vlaanderen.be/datavindplaats/catalogus/digitaal-hoogtemodel-vlaanderen-ii-dtm-raster-1-m) | agentschap Digitaal Vlaanderen | [Modellicentie Gratis Hergebruik](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0) | 1 |
| `bewallonie` | [Relief de la Wallonie - Modèle Numérique de Terrain (MNT) 2021-2022](https://geoportail.wallonie.be/catalogue/a004e570-99d6-4fe5-b83d-49b774409278.html) | Service public de Wallonie (SPW) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `cahrdem2` | [Canada DTM 2018-2024](https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b) | Natural Resources Canada | [Open Government Licence - Canada](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/cahrdem2/LICENSE.pdf) | 2 |
| `chzh` | [DTM Kanton Zürich](https://data.stadt-zuerich.ch/dataset/ktzh_digitales_terrainmodell__dtm__2021_bis_2022__ogd_) | Kanton Zürich, Amt für Raumentwicklung, Abteilung Geoinformation | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 0.25 |
| `cy` | [Cyprus DTM 2019](https://www.data.gov.cy/el/dataset/ypsometria-inspire) | Τμήμα Κτηματολογίου και Χωρομετρίας | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `cz` | [Digital Terrain Model of the Czech Republic, 4th generation (DMR 4G), INSPIRE theme Elevation (EL) - GRID 5 m](https://geoportal.cuzk.cz/(S(rtmc0jv2tukm5cadwnkwsgd2))/Default.aspx?lng=EN&mode=TextMeta&side=vyskopis&metadataID=CZ-CUZK-EL&mapid=8&menu=304) | cuzk.gov.cz. Land Survey Office | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `debayern` | [Digitales Geländemodell 1m (DGM1)](https://geodaten.bayern.de/opengeodata/OpenDataDetail.html?pn=dgm1) | Bayerische Vermessungsverwaltung | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `deberlin` | [Digitale Geländemodelle - ATKIS DGM](https://www.berlin.de/sen/sbw/stadtdaten/geoinformation/landesvermessung/geotopographie-atkis/dgm-digitale-gelaendemodelle/) | Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin | [Datenlizenz Deutschland - Zero - Version 2.0](https://www.govdata.de/dl-de/zero-2-0) | 1 |
| `debrandenburg` | [Digitales Geländemodell 1m Brandenburg](https://data.geobasis-bb.de/geobasis/daten/dgm/tif/) | GeoBasis-DE / LGB | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `debremen` | [ATKIS - DGM1 Land Bremen](https://www.metaver.de/trefferanzeige?docuuid=2351ABA6-019D-4155-853F-76EEFC26CA52) | Landesamt GeoInformation Bremen | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `debw` | [DGM 1 Baden-Württemberg](https://www.lgl-bw.de/Produkte/Open-Data/) | LGL, www.lgl-bw.de, dl-de/by-2-0 | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `debw025` | [Baden-Württemberg DGM ALS_3](https://www.lgl-bw.de/Produkte/3D-Produkte/Digitale-Gelaendemodelle/) | LGL, www.lgl-bw.de, dl-de/by-2-0 | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 0.25 |
| `dehamburg` | [Digitales Höhenmodell Hamburg DGM 1](https://metaver.de/trefferanzeige?docuuid=A39B4E86-15E2-4BF7-BA82-66F9913D5640) | Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV) | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `dehessen` | [ATKIS-DGM 1](https://www.metaver.de/trefferanzeige?docuuid=dbf48a95-b44d-48b3-a5b4-981e4c1bd8e6) | Hessisches Ministerium für Umwelt, Klimaschutz, Landwirtschaft und Verbraucherschutz | [Datenlizenz Deutschland - Zero - Version 2.0](https://www.govdata.de/dl-de/zero-2-0) | 1 |
| `demv` | [Digitales Geländemodell 1m (DGM1) Mecklenburg-Vorpommern](https://www.laiv-mv.de/Geoinformation/Geobasisdaten/Gelaendemodelle/) | © GeoBasis-DE/M-V 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `deniedersachsen` | [Digitales Geländemodell 1m (DGM1)](https://www.lgln.niedersachsen.de/startseite/geodaten_karten/3d_geobasisdaten/dgm/digitale-gelandemodelle-dgm-143150.html) | Landesamtes für Geoinformation und Landesvermessung Niedersachsen (LGLN) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `denrw` | [Digitales Geländemodell - Rasterweite 1 m](https://www.opengeodata.nrw.de/produkte/geobasis/hm/dgm1_tiff/dgm1_tiff/) | Ministerium des Innern des Landes Nordrhein-Westfalen | [Datenlizenz Deutschland - Zero - Version 2.0](https://www.govdata.de/dl-de/zero-2-0) | 1 |
| `derlp` | [Digitales Geländemodell Gitterweite 1 m](https://lvermgeo.rlp.de/geodaten-geoshop/open-data) | ©GeoBasis-DE / LVermGeoRP 2025 | [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `desaarland` | [DGM 1 Saarland](https://www.shop.lvgl.saarland.de/cloud/index.php/s/wWELJP3D5aRsrqi?path=%2FOD_DGM1_tiff_LK) | GeoBasis DE/LVGL-SL 2025 | [Datenlizenz Deutschland – Namensnennung – Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `desachsen` | [Digitales Geländemodell (DGM1)](https://www.geodaten.sachsen.de/downloadbereich-digitale-hoehenmodelle-4851.html) | GeoSN, dl-de/by-2-0 | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `desachsenanhalt` | [DGM - Digitales Geländemodell](https://www.lvermgeo.sachsen-anhalt.de/de/gdp-dgm-dom-lsa.html) | Landesamt für Vermessung und Geoinformation Sachsen-Anhalt (LVermGeo) | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `desh` | [DGM 1 Schleswig-Holstein](https://geodaten.schleswig-holstein.de/gaialight-sh/_apps/dladownload/dl-dgm1.html) | © GeoBasis-DE/LVermGeo SH/CC BY 4.0 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `dethueringen` | [DGM 1 Thüringen](https://tlbg.thueringen.de/geobasisdaten/3d-informationen/digitale-gelaendemodelle#c75998) | © GDI-Th | [Datenlizenz Deutschland - Namensnennung - Version 2.0](https://www.govdata.de/dl-de/by-2-0) | 1 |
| `dk` | [Danmarks Højdemodel - Terræn](https://dataforsyningen.dk/data/930) | Klimadatastyrelsen Danmark | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.4 |
| `dkfaroe` | [DTM hæddarmodell](https://www.foroyakort.fo/tak-datur-nidur/dtm-og-dsm-haeddarmodell) | The Faroese Environment Agency, Umhvørvisstovan | [Open Government Data](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/dkfaroe/LICENSE.pdf) | 10 |
| `dkgreenland` | [Elevation model Greenland](https://dataforsyningen.dk/data/4780) | Klimadatastyrelsen Danmark | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `ee` | [Elevation Data Estonia 1m](https://geoportaal.maaamet.ee/eng/spatial-data/elevation-data-p308.html) | Elevation data 2021-2024, Republic of Estonia Land and Spatial Development Board | [Republic of Estonia Land and Spatial Development Board opendata licence 2025](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ee/LICENSE.pdf) | 1 |
| `es2a` | [Modelo Digital del Terreno - MDT02](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt02-segunda-cobertura) | MDT02-cob2 2015-2021 CC-BY 4.0 scne.es | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `es2b` | [Modelo Digital del Terreno - MDT02](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt02-segunda-cobertura) | MDT02-cob2 2015-2021 CC-BY 4.0 scne.es | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `es2c` | [Modelo Digital del Terreno - MDT02](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt02-segunda-cobertura) | MDT02-cob2 2015-2021 CC-BY 4.0 scne.es | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `es5a` | [Digital Terrain Model 1st Coverage with 5 m grid spacing](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt05-primera-cobertura) | CC-BY 4.0 scne.es 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `es5b` | [Digital Terrain Model 1st Coverage with 5 m grid spacing](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt05-primera-cobertura) | CC-BY 4.0 scne.es 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `es5c` | [Digital Terrain Model 1st Coverage with 5 m grid spacing](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt05-primera-cobertura) | CC-BY 4.0 scne.es 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `es5d` | [Digital Terrain Model 1st Coverage with 5 m grid spacing](https://centrodedescargas.cnig.es/CentroDescargas/modelo-digital-terreno-mdt05-primera-cobertura) | CC-BY 4.0 scne.es 2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `esmdt50a` | [Modelo Digital del Terreno - MDT50](https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura) | CC-BY 4.0 scne.es 2022-2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `esmdt50b` | [Modelo Digital del Terreno - MDT50](https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura) | CC-BY 4.0 scne.es 2022-2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `esmdt50c` | [Modelo Digital del Terreno - MDT50](https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura) | CC-BY 4.0 scne.es 2022-2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `esmdt50d` | [Modelo Digital del Terreno - MDT50](https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura) | CC-BY 4.0 scne.es 2022-2025 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `fi` | [Elevation model 2 m](https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/product-descriptions/elevation-model-2-m) | National Land Survey of Finland 2025. Downloaded via GeoCubes. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `frhd2154a` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd2154b` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd2154c` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd2154d` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd2154e` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd2975` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frhd5490` | [MNT LiDAR HD](https://www.data.gouv.fr/datasets/mnt-lidar-hd) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 0.5 |
| `frrgealti1caribbean` | [RGE ALTI® 1m Guadeloupe, Martinique](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1corse` | [RGE ALTI® 1m Corsica](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1guiana` | [RGE ALTI® 1m French Guiana](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1mayotte` | [RGE ALTI® 1m Mayotte](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1metro` | [RGE ALTI® 1m Metropolitan France](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1reunion` | [RGE ALTI® 1m Reunion](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti1stpm` | [RGE ALTI® 1m Saint Pierre and Miquelon](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 1 |
| `frrgealti5caribbean` | [RGE ALTI® 5m Guadeloupe, Martinique](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5corse` | [RGE ALTI® 5m Corsica](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5guiana` | [RGE ALTI® 5m French Guiana](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5mayotte` | [RGE ALTI® 5m Mayotte](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5metro` | [RGE ALTI® 5m Metropolitan France](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5reunion` | [RGE ALTI® 5m Reunion](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `frrgealti5stpm` | [RGE ALTI® 5m Saint Pierre and Miquelon](https://geoservices.ign.fr/rgealti) | Institut national de l'information géographique et forestière IGN | [Licence Ouverte / Open Licence version 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf) | 5 |
| `glo30` | [COPERNICUS GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) | DLR e.V. 2010-2014, Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA. All rights reserved. Accessed via OpenTopography and AWS Open Data. | [COPERNICUS full, free and open license](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/glo30/LICENSE.pdf) | 30 |
| `is` | [ÍslandsDEM útgáfa 1.0](https://gatt.lmi.is/geonetwork/srv/eng/catalog.search#/metadata/e6712430-a63c-4ae5-9158-c89d16da6361) | Natural Science Institute of Iceland | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 10 |
| `isr10` | [10 meter Digital Elevation Model (DEM) of Israel](https://www.jspacesystems.or.jp/ersdac/GDEM/E/) | ASTER GDEM courtesy of METI and NASA processed by 4cast LTD using VTbuilder | [ASTER GDEM Public Domain](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/isr10/LICENSE.pdf) | 10 |
| `itaosta` | [Modello Digitale del Terreno (DTM)](https://geoportale.regione.vda.it/download/dtm/) | Dati estratti dal Modello Digitale del Terreno (DTM) della Regione Autonoma Valle d'Aosta | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `itbozen` | [Digitales Geländemodell (DGM 2,5m)](https://natur-raum.provinz.bz.it/de/digitale-hohenmodelle) | Amt für Landesplanung und Kartografie, Autonome Provinz Bozen | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 2.5 |
| `itlombardia` | [DTM 5X5 - Modello digitale del terreno (ed. 2015)](https://geodati.gov.it/geoportale/eng/metadata-search-results?keyword=dfc98d60-5f02-4a2b-8113-5ad24cc53a9c) | Regione Lombardia | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `itpiemonte` | [RIPRESA AEREA ICE 2009-2011 - DTM 5](https://www.geoportale.piemonte.it/geonetwork/srv/api/records/r_piemon:224de2ac-023e-441c-9ae0-ea493b217a8e) | Regione Piemonte - A1613B - Sistema informativo territoriale e ambientale | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `itsardegnacostiera` | [DTM e DSM passo 1 m fascia costiera 2008](https://webgis2.regione.sardegna.it/geonetwork/srv/ita/catalog.search#/metadata/R_SARDEG:BFPNM) | Regione Autonoma della Sardegna | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `itsardegnaurban` | [DTM e DSM passo 1 metro dei centri urbani interni della Sardegna volo 2013](https://webgis2.regione.sardegna.it/geonetwork/srv/ita/catalog.search#/metadata/R_SARDEG:7f606501-8ef8-4fa0-99ad-54811f370308) | Regione Autonoma della Sardegna | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `itsicily` | [Modello digitale del terreno (MDT) 2m - Volo ATA 2012 2013](https://www.sitr.regione.sicilia.it/geoportale/it/Metadata/Details/946) | Regione Siciliana - Assessorato del Territorio e dell'Ambiente - Area 2 Interdipartimentale - Nodo Regionale S.I.T.R | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 |
| `ittrentino` | [LiDAR PAT 2014 integrato con voli 2018 ed il LiDAR 2011 di Campolongo](http://www.territorio.provincia.tn.it/portal/server.pt?open=514&objID=23954&mode=2) | Provincia Autonoma di Trento - Ufficio Sistemi Informativi - Servizio autorizzazioni e valutazioni ambientali | [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/) | 5 |
| `jpdem10a` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem10a/LICENSE.pdf) | 10 |
| `jpdem10b` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem10b/LICENSE.pdf) | 10 |
| `jpdem1a` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem1a/LICENSE.pdf) | 1 |
| `jpdem5a` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem5a/LICENSE.pdf) | 5 |
| `jpdem5b` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem5b/LICENSE.pdf) | 5 |
| `jpdem5c` | [基盤地図情報（数値標高モデル）](https://service.gsi.go.jp/kiban/app/) | 国土交通省国土地理院 | [国土地理院コンテンツ利用規約／測量法に基づく国土地理院長承認（使用）R 8JHs 131](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/jpdem5c/LICENSE.pdf) | 5 |
| `lu` | [LiDAR 2019 - Modèle numérique de terrain (MNT)](https://data.public.lu/fr/datasets/lidar-2019-modele-numerique-de-terrain-mnt/#/information) | Administration du cadastre et de la topographie Luxembourg | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 0.5 |
| `nlahn5lowresfilled` | [Actueel Hoogtebestand Nederland, AHN5 5m](https://www.ahn.nl/dataroom) | AHN.nl | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 5 |
| `nlcaribischa` | [Actueel Hoogtebestand Nederland, Saba, 0.5 m](https://www.beeldmateriaal.nl/dataroom-caribisch-nederland) | AHN.nl | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `nlcaribischb` | [Actueel Hoogtebestand Nederland, St. Eustatius, 0.5 m](https://www.beeldmateriaal.nl/dataroom-caribisch-nederland) | AHN.nl | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `nlcaribischc` | [Actueel Hoogtebestand Nederland, Bonaire, 0.5 m](https://www.beeldmateriaal.nl/dataroom-caribisch-nederland) | AHN.nl | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `no` | [Terrengmodellar (DTM)](https://www.kartverket.no/api-og-data/terrengdata) | Kartverket | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `nosvalbard` | [Terrengmodell Svalbard (S0 Terrengmodell)](https://data.npolar.no/dataset/dce53a47-c726-4845-85c3-a65b46fe2fea) | Norwegian Polar Institute | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 20 |
| `nz` | [New Zealand LiDAR 1m DEM](https://www.linz.govt.nz/products-services/data/types-linz-data/elevation-data/access-elevation-data) | Toitū Te Whenua Land Information New Zealand | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `pl1` | [Numeryczny Model Terenu 1 m](https://www.geoportal.gov.pl/) | Head Office of Geodesy and Cartography (GUGiK), National Geodetic and Cartographic Resource (PZGiK), Poland | [Open Government Data (Art. 40a. geod. i kartogr.)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/pl1/LICENSE.pdf) | 1 |
| `pl5` | [Numeryczny Model Terenu 5 m](https://www.geoportal.gov.pl/) | Head Office of Geodesy and Cartography (GUGiK), National Geodetic and Cartographic Resource (PZGiK), Poland | [Open Government Data (Art. 40a. geod. i kartogr.)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/pl5/LICENSE.pdf) | 5 |
| `pt` | [Digital Elevation Models of mainland Portugal](https://cdd.dgterritorio.gov.pt/dgt-fe/catalogos/colecoes?filter=LiDAR+-+Modelos+Digitais+do+Relevo&language=en) | Direção-Geral do Território | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 0.5 |
| `ptmadeira` | [Modelo Digital do Terreno (MDT) da Ilha da Madeira](https://catalogo-irig.madeira.gov.pt/geonetwork/srv/eng/catalog.search;jsessionid=38D04EB2937EF1FCD8FDC9E697BF4B3A#/metadata/74238358-6eee-45e1-a8fa-3a518321d4ba) | Instituto Geográfico Portugês | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 10 |
| `ro` | [LAKI II MNT 0.5m](https://geoportal.ancpi.ro/portal/apps/webappviewer/index.html?id=3f34ee5af71c400396dda574f0d53274) | www.geoportal.gov.ro | [Romanian Open Government License v1.0 (OGL-ROU-1.0)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ro/LICENSE.pdf) | 0.5 |
| `rw` | [Rwanda 10m Digital Elevation Model](https://github.com/WASAC/rwanda-dem) | the National Land Authority (NLA), Water and Sanitation Corporation (WASAC) Ltd., Rwanda through UNDP, EMD, and windPRO | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 10 |
| `se` | [Markhöjdmodell Nedladdning](https://www.lantmateriet.se/sv/geodata/vara-produkter/produktlista/markhojdmodell-nedladdning/) | Lantmäteriet | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 1 |
| `si` | [DMR - digitalni model reliefa](http://www.evode.gov.si/index.php?id=87) | Slovenian Environment Agency (ARSO) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `sk` | [DMR v 5.0](https://geoportal.gov.sk/gallery/datasets/detail/c310bf1e-68a0-43b9-9955-c7dad13a93aa?csrt=4917832570778447195) | ÚGKK SR | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 1 |
| `swissalti3d` | [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) | Federal Office of Topography swisstopo | [Open Government Data](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/swissalti3d/LICENSE.pdf) | 0.5 |
| `tinitaly` | [TINITALY, a digital elevation model of Italy with a 10 meters cell size (Version 1.1)](https://tinitaly.pi.ingv.it/Download_Area1_1.html) | Istituto Nazionale di Geofisica e Vulcanologia (INGV) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 10 |
| `ukengland` | [LIDAR Composite Digital Terrain Model (DTM) - 1m](https://environment.data.gov.uk/dataset/13787b9a-26a4-4775-8523-806d13af58fc) | © Environment Agency | [Open Government Licence](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ukengland/LICENSE.pdf) | 1 |
| `ukscotland` | [LiDAR for Scotland Phase 1 - DTM](https://www.spatialdata.gov.scot/geonetwork/srv/eng/catalog.search#/metadata/40017f89-2857-49cb-a913-e0784f250769) | Scottish Government | [Open Government Licence](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ukscotland/LICENSE.pdf) | 1 |
| `ukwales` | [Wales DTM 1m](https://datamap.gov.wales/maps/lidar-data-download/) | Welsh Government and NRW | [Open Government License](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ukwales/LICENSE.pdf) | 1 |
| `us1aa` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1aa/LICENSE.pdf) | 1 |
| `us1ba` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ba/LICENSE.pdf) | 1 |
| `us1ca` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ca/LICENSE.pdf) | 1 |
| `us1cb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1cb/LICENSE.pdf) | 1 |
| `us1cc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1cc/LICENSE.pdf) | 1 |
| `us1da` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1da/LICENSE.pdf) | 1 |
| `us1db` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1db/LICENSE.pdf) | 1 |
| `us1dc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1dc/LICENSE.pdf) | 1 |
| `us1ea` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ea/LICENSE.pdf) | 1 |
| `us1eb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1eb/LICENSE.pdf) | 1 |
| `us1ec` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ec/LICENSE.pdf) | 1 |
| `us1fa` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1fa/LICENSE.pdf) | 1 |
| `us1fb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1fb/LICENSE.pdf) | 1 |
| `us1fc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1fc/LICENSE.pdf) | 1 |
| `us1ga` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ga/LICENSE.pdf) | 1 |
| `us1gb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1gb/LICENSE.pdf) | 1 |
| `us1gc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1gc/LICENSE.pdf) | 1 |
| `us1ha` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ha/LICENSE.pdf) | 1 |
| `us1hb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1hb/LICENSE.pdf) | 1 |
| `us1hc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1hc/LICENSE.pdf) | 1 |
| `us1ia` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ia/LICENSE.pdf) | 1 |
| `us1ib` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ib/LICENSE.pdf) | 1 |
| `us1ic` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ic/LICENSE.pdf) | 1 |
| `us1ja` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ja/LICENSE.pdf) | 1 |
| `us1jb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1jb/LICENSE.pdf) | 1 |
| `us1jc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1jc/LICENSE.pdf) | 1 |
| `us1ka` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ka/LICENSE.pdf) | 1 |
| `us1kb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1kb/LICENSE.pdf) | 1 |
| `us1kc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1kc/LICENSE.pdf) | 1 |
| `us1la` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1la/LICENSE.pdf) | 1 |
| `us1lb` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1lb/LICENSE.pdf) | 1 |
| `us1lc` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1lc/LICENSE.pdf) | 1 |
| `us1ma` | [1 meter Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/543e6b86e4b0fd76af69cf4c) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/us1ma/LICENSE.pdf) | 1 |
| `usgs3dep13` | [1/3rd arc-second Digital Elevation Models (DEMs) - USGS National Map 3DEP Downloadable Data Collection](https://www.sciencebase.gov/catalog/item/4f70aa9fe4b058caae3f8de5) | U.S. Geological Survey | [Public Domain (U.S. Government Work)](https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/usgs3dep13/LICENSE.pdf) | 10 |
<!-- /terrain-credits.ts -->

The routing graph's elevation (`data/valhalla-elevation`, SRTM Skadi tiles) is separate from this: the
build host only, the heights are built into the graph (ADR 0017).

## On the server

The places service reads ground heights from the same archive for the weather card's
station choice, the transit service for the climb of a hiking Stage
(`packages/shared/src/terrain`: its own lossless WebP decoder and PMTiles reader, ~10 ms CPU
for a whole tile, a lookup decodes down to its row and further down at least twice as far as
before; the last 16 tiles kept; ADR 0017).
