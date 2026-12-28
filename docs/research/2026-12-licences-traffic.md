# Traffic reuse check, 28 December 2026

This covers the 27 December gap audit (45 `closures-*` and 46 `speeds-*` rows) and its follow-up
samples. The browser checks on 28 December focused on unresolved rights and access. The tables
retain earlier findings for sources already excluded on quality or access grounds. Sample observations
are from 27 December unless dated otherwise. A failed page leaves a question open. We did not
register, request credentials or accept contracts.

See also the [candidate list](../data-sources/traffic.md#candidate-sources-next) and
[flow study](2026-12-traffic-flow-gap.md) for earlier exclusions we didn't recheck, including
Munich's work polygons, Heidelberg's 15-minute counts behind an API key, Nantes' hourly averages,
DiaLog orders and the small or point-only Loire-Atlantique, Sarthe and Mayenne feeds.

We need to poll automatically, cache observations, match or convert them, and publish results in the
apps and API, including commercial reuse. A map that displays a report or an example that downloads
without a key doesn't settle any of those rights. We checked access conditions separately from the
licence. Registration, contracts and paid access remain outstanding where indicated.

For the open licences below, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) allows those uses
with credit, source and licence links and a note on changes. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
also requires sharing adaptations alike. [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
requires neither attribution nor share-alike. For [ODbL](https://opendatacommons.org/licenses/odbl/1-0/)
see [how we publish matched segments](../data-sources/traffic.md#traffic-states-of-bordeaux-rennes-and-strasbourg-fr--bordeaux-flow-rennes-flow-strasbourg-flow) with attribution,
licence notice and access to the derivative database. None of these licences supplies missing rights
in third-party material.

**No new feed passed both checks.** DGT remains opt-in and INRIX warnings stay filtered by
default. Euskadi and Slovenia now have specific licence evidence, with separate obstacles below.
The source list, credits and coverage stay unchanged.

## Spain

**DGT (`closures-es`).** The [Spanish record](https://nap.dgt.es/es/dataset/incidencias-dgt-datex2-v3-7), [English record](https://nap.dgt.es/en/dataset/incidencias-dgt-datex2-v3-7)
and RDF and JSON-LD variants returned 503. [CKAN package_show](https://nap.dgt.es/api/3/action/package_show?id=incidencias-dgt-datex2-v3-7)
returned 403. The [national catalogue](https://datos.gob.es/apidata/catalog/dataset/title/incidencias%20dgt.json) was under maintenance. The indexed CC Attribution label
is a lead. We couldn't verify the linked licence or conditions for [SituationPublication v3.7](https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml).
The XML itself was live on 28 December (profile `3.7_3.1`, publication 11:23 CET). The 27 December
sample had 364 situations, including both road and carriageway closures.
Neither the earlier v3.6 record nor the separate safety messages establish rights to this file.
The earlier audit found that DGT's general notice (`www.dgt.es/contenido/aviso-legal/`) restricts
unauthorised reuse. On 28 December that URL showed unrelated content, so we couldn't verify it
again. Keep `dgt` opt-in until the dataset terms or written permission establish how the grant
applies alongside that notice.

**Basque Country.** The [Euskadi incidents catalogue](https://opendata.euskadi.eus/catalogo/-/incidencias-trafico-euskadi/)
links the icon under *Licencia* directly to CC BY 4.0. The [open data notice](https://opendata.euskadi.eus/general/-/informacion-legal-opendata/)
also requires keeping content and meaning intact, naming the source (Gobierno Vasco, Seguridad)
and giving the last update date. Keep original information separate from any interpretation.
The [DGT listing for DT-GV](https://nap.dgt.es/es/dataset/incidencias-dt-gv) returned 503.
Don't assume the same terms for that distribution.

The [REST list](https://api.euskadi.eus/traffic/v1.0/incidences) on 28 December contained 397,123
records. Ten of the first 20 had zero coordinates and none of the 20 had an end time. The
[API](https://opendata.euskadi.eus/api-traffic/?api=traffic&num=4#/incidences/) offers history by
date and source without identifying a current-only snapshot. An accident reported this morning
can already be cleared. The linked [XML](https://apps.trafikoa.euskadi.eus/servicios/IncidenciasTDT/IncidenciasTrafikoTDTGeo)
timed out in two browsers. Its [ZIP](https://apps.trafikoa.euskadi.eus/servicios/IncidenciasTDT/IncidenciasTrafikoTDTGeoZip)
also timed out. Verify a current set, withdrawals and update time before publishing even
point notices. The catalogue itself gives an end date of 17 May 2024.

**Other Spanish leads (`speeds-es`).** Madrid and Barcelona speeds, Madrid works and Catalan
incidents already run. [València](https://opendata.vlci.valencia.es/es/dataset/estat-transit-temps-real-estado-trafico-tiempo-real)
CC BY 4.0 returned 440 free lines and 66 nulls twice, no observation timestamp or established
direction. [Bilbao](https://opendata.euskadi.eus/catalogo/-/estado-del-trafico-bilbao-tiempo-real/) lists CC BY 4.0, but its
[GeoJSON](https://www.bilbao.eus/aytoonline/srvDatasetTrafico?formato=geojson) and
[GML](https://www.bilbao.eus/aytoonline/srvDatasetTrafico?formato=gml) returned 403 on 28 December.
[Zaragoza](https://www.zaragoza.es/sede/servicio/tiempos-recorrido.json) returned panel points.
See the [earlier samples](2026-12-mobility-followup.md).

## Other feeds with unresolved terms or access conditions

| Audit rows | Publisher and evidence | Decision |
|---|---|---|
| `closures-pt`, `speeds-pt` | [Porto terms](https://dadosabertos.cm-porto.pt/termos-e-condicoes) defer to each dataset. [Planned](https://dadosabertos.cm-porto.pt/api/3/action/package_show?id=condicionamentos-de-transito) and [unplanned](https://dadosabertos.cm-porto.pt/api/3/action/package_show?id=condicionamentos-nao-programados) works have null licence fields. [National CC0 entry](https://dados.gov.pt/pt/datasets/condicionamentos-de-transito-2/) is archived, last updated 13 May 2025. | Do not carry that grant or the older ODbL lead over to the current city XML. Hours in comments, old open-ended works. [Lisbon](https://dados.cm-lisboa.pt/dataset/condicionamentos-de-transito) CC BY sample stale (2024). [IMT](https://nap-portugal.imt-ip.pt/nap/about) needs approved access and terms for redistribution and location tables. |
| `closures-cy`, `speeds-cy` | CyNAP Public Works Department [events](https://www.traffic4cyprus.org.cy/en/dataset/trafficevents), [Bluetooth](https://traffic4cyprus.org.cy/en/dataset/bluetooth) and [sensors](https://traffic4cyprus.org.cy/en/dataset/trafficsensors). [FAQ](https://traffic4cyprus.org.cy/en/pages/faq) requires login to use resources. [Terms](https://traffic4cyprus.org.cy/pages/terms-and-conditions) require CyNAP credit and a clearly visible official logo, with a placeholder download link. | CC BY 4.0 data. An anonymous XML response doesn't meet the portal conditions. Event times lack offsets. Bluetooth times advanced together without sample counts and loop references lacked readings. |
| `closures-ba`, `speeds-ba` | [BIHAMK](https://bihamk.ba/spi/stanje-na-cesti-u-bih/gradske-ceste) reserves rights. [Sarajevo](https://ms.ks.gov.ba/saobracaj/izmjene-rezima) publishes changes as notices. No open grant established for either. | One marker covered eleven streets. [Federation](https://jpcfbih.ba/bs/aktivnosti/brojanje-saobracaja/22) and [Republika Srpska](https://www.putevirs.com/index.php?idm=12&idpm=14) counts are aggregates, no public live speed feed identified. |
| `closures-bg`, `speeds-bg` | Road Infrastructure Agency [LIMA r01](https://datasheet.api.bg/?lang=en&g=roadworks&c=r01) gives copyright and a 15-minute interval. [BGNAP](https://sipbg.gov.bg/bgnap/portal/en/instructions) describes access. [Traffic map](https://traffic.api.bg/road-status/) item [metadata](https://traffic.api.bg/arcgis/sharing/rest/content/items/876f17da205d4428b494292d7fbb60d5/?f=json) returned 403. | Free access announcements don't establish conditions for redistributing converted lines and roadworks. Check the two speed scales and vehicle restrictions before use. |
| `closures-fo`, `speeds-fo` | [Tórshavn](https://www.torshavn.fo/byur-og-ferdsla/vegir-og-ferdsla/veg-og-grevstrararbeidi-i-gerd) Graviloyvi [map metadata](https://www.arcgis.com/sharing/rest/content/items/79c45d72f7ed4882920a1b97c671a8c9?f=json) has null `licenseInfo`. [Landsverk](https://www.landsverk.fo/fo-fo/borgari/koyrilikindi) and [Tunnil](https://www.tunnil.fo/um-tunnil/tidindi/nordoyatunnilin-stongdur-fra-27-november-til-22-desember) publish notices. | No grant established for city layers or bulletins. [Føroyakort terms](https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english) for agency data cannot be assumed for other owners. [Traffic counts](https://www.landsverk.fo/fo-fo/borgari/fer%C3%B0sluteljara-hagtoel) are annual. |
| `closures-gg`, `speeds-gg` | [States of Guernsey](https://roadworks.gov.gg/arcgis/rest/services/GSW/MapServer?f=json) credits Guernsey Road Works. [Gov.gg terms](https://www.gov.gg/TsCs) permit research, private study and internal copying, with source and copyright required on republication. [roads.gg](https://roads.gg/about) and [data.gg](https://data.gg/Developers) are third parties. [MetroCount ATLYST](https://www.metrocount.com/atlyst-terms-and-conditions) requires authorised access. | No redistribution grant established for the lines or readings. The roadworks sample returned Guernsey Grid metres even when WGS84 was requested. |
| `closures-ie`, `speeds-ie` | [Galway County Council](https://www.arcgis.com/sharing/rest/content/items/caeed024acfe4bd2a7b5025c1db7f3f8?f=json) puts a liability disclaimer in `licenseInfo`. [TII portal](https://data.tii.ie/) and [traffic map](https://traffic.tii.ie/help/53/TII-Terms-of-Use-) had different terms in the previous check. The map help page didn't render this time. | No Galway grant or reliable expiry, latest flood lines already reopened. Don't transfer TII's CC BY default to map incidents requiring permission. TII XML was from 2021 and [Dublin TRIPS](https://data.smartdublin.ie/dataset/journey-times-across-dublin-city-from-dublin-city-council-traffic-departments-trips-system) CSV returned 503. |
| `closures-je`, `speeds-je` | [Jersey RoadWorkx](https://roadworks.gov.je/arcgis/rest/services/JSWFeatureService/FeatureServer/3) has a blank copyright field. [Gov.je](https://www.gov.je/Pages/Terms.aspx) allows research, private study and internal copying, requires source and copyright for republication and excludes third-party rights. [Catalogue search](https://opendata.gov.je/api/3/action/package_search?q=roadworks) now answers, zero hits. | No clear commercial API grant. Sample coordinates in NewJTM metres labelled as degrees. [Weekly counts](https://opendata.gov.je/dataset/transport-statistics/resource/f45aa2a9-0b6f-48c9-97bd-fa1e2683ba6e) under Jersey OGL don't cover live counter data. |
| `closures-me`, `speeds-me` | [AMSCG](https://amscg.org/informacije/radovi-na-putu) copyright, no reuse terms identified. [Government conditions](https://www.gov.me/clanak/opsti-uslovi-koriscenja) don't establish rights to the [counter data](https://www.gov.me/uzs/brojaci-saobracaja). | Contradictory bulletin hours, no structured expiry. No public live speed export identified. |
| `closures-mk`, `speeds-mk` | [AMSM](https://amsm.mk/sostojba-na-patishta/) copyright, no open grant for bulletin or map. [PESR](https://tdps.roads.org.mk/Home/Index) describes a reporting system. | Map missed bulletin events. External application support doesn't establish permission to redistribute sensor readings. Daily or monthly reports aren't live. |
| `closures-ro`, `speeds-ro` | [CESTRIN terms](https://pna.cestrin.ro/ro/termeni-si-conditii/) require permission from the portal or owner unless law allows use. [Works metadata](https://pna.cestrin.ro/geoportal/rest/metadata/item/35bae47899654f4e8eab8758765df4ba?pretty=true) says “Not relevant”. [CNAIR](https://dispecerat.andnet.ro/) lists kilometre ranges. [Timișoara](https://data.primariatm.ro/api/3/action/package_show?id=traffic) licence fields blank. | No grant established for the dispatch list. PNA works and [measurements](https://pna.cestrin.ro/geoportal/rest/metadata/item/532190cd078841ea9dfc7bb64ad37fd8/html) stale (2020 and 2022), Timișoara monthly. |
| `closures-rs`, `speeds-rs` | [Putevi Srbije](https://www.putevi-srbije.rs/index.php/sr/informativni-centar) requires credit and reserves rights. [Belgrade](https://www.bgsaobracaj.rs/) links to a [map](https://szsgis.beograd.gov.rs/portal/apps/webappviewer/index.html?id=d63574931dc04551b7109cdc1a3359ea) which timed out. | No clear permission for automated copying, transformation and redistribution. Direction and hours in prose. [Traffic counts](https://www.putevi-srbije.rs/images/pdf/brojanje/2025/Tabela-saobracajnog-opterecenja-na-drzavnim-putevima-IA-reda.pdf) annual. |
| `closures-sm`, `speeds-sm` | [San Marino Interior Secretariat](https://www.interni.sm/pub2/InterniSM/Ordinanze/Ordinanze2026.html) copyright. No grant found for orders. [TomTom Intermediate](https://docs.tomtom.com/intermediate-traffic-service/documentation/market-coverage) is a separate commercial offer. | PDFs mix cancellations, parking orders and closures, with house numbers and no geometry. Evaluation access doesn't cover production use. |
| `closures-be`, `speeds-be` | [SPW](https://transportdata.be/dataset/walloon-road-traffic-events/resource/1aa4fc01-4dbc-420b-945c-558e0c18342a) events require credentials and a contract. [Trafiroutes](https://trafiroutes.wallonie.be/trafiroutes/tempsparcours/) table lacks timestamps and verified reuse rights. [Be-Mobile](https://transportdata.be/dataset/floating-car-data/resource/c7eeedd8-fd59-4044-8d30-4d0675e20afa) explicitly lists a fee and closed licence. | No open Walloon live speeds established. Brussels [events](https://data.mobility.brussels/fr/info/events/) CC0 service asks for a bearer token. [OTAP](https://data.mobility.brussels/info/e6ab95b4-eeb5-423d-bbdc-cc95593050e5/) lacks closure code and coordinates. [Counts](https://data.mobility.brussels/info/ea112939-fd47-4bc2-9809-f9d94fde7788/) stopped in October. Flanders already covered, including the AWV confirmation of 9 December. |
| `closures-ee`, `speeds-ee` | [Tark Tee](https://tarktee.ee/#/en/terms) gateway terms §§2–3 require confidential credentials and credit to both service and agency. [Public layer](https://tarktee.transpordiamet.ee/tarktee/rest/services/restrictions_traffic/MapServer/1), [Tallinn](https://opinfo.tallinn.ee/opendata/restrictions) and [Tartu](https://gis.tartulv.ee/arcgis/rest/services/Sulgemised/PI_liikluspiirangud_avaandmed/FeatureServer) need their own licence evidence. | Gateway approval required. No clear grant established for distributing these layers. Public national results included stale restrictions. Tallinn's download page documents cancellations, but the city's general open-data page presented a bot check. |
| `closures-tr`, `speeds-tr` | [e-Devlet](https://www.turkiye.gov.tr/bilgilendirme?konu=yasalBildirim) requires written permission for modified or redistributed data. No separate grant established for [KGM](https://www.kgm.gov.tr/sayfalar/kgm/sitetr/yoldanisma/trafigekapaliyollar.aspx), [İstanbul map](https://uym.ibb.gov.tr/hizmetler/trafik-olcum-ve-gozlem) or [API Market](https://www.apimarket.com.tr/s/kosullar). | [İBB catalogue](https://data.ibb.gov.tr/dataset/ulasim-yonetim-merkezi-trafik-duyurulari-verisi) failed in sampling. [İzmir](https://acikveri.bizizmir.com/tr/dataset/izmir-ili-arizali-kazali-arac-verileri) history is weekly. |
| `closures-xk`, `speeds-xk` | [Ministry](https://mpb.rks-gov.net/f/45-0) and [Prishtina](https://prishtina.rks-gov.net/news/njoftim-per-ndryshimin-e-perkohshem-te-itinerareve-te-transportit-publik/) notices lack a verified licence and structured export. [INTRAS](https://intrastraffic.com/) needs an account. [Numrat terms](https://numrat.com/kushtet/) cover other services. | No grant identified for traffic, no reliable timestamps and geometry for Numrat. |
| `closures-md`, `speeds-md` | [ANTA proposal](https://parlament.md/ns-newsarticle-datele-despre-trafic-infrastructura-rutier%C4%83-transport-%C8%99i-parc%C4%83ri-vor-fi-disponibile-pe-o-platform%C4%83-digital%C4%83-comun%C4%83-proiectul-votat-%C3%AEn-lectura-a-doua.nspx), [AND map](https://www.andsa.md/comunicate-de-presa/harta-interactiva-drumurilor-publice-nationale-instructiuni-de-utilizare/) and [Chișinău](https://mobilitatechisinau.md/?p=17562). | Prospective access point. No reusable live export or specific grant identified for the map or notices. |
| `closures-mt`, `speeds-mt` | [Transport Malta disclaimer](https://www.transport.gov.mt/disclaimer-2866) gives no clear traffic grant. [Gazette terms](https://departmentofinformation.gov.mt/en/pages/terms-of-use) restrict automated collection. | No usable incident layer. All 83 sampled speed timestamps were from May 2024. |
| `closures-im`, `speeds-im` | Isle of Man [OGL](https://csc.gov.im/other-pages/open-government-licence/) doesn't establish rights to [Roadwatch provider data](https://api-gb.one.network/legal/version/1_5?lang=en-GB) or underlying [sign data](https://readthesigns.gov.im/m/signs.php). | Causeway §5.5 restricts bulk copying and redistribution. No live speeds located. |
| `closures-gi`, `speeds-gi` | [Gibraltar](https://www.gibraltar.gov.gi/copyright-and-disclaimer) requires acknowledgement and permission for resale. [Frontier cameras](https://frontierqueue.gi/) restrict retransmission. | Prose notices only. No reusable live measurements identified. |
| `closures-va`, `speeds-va` | [Rome terms](https://romamobilita.it/azienda/note-legali/) require permission for commercial use. [RSM geographic data](https://romamobilita.it/sistemi-e-tecnologie/dataset-geografici/) CC BY 3.0 IT doesn't cover all live measurements. | Approach notices only, stations outside Vatican City. |

## Other access and quality checks

These are the remaining decisions from the gap audit, including leads with known licences.
Where a licence is clear, the last column explains why it still doesn't add a usable source.
Existing traffic sources and their credits are listed in the [service inventory](../data-sources/traffic.md).

| Audit rows | Publisher and evidence | Decision |
|---|---|---|
| `closures-ad`, `speeds-ad` | [Andorra](https://www.govern.ad/ca/avis-legal) restricts automated processing and republication. | Personal viewing only without consent. |
| `closures-al`, `speeds-al` | [ARRSH](https://www.arrsh.gov.al/drejtoria-e-qendres-kombetare-te-monitorimit-te-trafikut) monitors roads. [Open data](https://www.arrsh.gov.al/open-data) and [Instruction 12/2024](https://qbz.gov.al/pdf/5831c3f179b8fb7ad22b3c76936a968203f4d75ad345be73fcb0394cd24c0476.pdf) don't identify an accessible licensed live export. | Published notices in prose. Recheck when the national access point opens. |
| `closures-at`, `speeds-at` | [ASFINAG](https://www.mobilitaetsdaten.gv.at/en/daten/reisezeiten-f%C3%BCr-stra%C3%9Fenabschnitte-asfinag) [CC BY 4.0 conditions](https://contentportal.asfinag.at/assets/licenses/cc-by-40-asf/de/cc-by-40-asf.html) include service disclosure, wordmark and traffic-order conditions. [EVIS](https://www.mobilitydata.gv.at/daten/verkehrslage-evisat) paid. | Registration required. Salzburg already included. Vienna CC BY WFS failed on both versions tested. |
| `closures-hr`, `speeds-hr` | Hrvatske ceste [events](https://www.promet-info.hr/en/datasets_details?id=b7e8ab80-8660-57ba-df83-43d13d42b961) and [measurements](https://www.promet-info.hr/en/datasets_details?id=5d20debf-fcec-4104-9fde-ddc4bec4a5eb) under [Croatian Open Licence](https://www.promet-info.hr/_resources/doc/Otvorena%20dozvola_ENG.pdf), commercial reuse including adaptations with credit, last update, changes and links. [HAC](https://www.promet-info.hr/en/datasets_details?id=0d823ede-bcaf-4ea3-b7d9-09f02fe83b3b) lists free access without clear terms. | Approval required for the national data and associated tables. Zagreb already covered. |
| `closures-hu`, `speeds-hu` | [Magyar Közút](https://napportal.kozut.hu/) [user terms](https://napportal.kozut.hu/napp-portal-proxy/FileStorage/documents/nap_aszf_felhasznalo_2024-hu9effc1db-23d9-4447-b2fb-a5dfa0bb6fa9.pdf) §32 cover storage, commercial adaptation and redistribution for registered users. | Needs registration and approval. |
| `closures-lv`, `speeds-lv` | [Latvian State Roads events](https://transportdata.gov.lv/card/75611a36-e66b-40cf-af2c-69db48c278cf) and [traffic](https://transportdata.gov.lv/en/card/ed1f0d2c-6ad8-4823-b132-71fc69993d1c) CC0. [Platform terms](https://www.transportdata.gov.lv/lv/lietosanasnoteikumi) restrict unsafe or misleading use. | Subscription key required. Check production headers against examples marked `internalUse`. |
| `closures-li`, `speeds-li` | [Liechtenstein WMS terms](https://www.llv.li/import/atg/abiwmslizenz.pdf) require visible credit, restrict derivative licensing and heavy scripted requests. [Counts](https://opendata.swiss/dataset/dataset/verkehrsdaten-fahrrad-und-miv) require attribution. | TRAFF-X needs a contract. Monthly and quarterly counts only. |
| `closures-mc`, `speeds-mc` | [Your Monaco terms](https://yourmonaco.mc/mentions-legales-cgu) §6 require permission for reuse, transformation and redistribution. | No separate CIGM grant or usable public feed identified. |
| `closures-se`, `speeds-se` | [Trafikverket](https://www.trafikverket.se/e-tjanster/trafikverkets-oppna-api-for-trafikinformation/) CC0. | Production access requires subscription. The test service is insufficient. |
| `closures-ch`, `speeds-ch` | [FEDRO messages](https://opentransportdata.swiss/en/cookbook/road-traffic-cookbook/traffic-situations/) and counters under [ASTRA terms](https://opentransportdata.swiss/de/tac-fedro/) §§8, 11. Processed results with “Datenquelle: Verkehrsdaten-Plattform (VDP) ASTRA”. No machine-readable redistribution of raw data. | Ordinary access lasts six months (§6). Extension needs justification. Check token access and any API output first. Cantonal Zürich notices already included. |
| `closures-cz`, `speeds-cz` | [ŘSD events](https://registr.dopravniinfo.cz/en/sources/cz-ndic_d2-common-pull-v2/) and [speeds](https://registr.dopravniinfo.cz/en/sources/cz-ndic_d2-fcd-v2/) require registration and acceptance. Commercial value-added use revocable, raw redistribution needs written consent. [Brno](https://www.arcgis.com/sharing/rest/content/items/a20869c60f024dbbadf82a581617e898?f=json) lists CC BY and credits Waze and the city. | Check downstream conditions before exposing texts. Modified content mustn't credit NTIC. [Prague works](https://opendata-storage.praha.eu/PKD_opravujeme.to/Data_z_aplikace_opravujeme.to_dokumentace.html) cover selected planned restrictions. [API](https://opravujeme.to/api/action?limit=1) returned 1,478 records on 28 December with staged restrictions in HTML. No verified reuse terms. No verified upstream permission for navigation from the [Waze feed specification](https://support.google.com/waze/partners/answer/13458165?hl=en). Brno retained expired jams, delay changed without a new publication time. |
| `closures-dk`, `speeds-dk` | [Vejdirektoratet events](https://datavejviser.dk/katalog/vejdirektoratet/176e3284-e589-424f-8ea2-76c087457bec.ttl) CC BY 4.0, unlike [831](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/831) and [830](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/830) speed and reference records which both say `OTHER` with licence URL “To come”. | State events require a key. Confirm speed terms before subscribing. Copenhagen already included. |
| `closures-gb`, `speeds-gb` | [TfL terms](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service) amended OGL, credit TfL, OS and Geomni, 500 calls/minute/feed. [North East UTMC](https://www.netraveldata.co.uk/?page_id=13) OGL 3.0. [National Highways](https://developer.data.nationalhighways.co.uk/faq) and [Scotland](https://www.traffic.gov.scot/traffic-scotland-developer-hub) require onboarding. Scotland requires credit and intact links. | [National Highways §§3, 19–21](https://developer.data.nationalhighways.co.uk/terms#NCTTG) allow commercial copying, adaptation and publication from registration with branding rules and “Powered by National Highways’ Transport Data Feeds”. Limit 10 calls/minute/key. Confirm NTIS sensor rights separately from restricted fused vehicle data. WebTRIS historical. Wales works already included. Northern Ireland RSS lacks locations. |
| `closures-it`, `speeds-it` | [Turin and 5T](https://muoversiatorino.it/it/open-data/) IODL 2.0. [CCISS RDS-TMC](https://www.cciss.it/web/cciss/database-rds-tmc) is a separate table with no verified redistribution grant. | Same direction code mapped to opposite bearings. Do not infer direction from code order. No open national access confirmed. Bologna, South Tyrol and A22 already included. |
| `closures-lu`, `speeds-lu` | Luxembourg City [ArcGIS](https://maps.vdl.lu/arcgis/rest/services/DYNDATA/TRAFIC_INFO/FeatureServer) lacks a verified licence. [CITA travel times](https://data.public.lu/fr/datasets/cita-temps-parcours/) CC0. | No independent line or observation time in sign KML. PCH and CITA already covered. |
| `closures-pl`, `speeds-pl` | [GDDKiA](https://kpd.gddkia.gov.pl/index.php/en/data-reuse-conditions/) requires credit, retrieval date, time and zone, processing notice and disclaimer. Gdynia [speeds](https://otwartedane.gdynia.pl/pl/dataset/aktualne-predkosci-na-poszczegolnych-segmentach) and [geometry](https://otwartedane.gdynia.pl/pl/dataset/segmenty-drog-dla-ktorych-zbierane-sa-dane-o-predkosciach-i-natezeniach) list Creative Commons Attribution. | National access needs a certificate. Gdynia lacks measured/default flags, hundreds of 50.00 values per sample, implied speeds up to 997 km/h. |
| `closures-si`, `speeds-si` | Slovenian NAP lists free CC BY-SA 4.0 on [events](https://www.nap.si/en/datasets_details?id=25d05e67-5973-4a54-8f4d-2d50f6674653), [FCD](https://nap.si/sl/datasets_details?id=098a555a-ee15-2b48-5b13-60ce8b6f2e59), [paired table](https://nap.si/sl/datasets_details?id=bcaac9d6-ea99-4938-bdc6-4944f025c6db) and [counters](https://nap.si/en/datasets_details?id=ca5836ec-72c2-4194-bde5-d04cad767954). | Need [OAuth approval](https://www.nap.si/resources/doc/nap_B2B_en.pdf) and a way to distribute adaptations under the same terms with credit and change notices. The [Alert-C table](https://www.nap.si/en/datasets_details?id=06fb3515-28fe-179e-c8a6-dedbf2fac55b) also lists CC BY-SA 4.0. [Promet website terms](https://www.promet.si/en/kolofon#pp-tos) limit reproduction to non-commercial use. |
| `closures-sk`, `speeds-sk` | [SSC](https://www.cdb.sk/sk/dopravne-informacie-rds-tmc/datove-sluzby-v-standarde-DATEX-II.alej) [terms](https://www.cdb.sk/files/documents/cestna-databanka/situacne-di/ssc_cdb_terms_of_use_traffic_information_sk_norecstriction.pdf) v1.0.1 allow commercial value-added use, require downstream acceptance and disclaimer, written consent for raw transfers and different credit for modified content. | Signed application and certificate required. [Trnava](https://opendata.trnava.sk/en/dataset/trasy-aktualne-dojazdove-casy) CC BY 4.0 trips returned empty, lane measurements lack reliable directions. |
| `closures-fr`, `speeds-fr` | [Grenoble](https://www.data.gouv.fr/api/1/datasets/troncons-routiers-et-trafic/) ODbL. [Paris](https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/circulation_evenement) and national and regional coverage in the service inventory. | No verified state legend for Grenoble, same lines duplicated across zooms. Paris already included as notices. Toll operators and Lyon require access. |
| `closures-gr`, `speeds-gr` | [Hellastron](https://data.nap.gov.gr/dataset/real-time-traffic-information-from-vms-in-hellastron-network) and [Egnatia](https://data.nap.gov.gr/dataset/egnatia-odos-rtti-vms-grevena) signs CC BY 4.0. [Olympia](https://www.olympiaodos.gr/en/terms/) restricts reuse. [Thessaloniki](https://data.nap.gov.gr/dataset/network-speed-current) ODbL. | Signs lack stretches and validity. FCD lacks a reliable direction join, often just one vehicle. Attiki Odos already included. |
| `speeds-is` | [IRCA terms](https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/terms-and-conditions) CC BY 4.0, credit with download time. [Reykjavík](https://reykjavik.is/frettir/2019/fylgst-med-umferdarthunga) describes a 2019 project. | Samples already 23 minutes old with direction discrepancies. No verified current city grant. |
| `closures-no`, `speeds-no` | [Statens vegvesen messages](https://www.vegvesen.no/fag/teknologi/apne-data/et-utvalg-apne-data/datex/hva-er-datex/) and [travel times](https://dataut.vegvesen.no/dataset/reisetider) NLOD 2.0. | Both already included. Keep Norwegian text and the existing guards against stale travel times. |

## Germany and commercial traffic

**Autobahn and INRIX (`closures-de`, `speeds-de`).** The [Autobahn website](https://verkehr.autobahn.de/)
and [Impressum](https://www.autobahn.de/impressum) did not establish redistribution rights for the
JSON warnings. [INRIX website terms](https://inrix.com/site-terms/) limit commercial exploitation of
website material and give no downstream licence to Autobahn customers' feeds. The [Mobilithek offer](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000003091005)
for delays and closures identifies restricted use, free of charge, with custom terms. It's a
different distribution. Leave `TRAFFIC_AUTOBAHN_INRIX` off. [ADR 0010](../decisions/0010-autobahn-traffic-feed.md)
already accepts a residual risk for authority roadworks and closures. This review found no basis
for extending it. Hamburg's [city publication](https://metaver.de/trefferanzeige?docuuid=22E00411-7932-47A6-B2DA-26F6E3E22B5E)
has its own dl-de/by-2-0 grant for the traffic states.

[BayernInfo](https://www.bayerninfo.de/de/datenangebot/daten-iv) directs roadworks users to Mobilithek.
[Website terms](https://www.bayerninfo.de/de/nutzungsbedingungen) require a written contract for commercial reuse.
[NRW](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000003477001) attaches GeoNutzV,
[Hessen](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/756145735293898752) requires a linked source, changes and retrieval year for static data.
The [Südwest measurements](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000003216000)
and [locations](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000003217000) have GeoNutzV under
`contentStandard`, empty licence fields and restricted-use status. Verify the terms on subscription.
All need provider access. The [Berlin archive](https://api.viz.berlin.de/daten/verkehrsdetektion/)
credits Digitale Plattform Stadtverkehr Berlin under dl-de/by-2-0. Its grant doesn't establish
reuse of the [live display](https://viz.berlin.de/). The archived hourly readings are too old.
Dortmund and other regional works already run.

The following Mobilithek offers have clear licences and still need access. Cologne lists
dl-zero-de/2.0 for [traffic states](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000002900001),
[sections](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000002900003) and
[detectors](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/110000000002899003).
Potsdam lists [CC0 observations](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/1059538226858844160)
with [CC BY 4.0 base data](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/1059534705187004416).
[Autobahn Nord](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/781571665935880192)
attaches GeoNutzV to detector data. See the [subscription list](../data-sources/licence-requests.md).

[TomTom](https://developer.tomtom.com/terms-and-conditions) restricts caching (§11.4) and competing
derived databases. [HERE platform terms](https://legal.here.com/en-gb/terms/here-platform-terms)
limit caching and restrict reuse in competing services and databases requiring free redistribution.
[Waze for Cities](https://www.waze.com/wazeforcities/) requires partnership.
No verified right to republish those services through our traffic API. The [CyNAP Waze record](https://traffic4cyprus.org.cy/en/dataset/waze_traffic)
also has the portal conditions above.

## Leads outside the European routing graph

The [earlier expansion list](2026-11-region-expansion.md) also mentions US services.
[511 SF Bay](https://511.org/open-data) requires a token, and [511NY](https://511ny.org/developers)
returned its map without establishing developer reuse terms. [USDOT WZDx](https://www.transportation.gov/av/data/wzdx)
describes an exchange standard. It doesn't establish a common grant for every state feed.
[NYC DOT](https://www.nyc.gov/html/dot/html/about/datafeeds.shtml) lists traffic speeds from
multiple agencies. We haven't established rights for each distribution. None covers roads we route on.
