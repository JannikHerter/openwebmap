# Aerial imagery ("Satellite" layer)

The satellite layer shows **open orthophotos** from mapping agencies and individually
reviewed drone surveys. The browser never contacts them: it loads
`/api/places/v1/imagery/{z}/{x}/{y}` from our places service (ADR 0008), which picks the
publisher whose area contains the tile, fetches it from their WMTS, WMS or XYZ service and caches it.

Code: `apps/places/src/imagery.ts` (source list, tile → source, URL building),
`apps/places/src/imagery-cache.ts` (disk cache), `apps/places/src/imagery-queue.ts` (the queue
and rate limits per publisher), `apps/places/src/jpeg-crop.ts` (cuts an image of several tiles),
`apps/web/src/map/style.ts` (hybrid style), `apps/web/src/ui/LayersPanel.tsx` (picker, credit line).
Zoom 11–19 shows the orthophotos (see Sources), zoom 5–10 the Sentinel-2 mosaics
(next section).

## Further out: Sentinel-2 (zoom 5–10)

Below zoom 11 the main source is the **Federal Agency for
Cartography and Geodesy's (BKG) Sen2Europe**, a cloud-free mosaic of Europe from Copernicus
Sentinel-2 (10 m), colour-matched across all borders (`OVERVIEW_SOURCE`, id `eu-s2`).

- Service: WMS `sgx.geodatenzentrum.de/wms_sen2europe`, layer `rgb`, EPSG:3857, JPEG
  ([product page](https://gdz.bkg.bund.de/index.php/default/wms-europamosaik-aus-sentinel-2-daten-wms-sen2europe.html)).
- Licence: free of charge under the
  [Copernicus Sentinel data legal notice](https://sgx.geodatenzentrum.de/web_public/gdz/lizenz/deu/sentinel_data_legal_notice_deu.pdf)
  (EU law: free, full and open access, reproduction and distribution included), checked
  2026-12-10 on the capabilities (`Fees`, no access constraints) and the
  [product documentation](https://sgx.geodatenzentrum.de/web_public/gdz/dokumentation/eng/sen2europe_eng.pdf).
  The capabilities link the notice with a capital `S` (404); the lowercase file works.
  Required source note: "European Union, contains modified Copernicus Sentinel data (current
  year)" ("Europäische Union, enthält veränderte Copernicus Sentinel-Daten (aktuelles Jahr)").
- At tile zooms 6–11 (map zoom 5 to 10.5), the overview has its own bounds. Basing them
  on the available orthophotos cut off Iceland, northern Norway, Sweden and Finland, and
  Cyprus even though the mosaic has them. Below map zoom 5 the normal map shows.
- Checked 2026-12-26 with a single GetMap of Europe and 256 px tiles at z10. Reykjavík,
  Tromsø, North Cape, Kiruna, Rovaniemi, Nicosia, Chișinău and Bucharest each gave detailed
  images. Ankara and Van each gave 913 bytes of solid blue. We bound requests to 26° W–32° E,
  33–72° N, plus Cyprus to 35° E, 34–36° N. This is a request limit, not a coverage guarantee.
  The mosaic ends in steps around the Aegean and includes only parts of Türkiye.
- The usual JPEG fills gaps at sea with the mosaic's own sea colour (`BGCOLOR=0x1C404E`).
  For tiles reaching south of 38° N (North Africa), or east of 25° E and south of 43° N
  (Türkiye), use transparent PNG so a gap over land shows the map. This costs more
  (İstanbul z9, 101 kB), but even the WMS's mixed
  JPEG/PNG format gave opaque JPEGs over **partly** covered tiles there and at Cyprus z6.
- Credit: the apps send `tilted=1` with `/v1/imagery/sources` when the map is pitched or a
  globe below zoom 12 (MapLibre's globe is flat from there). MapLibre then draws lower-zoom tiles towards the horizon and higher ones towards
  the camera, so the overview is named at any zoom and the photos from a few zooms further
  out. Flat views name only what their tile zoom shows. The map's attribution carries the source note with the year at all
  times (`attrImagery`; on Android in the map credits), for moments the credit line misses: tiles still loading from a zoom
  before, older app builds. The credit is looked up while a live location is followed as well: the
  photos' tiles tell the places service the area anyway.
- Why not the orthophotos further out: a zoom-8 tile spans several states, so every border
  would show white where one state's photos end, and some services draw nothing that far
  out (Mecklenburg-Vorpommern below zoom 11, Thüringen below 9, Bayern below 7).
- With a past year picked (NL history), the tiles further out are this overview as well,
  everywhere it covers.
- Tile zoom 11 showed photos before this overview: the apps' tile URLs now carry `?v=11` (web history `?v=6`), so
  browsers don't keep showing photos they cached (for up to 7 days, history 30). Bump it
  whenever what a tile URL returns changes.

### Türkiye, Armenia and Georgia

The [ESA WorldCover annual composite](https://esa-worldcover.org/en/data-access) fills the
gaps in BKG along the Aegean and farther east. It is the **2021 median true-colour image**,
so recent changes on the ground will be missing. The overview and the
[tilted map](#ground-colours-in-3d) use it. At tile
zooms 8–11, we request tiles that touch the Türkiye box (26–45° E, 35.8–42.2° N) or
the [shared OSM outlines](../../packages/shared/src/countries.ts) of Armenia or Georgia.
The whole tile shows even where its centre is across a border. Where the mosaics overlap,
both are transparent PNGs and BKG goes on top.
Colours can change at the seam and a few missing pixels show the map beneath.
On 2026-12-27 BKG had no pixels over İzmir or Ankara at z10 and filled the Istanbul tile.
The composite also covers Van. The year picker uses the same overview.

On 2026-12-28 the WMTS returned detailed 256 px images at Goris (10/643/389),
Telavi (10/641/380) and Mestia (10/633/376). Checks at the eastern tips of Armenia and
Georgia and the northern edge of Georgia returned imagery at all four tile zooms.
The tiles either side of the old request limit at 10/640–641/385 and 10/633/378–379
had no transparent pixels. The coast near Batumi and a few mountain pixels at Mestia
were partly transparent.

[Terrascope](https://docs.terrascope.be/Developers/WebServices/OGC/WMTSv2.html) serves the
true-colour layer directly. Its EPSG:3857 WMTS starts at 8. At 6 and 7 the separate WMS
timed out over Ankara or showed seams, so those levels keep BKG alone with transparency over Türkiye. The WMTS takes
the date even though the layer has one year. Its KVP endpoint worked, the advertised
REST template returned HTTP 400. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
allows caching, modification and commercial redistribution. The credit below includes
ESA's requested source note for maps. [Terrascope's terms](https://terrascope.be/en/terms-use)
allow use for any lawful purpose provided it does not harm other users or overload the service.
The three countries share one queue and cache, with at most three concurrent requests
and four per second on average.

## Ground colours in 3D

The [tilted web map](../map-style.md#tilted-map) requests the current imagery
with `&ground=1` at tile zooms 15–17. The places service uses the same upstream
tiles, publisher queues, border handling and cache limits as the Satellite layer.
Where no photo source covers the tile it crops the Sentinel-2 mosaic from zoom 14.
At 17 up to 64 tiles share one upstream request. This does not extend the area
where the Satellite layer offers detailed photos.

`ground.ts` averages 2×2 pixels and groups similar colours into a palette.
The usual result is a 128×128 PNG. Empty pixels stay transparent. A slightly
lower alpha on the mosaic tells the renderer that the source cannot distinguish
individual roofs and trees. A photo the reducer cannot decode, such as a
progressive JPEG, can pass through unchanged. The derived tiles have their own
cache keys, separate from the full-size images. The on-screen and print credits
ask `imagery/sources` for the same coverage with `ground=1`.

## Sources

The states and the first countries were checked 2026-11-20 on the publisher's metadata (WMS/WMTS capabilities `Fees` /
`AccessConstraints`, dataset catalogue). "Attribution" is the source note the map shows while
the source is in view (`{year}` = current year, as some publishers ask for the year the data
was obtained). Resolution is the nominal ground resolution; we request 256 px tiles in
EPSG:3857 up to z19 (~0.2 m/px here) and the app overzooms beyond.

| id | Area | Publisher | Service | Licence | Attribution | Resolution |
|---|---|---|---|---|---|---|
| `nl` | Netherlands | Beeldmateriaal Nederland / PDOK (Kadaster) | WMTS `service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0`, layer `Actueel_orthoHR`, EPSG:3857 | CC BY 4.0 ([PDOK](https://www.pdok.nl/introductie/-/article/pdok-luchtfoto-rgb-open-)) | Luchtfoto: Beeldmateriaal Nederland / PDOK (CC BY 4.0) | 8 cm |
| `be-vlg` | Flanders + Brussels | Digitaal Vlaanderen | WMTS `geo.api.vlaanderen.be/OMWRGBMRVL/wmts`, `omwrgbmrvl`, `GoogleMapsVL` (PNG only) | [Modellicentie gratis hergebruik v1.0](https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0) (dataset metadata) | Bron: Luchtopnamen Digitaal Vlaanderen | 25 cm, winter flights |
| `be-wal` | Wallonia | Service public de Wallonie (SPW) | WMS `geoservices.wallonie.be/arcgis/services/IMAGERIE/ORTHO_LAST/MapServer/WMSServer`, layer `0` | CC BY 4.0 (Metawal record dfc9f3a2-…); service terms: no disproportionate use | Orthophotos: Service public de Wallonie (SPW) (CC BY 4.0) | ~25 cm |
| `at` | Austria | basemap.at (Austrian federal states and Vienna) | WMTS `mapsneu.wien.gv.at/basemap/bmaporthofoto30cm`, `google3857` (REST path row before column) | CC BY 4.0 ([basemap.at terms](https://basemap.at/en/), checked 2026-12-10) | Datenquelle: basemap.at (CC BY 4.0) | 29 cm, 15 cm in parts |
| `ch` | Switzerland + Liechtenstein | swisstopo | WMTS `wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage`, `3857` | Free OGD ([FSDI terms](https://www.geo.admin.ch/en/general-terms-of-use-fsdi): no registration, fair use, e.g. web apps with ~20,000 users a day; checked 2026-12-10) | © Data: swisstopo (SWISSIMAGE), includes material © (2016-2018) Planet (asked for: "Includes material © (2016-2018) Planet. All rights reserved"; the centres of the 20 largest lakes) | 10 cm (lowlands), 25 cm (Alps) |
| `lu` | Luxembourg | Administration du cadastre et de la topographie (ACT) | WMTS `wmts1.geoportail.lu/opendata/wmts/ortho_latest/GLOBAL_WEBMERCATOR_4_V3` | CC0 ([data.public.lu, édition été 2025](https://data.public.lu/fr/datasets/orthophoto-officielle-du-grand-duche-de-luxembourg-edition-ete-2025/)) | Orthophoto: ACT Luxembourg (CC0) | 20 cm |
| `de-be` | Berlin | Geoportal Berlin | WMS `gdi.berlin.de/services/wms/truedop_2024`, `truedop_2024` | dl-de/zero-2-0 | Geoportal Berlin / TrueDOP 2024 (dl-de/zero-2-0) | 20 cm |
| `de-hb` | Bremen | Landesamt GeoInformation Bremen | WMS `geodienste.bremen.de/wms_dop20_2023`, `DOP20_2023_HB,DOP20_2023_BHV` | CC BY (Fees: "Creative Commons Namensnennung (CC-BY)") | Landesamt GeoInformation Bremen (CC BY 4.0) | 20 cm |
| `de-hh` | Hamburg | LGV Hamburg | WMS `geodienste.hamburg.de/wms_dop_zeitreihe_unbelaubt`, `dop_zeitreihe_unbelaubt`, default year (see below) | dl-de/by-2-0 (confirmed by LGV, 2026-12-08) | Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung (LGV); dl-de/by-2-0 | 20–30 cm, leaf-off flights |
| `de-nw` | Nordrhein-Westfalen | Geobasis NRW | WMS `www.wms.nrw.de/geobasis/wms_nw_dop`, `nw_dop_rgb` | dl-de/zero-2-0 | Land NRW ({year}), dl-de/zero-2-0 | 10–20 cm |
| `de-ni` | Niedersachsen | LGLN | WMS `opendata.lgln.niedersachsen.de/doorman/noauth/dop_wms`, `ni_dop20` | CC BY 4.0 | LGLN ({year}), CC BY 4.0 | 20 cm |
| `de-sh` | Schleswig-Holstein | LVermGeo SH | WMS `dienste.gdi-sh.de/WMS_SH_DOP20col_OpenGBD`, `sh_dop20_rgb` | CC BY 4.0 | © GeoBasis-DE/LVermGeo SH/CC BY 4.0 | 20 cm |
| `de-mv` | Mecklenburg-Vorpommern | LAiV M-V | WMS `www.geodaten-mv.de/dienste/adv_dop`, `mv_dop` | free, with visible source note (AccessConstraints) | © GeoBasis-DE/M-V {year} | 20 cm (tiles carry a small watermark) |
| `de-bb` | Brandenburg | LGB | WMS `isk.geobasis-bb.de/mapproxy/dop20c/service/wms`, `bebb_dop20c` | dl-de/by-2-0 | © GeoBasis-DE/LGB, dl-de/by-2-0 | 20 cm |
| `de-st` | Sachsen-Anhalt | LVermGeo ST | WMS `www.geodatenportal.sachsen-anhalt.de/wss/service/ST_LVermGeo_DOP_WMS_OpenData/guest`, `lsa_lvermgeo_dop20_2` | dl-de/by-2-0 ([open data page](https://www.lvermgeo.sachsen-anhalt.de/de/gdp-open-data.html)) | © GeoBasis-DE / LVermGeo ST, dl-de/by-2-0 | 20 cm |
| `de-sn` | Sachsen | GeoSN | WMS `geodienste.sachsen.de/wms_geosn_dop-rgb/guest`, `sn_dop_020` | dl-de/by-2-0 ([GeoSN terms](https://geoportal.sachsen.de/nutzungsbedingungen.html)) | Quelle: GeoSN, dl-de/by-2-0 | 20 cm |
| `de-th` | Thüringen | GDI-Th / TLBG | WMS `www.geoproxy.geoportal-th.de/geoproxy/services/DOP`, `th_dop` | CC BY 4.0 | © GDI-Th (CC BY 4.0) | 20 cm |
| `de-he` | Hessen | HVBG | WMS `www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows`, `he_dop_rgb` | free use without conditions (§ 24 HVGG); a source note must mention changes (§ 18) | HVBG Hessen (Daten bearbeitet) | 20 cm |
| `de-rp` | Rheinland-Pfalz | LVermGeo RP | WMS `geo4.service24.rlp.de/wms/rp_dop20.fcgi`, `rp_dop20` | dl-de/by-2-0 | ©GeoBasis-DE / LVermGeoRP ({year}), dl-de/by-2-0, www.lvermgeo.rlp.de | 20 cm |
| `de-sl` | Saarland | LVGL Saarland | WMS `geoportal.saarland.de/freewms/dop2025`, `sl_dop20_rgb` | [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0), [ATKIS DOP 2025](https://registry.gdi-de.org/id/de.sl/f808a27f-16c5-40a2-bd0d-9ff49fdb0a35) | © GeoBasis DE/LVGL-SL ({year}), DOP 2025 (bearbeitet), dl-de/by-2-0 | 20 cm |
| `de-bw` | Baden-Württemberg | LGL-BW | WMS `owsproxy.lgl-bw.de/owsproxy/ows/WMS_LGL-BW_HIST_DOP_2020-2029`, `2023,2024,2025` (see below) | dl-de/by-2-0 | LGL-BW ({year}) dl-de/by-2-0, www.lgl-bw.de | 20 cm |
| `de-by` | Bayern | Bayerische Vermessungsverwaltung | WMS `geoservices.bayern.de/od/wms/dop/v1/dop40`, `by_dop40c` | CC BY 4.0 ([terms](https://www.geodaten.bayern.de/odd/m/3/html/nutzungsbedingungen.html)) | Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0) | 40 cm (open DOP40; DOP20 is not open) |
| `cz` | Czechia | ČÚZK | WMS `ags.cuzk.gov.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer`, `0` | CC BY 4.0 (see below) | Ortofoto: © ČÚZK, 2026 (CC BY 4.0) | 12.5–20 cm |
| `pl` | Poland | Główny Urząd Geodezji i Kartografii | WMTS `mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution`, `ORTOFOTOMAPA`, EPSG:3857 | [Regulamin Geoportalu § 3](https://www.geoportal.gov.pl/pl/o-geoportalu/regulamin/) | Ortofotomapa: Główny Urząd Geodezji i Kartografii (GUGiK), {year} (tiled) | varies, standard >10 cm |
| `sk-2025` (off) | Slovakia | GKÚ Bratislava, NLC | WMS `zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get`, layer `1` | [CC BY 4.0](https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html) | Ortofotomozaika SR © GKÚ Bratislava, NLC (2023–2025, tiled, CC BY 4.0) | 15 cm |
| `si` | Slovenia | Geodetska uprava (GURS) | WMS `ipi.eprostor.gov.si/wms-si-gurs-dts/wms`, `SI.GURS.ZPDZ:DOF025_3857` | CC BY 4.0 (see below) | Surveying and Mapping Authority of the Republic of Slovenia, orthophoto 2023–2025 (tiled, CC BY 4.0) | 25 cm |
| `ee` | Estonia | Land and Spatial Development Board (Maa- ja Ruumiamet) | WMS `inspire.geoportaal.ee/geoserver/OI_ortofoto/wms`, `OI.OrthoimageCoverage` (its other WMS, `kaart.maaamet.ee`, refuses EPSG:3857) | Estonian open data licence (see below) | Orthophoto {year}, Republic of Estonia Land and Spatial Development Board (Estonian open data licence) | 10–40 cm |
| `fo` | Faroe Islands | Umhvørvisstovan, the Faroese Environment Agency | WMS `gis.us.fo/arcgis/services/myndakort/myndakort_fotm/MapServer/WMSServer`, `1` (its newest photos) | its own terms (see below) | Data from the Faroese Environment Agency, Umhvørvisstovan: Myndakort, webservice (Føroyakort terms) | 20–50 cm |
| `fi-hel-2026` | Helsinki | City of Helsinki | WMS `kartta.hel.fi/ws/geoserver/avoindata/wms`, `Ortoilmakuva_2026_5cm` | [CC BY 4.0](https://kartta.hel.fi/avoindata/dokumentit/HKI_wms-avoin-data-kuvaus.pdf) | © Helsingin kaupunki, kaupunkimittauspalvelut 2026 (tiled, CC BY 4.0) | 5 cm |
| `fi-esp-2024` | Espoo | City of Espoo | WMS `kartat.espoo.fi/teklaogcweb/wms.ashx`, `Ortokartta_2024` | [CC BY 4.0](https://www.espoo.fi/fi/paikkatiedon-avoin-data) | © Espoon kaupunki, paikkatieto, Espoon ortokartta 2024 (tiled, CC BY 4.0) | 30 cm |
| `fi-tku-2026` | Turku | City of Turku | WMS `turku.asiointi.fi/TeklaOGCWeb/WMS.ashx`, `Ilmakuva 2026 True ortho` | [CC BY 4.0](https://avoindata.suomi.fi/data/fi/apiset/turun-wms-palvelu) | © Turun kaupunki, Turun ilmakuva 2026 True ortho (tiled, CC BY 4.0) | z19 tested, native resolution unspecified |
| `se-gbg-2025` | Gothenburg | Göteborgs Stad | WMS `opengeodata.goteborg.se/services/ortofoto/wms/v1`, `orto_2025` | [CC0](https://catalog.goteborg.se/store/6/resource/2689) | Ortofoto 2025, Göteborgs Stad (CC0) | 25 cm |
| `is-2025` | Eastern Iceland and Öræfi | Náttúrufræðistofnun | WMS `gis.natt.is/mapcache/web-mercator/wms`, `grunnkort-loftmynd` | [CC BY 4.0](https://gatt.natt.is/geonetwork/srv/api/records/bd0e7245-2f62-4b2a-82c3-3e6e10b7f9ee?language=eng) | Náttúrufræðistofnun 2025, Grunnkort – Loftmynd, 17–22 Aug 2025, Kort.gis.is (tiled, CC BY 4.0) | 25 cm or finer |
| `is-aku-2021` | Akureyri, Iceland | Náttúrufræðistofnun | [OpenAerialMap XYZ](https://api.openaerialmap.org/meta/663a49426049ef00013b842a) | [CC BY 4.0](https://gatt.natt.is/geonetwork/srv/api/records/f2fd04a5-e4f6-4a98-802b-b3b9077dde43?language=eng) | Drone imagery from Náttúrufræðistofnun – Akureyri, 10–30 Aug 2021, Svarmi · Landmælingar Íslands, contributors of Open Imagery Network (tiled, CC BY 4.0) | 15 cm |
| `is-bud-2022` | Búðardalur, Iceland | Náttúrufræðistofnun | [OpenAerialMap XYZ](https://api.openaerialmap.org/meta/6633bbde6049ef00013b8250) | [CC BY 4.0](https://gatt.natt.is/geonetwork/srv/api/records/1f72f031-d911-4514-be4f-43522aa1677d?language=eng) | Drone imagery from Náttúrufræðistofnun – Búðardalur, 1 Jun 2022 · Landmælingar Íslands, contributors of Open Imagery Network (tiled, CC BY 4.0) | 3 cm |
| `is-hol-2022` | Hólmavík, Iceland | Náttúrufræðistofnun | [OpenAerialMap XYZ](https://api.openaerialmap.org/meta/663426676049ef00013b827c) | [CC BY 4.0](https://gatt.natt.is/geonetwork/srv/api/records/e0b4e0b0-7a03-4a52-a336-5f562b725210?language=eng) | Drone imagery from Náttúrufræðistofnun – Hólmavík, 6 Jul 2022 · Landmælingar Íslands, contributors of Open Imagery Network (tiled, CC BY 4.0) | ~3 cm |
| `no-dik-2026` | Dikeveien, Fredrikstad, Norway | Johannes Andersen | [OpenAerialMap XYZ](https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Dikeveien, 19 Jul 2026 · Johannes Andersen, contributors of Open Imagery Network (resampled, CC BY 4.0) | 1.22 m served |
| `hr-2025` | Eastern and southern Croatia | Državna geodetska uprava | [DOF5 WMS](https://geoportal.dgu.hr/services/inspire/orthophoto_2025_2026/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities), `OI.OrthoimageCoverage` | [Otvorena dozvola](https://data.gov.hr/otvorena-dozvola) | Državna geodetska uprava, DOF5 2025/26 (prilagođeno, Otvorena dozvola) | DOF5, 1:5,000 |
| `md-2021` | Southern Moldova | AGCC | WMS `geodata.gov.md/geoserver/ows`, `orthophoto:2021_ortofoto_moldova_sud` | No conditions on access and use (see below) | Ortoimagini Sud 2021, AGCC / S.C. Primul Meridian S.R.L. (tiled) | 20 cm |
| `s2-2021` | Türkiye, Armenia and Georgia overview | ESA WorldCover consortium | WMTS `wmts.terrascope.be`, `esa-worldcover-s2rgbnir-10m-2021-v2_tcc` | [CC BY 4.0](https://esa-worldcover.org/en/data-access) | © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (tiled, CC BY 4.0) | 10 m |
| `it-2024` | Italy: Piemonte, Valle d'Aosta, Lombardia, Veneto, Molise, Calabria | AGEA (Agenzia per le Erogazioni in Agricoltura) | WMTS `geoportale.agea.gov.it/image/rest/services/AgEA/Ortofoto_AgEA_2024/ImageServer/WMTS`, `GoogleMapsCompatible` (row before column), JPEG inside, transparent PNG at the edges, z0–18 | CC BY 4.0 (see below) | Ortofoto 2024: AGEA (tiled, CC BY 4.0) | 20 cm |
| `it-2023` | Italy: Trentino-Alto Adige, Friuli-Venezia Giulia, Emilia-Romagna, Umbria, Lazio with the Vatican, Campania, Basilicata and San Marino | AGEA | the same with `2023` | CC BY 4.0 (see below) | Ortofoto 2023: AGEA (tiled, CC BY 4.0) | 20 cm |
| `it-2022` | Italy: Liguria, Toscana, Marche, Abruzzo, Puglia, Sicilia, Sardegna | AGEA | the same with `2022` | CC BY 4.0 (see below) | Ortofoto 2022: AGEA (tiled, CC BY 4.0) | 20 cm |
| `pt-2025` | Portugal, mainland | Direção-Geral do Território (DGT) | WMS `geo.dgterritorio.gov.pt/wms/ortos2025`, `Ortos2025-RGB` | CC BY 4.0 (see below) | Fonte: Direção-Geral do Território (DGT), Ortofotos 2025 (CC BY 4.0) | 25 cm, flown 2025 |
| `es` | Spain with the Balearics, Ceuta, Melilla and northern Gibraltar | IGN (PNOA) | WMS `www.ign.es/wms-inspire/pnoa-ma`, `OI.OrthoimageCoverage` | CC BY 4.0 (see below) | Obra derivada de PNOA MA (consulta {year}) CC BY 4.0 scne.es | 25–50 cm |
| `fr` | European France with Corsica, Monaco | IGN | WMS `data.geopf.fr/wms-r/wms`, `ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO`, from z19 `ORTHOIMAGERY.ORTHOPHOTOS` | Licence Ouverte 2.0 (see below) | BD ORTHO® © IGN 2026 (Licence Ouverte 2.0) | 20 cm |

### Whole countries: what their licences say

Read 2026-12-23 on the publishers' own pages (Italy, Portugal's 2025 photos and the Faroe Islands 2026-12-25). Each allows copying and passing on (so also our
cache and proxy) with the source named:

- **France**: IGN's record of [BD ORTHO](https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_BD-ORTHO)
  names the "Licence Ouverte / Open License". Its [text (2.0)](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf):
  "Le « Réutilisateur » est libre de réutiliser l'« Information » : de la reproduire, la copier
  […] de la communiquer, la diffuser, la redistribuer, la publier et la transmettre", with the
  source and its date. The [service's terms](https://cartes.gouv.fr/cgu/) allow 40 WMS requests
  a second per IP address (we send at most 10 on average).
- **Spain**: [IGN's conditions of use](https://www.ign.es/resources/licencia/Condiciones_licenciaUso_IGN.pdf):
  "el uso de los productos y servicios de información geográfica del IGN […] conlleva la
  aceptación por el usuario de una licencia CC-BY 4.0".
- **Czechia**: [ČÚZK's conditions](https://cuzk.gov.cz/Predpisy/Podminky-poskytovani-prostor-dat-a-sitovych-sluzeb/Podminky-poskytovani-prostorovych-dat-CUZK.aspx)
  give the "ortofota České republiky" out "bezúplatně na základě licence Creative Commons CC-BY
  4.0", with the right to "kopírovat, distribuovat, šířit"; view services must name the source
  as "ČÚZK, [rok]".
- **Portugal**: DGT's [record of the 2025 photos](https://dados.gov.pt/datasets/ortofotos-25-cm-portugal-continental-2025)
  lists this WMS (whose capabilities say "no conditions apply") and has the licence `cc-by`. Its
  constraints, in the [portal's API](https://dados.gov.pt/api/1/datasets/ortofotos-25-cm-portugal-continental-2025/):
  "Licença de utilização - CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). Em qualquer
  utilização ou divulgação da informação, deve ser atribuída a respetiva autoria à Direção-Geral do
  Território (DGT), através da menção «Fonte: Direção-Geral do Território (DGT)», acompanhada da
  referência à licença CC BY 4.0 e da indicação de eventuais alterações efetuadas à informação."
  The credit has that line. We change nothing in the photos: at the border a tile is put together
  with Spain's. DGT's [open data page](https://www.dgterritorio.gov.pt/dados-abertos)
  says of downloads: "A informação geográfica descarregada do Centro de Dados está sujeita a
  uma licença de utilização CC-BY 4.0, que permite a utilização livre e gratuita dos dados".
- **Faroe Islands**: the agency's [terms](https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english):
  "The Faroese Environment Agency, Umhvørvisstovan, grants a worldwide right to use the data, among
  other things for: copying, distributing and publishing; modifying and combining with othe[r] data;
  commercial and non-commercial use". They prescribe the source line ("Data from the Faroese
  Environment Agency, Umhvørvisstovan:", the dataset, "webservice"), want a copy of or a link to the
  terms with it, and forbid use that looks like the agency's endorsement. "Føroyakort terms" in the
  credit is that link. One more condition (read 2026-12-25): "ensure that "The Faroese Environment
  Agency, Umhvørvisstovan" appears on the front page of the service, if other sources are also
  mentioned on the front page". Our front page is the map: while it shows the agency's photos, their
  credit names the agency beside the other publishers in view (the Android app shows credits for 5
  seconds when the satellite map is switched on, then only behind its ⓘ button). The
  [legal notice](../../apps/web/public/legal-notice.html), in all six languages, always names it,
  with the source line and the link to the terms. With the satellite map off, the map's own credits
  don't name it (they do name OpenStreetMap, among others): we read the condition as being about the
  data that is shown.
- **Italy**: the [legal notes](https://geoportale.agea.gov.it/legal-notes) of AGEA's portal (it needs
  JavaScript; read in a browser 2026-12-25): "Le ortofoto RGB, in formato GeoTiff, scaricabili dal
  GeoPortale AgEA sono messe a disposizione per il riutilizzo alle condizioni della licenza Creative
  Commons BY 4.0." That is about the files to download. The tile services show the same photos, and
  AGEA's records for them name the same licence: those of
  [2022](https://data.europa.eu/data/datasets/agea-oi-ortoimmagini-m004),
  [2023](https://data.europa.eu/data/datasets/agea-oi-ortoimmagini-m005) and
  [2024](https://data.europa.eu/data/datasets/agea-oi-ortoimmagini-m006) in the European data portal (from Italy's
  catalogue RNDT, issued 2026-09-25) name the licence
  "http://publications.europa.eu/resource/authority/licence/CC_BY_4_0" and "noLimitations" on access.
- **Estonia**: the [open data licence](https://geoportaal.maaruum.ee/opendata-licence): "The
  licensee may produce derivatives of data, adapt and combine data […], use the data for
  commercial or non-commercial purposes and redistribute data", naming licensor, title, date
  and licence; the [orthophoto page](https://geoportaal.maaruum.ee/eng/Spatial-Data/Orthophotos-p309.html)
  puts the photos under it.
- **Slovenia**: GURS' [general terms](https://www.e-prostor.gov.si/fileadmin/struktura/EGP/General_terms.pdf)
  (Creative Commons 4.0): "any user is allowed to use the data […] for commercial and
  non-commercial purposes, provided they indicates the data source. It is allowed to share and
  adapt the data." The [current edition](https://www.e-prostor.gov.si/podrocja/drzavni-topografski-sistem/daljinsko-zaznavanje/)
  spans 2023–2025. Credit those years until the next edition. On 28 December 2026 the
  WMS answered 25 of 25 sample requests after outages on 23 and 27 December.
- **Poland**: only the [standard WMTS](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&REQUEST=GetCapabilities).
  Its linked service and dataset records explicitly say no conditions apply. The
  portal terms require the source. The credit names GUGiK, gives the access year and
  flags tiling. The standard WMS and high-resolution WMTS exclude harvesting.
  See [the licence review](../research/2026-12-licences-imagery.md#poland) before any switch.
  The WMTS labels even transparent PNGs as JPEG. The cache checks the signature
  before choosing the extension and decoder and [clears black padding](#collars)
  from border tiles in both formats. Both Poland and Slovenia use at most
  three concurrent requests and four per second on average, with no batching.

France and Czechia ask for the year of the data, not of today: 2026 is IGN's last revision
(2026-12-21) and ČÚZK's current flights (2025–2026). Raise it in `IMAGERY_SOURCES` when they
publish new photos.

A country we don't serve yet stays harmless: the apps ask for satellite tiles only inside the
served region plus 1° (the source's `bounds`), so its photos appear when `scripts/data/regions.sh`
grows. Estonia's service is slow at times (a border tile took up to 11 s).

### Partial surveys

Checked 2026-12-27. Each new service has at most three requests in flight, four per
second on average and no batching. The photos stay in the shared bounded disk cache.
The maps credit the survey year even when a newer edition is on sale elsewhere.

- **Helsinki**. The city's [open WMS list](https://kartta.hel.fi/avoindata/dokumentit/Aineistolista_wms_avoindata.html)
  names the [14–17 April 2026 survey](https://kartta.hel.fi/paikkatietohakemisto/metadata?id=690).
  The open service has its own licence, separate from custom orders. The photos cover land
  and part of the sea. Some of the transparent PNG contains opaque black padding, cleared as in Spain.
- **Espoo** (checked 2026-12-28). The [city's open inventory](https://www.espoo.fi/fi/paikkatiedon-avoin-data)
  gives the 22 May–23 June 2024 dates and 30 cm resolution. Those match
  [`Ortokartta_2024`](https://kartat.espoo.fi/teklaogcweb/wms.ashx?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities).
  The rolling layer already serves 2026 and the 5 cm layer requires permission. The
  [service terms](https://admin.espoo.fi/sites/default/files/2026-11/Paikkatieto%20WMS-ja_WFS-rajapintakuvaukset.pdf)
  keep open datasets under their CC licence. Credit the city, dataset and date. We crop
  z18 for z19 and keep Helsinki's newer photos on top where the surveys overlap.
- **Turku** (checked 2026-12-28). The city's [service metadata](https://www.paikkatietohakemisto.fi/geonetwork/srv/api/records/06ade9f0-7a81-48dd-95cf-daffa000ee3d/formatters/xml)
  grants CC BY 4.0 for the WMS and lists aerial imagery among its examples. Its endpoint
  redirects to the [live WMS](https://turku.asiointi.fi/TeklaOGCWeb/WMS.ashx?SERVICE=WMS&REQUEST=GetCapabilities)
  listing the 2026 true ortho. The [city guide, p. 3](https://www.turku.fi/sites/default/files/document/qgis-ohje-avoimet-paikkatietorajapinnat.pdf#page=3)
  explicitly includes aerial photographs from different years in this free service, without
  login or contract. Both cities' WMS declare no fees or access constraints. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
  allows commercial use, caching, adaptation and redistribution with attribution. Both apps
  link the surveys and licence and mark the tiling.
- **Gothenburg**. The [city WMS](https://opengeodata.goteborg.se/services/ortofoto/wms/v1?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities)
  is CC0. We pin 2025. The western islands are only partly covered. Here and for Iceland’s 2025 survey we
  stop upstream at z18 (about 32 and 25 cm per pixel respectively) and crop for z19.
- **Iceland**. All 17,211 records in the [download index](https://gis.natt.is/geoserver/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=loftmyndir:grunnkort_loftmynd_nidurhal&propertyName=dags&outputFormat=csv)
  date from 17, 20, 21 or 22 August 2025. The [open data terms](https://www.natt.is/en/resources/open-data)
  apply. The WMS accepts 1.3.0 and sends PNG even for a JPEG request. Check the index, credit
  and footprint again when the rolling layer grows, and change the cache id.
- **Iceland’s drone flights** (checked 2026-12-28). The three institute records in the table
  each link their own OpenAerialMap upload and specify the required source line and
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The grant covers commercial use,
  server and client copies, processing, redistribution and print. Follow the
  [institute’s attribution rules](https://www.natt.is/en/resources/open-data) and
  [OpenAerialMap terms](https://openaerialmap.org/legal/). Credit Svarmi for Akureyri’s public
  15 cm product and the uploader Landmælingar Íslands and Open Imagery Network contributors
  on all three. The dates are flight dates. The map stops at z19 (about 12 cm per pixel here).
  The [drone WMS](https://gatt.natt.is/geonetwork/srv/api/records/5b03d33a-8b31-4f01-9b34-e9c64f8d8133?language=eng)
  combines five surveys without a date selector. To keep the dates and rights tied to the
  actual images, use only the three pinned XYZ paths from the mirror records (`properties.tms`).
  They redirect to HOT’s tile service. The separate `/wmts` capability URLs returned 503.
  Leave the newer `is-2025` above them. All four share three slots and four requests per
  second on average. Fetch on demand only, keeping licensed copies in the usual bounded cache.
  Before changing a raster, recheck both records, dates and grants, retrace and change its cache id.

  Run `python3 scripts/data/imagery-coverage-wms.py --drones <directory>` with rasterio and
  shapely 2. For Iceland a fresh directory saves the metadata and nine z12 tiles. The masks include two
  overview pixels of margin clipped to the rotated raster footprints. Even inside the bounding
  box a corner can return 404 (Búðardalur 19/230465/136038). Trace edges in the native
  projection before transforming to WGS84 (Akureyri 19/235797/134215). Skip the usual 550 m
  extension. The tiles themselves supply the exact edges, including
  holes. At 17/57642/33495 in Hólmavík the PNG had 2,548 transparent pixels. In Akureyri
  17/58949/33515 was a full JPEG and 14/7364/4194 was entirely transparent.
- **Norway** (checked 2026-12-28). The [Dikeveien record](https://api.openaerialmap.org/meta/6a5d486cac94857a6f4ad028)
  names Johannes Andersen as both contributor and provider. It records a DJI Matrice 4E
  flight on 19 July 2026 and upload that evening. [OpenAerialMap’s terms](https://openaerialmap.org/legal/)
  authorise CC BY 4.0 licensing with Open Imagery Network credit. This covers commercial
  redistribution, processing and print. The [NSM map](https://registrering.sensor.nsm.cloudgis.no/)
  showed no restriction intersecting the raster. [Road works](https://bypakkenedreglomma.no/arbeid-i-dikeveien/)
  were under way that summer.

  Only the reviewed XYZ raster is enabled. Cap requests at z16 (about 1.22 m per pixel here)
  and cut those tiles for z17–19. The original is 2.74 cm. No faces or plates were readable
  in the z16 tiles. The `--drones` script above checks the z12 outline against z16 alpha
  and keeps only z19 crops with photos. The 57 upstream tiles across z12–16 share Iceland’s
  request budget. Respect the one-hour public cache lifetime including CDN age, disk and
  client time. Refetch on expiry and never serve stale. Repeat the rights, privacy and mask
  checks and change the cache id before replacing the survey.
- **Croatia**. The [agency](https://geoportal.dgu.hr/cms/podaci-i-servisi/) lists a separate
  anonymous service. Its capabilities explicitly apply the [open licence](https://narodne-novine.nn.hr/clanci/sluzbeni/full/2017_07_67_1577.html)
  to both data and service. It allows commercial redistribution and changes. The credit links the
  survey and licence and marks processing. The 2025/26 layer currently contains the 2025 flight
  over about half the country. Osijek and Split showed photographs, Zagreb was transparent.
- **Moldova**. Both the [April 2021 dataset](https://geoportalinds.gov.md/geonetwork/srv/api/records/565c9d43-8d87-4ebc-b885-39fe02e9c384/formatters/xml)
  and its [view service](https://geoportalinds.gov.md/geonetwork/srv/api/records/48697d41-7710-4a58-b975-10a877a1d8ac/formatters/xml)
  explicitly declare `noConditionsApply` for use and `noLimitations` for access. The 2020
  central and newer national satellite datasets say `conditionsUnknown` and are excluded.
- **Gibraltar**. The [PNOA mosaic index](https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.MosaicElement&STYLES=&CRS=EPSG:3857&BBOX=-598008,4314666,-593556,4322660&WIDTH=320&HEIGHT=576&FORMAT=image/png)
  identifies July 2025 at 15 cm in the north. The MA credit dates the service lookup because
  flights vary across Spain. At roughly 36.134° N the photographs end in black padding.
  The southern tip stays on the map.

To refresh these outlines, run `python3 scripts/data/imagery-coverage-wms.py` in a Python
environment with rasterio and shapely 2. Optionally supply a fresh directory to save the eight
PNG responses for a repeat run. The script traces valid image pixels and splits around
larger holes so the proxy can use transparent tiles there. Verify the edges against close-ups
and update ids and dates before publishing a new edition.

### Italy

- **One source per year**, the newest on top. Each year's service has other regions and is transparent
  elsewhere. A new year is a line in `IMAGERY_SOURCES` (`agea`), and its regions leave the older one.
- **Which regions a year has**: the download form on [AGEA's portal](https://geoportale.agea.gov.it/) lists
  them, all 20 in the three years, and the services show the same (both 2026-12-25). Don't go by the records:
  2024's names Puglia instead of Calabria (Puglia is in 2022), 2023's leaves out Emilia-Romagna.
- **Zoom 19**: the services end at 18 and answer HTTP 400 further in. The apps ask up to 19, so
  the places service cuts the quarter out of the zoom-18 tile (`maxZoom`), without loss and without
  enlarging it: a JPEG or PNG of 128 px. The maps stretch a tile of any size over its square. In MapLibre
  GL JS that looked the same as a tile enlarged on the server (mean difference 0.1 %), for 1 ms of CPU
  instead of ~26. Not kept on the disk: the zoom-18 tile is, unless it
  can't be cut (a progressive JPEG): then it is served, but asked for again next time.
- They also answer 400 outside a box around each year's photos. All regions listed here lie inside it.
- **Borders**: the photos of two years overlap, without a gap in the tiles looked at. Towards Switzerland and Austria they end a little beyond the border, by Menton
  they go on for a few kilometres into France, over the French ones in the tiles at the border.
- **San Marino**. AGEA's 2023 service covers the republic even though the portal omits it.
  The surrounding and interior WMTS tiles showed continuous photos at z12–14 and both interior
  samples at z18 had detail. The republic's OSM outline selects the same service through z19.
- The three services share one server, and so one queue and one limit (next section).

### Portugal and the Faroe Islands

- **Portugal**: 2025 replaced 2018 on 2026-12-25. One image of the whole mainland: photos on all but
  15 of its 447,780 pixels, those at the border. Unlike the 2018 photos', the edges have no near-black
  line, so there is no `collar`. The photos go on up to ~8 km into Spain, to the end of their sheets, and lie
  above Spain's as the newer ones.
- **Faroe Islands**: the capabilities don't list EPSG:3857, but the service answers in it. Its photos
  end a little way out at sea. In a transparent PNG every pure white pixel is clear too, so at zoom 14
  some white roofs are specks where the map shows; none closer up (looked at 16–18).

### France

- `ORTHOIMAGERY.ORTHOPHOTOS` has the same photos as `…BDORTHO` (the same bytes at z13, 14 and
  17), but at z12 it draws satellite images abroad and a painted sea, which would cover the
  neighbours. BDORTHO is blurry at z19, where the other one is sharp (`closeUp`).
- Its PNGs aren't transparent beside the photos but solid white (next section). The photos end
  with their 1 km sheets, up to a kilometre or more beyond the border.

### Collars

Some services paint a line of white or black around their photos, even in a transparent PNG:
Saxony and Slovenia white, Spain and Helsinki near-black (Portugal's 2018 photos too).
Where there are no photos, France paints white and Poland paints black, even in JPEGs. At a border that is a line across the map, or hides the neighbour. `collar` in
`IMAGERY_SOURCES` names the colour, and the cache makes it transparent before it stores a border
tile (`png.ts` `clearCollar`, ~20 ms a tile): squares of 8×8 px of exactly that colour, all of
nearly that colour connected to them or to the transparent part, and the outermost 2 px of the
photo, which are blended with it.

Espoo and Turku return PNG even for JPEG requests. Both can leave part of the last row
or column white or transparent, including inside the survey. We request 272 × 272 PNGs
at the same ground resolution and keep the central 256 × 256 pixels. At survey edges we
clear padding before cropping. Espoo can return solid white beyond the photos. Turku
paints black inside the raster and white beyond it, both on tile 12/2299/1179.
The outline generator also excludes the thin grey line between those backgrounds.

Tiles stored before a source got its `collar` keep the line for up to 30 days; deleting
`imagery/<source>/t*` and the files in `imagery/stacked/` with its name brings new ones (Saxony's,
once, after this change is deployed).

White squares are safe to look for: 9 of France's photos of the Mont Blanc's snow, a beach and
Geneva (z13–18) have none, though single rows of near-white pixels run through whole tiles
there. The other sources' edges are clean. What stays: a gap that reaches less than 8 px into a
tile shows as a thin white line at that tile's edge (seen once, at Menton by Italy).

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

### Saarland

The 2025 [WMS capabilities](https://geoportal.saarland.de/freewms/dop2025?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities)
say no fees or access limits. Follow the RGB layer's `MetadataURL` to the
[dataset record](https://geoportal.saarland.de/gdi-sl/csw?SERVICE=CSW&VERSION=2.0.2&REQUEST=GetRecordById&ELEMENTSETNAME=full&OUTPUTSCHEMA=http://www.isotc211.org/2005/gmd&ID=f808a27f-16c5-40a2-bd0d-9ff49fdb0a35)
for the licence and credit. [LVGL](https://www.shop.lvgl.saarland.de/index.php?id=18&option=com_content&view=article)
specifies the year of provision. The credit also names the flight year and flags processing
because we combine tiles at borders. Checked 2026-12-26 on a state-wide image and eight
tiles, including Saarbrücken at z12 and z19, Perl, Homburg and the north. Both the French
and Rheinland-Pfalz edge samples at z12 had transparent pixels outside the sheets.

### Not available (yet)

- **Other countries**, [reviewed 2026-12-28](../research/2026-12-licences-imagery.md) (what would unlock them:
  [licence-requests.md](licence-requests.md)):

  | Country | Why not |
  |---|---|
  | Rest of Croatia | The 2021/22 and 2023/24 services still print a large GEOPORTAL watermark in Zagreb. The older 2019/20 photos are visibly softer. |
  | Lithuania | The [service](https://www.geoportal.lt/arcgis/rest/services/NZT/ORT10LT_2021_2023/MapServer): "Be sutikimo publikuoti duomenis, naudoti paslaugą kitose aplikacijose draudžiama" (not in other applications without consent). The files to download are CC BY 4.0, but we don't host photos |
  | Latvia | [LGIA](https://www.lgia.gov.lv/en/wms-servisi): photos since 2010 only with "authorized access", since 2019 after signing a licence; open without it is 2007–2008 |
  | Slovakia | The [WMS](https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html) is CC BY 4.0. Back after maintenance, but 7 of 14 tile requests timed out on 28 December. Retest with `IMAGERY_ENABLE=sk-2025`. |
  | Norway outside the Dikeveien survey | [Norge digitalt](https://www.geonorge.no/Geodataarbeid/Norge-digitalt/Avtaler-og-maler/Norge-digitalt-lisens/): for its members, not open |
  | Sweden outside Gothenburg | The [national view service](https://geotorget.lantmateriet.se/geodataprodukter/ortofoto-visning-api) requires ordering. No open proxy rights verified. |
  | Ireland | [Tailte Éireann](https://tailte.ie/map-shop/map-licences-and-copyright/) requires permission. OPW publishes separate coastal archives. |
  | United Kingdom | No open photos of the whole country; the Environment Agency's are patches, without a mosaic service |
  | Greece | The [Hellenic Cadastre](https://ktimatologio.gov.gr/citizenwebapp/Orthophotographs_Page.aspx) prohibits commercial use of its viewer and WMS. |
  | Denmark, Finland outside the Helsinki, Espoo and Turku surveys | Open, but only with a (free) API key |

- Over sea and outside every area: no imagery (an empty transparent tile, so the basemap shows; not a 404, which MapLibre would log as an error).

## Proxy behaviour (`apps/places`)

- **Whitelist, not an open proxy**: upstream URLs are built only from the fixed source list;
  the only client input is `z/x/y`. Tiles outside every coverage polygon → empty tile (`x-imagery-source: none`).
- **Tile → source**: the first source whose coverage contains the tile centre. Coverage =
  simplified OSM admin boundaries (`apps/places/src/imagery-coverage.json`, © OpenStreetMap
  contributors, ODbL; ~300 m tolerance, holes dropped — so city states are listed before the
  state around them). The [partial surveys](#partial-surveys) use image pixels instead. The first seven countries' are from
  `scripts/data/build-imagery-coverage.sh`, the others' from
  `scripts/data/imagery-coverage-land.ts`: those are cut at the coast. A border reaches 12
  nautical miles out to sea, where a JPEG tile is white; now a tile at the coast is a border
  tile and the open sea shows the map. Finding a tile's sources in all the outlines (~47,000
  points, 3.5 MB of memory) takes up to 1.1 ms (Paris; measured on a busy PC).
- **Borders** (`tileLayers`): a tile that another publisher's area (plus ~550 m, for the
  simplified outlines) touches gets its photos from every publisher there. Each is asked for
  a PNG that is transparent outside its photos (WMS `FORMAT=image/png&TRANSPARENT=TRUE`;
  every WMS here does that, some with a [collar](#collars)), and the places service stacks them into one
  PNG (`apps/places/src/png.ts`; a city state over the state around it). The cache converts
  Polish JPEGs with black padding to transparent PNGs first. A remaining JPEG fills its
  tile. With nothing above it, it is the tile, else it is decoded
  (`jpeg-decode.ts`, 7 ms) and the others drawn over it (18 ms in all). Without that, the
  tile came from the publisher of its centre only, white where that one has no photos — at
  Ulm/Neu-Ulm (Baden-Württemberg's photos stop exactly at the state border) half the tile.
  At the region's edge the map shows beside the photos instead of white. About 5 % of the
  tiles at zoom 14 are stacked; a stacked tile is a PNG of ~140 KB (a state's JPEG: 10–20
  KB). The Netherlands, Luxembourg, Austria and Switzerland only send JPEG tiles (PDOK's WMS
  too), so a tile whose centre is theirs comes from them alone (NL's photos reach a bit beyond
  the border). In a tile beside it they are left out and the others are stacked, with the map
  in their part: at Basel, France's and Baden-Württemberg's photos. Where three areas meet, the
  order of `IMAGERY_SOURCES` decides who is on top: photos cut at the border before those that
  go on beyond it (Spain, Portugal, France). If a publisher fails, the stacked tile shows the others' photos (browser
  cache 5 minutes); if one is busy, 503 as for any tile.
- **Cache**: `data/places-cache/imagery/<source>/<z>-<x>-<y>.<ext>` on disk (transparent
  PNGs as `t<z>-<x>-<y>.png`, stacked tiles in `stacked/`), TTL 30 days
  (`IMAGERY_TTL_DAYS`). A stale tile is refetched; if the publisher
  fails, the stale copy is served. Browser cache: 7 days.
- **What bounds the cache**: 4 GB (`IMAGERY_CACHE_MAX_MB`) for all publishers together, so more
  countries make it fuller, not larger; when full, tiles leave before their 30 days. Files count
  as the 4 KB blocks they take, so there are at most a million. The service adds up what it
  writes and looks at the files only at startup and when that sum passes the limit (checked
  every 500 writes); then it deletes the oldest down to 90 %, by the hour they were written. It
  keeps no list of files: 5 MB of memory at 100,000 files, where the list it kept before took
  28 MB (measured 2026-12-23; it would have been ~280 MB at a million). On 2026-12-23
  production held 24,000 tiles, 475 MB.
- **Politeness**: per publisher (host or shared group for mirrors) at most 6 parallel requests (`IMAGERY_UPSTREAM_CONCURRENCY`)
  and 10 requests/s on average with bursts of 40 (`IMAGERY_UPSTREAM_RPS`, token bucket);
  a small one less (`limits` in `IMAGERY_SOURCES`: the Faroe Islands 4 parallel, 5 requests/s).
  On a shared host each source leaves two slots free for the others (4 of 6).
  Iceland shares its smaller budget across hosts. A single survey may use all three
  slots so a cold map view can load before the queue expires.
  Requests wait up to 10 s for a slot, then get 503 (also when 200 are waiting) — so a client
  scraping through us can't flood a state WMS. After 5 failures in a row a source is paused
  for a minute, the others of its host go on. Concurrent requests for the same tile share one upstream fetch. Turns go in
  the order the tiles were asked for; a tile may take waiting neighbours along (next section).
- **Dropped tiles**: zooming or panning on, the map aborts the tiles it no longer needs, and
  Caddy passes that on by closing its connection to the service. A tile whose last client has
  gone leaves the queue without using a request of the publisher's budget, so the tiles on the
  screen are next. Once the publisher was asked, the tile is fetched and cached anyway.
- **Privacy**: only our User-Agent (`PLACES_USER_AGENT`) is sent upstream — no client IP,
  cookies, referrer or other headers.
- **Attribution**: `GET /v1/imagery/sources?bbox=w,s,e,n&zoom=z[&tilted=1]` lists the publishers in a
  view (sampled grid + coverage borders in view); the web app shows them in a credit line
  while the satellite layer is on. Without `bbox` it lists all sources. When the request fails,
  the apps show a general line that links to this page, and ask again (2 to 32 s later). The
  legal notice names no imagery publishers, so **keep the table under [Sources](#sources) complete**.
  A printed route asks again for the area of its picture and prints them under it, with the licences'
  addresses (`apps/web/src/directions/printCredits.ts`); if it gets no answer it prints without the picture.
- Responses carry `x-imagery-source: <id>` (debugging, e2e tests).

## Several tiles in one request

A WMS draws an image of any size, and most services take 1.5–4 times as long for an image of
eight tiles as for one tile, not eight times. So when a tile's turn comes and others still
wait, it takes along the waiting tiles next to it: the largest full rectangle of at most
8 tiles, 4 in a row or column (`TileCache.takeBlock`). `jpeg-crop.ts` cuts the answer into
the tiles, which are cached and served like any other.

- **Only tiles somebody waits for.** There are no fixed blocks around a tile: they would fetch
  up to three times the pixels. A view costs the publisher the same pixels as with single
  tiles, in fewer requests. The limits above count requests, so it may draw more pixels in a
  second; and zooming quickly, more of the tiles passed on the way are fetched before the map
  drops them.
- **The first tiles go alone.** While there is a free slot and budget for every waiting tile,
  each gets its own request; the more tiles wait per request left, the more go together
  (`PublisherQueue.take`). So when nobody else uses the publisher, a new view's first tile
  isn't later than without. While zooming, or with several people there, it can be (by up to
  0.3 s in a replay of such cases), but the view is complete sooner.
- **No loss.** The cut copies the JPEG's compressed blocks and doesn't decode the photo, as
  `jpegtran -crop` does. Decoded, a tile equals its part of the larger image. Only in the
  outermost 2 px the colour may differ slightly where a JPEG stores it at half the
  resolution: a decoder smooths it with the pixels beside it, which a tile doesn't have at
  its edge, cut or not. Cutting 8 tiles takes about 4 ms (11 ms at worst).
- **Fallback.** If the request fails or the answer can't be cut (not baseline, another size),
  its tiles are asked for one by one, and so is everything from that publisher for 10 minutes.
- Tiles at borders (transparent PNGs, stacked) are always single requests.

`blocksFrom` in `IMAGERY_SOURCES` turns it on, from a zoom on. Compared 2026-12-20: images of
4×2 and 4×4 tiles against the same single tiles, at zoom 12, 13, 15, 17 and 19. It is on only
where the larger image shows the same photo in the same place:

- **Sharpness** within 1 % at every size of detail (the spectrum in three bands, on average of
  the tiles compared at a zoom; a single tile can differ by up to 3 %, to either side).
- **Position**: no tile off by more than about 0.1 px. A WMS warps the photos to our projection
  for each image anew, and some place them a little differently in a larger one. Against the
  same spot at a finer zoom, the larger image was then often the one further off.
- No watermark per image, a baseline JPEG with the same quantisation tables.

| Publisher | Together | Why |
|---|---|---|
| be-wal, de-bb, de-sn | from z12 | at most 0.02 px, many tiles with exactly the same pixels |
| de-nw, de-by, de-st | from z12 | at most 0.11 px at z12, 0.03 px from z17 on |
| de-sh | from z15 | at most 0.07 px; further out up to 0.6 px |
| de-th | never | up to 0.3 px, always the same way, at every zoom |
| de-hb, de-hh | never | up to 0.5 px |
| de-rp | never | up to 0.7 px |
| de-he | never | up to 1.6 px, and it takes up to 20 s for a larger image |
| de-bw | never | up to 1.7 px |
| de-ni | never | 4–8 % softer at z12–15, 2–9 % sharper at z17 |
| de-mv | never | one watermark per image: 7 of 8 tiles would lose theirs |
| de-be, eu-s2 | never | progressive JPEGs, which can't be cut this way |
| cz, si, sk-2025, ee, es, pt-2025, fo, fr, de-sl, fi-hel-2026, fi-esp-2024, fi-tku-2026, se-gbg-2025, hr-2025, md-2021, is-2025 | never | not compared yet |
| nl, be-vlg, lu, ch, at, pl, it-…, s2-2021 | never | WMTS: fixed tiles |

## New photos of a source

A tile is kept by its source's `id`, up to 30 days here and 7 in browsers. When a source changes to
other photos (Portugal's 2018 → 2025), give it a new `id` with the year: its tiles and the stacked ones then
get folders and names of their own, and the old ones are never read again (they are the first to be
deleted when the cache is full). Also bump `?v=` in `apps/web/src/map/style.ts` and run
`export-native-style` for the Android app; released Android apps keep their old `?v=`, and with it
old tiles for up to 7 days.

## Adding a source

1. Find the publisher's WMTS (EPSG:3857 / GoogleMapsCompatible matrix set) or WMS 1.3.0 with
   `EPSG:3857`, and read the licence on the publisher's own page: it must allow passing the
   photos on. "None" under the capabilities' access constraints is no licence. A WMS
   must answer `FORMAT=image/png&TRANSPARENT=TRUE` with a PNG that is transparent outside
   its photos (for the borders); a WMTS of JPEG tiles can't be stacked. Look at tiles on the
   border and at the coast: a white or black line there needs `collar`.
2. Add it to `IMAGERY_SOURCES` with its region codes, below its neighbours if its photos go on
   beyond the border. A country: one line in `COUNTRIES` of
   `scripts/data/imagery-coverage-land.ts` (its OSM relation), then run it with node; it asks
   Overpass and osmdata.openstreetmap.de once and leaves the other areas as they are. A state:
   `WANTED` in `scripts/data/imagery-coverage.py`, and rerun
   `scripts/data/build-imagery-coverage.sh`.
3. Add a case to `apps/places/test/imagery.test.ts`, document it in the table above.
4. A WMS starts without `blocksFrom`. Set it only after comparing larger images with single
   tiles at several zooms, as above, and if the capabilities allow at least 1024 px.
