# Live parking licences · 28 December 2026

**Three direct feeds qualify in Germany.** Herrenberg, Ulm and Verkehrsverbund
Rhein-Neckar (VRN) together yielded eight and nine usable counts in two sets of
samples. They provide no new country, so Germany remains partially covered.
See [how the service uses them](../data-sources/parking.md#additional-public-counters).

This review covers all 49 `parking-*` country records from 27 December, including the
extra Brno/Olomouc, Trnava, Bordeaux and Turin notes, plus the ParkAPI publisher index
and [bike parking lead](2026-12-popular-times.md#1-open-live-occupancy-feeds).
The question is whether we may poll, cache, combine, transform and publicly redistribute
operator readings, including in commercial applications. If that remains unclear, keep
the source off. A working endpoint or permission to view an app is insufficient.
An open inventory can still fail as a live feed for lack of current, unambiguous car counts.

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) allows those uses with attribution, a licence link and an indication
of changes. [CC0](https://creativecommons.org/publicdomain/zero/1.0/) has no attribution requirement. Neither requires share-alike.
[ODbL](https://opendatacommons.org/licenses/odbl/1-0/) requires notices, share-alike and making a publicly used derivative
database or its changes available. In every case service access and data quality
are separate checks.

## Direct operators in Germany

- **Stadt Herrenberg**. The [city’s own dataset](https://munigrid.de/hbg/dataset/park-api) on [Munigrid](https://www.munigrid.de/hbg/)
  explicitly links the [stadtnavi JSON](https://api.stadtnavi.de/herrenberg/parking/parkapi.json) and specifies CC0 1.0.
  [MobiData’s separate catalogue record](https://mobidata-bw.de/dataset/parkdaten-herrenberg) says dl-de/by-2-0.
  Use the city’s original under CC0, with credit. The city describes barrier and
  ground-sensor measurements. At 10:10 and 10:20 UTC all three car counts changed.
  The corresponding [v3 example](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=herrenberg&limit=2) confirms the offsetless clock is UTC.
  Exclude the motorhome counter, forecasts and records without data.
- **Ulmer Parkbetriebs-GmbH** ([operator](https://parken-in-ulm.de/impressum)).
  The [minute feed and its terms](https://parken-in-ulm.de/parkdaten/) explicitly cover live garage counts.
  [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0) allows commercial copying, processing, combination and
  redistribution with credit, dataset reference, licence link and change notice.
  No share-alike. The documented empty JSON request to [the read endpoint](https://parken-in-ulm.de/get_parking_data)
  gave 11 garages at 10:26 and 10:30 UTC. Its ten-minute freshness rule applies.
  [The operator’s board](https://parken-in-ulm.de/) showed zero during renovation and outside opening
  hours. Keep positive counts only, with a unique public car park of the same name
  in our local OSM index. Four then five matched. The [older CC0 city series](https://datenhub.ulm.de/ckan/dataset/ulmer-parkhauser-belegungsdaten)
  stopped in May 2024. [Salzstadel’s newer series](https://datenhub.ulm.de/ckan/dataset/parkhaus-salzstadel-belegungsdaten)
  stopped on 13 October 2026, the same timestamp as [ParkAPI](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=ulm_sensors&limit=5).
- **Verkehrsverbund Rhein-Neckar GmbH**. [P+R-Parkplätze mit VRN-Parksensorik](https://opendata.vrn.de/datasets/pr-parkplaetze-mit-vrn-parksensorik)
  explicitly includes the [near-real-time layer](https://spatial.vrn.de/data/rest/services/P_R_Sensorik__Realtime_/FeatureServer/1/query?where=1%3D1&outFields=*&f=geojson).
  [ODC-By 1.0](https://opendatacommons.org/licenses/by/1.0/) §§2.4, 3 and 4 permit commercial copying, extraction,
  adaptation and redistribution. Preserve notices, convey the database under those
  terms with the licence URI and attribute public output. No ODbL-style obligation
  to publish changes. Keep this snapshot separate without history, link the database
  and licence and use only factual fields. Exclude photos and other third-party content.
  [VRN’s registration clauses](https://opendata.vrn.de/nutzungsbedingungen) address Open Service and timetable downloads.
  The public parking record links ArcGIS directly and gives no such condition.
  Of 16 rows, eight had readings. Seven did not balance against the published
  capacity, including zero free and zero occupied out of 32. The remaining sensor
  went from 46 to 45 free of 61 between 10:15 and 10:25 UTC. Use the
  [FeatureServer’s](https://spatial.vrn.de/data/rest/services/P_R_Sensorik__Realtime_/FeatureServer/1?f=pjson) `reatime_data_updated` as spelled. The corresponding
  [MapServer](https://spatial.vrn.de/data/rest/services/P_R_Near_Realtime_pg/MapServer/15/query?where=1%3D1&outFields=*&outSR=4326&f=geojson) encoded the same bulletin an hour ahead and had different
  capacities. Ignore its clock and totals. Count only complete public P+R readings.
  No blanket permission inferred for Mannheim’s separate stream.

## ParkAPI review

The [v3 index](https://api.mobidata-bw.de/park-api/api/public/v3/sources) had 71 sources. 46 had a null licence and four had an
empty string. Of those 50, 22 were active, 25 disabled, two failed and one was
provisioned. Twenty others state CC BY 4.0, CC0 or DL-DE-BY 2.0. The remaining
entry is Toll Collect. [ParkAPI](https://api.mobidata-bw.de/park-api/documentation/public.html) links [terms](https://mobidata-bw.de/pages/nutzungsbedingungen) listing TRIAS
and carpool offers. The [car](https://mobidata-bw.de/dataset/gebuendelte-parkdaten-bw) and [bike](https://mobidata-bw.de/dataset/gebundelte-fahrradabstellanlagen-baden-wurttemberg) bundles say
dl-de/by-2-0 and list providers, including dynamic ones. That is insufficient
evidence for a missing operator grant. Do not extend the ParkAPI filter.
All entries below stay off through that route, including the three for which
we use a publisher directly.

| Source UIDs | Check and decision |
|---|---|
| `herrenberg`, `ulm_sensors`, `vrn_p_r` | Direct sources above. [VRN’s ParkAPI copy](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=vrn_p_r&limit=5) includes sites without active counts. |
| `pbw`, `stuttgart_carparks` | [PBW](https://www.pbw.de) lists services. [Stuttgart’s CC BY 4.0 record](https://opendata.stuttgart.de/dataset/parken) points back to the state bundle and [defers to its restrictions](https://opendata.stuttgart.de/api/3/action/package_show?id=parken). Neither establishes individual operator rights. [Stuttgart](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=stuttgart_carparks&limit=1) also reports PBW sites. |
| `mannheim`, `mannheim_disabled`, `vrn_p_r_mannheim` | [Mannheimer Parkhausbetriebe](https://www.parken-mannheim.de) offers parking information. [City catalogue search](https://mannheim.opendatasoft.com/api/explore/v2.1/catalog/datasets?where=search%28%22Parken%22%29) found no matching grant. The latter two have no publisher URL in the index. Do not assign the VRN sensor terms by geography. |
| `p_m_bw`, `p_m_sensade`, `pum_bw` | [Mitfahren BW](https://mitfahren-bw.de/mitfahrparkplaetze.html) and [Sensade](https://sensade.com/) give no verified live licence. The [ministry’s static CSV](https://mobidata-bw.de/dataset/p-m-parkplatze-baden-wurttemberg) is [DL-DE Zero 2.0](https://www.govdata.de/dl-de/zero-2-0), covering sites and road assignments. |
| `friedrichshafen_sensors`, `friedrichshafen_easypark` | [City](https://www.friedrichshafen.de/wirtschaft-mobilitaet/anreise-parken/parken/) and [EasyPark inventory](https://mobidata-bw.de/dataset/parken-friedrichshafen). The dl-de/by-2-0 survey covers mapped parking in 2023. No grant found for current sensor readings. |
| `aalen`, `buchen`, `bietigheim_bissingen` | [Stadtwerke Aalen](https://www.sw-aalen.de/privatkunden/dienstleistungen/parken/parkhaeuser), [Buchen](https://www.buchen.de/ueber-buchen/kostenlos-parken.html) and [Bietigheim-Bissingen](https://www.bietigheim-bissingen.de/wirtschaft-verkehr-einkaufen/mobilitaet/) publish visitor or mobility information. No express right to redistribute current counts found on these pages. |
| `heilbronn_goldbeck`, `ellwangen_sensit`, `ellwangen` | [Stadtwerke Heilbronn](https://www.stadtwerke-heilbronn.de/swh/parken-und-laden/parken/) provides parking information. [Nedap SENSIT](https://ellwangen.nedapparking.com) requires login. No matching open live grant from [Ellwangen](https://www.ellwangen.de). |
| `kienzler_stuttgart`, `kienzler_ulm`, `kienzler_rad_safe`, `kienzler_bike_and_ride`, `kienzler_offenburg`, `kienzler_vrn`, `kienzler_vvs` | [Stuttgart](https://stuttgart.bike-and-park.de), [Ulm](https://ulm.bike-and-park.de), [Rad-Safe](https://www.rad-safe.de), [Bike and Ride Box](https://www.bikeandridebox.de), [Offenburg](https://www.fahrradparken-in-offenburg.de), [VRN](https://www.vrnradbox.de) and [VVS](https://vvs.bike-and-park.de) lead to booking or consent screens. [VRN’s ODbL bike inventory](https://opendata.vrn.de/datasets/fahrradabstellanlagen) is static. No independent live locker licence verified. [Example](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=kienzler_vrn&limit=2) shows paid bike lockers. VVS failed in the index. |
| `velobrix` | [Vendor](https://www.velobrix.de/) offers equipment. Failed in v3, listed as static in the bike bundle. No open live service verified. |
| `singen` | Provisioned with an empty licence and no publisher link. The bundle lists static data. |
| `toll_collect` | [SID](https://company.toll-collect.de/de/produkte-loesungen/daten-geoinformationssysteme/lkw-stellplatzinformationsdienst/) describes registered partner access under [separate terms](https://company.toll-collect.de/go/sid-agb-lb). [Sample](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=toll_collect&limit=1) is restricted to trucks despite `purpose=CAR`. No passenger-car source. |

The following remaining UIDs all had `realtime_status=DISABLED` and no licence
in the index. For these, absence of a live stream suffices to exclude them.
The links identify the publisher leads checked, without implying shared terms.

- Municipal and survey records. [`esslingen`](https://www.esslingen.de/mobilitaet-und-klimaschutz/parken), [`keltern`](https://www.keltern.de/startseite),
  [`reutlingen`, `reutlingen_disabled`, `reutlingen_bike`](https://www.reutlingen.de),
  [`ladenburg_parkraumcheck`](https://www.ladenburg.de/de/Entdecken-Geniessen/Parkplaetze),
  [`park_raum_check_sachsenheim`](https://www.sachsenheim.de/),
  [`park_raum_check_kehl`](https://www.kehl.de/im+fokus/fokusthema+nr_+2/parkpad), [`neckarsulm`](https://www.neckarsulm.de),
  [`pforzheim`](https://www.pforzheim.de), [`radolfzell`](https://www.radolfzell.de/Umwelt-und-Mobilitaet/Mobilitaet/Parken) and
  [`freiburg_scanner`](https://www.freiburg.de/pb/2551535.html). [Freiburg’s garage figures](https://mobidata-bw.de/dataset/parkdaten-freiburg)
  are a different stream.
- Operator directories. [`apcoa`](https://devzone.apcoa-services.com/) requires sign-in.
  [`goldbeck`](https://www.goldbeck-parking.de), [`huefner`](https://www.ps-huefner.de/parken.php), [`bb_parkhaus`](https://www.bb-parkhaus.de),
  [`vrs-p-r`](https://www.region-stuttgart.org/de/bereiche-aufgaben/mobilitaet/park-ride/) and [`opendata_swiss`](https://data.opentransportdata.swiss/de/dataset/parking-facilities) (404).
  The four individual VRS sensor feeds have separate licence fields.
- Bike and network records. [`nagold_bike`](https://www.nagold.de/),
  [`freiburg_vag_bike`](https://www.vag-freiburg.de/mehr-mobilitaet/mehr-fahrrad/fahrradboxen), [`konstanz_bike`](https://www.konstanz.de/)
  and [`radvis_bw`](https://www.aktivmobil-bw.de/radverkehr/raddaten/radvis-bw/).

## Country records marked unclear

These twelve rows were marked `unclear` in the 27 December survey. All stay off for now.

| Audit ID | Publisher evidence and decision |
|---|---|
| parking-ad | [Andorra la Vella SIT](https://sit.andorralavella.ad/arcgis/sharing/rest/content/items/34ccdc35e454466783d910af06ad5f32?f=json) has a public item with null `licenseInfo`. [The layer](https://sit.andorralavella.ad/server/rest/services/Aparcaments/AparcamentsComunals_SQLserver/MapServer/0/query?where=1%3D1&outFields=ID_POI,NOM,FREEOCCUPANCY,TOTALOCCUPANCY&outSR=4326&f=json) mixes car and coach parking, has missing IDs and gives no measurement time with the counts. [Encamp](https://www.comuencamp.ad/actualitat/noticies/encamp-incorpora-un-sistema-de-senyalitzacio-dinamica-per-informar-de-les-places-d2019aparcament-disponibles-i-facilitar-la-mobilitat) describes dynamic signs. Neither establishes republication rights. |
| parking-bg | [Sofia / ЦГМ](https://urbandata.sofia.bg/dataset/park-ride-facilities-sofia) explicitly leaves the licence unspecified. The [councillor’s CC BY 4.0 proposal](https://stavrev.net/document/zadalzhavane-na-tsentar-za-gradska-mobilnost-ead-da-publikuva-kato-otvoreni-danni-informatsiya-za-zonite-za-pochasovo-plateno-parkirane-i-parkingite-koito-druzhestvoto-stopanisva/) is marked *Отхвърлен* (rejected). The [national portal instructions](https://sipbg.gov.bg/bgnap/portal/en/instructions) give no separate permission for those counters. |
| parking-cy | [Nicosia vacancies](https://www.data.gov.cy/el/dataset/trehoysa-diathesimotita-horon-stathmeysis-dimoy-leykosias) and [locations](https://www.data.gov.cy/el/dataset/dimotikoi-horoi-stathmeysis-toy-dimoy-leykosias) carry CC BY 4.0. The [lot list](https://www.nicosia.org.cy/rss/general/?path=/discover/parking/&num=200) and [live XML](https://www.nicosia.org.cy/el-GR/rss/parkingspaces/) both opened the municipal HTML home page. [Public Works parking](https://www.traffic4cyprus.org.cy/dataset/parking_areas) and [P+R](https://www.traffic4cyprus.org.cy/dataset/park_and_ride) are CC BY 4.0 static DATEX II, updated less than annually. [Pafos](https://pafos.org.cy/en/smart-city/smart-parking/) describes sensors and user access without a licensed counter export. |
| parking-cz | [OpenDataBrno](https://www.arcgis.com/sharing/rest/content/items/d6c4f8fbcf0544a8b4ffd41570044a8f?f=json) says CC BY with no version or licence link. The [data](https://services6.arcgis.com/fUWVlHWZNxUvTUh8/arcgis/rest/services/carparks_live1/FeatureServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=geojson) again had a future `startdate` (11:00 UTC before 10:15 UTC), null geometry and a separate subscriber count. [Olomouc / Invipo](https://data-ol.invipo.partners/dataset/seznam-parkovist-s-aktualni-obsazenosti) says ODbL. [Jeremenkova](https://data-ol.invipo.partners/api/datasets/v1/city-dashboard/parking/list?outputType=json) had 387 total against 340 capacity without an observation time. [Prague’s Golemio](https://api.golemio.cz/docs/openapi/) requires a token. |
| parking-gi | [Gibraltar Parking](https://play.google.com/store/apps/details?hl=en_US&id=io.smartsys.gibraltar) is a Smart Parking app. Its supplier’s [general terms](https://smartcloud-static-content.smartsys.io/Master/terms.html) limit use to personal, non-commercial purposes and restrict automated retrieval. Applicability to GPMSL’s data is uncertain. Neither [Gibraltar Car Parks](https://gibcarparks.com/) nor [Parking Gibraltar](https://www.parkinggibraltar.com/) supplies a separate grant. |
| parking-is | [Reykjavík](https://reykjavik.is/bilastaedi/bilahus) serves [seven integers](https://reykjavik.is/reykjavik-parking/occupancy?lots=1,557,605,606,679,740,775) without measurement times or coordinates. No explicit licence for the counters. The [statute](https://www.althingi.is/lagas/nuna/2018045.html) hit a verification page. [Akureyri](https://www.akureyri.is/nytt-hja-bifreidastaedasjodi-new-solutions-for-parking) and [Parka](https://parka.app/is-is/smart-access) describe parking services without a licensed availability feed. |
| parking-je | [Jersey](https://www.gov.je/Travel/Motoring/Parking/pages/carparkspaces.aspx) publishes [live JSON](https://sojpublicdata.blob.core.windows.net/sojpublicdata/carpark-data.json). Charles Street said open with 61 spaces alongside a closure notice. [Gov.je](https://www.gov.je/Pages/Terms.aspx) allows research, private study and internal copying. No [OGL-J](https://www.gov.je/ServiceManual/opendata/Pages/open-government-licence-jersey-ogl-j-v1-0.aspx) designation verified for this export. The [official catalogue](https://opendata.gov.je/dataset?q=parking) only lists locations under OGL-J. [OpenData.je](https://opendata.je/docs/endpoints/carparks/lookup/) failed DNS. |
| parking-lu | [CFL](https://data.public.lu/fr/datasets/liste-des-p-r-cfl/) specifies “Other (Open)”. The [portal’s CC0 default](https://data.public.lu/fr/pages/legal/terms) has exceptions. The [resource metadata](https://data.public.lu/api/1/datasets/liste-des-p-r-cfl/), [discussion](https://data.public.lu/api/1/discussions/?for=64d4dae4e86e5e591b916ef5) and [CFL legal index](https://www.cfl.lu/fr-fr/legalinfos/detail/mentionslegales) do not clarify the API rights. No terms tying it to CFL’s [DATEX II](https://pr-mobile-a.cfl.lu/DatexII) and [directory](https://pr-mobile-a.cfl.lu/OpenData/ParkAndRide/). Even a positive count can accompany `parkingNotAllowed`. [INDIGO’s ODbL APDS and NeTEx listing](https://data.public.lu/fr/datasets/indigo-open-data-lu/) describes capacity and location. Luxembourg City has its own live grant. |
| parking-me | [Budva](https://parkingservisbudva.com/) reserves rights. [Podgorica](https://parkingservis.podgorica.me/slobodna-mjesta/) and its [other site](https://parkingservispg.me/slobodna-mjesta/) give no open counter terms. Its [JSON](https://parkingservis.podgorica.me/wp-json/pspg/v1/parking) repeated 666 for seven sites with old timestamps. |
| parking-rs | [Belgrade](https://www.parking-servis.co.rs/lat/garaze-i-parkiralista) reserves rights. No specific licence or timed export found on the [garage page](https://www.parking-servis.co.rs/garaza-obilicev-venac). The open records for [Niš](https://data.gov.rs/sr/datasets/parking/) and [Kragujevac](https://data.gov.rs/sr/datasets/parking-kragujevats/) cover inventories. |
| parking-sk | Trnava Transport Department’s [CC BY 4.0 API sample](https://opendata.trnava.sk/en/dataset/zoznam-parkovisk-s-aktualnou-obsadenostou) describes a two-space on-street site without a reading time. The [aggregate series](https://opendata.trnava.sk/en/dataset/agregovany-prehlad-monitoringu-parkovania) lagged by hours in the survey. Neither supports a current garage count. |
| parking-se | Linköping permits free download and use in its [catalogue](https://www.linkoping.se/open). No explicit commercial republication terms for [Dukaten](https://api.dukaten.parkknowit.com/api/parkings). Zero appears alongside `NoSupport`, and the counter has no measurement time. The [dataset details](https://www.linkoping.se/open/details?esc_entry=14&esc_context=1) say public access. [Stockholm’s specific terms](https://www.stockholmparkering.se/om-oss/oppen-data--api/) encourage caching and explicitly say that the visitor-space field is capacity despite older descriptions. |

## Other exclusions and alternative leads

The table includes alternatives to already selected sources. A reference to the survey
means the 27 December access or quality check, including the implementation follow-up.
A failed recheck leaves that decision in place.

| Audit ID | Publisher evidence and decision |
|---|---|
| parking-al | [Tirana’s terms](https://tp-api.tirana.al/terms) §§3 and 5 restrict systematic collection. The [OpenAPI](https://tp-api.tirana.al/openapi/) MIT label accompanies zones and payment examples. The [city’s CC BY inventory](https://ckan.tirana.al/dataset/parkime-nentokesore) covers underground facilities. No licensed live resource identified. |
| parking-at | [ÖAMTC](https://mobilitaetsdaten.gv.at/daten/parkgaragen-und-park-ride-anlagen-json) specifies a paid contract for its JSON. Salzburg is separate. |
| parking-ba | [Tuzla](https://siktz.ba/parking/) / [BH Telecom](https://www.bhtelecom.ba/usluge-za-privatne-korisnike/2022/09/usluga-pametni-parking-bh-telecoma-u-tuzli-od-1-septembra/) and [Mostar Parking](https://moparking.ba/smart-parking-sustav-u-mostaru-pusten-u-funkciju-slobodna-mjesta-dostupna-u-stvarnom-vremenu/) offer parking services and apps. No grant found for republishing sensor data there or from [Sarajevo](https://www.parking-sarajevo.ba/) or [Banja Luka](https://starisajt.banjaluka.rs.ba/%D1%83-%D1%84%D1%83%D0%BD%D0%BA%D1%86%D0%B8%D1%98%D0%B8-%D0%B0%D0%BF%D0%BB%D0%B8%D0%BA%D0%B0%D1%86%D0%B8%D1%98%D0%B0-%D0%BF%D0%B0%D0%BC%D0%B5%D1%82%D0%BD%D0%B8-%D0%BF%D0%B0%D1%80%D0%BA%D0%B8/?sr_pismo=lat). |
| parking-be | [Liège](https://opendata.liege.be/api/explore/v2.1/catalog/datasets/shop-and-drive-real-time) offers CC0 timed bays. Old change times and individual spaces cannot establish garage availability. [Brussels](https://data.mobility.brussels/fr/info/parkingpublic/) CC0 covers public facilities. [Antwerp](https://www.slimnaarantwerpen.be/nl/over-ons/databronnen) partner access in the survey, no anonymous live grant verified. Ghent already runs. |
| parking-dk | [Vejle](https://admin.opendata.dk/api/3/action/package_show?id=vejle-parkering) CC0. The survey found conflicting totals, overlapping counters and no observation time. [Aarhus](https://admin.opendata.dk/api/3/action/package_show?id=parkeringshuse-i-aarhus) says updates are suspended despite CC BY 4.0. |
| parking-ee | [Tallinn register](https://opinfo.tallinn.ee/opendata/lkv) and [Tartu zones](https://gis.tartulv.ee/arcgis/rest/services/Liikluskorraldus/LI_parkimisalad/MapServer) lack live counts. [Parksol’s port installation](https://parksol.lt/news/case-study-parksol-indipark-system-port-tallinn-estonia/) documents the system without offering a reusable public stream. |
| parking-fi | [Oulu](https://avoindata.suomi.fi/data/fi/dataset/oulun-kaupungin-pysakointilaitosten-tilatiedot) CC BY 4.0 with [service instructions and load limits](https://wp.oulunliikenne.fi/avoin-data/rajapintojen-kayttooikeusehdot/). Duplicate entrances and undated counts in the survey. PETI is static. |
| parking-fo | [Smart Park Føroyar](https://www.smartpark.fo/) gives no verified reuse terms. The [five readings](https://www.smartpark.fo/api/parking/locations) still date from May or June. |
| parking-gg | [Digimap](https://gsy.maps.arcgis.com/sharing/rest/content/items/fcbc409ac4aa4ff6839b57bd95af1ea4?f=json) identifies States of Guernsey copyright on an accessible parking layer. [Guernsey Airport](https://www.airport.gg/passenger-information/parking) supplies visitor information. No licensed occupancy data identified. |
| parking-gr | [Patras](https://catalog.data.patras.gr/dataset/patras-smart-city-parking) / [terms](https://data.patras.gr/terms-and-privacy/) limited copying to personal use in the survey. No readable replacement terms on recheck. The [national catalogue](https://data.nap.gov.gr/api/3/action/package_search?q=parking) returned truck facilities, road data, services and car rental. |
| parking-hu | [Budapest Közút](https://nap.budapestkozut.hu/datex/parking/parking_table.xml) serves XML. [NAP](https://napportal.kozut.hu/en/#/configuration/data-provider/profile/43) [user terms v4](https://napportal.kozut.hu/napp-portal-proxy/FileStorage/documents/nap_aszf_felhasznalo_2024_en3bbbfc38-3054-4c66-b9ad-28d98bcc0db6.pdf) §§6–7 and 32 in the survey grant storage, adaptation, republication and commercial use to registered users. No separate anonymous grant established. |
| parking-ie | [Dublin](https://data.smartdublin.ie/en/dataset/multi-story-car-parking-space-availability) lists CC BY. [Its XML](https://opendata.dublincity.ie/TrafficOpenData/CP_TR/CPDATA.xml) still returned service unavailable. The [accessible bays](https://data.smartdublin.ie/en/dataset/accessibility-parking-bay-realtime-status-api-dcc) are a different unit. |
| parking-im | [Douglas](https://www.douglas.gov.im/carparks/) supplies car park details. Neither [Smart Island](https://www.smartisland.im/open-data) nor the [OGL text](https://csc.gov.im/other-pages/open-government-licence/) ties a right to reuse to a council occupancy feed. |
| parking-xk | [Prishtina](https://prishtinasmartcity.com/), the [parking map](https://prishtinaparking.net/harta/) and [Cacttus](https://www.cacttus.com/news/projekti-prishtina-parking-ka-perfunduar-me-sukses-jane-shtuar-shtylla-dhe-vende-parkimi-per-te-permiresuar-organizimin-e-parkimit-dhe-trafikut-ne-qytet) describe public facilities and sensors. No licensed export found. |
| parking-lv | The [two](https://transportdata.gov.lv/en/card/48e3fc9b-f17f-4357-8a2a-4a07628a5b1c) [national records](https://transportdata.gov.lv/en/card/99ef71f0-fa07-4ea3-add7-7e74c096ebcf) describe CC0 static tables in the survey. [Rīga](https://www.rigassatiksme.lv/lv/par-mums/publiskojama-informacija/atvertie-dati/) returned 403. [Coding the Curbs](https://viedariga.lv/projekti/coding-the-curbs/) describes a pilot without a matching licensed status stream. |
| parking-li | [Liechtenstein’s CC BY 4.0 terms](https://www.opendata.li/de/nutzungsbedingungen) apply to portal datasets. [Vaduz](https://www.vaduz.li/wohnen-umwelt/umwelt-mobilitaet/parken-ladestationen) gives locations and fees. No linked counter export. [Schaan](https://www.schaan.li/gemeinde-politik/dienste/oeffentliche-parkplaetze) page missing. |
| parking-lt | [JUDU](https://www.arcgis.com/sharing/rest/content/items/334ec240090841d9b7f38848b35651b4?f=json) explicitly assigns CC BY-NC 4.0. The [announcement](https://judu.lt/nuo-siol-atvira-realaus-laiko-informacija-apie-judu-uzdaru-aiksteliu-uzimtuma/) of live access does not lift the commercial restriction. |
| parking-mt | [TomTom availability](https://docs.tomtom.com/parking-api/documentation/parking-availability/parking-availability-api/parking-availability) needs a key. No permission verified for retaining and redistributing counts from the [service terms](https://docs.tomtom.com/legal/terms-and-conditions). No parking status service found in the [Transport Malta index](https://geoservices.transport.gov.mt/arcgis/rest/services?f=pjson). |
| parking-md | [Government catalogue](https://dataset.gov.md/api/3/action/package_search?q=parcare&rows=1) returned no matches. [RParking](https://rparking.md/platforma-rparking) describes its platform, [AmigoPark](https://www.amigosharing.md/amigopark) gave no readable terms and the [ANTA map](https://www.anta.gov.md/content/anta-%C8%99i-and-au-lansat-harta-interactiv%C4%83-parc%C4%83rilor-publice-din-republica-moldova) failed to load. No licensed live export verified. |
| parking-mc | [Monaco Parkings](https://dispo.monaco-parkings.mc/) shows figures. [Terms](https://www.parkings.gouv.mc/conditions-utilisation.html) limited use to personal purposes in the survey. The recheck failed certificate validation. Scope on the separate counter host unresolved. |
| parking-mk | [Skopje Smart Parking](https://parking.skopje.smartcity.telekom.mk/) and its [JSON](https://parking.skopje.smartcity.telekom.mk/parking?withParkingSpaces=1) mix facilities with and without sensors. No verified reuse terms, trustworthy observation times or [national alternative](https://data.gov.mk/api/3/action/package_search?q=%D0%BF%D0%B0%D1%80%D0%BA%D0%B8%D0%BD%2A+OR+%D0%BF%D0%B0%D1%80%D0%BA%D0%B8%D1%80%2A+OR+parking%2A&rows=25). |
| parking-nl | [Nijmegen](https://opendata.nijmegen.nl/dataset/parkeergarages/1d00b990-83c3-4709-a788-ee245fe1a371) CC BY 4.0 overlaps RDW. [Groningen](https://data.groningen.nl/datasets?search=parkeren) did not establish redistribution terms for Kardinge. Utrecht’s CC0 does not cover the whole [Technolution index](https://opendata.technolution.nl/opendata/parkingdata/v1). RDW `limitedAccess` facilities still require an account. |
| parking-no | The [national register](https://transportportal.no/en/datasets/7b89873c-b910-35b9-9764-48ac47437c81/parking-register) describes facilities. [Ledig Parkering](https://api.ledig-parkering.no/) requires API credentials. |
| parking-pl | [Gdańsk TRISTAR](https://ckan.multimediagdansk.pl/dataset/otwarte-dane-tristar-w-gdansku/resource/4e265d54-5f6f-4466-80f2-f1241db7bf13) has attribution and currency requirements. The [live feed](https://ckan2.multimediagdansk.pl/parkingLots) timed out again. |
| parking-pt | [Vitrus](https://www.vitrusambiente.pt/parques) reserves rights and the survey found stale readings. [EMEL](https://dados.emel.pt/pt_PT/group/off-street-parking) listed no off-street dataset. [Lisbon’s CC BY series](https://dados.cm-lisboa.pt/dataset/ocupacao-de-parques-de-estacionamento-historico) covers 2020–22 and [Porto](https://opendata.porto.digital/en/dataset/zonas-de-estacionamento-de-duracao-limitada-zedl) lists timed zones. |
| parking-ro | [Cluj’s terms](https://e-primariaclujnapoca.ro/ClujParking/terms.html) limit app use to personal, non-commercial purposes. The [counter list](https://e-primariaclujnapoca.ro/ClujParking/index.php?do=lista_parcari) timed out. No separate commercial licence verified. |
| parking-sm | [Livein.SM](https://play.google.com/store/apps/details?id=sm.telecomitalia.liveinsm) describes an app. [Visit San Marino](https://visitsanmarino.com/pub2/VisitSM/en/contenuto/Vivi/Parcheggi_a_San_Marino.html) lists car parks. Its [privacy notice](https://www.visitsanmarino.com/pub1/VisitSM/Privacy-Generale-e-Parcheggi/Privacy-Parcheggi.html) addresses personal data. No grant found for live counts. |
| parking-si | [MZIE/NCUP locations](https://nap.si/en/datasets_details?id=a201cff1-be9f-44ea-a3db-d0c44854bb5b) and [status](https://nap.si/en/datasets_details?id=b76b374b-9f7a-4c4e-8f7c-de0aa722e91d) cite CC BY-SA 4.0. Credit and share adaptations alike. [SIPARK](https://nap.si/en/sipark) requires registration, administrator approval and acceptance of terms. The survey also found conflicting totals. |
| parking-es | [Madrid](https://datos.madrid.es/dataset/50027-0-aparcamientosocupacionyservicios) CC BY 4.0. The offered [API resource](https://datos.madrid.es/dataset/50027-0-aparcamientosocupacionyservicios/resource/50027-0-aparcamientosocupacionyservicios-api/download/50027-0-aparcamientosocupacionyservicios-api.api) could not be displayed. The survey found a viewer instead of a working data response. |
| parking-ch | [Zürich](https://data.stadt-zuerich.ch/dataset/parkleitsystem) CC0, but its [RSS](https://pls-zh.ch/plsFeed/rss) timed out again. [Swiss P+Rail](https://opentransportdata.swiss/de/cookbook/road-traffic-cookbook/bike-and-car-parking/) describes estimates and forecasts. |
| parking-tr | [İzmir](https://acikveri.bizizmir.com/dataset/otopark-doluluk-ve-lokasyon-bilgileri/resource/273e5c89-9eca-4ba2-a267-c722e309b18d) grants [CC BY 4.0](https://acikveri.bizizmir.com/tr/license) subject to [portal terms](https://acikveri.bizizmir.com/tr/terms-of-use). The survey found undated street readings. [İstanbul catalogue](https://data.ibb.gov.tr/api/3/action/package_search?q=otopark), [İSPARK](https://ispark.istanbul/) and [operator API](https://api.ibb.gov.tr/ispark/Park) timed out. No permission verified. |
| parking-gb | [Glasgow](https://www.arcgis.com/sharing/rest/content/items/f1970f4776484272a05231586522c670?f=json) OGL v3 with [sign-in](https://developer.glasgow.gov.uk/api-details). [Bradford](https://datahub.bradford.gov.uk/datasets/parking/bradford-car-parks/) OGL v3 but frozen in 2022 in the survey. [c2c](https://raildata.org.uk/dataProduct/P-539afad7-a9ac-415a-9391-2dfa1f2cc791/overview) required registration, listed UK permissions and 3,000 hits/month in the survey. Global reuse unresolved. [TfL terms](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service) allow commercial reuse with source and third-party notices and a 500 calls/minute/feed ceiling. [Occupancy](https://api.tfl.gov.uk/Occupancy/CarPark) still returned an internal error. |
| parking-va | [Vatican](https://www.vaticanstate.va/it/component/content/article/attivato-il-servizio-di-ricarica-dei-veicoli-elettrici-privati-e-dei-dipendenti-del-governatorato-dello-stato-della-citta-del-vaticano-e-della-santa-sede.html?Itemid=312&catid=39) charging access and [Rome’s CC BY 4.0 tariffs](https://www.dati.gov.it/node/view-dataset/dataset?id=65bffdef-ccf0-427c-a447-67a795df9a81) give no vacancy data for Vatican City. [Terminal Vaticano Roma](https://terminalvaticanoroma.it/) is in Rome. |

## Already covered in separate changes

[PR #1140](https://github.com/JannikHerter/openwebmap/pull/1140) covers Ville de Luxembourg.
[PR #1203](https://github.com/JannikHerter/openwebmap/pull/1203) handles the following
14 feeds. The [operator table](../data-sources/parking.md#additional-public-counters)
records the source URLs, credits, polling and quality checks. No parallel adapters.

| Audit ID | Feed and disposition from the implementation survey |
|---|---|
| parking-at | Salzburg · CC BY 3.0 AT. Report free spaces without an inferred total. |
| parking-ch | Basel · CC BY 4.0. Open garages only. |
| parking-de | Hamburg · dl-de/by-2-0. WFS counts, checked against ParkAPI for duplicates. |
| parking-es | València · CC BY 4.0. Reject old and negative values. |
| parking-fi | Fintraffic LIIPI · CC BY 4.0. Use the public quota first. |
| parking-fr | Bordeaux · Licence Ouverte 2.0. Full export, connected public car parks only. Nantes · ODbL, separate snapshot without history. |
| parking-hr | Rijeka plus · CC BY 4.0. Healthy garage counters. [Zagreb](https://data.gov.hr/ckan/dataset/geoportal-javne-garaze) is a facility layer. |
| parking-ie | Cork · CC BY 4.0. Check hours as well as counter age. |
| parking-it | Turin / 5T · IODL 2.0. Ignore missing counts and non-car facilities. Bologna · CC BY 4.0. Read the local clock. |
| parking-nl | Utrecht · CC0. Constrain the national index by the city directory. |
| parking-no | Stavanger · NLOD 2.0. Numeric free counts only. |
| parking-pl | Gdynia · catalogue links CC BY 4.0. Suppress ambiguous zeroes. |
