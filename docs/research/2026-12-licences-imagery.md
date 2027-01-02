# Aerial photos, satellite mosaics and terrain · 28 December 2026

This follows the 27 December gap audit and [the first eight additions](https://github.com/JannikHerter/openwebmap/pull/1207).
The IDs below identify the audit rows. [Imagery](../data-sources/imagery.md#sources)
lists what actually runs, including the credits. A partial survey doesn't clear the rest
of the country.

**Outcome.** Add [Poland](#poland) through the standard WMTS and turn on
[Slovenia](#slovenia-and-slovakia) after its WMS recovered. Slovakia is ready for
opt-in service tests. No other new layer passed both the rights and delivery checks.

## What counts as permission

[Our proxy](../decisions/0008-aerial-imagery-proxy.md) requests only tiles people view.
It keeps copies on disk for 30 days by default, can serve stale ones during outages and
allows clients to cache them. It crops, combines borders, serves the result to anyone
and supports printed maps. We need commercial reuse, copying, adaptation and onward
distribution **and** permission to use that service this way. An open download can have
a separately restricted web service. A blank copyright field, no fee, viewer access or
permission to trace features for OpenStreetMap doesn't settle either question.

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) covers those uses of the licensed material. Keep the publisher's
credit and notices, link the source and licence and mark changes. There is no share-alike
requirement. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) also requires compatible licensing of adaptations.
These are screening decisions for this map. Where access failed, the earlier survey's
technical observations are identified separately. No imagery archives were downloaded.

## Unresolved rights

- **Bulgaria (`aerial-bg`).** The Ministry of Agriculture and Food's
  [INSPIRE record](https://inspireportal.egov.bg/geonetwork/srv/api/records/b13b693f-3702-49f4-897c-9021b84e83e3/formatters/xml) says no use conditions but also records restricted public
  access under Article 13(1)(d) and charges. The [WMS](http://inspire.mzh.government.bg:8080/geoserver/ows?service=WMS&version=1.3.0&request=GetCapabilities) says NONE for both fees
  and constraints. [Ordinance 105, art. 12(4)](https://www.mzh.government.bg/media/filer_public/2025/10/01/naredba_105.pdf#page=5) bars passing copies of the digital
  orthophotomap to third parties unless the agreement in 12(1)(2) allows it. The
  [purchase form, p. 2](https://www.mzh.government.bg/media/filer_public/2025/09/10/3a_pr_1_zaqvlenie_za_zakupuwane_na_zofk.pdf#page=2) also prohibits redistribution of the sheets. That leaves
  the status of cached rendered images unresolved. Ask about WMS output specifically.
  [GIS Sofia](https://gis-sofia.bg/bg/post/novo-v-isofmap-ortofotoplan-na-stolichna-obshtina) announces viewing in iSofMap without granting reuse.
- **North Macedonia (`aerial-mk`).** The [ministry report, p. 62](https://zpis.gov.mk/Upload/Documents/Izvestaj-za-zemjodelstvo-i-ruralen-razvoj-2024-godina.pdf#page=62) was the
  audit's lead for 2023 agricultural imagery. The [national catalogue](https://nipp.katastar.gov.mk/)
  timed out twice and the [cadastre](https://www.katastar.gov.mk/) also timed out. No verified service,
  footprint or permission to republish. [Skopje's 5 cm service](https://gisportal.skopje.gov.mk/arcgis/rest/services/RASTER/Dron2026_ins/MapServer?f=json) names INS Skopje
  and says it fills no-flight zones with Google Maps images. Exclude the composite.
  The two [open survey results](https://api.openaerialmap.org/meta?bbox=20.43,40.85,23.04,42.38&limit=100) are both labelled Morin, by the Albanian
  border, outside the intended coverage.
- **Moldova (`aerial-md`).** Both the [2026 satellite dataset](https://geoportalinds.gov.md/geonetwork/srv/api/records/28cda9b4-9ebf-4454-af40-a67d856caa00/formatters/xml) and
  [its WMS](https://geoportalinds.gov.md/geonetwork/srv/api/records/646c6c0a-a39d-44cc-8cba-72781971925a/formatters/xml) specify `conditionsUnknown`. The [AGCC announcement](https://www.agcc.gov.md/content/cum-arat%C4%83-ast%C4%83zi-teritoriul-republicii-moldova-acum-%C3%AEl-pute%C8%9Bi-vedea-%C3%AEn-detaliu)
  describes uses without licensing a tile proxy. The [central 2020 WMS](https://geoportalinds.gov.md/geonetwork/srv/api/records/a2f5ecbc-7ff0-4912-9606-9bff4dff1b4a/formatters/xml)
  actually says no conditions, but [its dataset](https://geoportalinds.gov.md/geonetwork/srv/api/records/81101b95-1f94-4017-a3a8-d7bcb73cf71f/formatters/xml) still says
  `conditionsUnknown`. Keep only the southern 2021 survey, where
  [data](https://geoportalinds.gov.md/geonetwork/srv/api/records/565c9d43-8d87-4ebc-b885-39fe02e9c384/formatters/xml) and [service](https://geoportalinds.gov.md/geonetwork/srv/api/records/48697d41-7710-4a58-b975-10a877a1d8ac/formatters/xml) both explicitly allow unrestricted use.
- **Montenegro (`aerial-me`).** The Real Estate Administration's
  [December release](https://www.gov.me/clanak/novi-ortofoto-crne-gore-dostupan-na-geoportalu) gives public viewing of the new national orthophoto.
  No permission established for copying and serving it. A third party's missing
  limitations field adds no rights.
- **Serbia (`aerial-rs`).** [RGZ](https://www.rgz.gov.rs/digital-orthophoto) refers to fees and supplier licences.
  Its [register of publication consents](https://www.rgz.gov.rs/registar-izdatih-saglasnosti-za-kartografske-publikacije) gives no general permission for our
  cache or public tiles.

## Poland

**Enable `aerial-pl` as `pl`, standard WMTS only.** GUGiK's
[orthophoto guide](https://www.geoportal.gov.pl/pl/dane/ortofotomapa-orto/) allows use of the viewing services in other software
and any use of downloaded data. The [standard WMTS capabilities](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&REQUEST=GetCapabilities)
refer to the portal rules and say “brak ograniczeń”. Follow the two metadata
links there. Both the [GetTile service](https://mapy.geoportal.gov.pl/wss/service/CSWINSP/guest/CSWStartup?SERVICE=CSW&REQUEST=GetRecordById&VERSION=2.0.2&ID=8b61894c-5e89-4626-8353-9f00b302d2eb&OUTPUTFORMAT=application/xml&OUTPUTSCHEMA=http://www.isotc211.org/2005/gmd&ELEMENTSETNAME=full) and [imagery](https://mapy.geoportal.gov.pl/wss/service/CSWINSP/guest/CSWStartup?SERVICE=CSW&REQUEST=GetRecordById&VERSION=2.0.2&ID=3ff66d63-96f5-4b5d-88dd-bdbf5eb45b4a&OUTPUTFORMAT=application/xml&OUTPUTSCHEMA=http://www.isotc211.org/2005/gmd&ELEMENTSETNAME=full) specify
`noConditionsApply` for use and `noLimitations` for access. The service record
identifies this exact StandardResolution WMTS. [Portal terms § 3](https://www.geoportal.gov.pl/pl/o-geoportalu/regulamin/)
allow publication with source acknowledgement. Together these cover the bounded
cache and public map, including commercial use and tiling, without share-alike.

Use the portal's specific source rule. We name Główny Urząd Geodezji i Kartografii,
the product, the year of access and the processing. This rolling mosaic combines
different flight years. The [office's general fallback terms](https://www.gov.pl/web/gugik/ponowne-wykorzystanie-informacji-sektora-publicznego) for material
without its own conditions ask for creation and retrieval dates, processing and
known creators. Recheck those for a separate [WCS](https://www.geoportal.gov.pl/pl/usluga/uslugi-pobierania-wcs/) or sheet import.

- **Do not substitute** the [standard WMS](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution?Request=GetCapabilities&service=WMS) or [high-resolution WMTS](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/HighResolution?SERVICE=WMTS&REQUEST=GetCapabilities).
  Both exclude automated collection (harvesting). [High-resolution WMS](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/HighResolution?SERVICE=WMS&REQUEST=GetCapabilities)
  lacks EPSG:3857 and prioritises detail over date. [TrueOrtho](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/TrueOrtho?SERVICE=WMS&REQUEST=GetCapabilities) lists NONE
  without an equivalent grant established here. [Wrocław](https://geoportal.wroclaw.pl/zasoby/) also offers
  newer local products. No separate city service needed for national coverage.
- The WMTS advertises JPEG but also sends transparent PNGs with that HTTP type.
  Both formats can have opaque black padding. On the Baltic coast at z12/2234/1306
  the proxy kept the 4,494 transparent pixels and cleared another 4,119. At the
  Belarusian and Lithuanian borders it removed black padding too. On the Slovak
  border a full photo stayed JPEG, as did Warsaw z18, Kraków z19 and a rural western
  tile at z12. Brandenburg at z14/8854/5386 and Saxony at z15/17747/10948 hid the
  padding in stacked images. Replaying just the Polish tiles left 33,479 and
  65,536 transparent pixels respectively, including on disk cache hits. Use the
  EPSG:3857 matrix IDs (`EPSG:3857:18`, for example), not the national grid.

## Slovenia and Slovakia

- **Enable `aerial-si` as `si`.** GURS' [terms](https://www.e-prostor.gov.si/fileadmin/struktura/EGP/General_terms.pdf) explicitly permit commercial
  use, sharing and adaptation under CC BY 4.0. The [public service](https://www.e-prostor.gov.si/dostopi/javni-dostop/?acitem=1821-1838)
  needs no account. Credit the full authority, orthophoto, the [2023–2025
  survey period](https://www.e-prostor.gov.si/podrocja/drzavni-topografski-sistem/daljinsko-zaznavanje/) and tiling. The [25 cm WMS](https://ipi.eprostor.gov.si/wms-si-gurs-dts/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities) previously hung.
  On 28 December all 25 requests across three samples returned images at z12–19,
  including Ljubljana and Maribor. A control tile 6 km inside Austria was opaque
  black, outside our Slovenian coverage. Four Austrian border tiles where only Slovenia
  is drawn (12/2232/1442, 12/2208/1449, 12/2222/1446, 13/4463/2885) each had
  transparent areas and no opaque black pixels. Two more tiles along Hungary
  contained photos. The Slovenian coast at z12/2203/1464 had 39,820 transparent pixels.
  Keep the service limits and failure pause. [WMTS](https://ipi.eprostor.gov.si/gwc-si-gurs-dts/service/wmts?request=getCapabilities) returned 403.
  The same survey page describes a separate Planet subscription for public
  administration. Exclude that imagery.
- **Keep `aerial-sk` off by default.** [GKÚ's terms](https://www.gku.sk/gku/produkty-sluzby/na-stiahnutie/zbgis.html) explicitly replace
  legacy terms still packed with the files in December 2026. The [service
  directory](https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html) and [WMS constraints](https://zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get?SERVICE=WMS&REQUEST=GetCapabilities) both give CC BY 4.0.
  Use “Ortofotomozaika SR © GKÚ Bratislava, NLC” with dates, licence and
  changes. [Eastern coverage](https://www.gku.sk/gku/aktuality/nova-ortofotomozaika-sr.html?forceBrowserDetector=blind) completes the 15 cm 2023–2025 cycle.
  The WMS came back after maintenance. Layer 1 gave detailed Bratislava z17
  and Košice z19 photos and a partly transparent eastern border at z15.
  But 7 of 14 requests through our cache hit its 20 s timeout. Retest with
  `IMAGERY_ENABLE=sk-2025` before rollout. The listed WMTS uses S-JTSK.
  [Bratislava's local service](https://geoportal.bratislava.sk/hSite/rest/services/Hosted/Ortofoto/MapServer) blocked access.

## Separate service restrictions

- **Denmark (`aerial-dk`).** [GeoDanmark](https://www.geodanmark.dk/home/vejledninger/vilkaar-for-data-anvendelse/) applies CC BY 4.0 and requests
  a linked @geodanmark credit. [Datafordeleren](https://datafordeler.dk/dataoversigt/geodanmark-ortofoto/ortofoto-foraar-web-mercator-wmts/) timed out repeatedly.
  The audit found the spring WMTS requires a key. No anonymous route verified.
- **Latvia (`aerial-lv`).** [LĢIA open data](https://www.lgia.gov.lv/lv/atvertie-dati) includes
  [2016–18 orthophotos](https://www.lgia.gov.lv/lv/aerofotografesanas-6-cikls-2016-2018-g) under CC BY 4.0. Its [WMS list](https://www.lgia.gov.lv/lv/wms-servisi) requires
  authorised access and, for recent cycles, a signed licence. [Riga's files](https://georiga.eu/atvertie-dati/lidar-punktu-makonis/)
  are local TIFF/ECW downloads.
- **Lithuania (`aerial-lt`).** The [ORT10LT](https://data.gov.lt/datasets/2564/) and [INSPIRE](https://data.gov.lt/datasets/3561/)
  catalogue entries say CC BY 4.0. The [2021–23 service](https://www.geoportal.lt/arcgis/rest/services/NZT/ORT10LT_2021_2023/MapServer) prohibits other
  applications without consent. The [current mosaic](https://www.geoportal.lt/mapproxy/nzt_ort10lt_recent_public/MapServer) directs other systems
  to request access. The [INSPIRE view service](https://www.geoportal.lt/metadata-catalog/catalog/search/resource/details.page?uuid=%7B5A26F8AF-16DA-4CE6-87EF-2F14B2D90823%7D) explicitly bars commercial use. Keep all three off.
- **VersaTiles** is an alternative for those three countries and Slovakia.
  [Service terms](https://versatiles.org/terms/) ask for prior agreement before putting a proxy or CDN
  in front. The [download site](https://download.versatiles.org/#satellite-raster) is for files only. Its full satellite
  archive is 1.56 TB. No demo proxy, large downloads or transfer of permissions
  from one country's imagery to another.
- **Norway (`aerial-no`).** [Kartverket](https://www.geonorge.no/nib) requires GeoID access as a
  Norge digitalt participant or under an agreement. [Bergen's service](https://kart.bergen.kommune.no/image/rest/services/Ortofoto/Ortofoto2022/ImageServer)
  has a blank copyright field. No open licence verified.

## Restricted, paid or missing grants

- **Andorra (`aerial-ad`).** The [mapping office](https://www.cartografia.ad/avis-legal) limits copying to
  personal use and forbids commercial use. [ArcGIS](https://www.arcgis.com/sharing/rest/content/items/782bc4bca094417f980b7afd5eb258a0?f=json) has empty licence
  information and the [2025 OGC endpoint](https://www.ideandorra.ad/Serveis/wmsorto2025/wms?SERVICE=WMS&REQUEST=GetCapabilities) showed an outage page.
- **Bosnia and Herzegovina (`aerial-ba`).** [FGU's publication](https://www.fgu.com.ba/hr/2023/05/12/nove-ortofoto-snimke-federacije-bosne-i-hercegovine-dostupne-na-geoportalu-fgu-5651/) and
  [service monitor](https://monitoring.fgu.ba/resource/15) establish viewing, while [tariff 6](https://www.fgu.com.ba/fgu-wp/wp-content/uploads/2026/11/TARIFA-NAKNADA-ZA-KORISTENJE-PODATAKA-IZMJERA-I-KATASTRA.pdf#page=10) charges
  for digital orthophotos. The 27 December WMS test required authentication.
  [RUGIPP fees](https://www.rgurs.org/uploads/laws/152_1.%20%D0%9E%D0%B4%D0%BB%D1%83%D0%BA%D0%B0%20%D0%BE%20%D0%B2%D0%B8%D1%81%D0%B8%D0%BD%D0%B8%20%D0%BD%D0%B0%D0%BA%D0%BD%D0%B0%D0%B4%D0%B0%20%D0%B7%D0%B0%20%D0%BA%D0%BE%D1%80%D0%B8%D1%88%D1%9B%D0%B5%D1%9A%D0%B5%20%D0%BF%D0%BE%D0%B4%D0%B0%D1%82%D0%B0%D0%BA%D0%B0%20%D0%B8%20%D0%BF%D1%80%D1%83%D0%B6%D0%B0%D1%9A%D0%B0%20%D1%83%D1%81%D0%BB%D1%83%D0%B3%D0%B0%20%D0%A0%D0%B5%D0%BF%D1%83%D0%B1%D0%BB%D0%B8%D1%87%D0%BA%D0%B5%20%D1%81%D0%B0%20%D0%B8%D0%B7%D0%BC%D1%98%D0%B5%D0%BD%D0%B0%D0%BC%D0%B0.pdf#page=3) concern copies. [Sarajevo WebCity](https://zpr.ks.gov.ba/webcity) describes
  a public viewer, and the [Brčko lead](https://euprava.bdcentral.net/bs/zahtjev-za-izradu-geodetskog-snimka/) timed out. No verified right
  to redistribute from any of them.
- **Kosovo (`aerial-xk`).** [AKK](https://akk.rks-gov.net/en/lajme/347/default) announced 8 cm urban and 15 cm
  rural imagery. [Tariff 04/2024, Annex 1](https://akk.rks-gov.net/storage/app/media/vendim-dhe-udhezim-administrativ-qrk-nr-04-2024-per-tarifat-per-produktet-sherbimet-kadastrale-gjeodezike-dhe-regjistrimit-te-prona.pdf#page=15) lists digital products
  at €15 for the 2024 urban and rural entries. No separate grant found for viewer tiles. The three
  [OpenAerialMap hits](https://api.openaerialmap.org/meta?bbox=20.0,41.85,21.8,43.3&limit=100) are across the border.
- **Greece (`aerial-gr`).** The [cadastre's Greek terms](https://ktimatologio.gov.gr/citizenwebapp/Orthophotographs_Page.aspx) explicitly
  forbid commercial use of the viewing service and list [this WMS](https://gis.ktimanet.gr/wms/wmsopen/wmsserver.aspx?SERVICE=WMS&REQUEST=GetCapabilities)
  as one way to access it. The [2010 Attica archive](https://opengeodata.gr/wp-content/uploads/2012/07/OrthosAtticaOKXE.pdf) points to a
  [different licence](http://www.inspire.okxe.gr/images/Files/Licences/Licence_OKXE_BY_v1.0.pdf) whose host did not resolve.
- **Guernsey (`aerial-gg`).** [Digimap](https://digimapci.com/home/termsofuse/) requires written consent for
  copying and derivative works. Its [2016 service](https://gps.digimap.gg/arcgis/rest/services/StatesOfGuernsey/GuernseyAerialPhotoOL2016_Dyn/MapServer?f=pjson) names States of
  Guernsey copyright. No grant found for tile reuse.
- **Isle of Man (`aerial-im`).** [MANNGIS](https://manngis.gov.im/manngispubserver/rest/services/Basemaps/ProdAerialPhotoCache/MapServer?f=json) reserves Crown copyright
  and database rights. The [Manx OGL](https://iom-web.matrix.squiz.cloud/about-this-site/open-government-licence) covers only material expressly
  released under it.
- **Jersey (`aerial-je`).** The [government's answer](https://www.gov.je/Government/FreedomOfInformation/pages/foi.aspx?ReportID=9421) requires a
  commercial licence for access to the [mapping service's](https://www.gov.je/PlanningBuilding/JerseyMappingService/pages/digital.aspx) photos.
- **Türkiye (`aerial-tr`).** The audit found charges in HGM's [WMS](https://www.harita.gov.tr/ekler/harita_fiyat/wms.pdf#page=2)
  and [reproduction](https://www.harita.gov.tr/uploads/files/pricelist/telif-ve-iktibas-haklari-bedelleri.pdf#page=5) schedules. Both and the [Istanbul price list](https://haritamudurlugu.ibb.istanbul/wp-content/uploads/2024/02/FIYAT-BILGISI-2024-1.pdf#page=3)
  timed out on recheck. [İzmir](https://www.izmir.bel.tr/tr/Projeler/1362/4) describes use in its city guide.
  No public redistribution grant verified.
- **Ireland (`aerial-ie`).** [MapGenie](https://tailte.ie/services/mapgenie/) offers orthophotos.
  [Tailte Éireann](https://tailte.ie/map-shop/map-licences-and-copyright/) requires a licence or permit for reuse and
  reproduction. The separate [OPW survey finder](https://www.floodinfo.ie/open-spatial-data-portal/aerial-survery-imagery-data-finder/) and [index](https://www.floodinfo.ie/geoserver/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=geoset:floodmaps_pcmsp2024springaerialsurvey&count=20&outputFormat=application/json&propertyName=ortho_itm_osgm15_0p05m,ortho_itm_osgm15_0p05m_filesize_mb)
  lead to seven coastal survey archives from 2024. The audit recorded CC BY 4.0
  with OPW's Irish Public Sector Data credit. These are projected files without
  a matching basemap service.
- **United Kingdom (`aerial-gb`).** England's [Environment Agency](https://environment.data.gov.uk/dataset/dae203a8-ba24-4c54-bab0-866b9faadb58)
  specifies [OGL](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/), permitting commercial adaptation, copying and
  redistribution with its 2022 copyright and database-right notice. ECW patches
  in the British grid require a separate build. [Coastal monitoring](https://www.coastalmonitoring.org/ccoresources/wms/)
  documents registered WMS access. [Somerset's APGB terms](https://www.somerset.gov.uk/interactive-mapping-terms-and-conditions/) allow
  viewing and prohibit third-party distribution.

### Local drone surveys

[Open Imagery Network](https://openaerialmap.org/about/) offers CC BY 4.0 with contributor credit. The
audited records are [Sebastian Lawson in Jersey](https://api.openaerialmap.org/meta?bbox=-2.27,49.15,-2.0,49.27), [GisBudva in
Danilovgrad](https://api.openaerialmap.org/meta?bbox=19.0985,42.5479,19.1144,42.558&limit=100), [Johannes Andersen at Dikeveien](https://api.openaerialmap.org/meta?bbox=10.88,59.15,11.02,59.27&limit=100), [Agrimetrix at
Međa](https://api.openaerialmap.org/meta?bbox=20.7903,45.5234,20.8049,45.5363&limit=10) and [BİMTAŞ at Florya](https://api.openaerialmap.org/meta?bbox=28.783,40.972,28.791,40.978&limit=10). Their grants cover those surveys
only. They are isolated sites without continuous basemap coverage. No single-site
overrides or permission assumed to proxy the platform's tile service.

## Open material with gaps in coverage, quality or access

- **Albania (`aerial-al`).** [ASIG](https://geoportal.asig.gov.al/en/info/terms) gives CC BY 4.0. Its
  [service list](https://geoportal.asig.gov.al/sq/sherbimet) includes [2025](https://di-albania-satellite1.img.arcgis.com/arcgis/rest/services/rgb/Albania2025RGB/MapServer?f=json) and [2026](https://di-albania-satellite1.img.arcgis.com/arcgis/rest/services/rgb/Albania2026RGB/MapServer?f=json)
  satellite RGB caches in EPSG:6870 with tile export disabled.
  The [2024/25 drone cache](https://basemap.asig.gov.al/server/rest/services/UAV_Orto_2024_2025/MapServer?f=json) also uses that grid. No matching Web Mercator
  service verified. The 2015–17 photography and [2018 corridor](https://geoportal.asig.gov.al/en/node/916)
  are too old for current close-ups.
- **Cyprus (`aerial-cy`).** The [catalogue](https://www.data.gov.cy/en/dataset/487) applies CC BY 4.0 to
  2014 images. The [DLS service record](https://eservices.dls.moi.gov.cy/portal_geocatalog/rest/metadata/item/4ab462f2555d41859319e142e55b56b0/html) confirms the year. Its linked
  [dataset page](https://eservices.dls.moi.gov.cy/portal_geocatalog/rest/metadata/item/0e5a4d0f52754998b2a2bf7059724231/html) was unavailable on recheck. The 27 December copy
  says CC BY-SA 4.0, so account for share-alike on adapted tiles if revisiting
  this historic layer. The [2019 service](https://eservices.dls.moi.gov.cy/arcgis/rest/services/BASEMAPS/Orthoimagery_2019_WebMercator/MapServer) has mixed 2014/2019 labels
  and no clear reuse terms. [New downloads](https://portal.dls.moi.gov.cy/en/nea-e-ypiresia-diathesis-dedomenon-fotogrammetrias-sti-pyli-ktimatologiou/), including elevation
  models, require identified users and have a 1 GB daily limit.
- **Hungary (`aerial-hu`).** [Lechner's series](https://inspire.lechnerkozpont.hu/geonetwork/srv/eng/csw?service=CSW&version=2.0.2&request=GetRecordById&outputSchema=http%3A%2F%2Fwww.isotc211.org%2F2005%2Fgmd&elementSetName=full&id=ortoseries_md-4f787b7b-d97e-45ec-a057-8b90c5d845ce) explicitly limits
  CC BY 4.0 to the 2.5 m product. This is too coarse for close-ups.
  [Free access](https://lechnerkozpont.hu/cikk/tovabb-nyilik-a-lechner-teradatvagyona-ujabb-adatok-erhetok-el-dijmentesen) doesn't extend that licence to [finer photography](https://lechnerkozpont.hu/oldal/ortofotok-es-legifelvetelek).
- **Malta (`aerial-mt`).** Planning Authority [2018 catalogue API](https://portal.data.gov.mt/api/3/action/package_show?id=orthoimagery-2018)
  gives CC BY 4.0 and [metadata](https://malta.coverage.wetransform.eu/metadata/org.1261.bb75c532-6846-4a74-8ef6-d097228dc6a4.xml) says no conditions. [WMS](https://malta.coverage.wetransform.eu/wms/ortho_2018/ows?REQUEST=GetCapabilities&SERVICE=WMS&VERSION=1.3.0)
  lacks EPSG:3857. The alternative is a separate reprojection of old imagery.
- **Romania (`aerial-ro`).** [AIGA](https://data.gov.ro/api/3/action/package_show?id=ortofotoplan-scara-1-5000-pentru-teritoriul-romaniei) gives CC BY 4.0. The audit
  found 1.5 m imagery from 2017–20 and blank Bucharest WMS samples. The
  [service](https://inspire.geomil.ro/network/rest/services/INSPIRE/OI_View/MapServer?f=pjson) timed out on recheck. The [ANCPI link](https://geoportal.ancpi.ro/portal/sharing/rest/content/items/5f942261430841d8a0e7fb7821961329/data#page=4) for the
  older LAKI II regional survey returned 404. Don't extend AIGA terms to it.

## Retain existing coverage

- **Croatia (`aerial-hr`).** [DGU's anonymous 2025/26 WMS](https://geoportal.dgu.hr/services/inspire/orthophoto_2025_2026/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities) applies
  [Otvorena dozvola](https://narodne-novine.nn.hr/clanci/sluzbeni/full/2017_07_67_1577.html) to service and data, including commercial reuse
  and changes with credit, source, date, licence and modification notice.
  Keep the surveyed east and south. Earlier testing found visible watermarks on
  2021–24 photos and softer 2019/20 imagery. [Zagreb](https://geoportal.zagreb.hr/PopisServisa.htm?noOverflow=true) lists a 2022
  municipal layer in HTRS96/TM without a verified equivalent grant.
- **Finland (`aerial-fi`).** [Helsinki's open WMS list](https://kartta.hel.fi/avoindata/dokumentit/Aineistolista_wms_avoindata.html) explicitly
  includes `Ortoilmakuva_2026_5cm` under the [service CC BY 4.0 terms](https://kartta.hel.fi/avoindata/dokumentit/HKI_wms-avoin-data-kuvaus.pdf).
  The [April 2026 sheet](https://kartta.hel.fi/paikkatietohakemisto/metadata?id=690) also describes restrictive internal and
  custom-order distribution. Use only the open service. [HSY](https://www.hsy.fi/en/environmental-information/open-data/avoin-data---sivut/orthophotos-of-the-helsinki-metropolitan-area-/) offers
  gridded files and mosaics. The [national WMTS](https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/map-interface-services/map-image-service-wms-wmts-1) requires an API key.
- **Sweden (`aerial-se`).** [Göteborg](https://catalog.goteborg.se/store/6/resource/2689#page=1) and its [WMS](https://opengeodata.goteborg.se/services/ortofoto/wms/v1?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities) specify
  CC0. [Lantmäteriet](https://geotorget.lantmateriet.se/geodataprodukter/ortofoto-visning-api?page=%C3%85tkomst-och-leverans.html&version=1.6&view=dokumentation) requires authentication and directs users
  to [use-specific terms and fees](https://www.lantmateriet.se/sv/geodata/vara-produkter/Villkor-och-avgifter/). [Stockholm](https://etjanster.stockholm.se/Geodatabutiken/) sells
  orthophotos. [Nacka](https://www.nacka.se/boende-miljo/lantmateri-kart--och-mattjanster/oppen-geodata/) offers CC0 sheets from 2022, but the
  [WMTS](https://gwc.nacka.se/geowebcache/service/wmts?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetCapabilities) lists background maps in EPSG:3011.
- **Iceland (`aerial-is`).** [NÁTT](https://gatt.natt.is/geonetwork/srv/api/records/bd0e7245-2f62-4b2a-82c3-3e6e10b7f9ee?language=eng) and its [terms](https://www.natt.is/en/resources/open-data)
  confirm CC BY 4.0 for the 2025 survey, credited with its dates and source.
  [Reykjavík's viewer](https://reykjavik.is/borgarvefsja) gives no verified replacement for the western gap.
- **Gibraltar (`aerial-gi`).** Spain's [IGN terms](https://www.ign.es/resources/licencia/Condiciones_licenciaUso_IGN.pdf) allow the existing
  PNOA tiles under CC BY 4.0 with the dated derivative credit. The
  [local portal](https://www.geoportal.gov.gi/index.php/downloads/disclaimer) requires prior approval. Keep the northern mask.
- **San Marino (`aerial-sm`).** Keep Italy's [AGEA 2023 survey](https://data.europa.eu/api/hub/search/datasets/agea-oi-ortoimmagini-m005)
  under the [documented CC BY 4.0 service terms](../data-sources/imagery.md#whole-countries-what-their-licences-say).
  San Marino's [own 2023 service](https://mappeonline.pa.sm/arcgis/rest/services/basemap/Ortofoto_2023/MapServer/info/iteminfo) leaves its licence field blank.
- **Türkiye overview (`satellite-tr`).** Keep the [WorldCover 2021 composite](https://registry.opendata.aws/esa-worldcover-vito-composites/)
  and its [existing credit](../data-sources/imagery.md#türkiye-armenia-and-georgia) via
  [Terrascope](https://docs.terrascope.be/Developers/WebServices/OGC/WMTSv2.html). The project page timed out on recheck. The newer
  [Copernicus quarterly collection](https://stac.dataspace.copernicus.eu/v1/collections/sentinel-2-global-mosaics) has public metadata but its
  [S3 data access](https://documentation.dataspace.copernicus.eu/APIs/S3.html) requires registration. The 27 December audit also
  received 401 for direct HTTPS.

## Other imagery and terrain

- [EOxCloudless](https://cloudless.eox.at/documentation/faq) allows commercial embedding of the 2016 vintage under
  CC BY 4.0 with attribution and fair use of the endpoint. It rules out
  standalone tile resale or redistribution through that service. From 2018
  the public mosaics are CC BY-NC-SA or require a commercial agreement.
  No improvement over the existing overview.
- [Mapterhorn](https://mapterhorn.com/faq) permits caching, self-hosting and commercial use subject
  to the source licences. It adds no blanket licence. Its [imagery catalogue](https://download.mapterhorn.com/imagery/attribution.json)
  lists SWISSIMAGE as the only fine aerial source, already served directly.
  Its [terrain](https://mapterhorn.com/attribution) is already in use, including Copernicus GLO-30.
  [Terrain credits](../data-sources/terrain.md#sources-and-licences) cover
  the merged and modified elevation data. No disabled terrain source or
  unresolved terrain row was found in the inventory.
- Earlier [Saarland and Hamburg requests](../data-sources/licence-requests.md)
  are resolved. Leave the exceptional [satellite years](../data-sources/imagery.md#hamburg-the-time-series)
  out of the open historic picker. The references to historic German and Flemish
  photos in the [feature survey](2026-11-feature-gap.md) name no unresolved
  licence for a specific unused layer. The current picker uses Dutch PDOK.
