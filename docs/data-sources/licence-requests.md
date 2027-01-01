# Licence requests and registrations

This page tracks requests for permission, data access and clarification of publisher terms.
It records who has been asked and what is still open. Update the status
column when an answer arrives, and move the answer's substance into the source's own page
(traffic.md, imagery.md, …). The maintainer used their mailbox for the requests marked sent.

## Status

The 28 December 2026 review checked published terms. Contact dates below record earlier
correspondence. No new messages were sent or accounts opened for this review. A licence
can be settled while an API key, a usable sample or permission for a particular use is
still outstanding. See the [occupancy, heritage and flight decisions](../research/2026-12-licences-other.md).

| Request | To | Status | Unblocks |
|---|---|---|---|
| Notice of [Lower Saxony address use](addresses.md#licences) under AGNB 7.2 | LGLN, `kontraktmanagement@lgln.niedersachsen.de` | **Operator to verify**. No send date on record. [Checks and draft](#lgln-address-notice) | Address search already uses the data |
| Mobilithek account + organisation | Mobilithek (BMV) | Account created; organisation "OpenWebMap" **waiting for review** | See [Mobilithek](#mobilithek) |
| Licence of the DOP20 WMS | LVGL Saarland, `poststelle@lvgl.saarland.de` | Asked 2026-12-05. Resolved independently on 2026-12-26 through the [2025 layer metadata](imagery.md#saarland) | Imagery `de-sl` |
| Licence of the Luchtmeetnet API | Luchtmeetnet partners (RIVM, DCMR, GGD, …), `info@luchtmeetnet.nl` | Asked 2026-12-05. [CC BY-ND 4.0](https://www.luchtmeetnet.nl/informatie/download-data/open-data) excludes sharing adaptations | Direct Dutch feed alongside [EEA observations](weather.md#european-environment-agency-eea) |
| Copernicus Atmosphere Data Store account (free) + API key | ECMWF, ads.atmosphere.copernicus.eu | Not started | A modelled air quality surface for all four countries (CAMS Europe, weather.md#map-layer) |
| Licence of the Blue-bike GBFS feed | Blue-mobility NV, `info@blue-bike.be` | Asked 2026-12-05. [GBFS metadata](https://api.delijn.be/gbfs/system_information.json) still omits terms. The [separate locations record](https://transportdata.be/api/3/action/package_show?id=locations) specifies non-commercial use. Also verify [return restrictions](https://blue-bike.be/algemene-voorwaarden/) before routing. | Blue-bike in transit trips |
| Polling interval and pass-through licences of the free GTFS-RT stream | gtfs.de (Patrick Brosi), `info@gtfs.de` | Not asked. [gtfs.de](https://gtfs.de/de/realtime/) names CC BY-SA 4.0 and upstream terms. Rebuilding every ten seconds does not establish a polling allowance. Confirm pass-through obligations and map trip IDs before switching from the [DELFI mirror](transit.md#delfi-de). | Fallback for German delays |
| Licence of the open OCPI locations file (live EVSE states, Belgium) | Road (E-Flux), `roaming-dev@road.io` | Sent 2026-12-10. The [Belgian resource](https://transportdata.be/dataset/road-public-charging-network/resource/049fc5ac-454f-4017-9d25-5f3c9545214a) still has empty licence fields. Keep open. | Live charging for 3,580 Belgian locations (charging.md#belgium) |
| Terms of the AFIR endpoint (redistribution in a public app) | Monta, `datacompliance@monta.com` (needs an app in the Monta portal) | Sent 2026-12-10. Resolved independently on 2026-12-28. The [Belgian resource](https://transportdata.be/en/dataset/public_charging_infrastructure_monta/resource/4e751ec3-0a40-4a08-9068-c0b2138cf2a8) specifies CC BY 4.0 with Monta credit for static and dynamic data. Still need [app credentials](https://docs.public-api.monta.com/reference/authentication) and a live sample. | Live Monta chargers in Belgium |
| Dott, Zeus GBFS outside Baden-Württemberg | — | Not asked. [Dott partner terms](https://ridedott.com/api-license/) bar redistribution. [MDD NRW](https://mdd.gorheinland.com/nutzungsbedingungen) requires registration and approval. ZEUS publishes feeds, including [Bamberg](https://zeus.city/api/v1/mds/gbfs/bamberg/system_information.json) and [Cheltenham](https://zeus.city/api/v1/mds/gbfs/cheltenham/system_information.json), without a confirmed grant. | — |
| Which GBFS terms apply to the bundled feeds? | MobiData BW, Swiss and Entur publishers | Not asked. [Checked 2026-12-28](transit.md#bundled-scooter-feeds). All 13 Bolt systems paused in the catalogue pending confirmation of the right to use the trade name and display availability. Hopp Konstanz uses MobiData BW's DL-DE-BY 2.0. The Europe coverage review will revisit Lime BW on 31 December 2026. Swiss Lime stays off. | Re-enabling Bolt and resolving Lime BW |
| Publishing the 360° panoramas of the 2025 street survey (and of 2021/22) under an open licence, or importing them into Panoramax | SenMVKU Berlin, `post@senmvku.berlin.de` (answered by Abt. IV D) | Sent 2026-12-10, answered the same day: **not a no, nothing soon.** The Senate holds the rights, but publishing a city-wide survey needs a legal check first (privacy, a duty of care; Street View's backlash). The data sits with a contractor and is huge. Berlin works with other cities on a common data standard for mobile-mapping surveys, with publication as a goal. If published, then first on Berlin's own platform (raw data, maybe without a viewer), not straight into Panoramax. The [project page](https://www.berlin.de/sen/uvk/mobilitaet-und-verkehr/verkehrspolitik/forschungs-und-entwicklungsprojekte/laufende-projekte/vermessungstechnische-strassenbefahrung-1076915.php) still describes internal use. Our follow-up (2026-12-10) pointed to the 2025 agreement that OSM contributors may use the 2021/22 images (OSM wiki "Berlin/Straßenbefahrungsbilder-Freigabe") | Street photos in Berlin ([street imagery](../research/2026-12-street-imagery.md)) |
| Licence of the live pool and sauna occupancy (swm.de/baeder/auslastung) | Stadtwerke München (M-Bäder contact form, cc `data.opengov@muenchen.de`) | Drafted 2026-12-09, unsent. [SWM](https://www.swm.de/impressum) requires prior written permission for data use. | Live and usual occupancy of Munich's pools ([popular times](../research/2026-12-popular-times.md)) |
| Licence of the Seatfinder numbers | KIT-Bibliothek, `infodesk@bibliothek.kit.edu` (same text for Uni Kassel, ULB Darmstadt) | Drafted 2026-12-09, unsent. [KIT](https://www.bibliothek.kit.edu/76.php) requires commercial approval. Darmstadt licenses page text only. Kassel reports the service unavailable. Also check [Trier PLATO](../research/2026-12-licences-other.md#venue-occupancy-and-footfall) separately. | Free study places in university libraries |
| Showing hourly footfall counts per site | hystreet.com GmbH (contact form) | Drafted 2026-12-09, unsent. [Free plan §1.2](https://hystreet.com/agb) is private use only. Street counts cannot supply venue occupancy. | How busy a shopping street is |
| Keys for SNCB, De Lijn, STIB, TEC and mobiliteit.lu | Their portals | Not requested. [Belgian Mobility](https://data.belgianmobility.io/en/terms.html) defaults to CC BY 4.0 with 100 anonymous requests/day. Check each feed and obtain a key for regular polling. [Luxembourg](https://data.public.lu/en/datasets/api-mobiliteit-lu/) specifies CC BY 4.0 and a personal key. | Belgian and Luxembourg delays |
| Dedicated warnings API key | [KNMI](https://developer.dataplatform.knmi.nl/open-data-api#token) | [Warnings](weather.md#knmi-nl) already work with the shared anonymous key. A registered key avoids contention for its quota. | More reliable Dutch warnings |
| Account for the Austrian GTFS (rail + 8 transport authorities) | Mobilitätsverbünde Österreich, `data.mobilitaetsverbuende.at`, `services@mobilitaetsverbuende.at` | The [terms](https://mobilitaetsverbuende.atlassian.net/wiki/spaces/DBP/pages/185237505/Terms%2Bof%2BUse) allow commercial reuse and changes with the specified credit. Observe the use restrictions and the request to notify MVO of applications. The [v2 guide](https://mobilitaetsverbuende.atlassian.net/wiki/spaces/DBP/pages/231145473/Public%2BAPI%2BDownload%2Bfor%2BDBP%2BVersion%2B2) covers scripted downloads with OpenID Connect after manual registration, email confirmation and licence acceptance. | Wider Austrian coverage beyond [ÖBB and Vienna](transit.md) |
| Register a link to the revised transfer times for [Oise](https://www.data.gouv.fr/api/1/datasets/667005da13503ed936c4be66/) | [French access point](https://doc.transport.data.gouv.fr/reutilisations-des-donnees/procedures-de-repartage-des-donnees) | Not registered. The import would lengthen 1,463 transfer times across four files. Separate school services and have the maintainer register the link to the [republished transfer times](transit-timetable.md#the-times-to-change-we-use-as-files) before enabling the feeds. | Oise regional coaches |
| Scheduled downloads of the two Sardinian ATP files | ATP Nuoro and ATP Sassari | [Sardinia](https://www.sardegnamobilita.it/open-data) specifies CC BY 4.0. Both hosts redirect the import runners away from the files. Ask for a supported download route. | Nuoro and Sassari buses |
| Permission to adapt [BKM schedules](https://www.komunikacja.bialystok.pl/pl/rozklad-jazdy/dane_otwarte) | City of Białystok | Not asked. The [city terms](https://bip.bialystok.pl/urzad_miejski/dostep_do_informacji_publicznej/ponowne-wykorzystywanie-informac.html) prohibit modification. Request permission to process and merge the feed. | Białystok buses |
| Redistribution of processed rail schedules | [PKP PLK](https://bip.plk-sa.pl/ponowne-wykorzystywanie) and [Koleje Mazowieckie](https://bip.mazowieckie.com.pl/pl/ponowne-wykorzystywanie-informacji-sektora-publicznego) | Not asked. PLK's [API terms](https://pdp-api.plk-sa.pl/api/v1/terms/html?lang=en) allow travel planning with a key. Confirm the terms for redistribution and notification of processing with each publisher. | Polish rail schedules |
| Reuse of regional bus schedules | [IDS BK](https://www.idsbk.sk/system/open-data/) | Not asked. The [regional record](https://bidsk.maps.arcgis.com/sharing/rest/content/items/5d604594faec4147b37a37adf9a94da5?f=json) gives no redistribution terms. Bratislava's city licence covers a separate file. | Regional buses around Bratislava |
| Redistribution of a combined timetable | [TPBI](https://gtfs.tpbi.ro/regional/#terms) | Not asked. Commercial use is allowed but resale is forbidden. Clarify onward distribution of the merged archive. | Bucharest and Ilfov |
| Access to ferry schedules | [BAHART](https://nap.bahart.hu/) | Not registered. Free use and sharing are allowed. Confirm the terms for modified archives before requesting a personal download URL. | Lake Balaton ferries |
| API key for GTFS-RT and traffic messages | opentransportdata.swiss | [Swiss GTFS-RT](https://data.opentransportdata.swiss/dataset/gtfsrt) requires registration, up to five requests/minute per key. [Credit the platform and keep data current](https://opentransportdata.swiss/en/terms-of-use/). [ASTRA terms](https://opentransportdata.swiss/de/tac-fedro/) for road data allow processed publications with “Datenquelle: Verkehrsdaten-Plattform (VDP) ASTRA”. No machine-readable relay of raw data. Access initially lasts six months. Review the output and request an extension if needed. | Swiss transit delays, Swiss traffic |
| Personal API key for the charging register, and whether a public app may show its live states | E-Control, `admin.ladestellen.at`, `support@ladestellen.at` | [E-Control API terms](https://admin.ladestellen.at/#/api/terms-of-use) §7 prohibit relaying the collection via a web service. Seek a written exception for our use and clarify §3 visitor reporting requirements before registering. | Live charging in Austria |
| Reuse of the Spritpreisrechner's prices | E-Control, `support@spritpreisrechner.at` | Not asked. Its FAQ refuses it for apps and websites ("Leider nein", read 2026-12-23, [fuel.md](fuel.md#left-out)): only a changed law or an exception would help | Fuel prices per station in Austria |
| Access to the goriva.si API (reuse is allowed, access on request) | Slovenia's ministry for energy, `gp.mzie@gov.si` | Not requested. [Terms §§4–9 and 18](https://goriva.si/goriva/splosni-pogoji/) allow commercial reuse including coordinates with source credit. Provide contact details and intended use to request API access. | Fuel prices per station in Slovenia ([fuel.md](fuel.md#left-out)) |
| Reuse terms of the state's fuel price site | Croatia's ministry of economy | Not requested. The [ministry](https://mingo.gov.hr/otvoreni-podaci/8611) lists minGO as open. Confirm that the Croatian Open Licence covers automated reuse of both prices and coordinates. Ask how to identify current quotes in the [download](https://mzoe-gor.hr/data.gz). It mixes implausible and plausible prices without observation times. | Fuel prices per station in Croatia |
| Reuse of live park-and-ride counts | [CFL](https://data.public.lu/fr/datasets/liste-des-p-r-cfl/) | Not asked. “Other (Open)” leaves the terms for [DATEX II](https://pr-mobile-a.cfl.lu/DatexII) unclear. Check parking restrictions even when the count is positive. | Luxembourg rail stations |
| Reuse of [live car park counts](https://sojpublicdata.blob.core.windows.net/sojpublicdata/carpark-data.json) | [Government of Jersey](https://www.gov.je/Travel/Motoring/Parking/pages/carparkspaces.aspx) | Not asked. The [catalogue](https://opendata.gov.je/dataset?q=parking) lists locations under OGL-J. Confirm coverage of the live export and reconcile closure notices with counts. | Jersey parking |
| Commercial republication of live counts | [Linköping](https://www.linkoping.se/open/details?esc_entry=14&esc_context=1) and [Dukaten](https://api.dukaten.parkknowit.com/api/parkings) | Not asked. Confirm reuse and how to identify fresh readings. A zero with `NoSupport` cannot establish that a garage is full. | Linköping parking |
| Which ParkAPI feeds allow reuse of live counts? | MobiData BW and individual operators | Not asked. [Stuttgart](https://opendata.stuttgart.de/api/3/action/package_show?id=parken) defers to the bundle's restrictions. Confirm the terms for Stuttgart, PBW, [Mannheim](https://www.parken-mannheim.de) and [Kienzler lockers](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?source_uid=kienzler_vrn&limit=2) individually. | German car and bicycle parking |
| A live interface and licence for Austria's air quality measurements | Umweltbundesamt (AT), `umweltbundesamt.at` | [Federal notice](https://www.umweltbundesamt.at/impressum) permits credited non-commercial reprints. Confirm rights for an automated national feed. [Upper Austria](https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29) independently grants CC BY 4.0 for its measurements. | Direct Austrian feed to compare with EEA observations |
| A live interface and licence for NABEL's hourly values (and, through Cercl'Air, the cantons' networks) | BAFU, `bafu.admin.ch` | The [federal catalogue](https://opendata.swiss/api/3/action/package_search?q=NABEL&rows=1) covers stations and links to the [query form](https://bafu.meteotest.ch/nabel/abfrage/start/german). Confirm reuse of exported hourly observations separately. Basel-Stadt publishes its own data. | Direct Swiss feed to compare with EEA observations |
| Whether a warnings API exists yet | MeteoSwiss, `opendatadocs.meteoswiss.ch` | No warnings API listed on the [roadmap](https://opendatadocs.meteoswiss.ch/general/roadmap). Warnings come through MeteoAlarm since 2026-12-23 ([weather.md](weather.md#meteoalarm)) | Swiss warnings from the source |
| Use of the Redistribution Hub's geocodes and aliases | MeteoAlarm / EUMETNET, `meteoalarm@geosphere.at` | [Unsent draft](#meteoalarms-area-outlines). Recommend asking. Server lookup stays off. | Place and route warnings for coastal and regional zones that lack [OSM outlines](weather.md#outlines-from-openstreetmap). Drawing the zones needs separate permission. |
| Licence of the traffic reports as DATEX II v3.7 (`incidencias-dgt-datex2-v3-7`): read the dataset page, ask only if it names none | DGT, `nap.dgt.es` | The [v3.7 record](https://nap.dgt.es/es/dataset/incidencias-dgt-datex2-v3-7) returned 503 again on 2026-12-28, CKAN 403. The older edition and safety messages cannot settle this version. Keep opt-in. | Spain's traffic reports by default (`dgt`, traffic.md) |
| Free API key for traffic events + roadworks | Vejdirektoratet, `nap.vd.dk` | Not started. Licence checked 2026-12-22: [CC BY 4.0](https://du-portal-ui.dataudveksler.app.vd.dk/data/416/overview) (state roads, every 60 s). The speed records [830](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/830) and [831](https://businessservice.dataudveksler.app.vd.dk/api/Dataset/831) still say “To come” for the licence URL. | Danish state road events |
| Nothing any more: the timetable | Rejseplanen Labs, `labs.rejseplan.dk` | Not needed since 2026-12-25: its [guidelines](https://labs.rejseplan.dk/hc/en-us/articles/21553298043165-Retningslinjer-for-Labs) say CC BY 4.0, and the file is a free download without a request | Danish transit, [on](transit.md#denmark-lithuania-sofia-and-cyprus) |
| Signed terms of use, then a subscription | ŘSD (Czech roads), `mobilitydata@rsd.cz`, [registr.dopravniinfo.cz](https://registr.dopravniinfo.cz/en/providers/cz-ndic/) | Not started. Terms v1.0.2 read 2026-12-22: free, also commercial, as part of our product. Raw data only passed on with written consent (our API's event texts need a look), revocable at any time | Czech traffic: events of the whole country as a [pull snapshot](https://registr.dopravniinfo.cz/en/sources/cz-ndic_d2-common-pull/). Measured speeds are push-only |
| Direct access to road events and timetables | Slovenia's access point, [nap.si](https://www.nap.si/en/datasets) | The [national GTFS](https://nap.si/en/datasets_details?id=6fc3966a-5e3f-cf10-1df3-70d3af14d03d) and [road events](https://www.nap.si/en/datasets_details?id=25d05e67-5973-4a54-8f4d-2d50f6674653) specify CC BY-SA 4.0. We already use the timetable via derp-si (`si-nap`). [Direct access](https://www.nap.si/resources/doc/nap_B2B_en.pdf) requires an account. For road events, arrange authorisation, credit, a notice of changes and share-alike distribution. | Slovenian road events and direct downloads |
| Free API key for the orthophoto WMS/WMTS | Danish Climate Data Agency, `dataforsyningen.dk` | Not started (2026-12-23) | Aerial photos of Denmark |
| Free API key for the orthophoto WMTS | National Land Survey of Finland, `maanmittauslaitos.fi` | Not started (2026-12-23) | Aerial photos of Finland outside Helsinki |
| Access to the orthophoto service without its watermark (registered users), and whether a public app may use it | Državna geodetska uprava, `geoportal.dgu.hr` | The anonymous [2025/26 WMS](https://geoportal.dgu.hr/services/inspire/orthophoto_2025_2026/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities) already covers the east and south. Ask about the remaining watermarked surveys only. | Rest of Croatia |
| Whether a public app may show the orthophoto service through a cache | GUGiK (`geoportal.gov.pl`), NŽT (`geoportal.lt`), LGIA (`lgia.gov.lv`), Lantmäteriet (`lantmateriet.se`) | [Poland](https://www.geoportal.gov.pl/pl/o-geoportalu/regulamin/) allows publication with source credit. Use only the [standard WMTS](https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMTS/StandardResolution?SERVICE=WMTS&REQUEST=GetCapabilities) with its unrestricted metadata. Lithuania’s INSPIRE service restricts commercial use. Clarify ORT_recent separately. Latvia and national Sweden require authorised access ([imagery](imagery.md#not-available-yet)). | Aerial photos of Lithuania, Latvia and Sweden outside Gothenburg |
| Orthophoto WMS availability in Slovenia and Slovakia | GURS, `ipi.eprostor.gov.si`; ÚGKK, `zbgisws.skgeodesy.sk` | [GURS](https://www.e-prostor.gov.si/fileadmin/struktura/EGP/General_terms.pdf) allows sharing and adaptation with credit. Slovenia answered 25/25 sample tile requests. [Slovakia](https://www.gku.sk/gku/produkty-sluzby/zbgis/wms.html) names CC BY 4.0, but 7/14 requests timed out. Recheck availability. | Aerial photos of Slovenia, Slovakia |

Answered:

- **LGV Hamburg** (2026-12-08): the DOP time series `wms_dop_zeitreihe_unbelaubt` / `…_belaubt`
  replace `HH_WMS_DOP` and may be used and embedded; only 2023 leaf-off (Maxar) and 2022
  leaf-on (Pléiades) have their own source notes, all other years are dl-de/by-2-0. Imagery
  `de-hh` is on (imagery.md).
- **AWV / Verkeerscentrum Vlaanderen** (2026-12-09): the DATEX II feed is under the
  Modellicentie Gratis Hergebruik (v1.0: free reuse, also commercial, with attribution; no
  impression of acting for the publisher). Traffic source `verkeerscentrum` is on by default
  (traffic.md).
- **BBK** (2026-12-09, team Warnmultiplikatoren): **no.** There is no official free interface
  to the warnings; `warnung.bund.de/api31` is undocumented and unauthorised, will change, and
  part of its data isn't free of copyright. A MoWaS connection as "Warnmultiplikator" is only
  for channels that push every warning to people unchanged within 60–120 s with a wake-up
  effect; a map that shows warnings on request doesn't qualify. They suggest pointing to the
  NINA app. Civil-protection warnings stay out (weather.md).
- **Mapillary** (2026-12-09, support request 44992): **no.** §5(a) of its terms forbids use
  "in connection with real-time navigation or route guidance", and OpenWebMap has turn-by-turn
  navigation; no exception or separate agreement. Street photos stay Panoramax (+ Commons);
  details in `research/2026-12-mapillary.md`.
- **Eco-Movement** (2026-12-14, support ticket EM-32991): the Belgian AFIR API's data is free
  and **CC BY 4.0**; there is **no bulk status** ("one charger at a time"). The token arrived
  on 2026-12-10 and is a secret in the server's `.env` (`PLACES_ECOMOVEMENT_TOKEN`). Charging
  source `ecomovement`: Belgium's sites, plugs, power and ad-hoc prices, without live state
  (charging.md#belgium).
- **MobiData BW** (OCPDB, 2026-12-15, `mobidata-bw@nvbw.de`): all data in the bundled dataset is
  under **Datenlizenz Deutschland 2.0 with attribution**; the sources' own licences needn't be
  named, "MobiData BW ®" is enough. That answered our question about the five sources without a
  licence in the API (Eulektro, Midorion, PBW, Heilbronn Neckarbogen, Albwerk): they're on now.
  Our polling is fine (limit: 600 requests a minute), their
  [access guide](https://github.com/binary-butterfly/ocpdb/blob/main/docs/access_strategies.md)
  is the recommendation, and they ask for a contact address in the User-Agent (ours is also on
  their list for breaking changes). e-clearing.net's prices are probably net, as we read them.
  **No new sources for now** (load problems, also at Mobilithek; the focus is
  Baden-Württemberg), and they don't know where E.ON and others publish: the AFIR offers below
  need our own Mobilithek subscriptions. Details: charging.md#germany-live.

Settled without asking:

- **BASt LCL / ECL** (the German ALERT-C location table) is now CC BY 4.0, a direct download
  listed on Mobilithek (`715244494674382848`), no ordering. The old "no passing on" terms are gone.

## LGLN address notice

The operator should check sent mail and replies for `lgln.niedersachsen.de` and OpenWebMap
before contacting LGLN. Check that any earlier notice covers ALKIS addresses in search.
Record the send date in the table only when a sent message or acknowledgement confirms it.
Keep the correspondence private. If no notice covers this use, the operator can send the
draft below to [LGLN’s contract team](https://www.lgln.niedersachsen.de/startseite/wir_uber_uns/hilfe_support/ansprechpartner/ansprechpersonenliste-51722.html).

> **Betreff: Anzeige nach Nr. 7.2 AGNB – Nutzung von ALKIS-Adressdaten in OpenWebMap**
>
> Sehr geehrte Damen und Herren,
>
> hiermit zeige ich Ihnen die Nutzung niedersächsischer ALKIS-Adressdaten in der Suche
> von OpenWebMap (https://openwebmap.org) an. Wir beziehen die Daten über Overture Maps,
> vereinheitlichen die Schreibweisen und ergänzen im Suchindex Hausnummern, die in
> OpenStreetMap fehlen.
>
> Die Suche kombiniert Daten aus vielen Quellen. Damit die Karte lesbar bleibt, steht
> der Quellenvermerk „© GeoBasis-DE/LGLN 2026, Daten geändert“ mit dem Hinweis auf
> ALKIS und CC BY 4.0 im Impressum unter „Adressdaten“ (https://openwebmap.org/impressum.html)
> und in den Quellenangaben der Android-App. Er steht nicht direkt am einzelnen Suchtreffer.
>
> Mit freundlichen Grüßen
>
> [Name]

## MeteoAlarm's area outlines

**Worth asking, still unsent.** The main benefit would be regional warnings for
places and routes. On 28 December 2026 we replayed 26 expired CAP files from
[three feeds](../research/2026-12-licences-weather.md#countries-with-code-only-or-partial-warnings)
with our OpenStreetMap outlines. We could place 3 of 16 warnings in Greece, none
of 8 in Bosnia and Herzegovina and neither of 2 in Serbia. At 14:36 UTC four
[Latvian CAP files](https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-latvia)
had unexpired sea warnings we couldn't place (LV801–LV804), relevant to points
at sea. We haven't verified which gaps the separate files would fill.

The [terms (§§4–5)](https://meteoalarm.org/en/live/page/terms-and-conditions) allow
redistribution of warnings with conditions. We found [no clear grant](../research/2026-12-licences-weather.md#meteoalarm-and-the-separate-geocodes)
for the separate downloads. The [Redistribution Hub](https://meteoalarm.org/en/live/page/redistribution-hub)
lists both files dated 13 November 2026 and the contact below.

**Draft to `meteoalarm@geosphere.at`**

> **Subject: May OpenWebMap use MeteoAlarm geocodes for place and route warnings?**
>
> Dear MeteoAlarm team,
>
> OpenWebMap (https://openwebmap.org) is a free, open-source map of Europe. We show
> warnings from your Atom/CAP feeds for places and routes. Some warnings identify
> coastal or regional areas only by code. Could you clarify which terms apply to the
> separate Geocodes (GeoJSON) and Geocodes Aliases (CSV) files on your Redistribution Hub?
>
> 1. May our server download both files at startup, weekly and when our coverage changes,
>    simplify the boundaries to about 200 m and keep them in memory to check places and
>    points along routes? Users would receive matching warnings without the outlines.
>    What licence, credit and other conditions apply?
> 2. Separately, may we distribute original or simplified outlines to draw warning areas
>    in our apps or publish them in our public source repository? Which terms and credit
>    apply to each use?
> 3. Is there a stable URL or a recommended way to track new versions of both files?
>
> We also have two questions about §5 for the warnings themselves. When a CAP warning
> includes a polygon, we simplify it for the overview map and make the original polygon
> and text available on tap. Does this satisfy the requirement to provide the unmodified
> information alongside changes? May we translate the delay disclaimer for readers,
> or should we keep the exact English text in every language as we do today?
>
> Kind regards,
> OpenWebMap

Keep `PLACES_METEOALARM_AREAS` off until the reply explicitly covers the server use
in question 1 and we can meet its conditions. Record the answer and check the dated
URLs in `meteoalarm-areas.ts` before considering activation. Even with lookup enabled,
[the map and area details](weather.md#on-the-map) omit warnings that use these outlines.
Check sea warnings before activation. In a test with a made-up outline, a successful
lookup changed a coast-only gap (`coast`) to `areas`, hatching the whole country.

## Mobilithek

Subscribing needs an organisation (only its "Bestellmanager" sees "Abonnieren"); regular
downloads need a **machine account with a client certificate** (Mobilithek FAQ; the
certificate can be uploaded or requested in the portal by the organisation admin). Mobilithek
blocks some `User-Agent` values (e.g. `Python-urllib`) with 403. The certificate belongs on
the server like other secrets, never in the repo.

Offers to subscribe to once the organisation is approved (checked 2026-12-05):

| Offer (Mobilithek id) | Licence | Provider approval | Replaces / adds |
|---|---|---|---|
| DELFI-Realtime GTFS-RT Trip Updates (`858688352316981248`), every minute | CC BY-SA, open data | No | Direct alternative to the [public mirror](transit.md#delfi-de). Trip IDs match the DELFI GTFS we import. Coverage "Germany-wide, limited, growing" |
| Verkehrsmeldungen mit Verlustzeiten und Sperrungen auf BAB (`110000000003091005`), DATEX II, every minute | Restricted use, free of charge (terms visible after login) | Yes, Autobahn GmbH | The unofficial Autobahn JSON (ADR 0010) |
| Arbeitsstellen längerer Dauer (AlD) auf BAB, aktuelle und in den nächsten 14 Tagen beginnende (`641228542228467712`), every 15 min | Same | Yes | Motorway roadworks |
| `AFIR-recharging-dyn-*` and `-stat-*` | Mostly CC0, some CC BY 4.0; Eulektro's state no licence or restricted use (skip them) | Mostly no | Live charging in Germany beyond MobiData BW's OCPDB: see [AFIR charging offers](#afir-charging-offers) |

Traffic flow offers (checked on GovData 2026-12-06, see
[research/2026-12-traffic-flow-gap.md](../research/2026-12-traffic-flow-gap.md)):

| Offer (Mobilithek id) | Licence | Adds |
|---|---|---|
| Stadt Köln: Verkehrslage Strecke dynamisch (`110000000002900001`), Streckenabschnitte dynamisch (`110000000002900003`), the two static network offers, Detektordaten dynamisch (`110000000002899003`) | dl-zero-de/2.0 | Traffic levels on Cologne's main roads every 5 min, detector speeds |
| Verkehrslage Potsdam (`1059538226858844160`) + Stammdaten (`1059534705187004416`) | CC0 / CC BY 4.0 | Traffic state in Potsdam (DATEX II v3.6) |
| Autobahn GmbH: Fahrstreifendaten (q und v) von Messstellen auf BAB im Bereich der NL Nord (`781571665935880192`) + its "Verortung" offer | GeoNutzV | Raw detector speeds on the motorways of the Nord branch |

DELFI GTFS-RT service alerts (`747118037921857536`) also come through the mirror.
Other offers not needed yet include BW Landesmeldestelle traffic reports (`857132682132226048`, open data,
every 10 min), BASt motorway roadworks (`608447464874934272`, CC BY 4.0, twice a day, approval).

### AFIR charging offers

AFIR offers outside MobiData BW's OCPDB (first checked 2026-12-09, rechecked 2026-12-28 with
Mobilithek's public search, no login: `POST https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/search`
with `{"searchString": "AFIR-recharging-dyn"}`, then `GET …/v2/offers/<id>` for
`standardLicense` and `contractOffer.providerApprovalRequired`). The search returned 58 hits on
28 December, which can include several offers for the same operator. For live charging
we need both dynamic data (states, prices) and static data (locations). Once the
organisation is approved, subscribe only to pairs with confirmed reuse terms for both.
An “open data” label alone leaves the licence unresolved.

| Operator | Dynamic / static offer id | Licence | Approval | Register points |
|---|---|---|---|---|
| Qwello | `972966368902897664` / `972963216296222720` | CC0 | No | 2,150 |
| Audi charging hub | `998567365272563712` / `998571342932365312` | CC0 | No | Audi AG: 1,500 (maybe mostly dealers, not hubs) |
| GP JOULE Connect | `997190851637440512` / `997111469996658688` | CC0 | No | 810 |
| GLS Mobility | `980563757096464384` / `980559859451379712` | CC BY 4.0 | Yes | 460 |
| Evry Operations | `1063140578501058560` / `1063139298894585856` | CC0 | No | 155 |
| LichtBlick eMobility | `962731482363617280` / `962721207430316032` | CC0 | No | 100 |
| Volkswagen Group Charging (Elli) | `983006934617260032` / `983008874583728128` | CC0 | No | ? |
| Monta (platform for many small operators) | `963870983660167168` / `963836072152719360` | CC0 (dynamic); static: open data, licence not named | No | ? |
| Virta (platform) | `1042472664437800960` / `1042468553977937920` | CC0 | No | ? |
| vaylens (platform) | `979364650281549824` / `979363267193040896` | CC0 | No | ? |
| ENIO (platform) | `968541134128902144` / `963766220171735040` | CC0 | No | ? |
| LADE GmbH | `980444960654061568` / `980420688527192064` | CC0 | No | ? |
| eRound (Hamburger Energienetze) | `961629419076456448` / `961625658278940672` | CC0 | No | ? |
| EV Price (EW Pricing) | `989311073915731968` / `989311807176560640` | CC0 | No | ? |
| PUMP (800 Volt Technologies) | `1065585922732371968` / `969322788846231552` | CC0 | No | ? |
| ParkLade | `1062040432216367104` / `1061730250768543744` | DL-DE Zero 2.0 | No | ? |
| innocept mobility | `1026876702612758528` / `1019404392733597696` | CC BY 4.0 | Yes | ? |
| Road (Germany) | `1021364001002217472` / `1021366453630017536` | Open data, licence not named | No | ? |
| Stadtwerke Leipzig | [1070815262281723904](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/1070815262281723904) / [1062540303780454400](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/1062540303780454400) | CC0 | No | 890 |
| Ampeco EDRI | [972842599324557312](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/972842599324557312) / [972837891969273856](https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/972837891969273856) | Dynamic licence unnamed, static CC0 | No | ? |
| chargeIQ | `892355080179167232` / `892351019157561344` | CC0 | No | ? |
| Goetzinger | `1066372328291471360` / `1066362999857385472` | CC0 | Dynamic only | ? |
| MAHLE chargeBIG | `1066794831916720128` / `1066794392148152320` | CC0 | Both | ? |
| TC-Backend | `1000746576770711552` / `1000749522967314432` | CC0 | Both | ? |
| ELU Mobility | `971513500454850560` / `936298491949047808` | Open data, licence not named | No | ? |
| Grid & Co | `984103903968534528` / `984104561811357696` | Open data, licence not named | No | ? |
| m8mit (msu solutions) | `1056536080202764288` / `1056537528692871168` | Open data, licence not named | No | ? |
| Stadtwerke Stralsund | `1072516747667148800` / `1072514556294283264` | Open data, licence not named | Yes | ? |

"Register points": the register's charge points in operation under that operator's name.
"?": the operator isn't in the register under that name, or the feed is a platform's whose
customers register under their own names. Two private persons' feeds (one or two charge points each) are left out.

**Not on Mobilithek under their own names** (2026-12-09): E.ON Drive (4,400 points),
Mercedes-Benz (3,300), Shell (2,500; Shell Recharge is partly in Eco-Movement's feed),
Pfalzwerke (2,500), ALDI (2,500), eze.network (2,300), TankE (1,900), Westenergie (1,900),
Servipark (1,500), Kaufland (1,100).
They may publish through a platform that has its own offer. A Mobilithek subscription doesn't
bring them, and MobiData BW doesn't know where these feeds are either (2026-12-15).

## Feed archive

Which feeds we may keep for years ([archive.md](archive.md)). Not asked yet (2026-12-24). Until there is an answer these
sources aren't recorded.

- **Die Autobahn GmbH** (`kontakt@autobahn.de`, or through Mobilithek once the organisation is approved): may we store the closures and
  roadworks of verkehr.autobahn.de for several years and publish statistics made from them, under which licence and credit?
- **MobiData BW** (`mobidata-bw@nvbw.de`): the incidents are dl-de/by-2-0, but the DATEX II file names "conditions of the RVWD". Which are they, and do they
  limit storing, statistics, translating or shortening the reports?
- **DGT** (`nap@dgt.es`): is `incidencias-dgt-datex2-v3-7` under CC BY, which version, and does the legal notice's ban on reproduction apply to it?
