# Delays and alerts, 28 December 2026

This review covers the 48 `delays-*` entries from 27 December, the catalogue's
unused realtime addresses and the access questions in [transit](../data-sources/transit.md#realtime)
and the [request register](../data-sources/licence-requests.md). It distinguishes
the operator's data, any extra predictions made by a converter, and the service
that supplies them. A licence on the timetable, client code or a third-party
listing alone doesn't cover all three.

**New in this review:** [Normandy trip updates](#normandy) from Atoumod for matching
buses in Alençon and Saint-Lô. No new nationwide feed qualified.

The [relay](../data-sources/transit.md#realtime) needs recurring, unattended reads
without signing up, local caching, filtering and conversion, and the right to publish
the result in a service anyone can run, including commercially. It can retain the
last good response for ten minutes. Trip updates must also match operating days and
calls in the timetable we import. An alert needs an identifiable target. Positions
alone don't tell us that a trip is late. Counts below are samples from 27 December
unless another date is given. Links are the evidence for the rights decision,
not a promise that an endpoint works.

For CC BY 4.0, allow commercial copying, storage, adaptation and redistribution
with source, licence link and changes marked. CC BY-SA 4.0 also requires sharing
adaptations alike. Neither overrides a service's key or polling requirements.
Where the scope or grant is missing we leave all those uses unapproved.

## Unclear live rights

| Audit ID | What the publisher covers and what remains off |
|---|---|
| delays-al | [Tirana](https://urbani.tirana.al/), the [schedule listing](https://mobilitydatabase.org/feeds/gtfs/mdb-2345), [DPSHTRR](https://www.dpshtrr.al/te-reja/lajme/transformimi-digjital-i-transportit-rrugor-ne-shqiperi) and [Lviz](https://lviz.al/transporti-publik). A Google integration and passenger estimates give no municipal live export or licence to relay it. The 27 routes in the December archive are scheduled. |
| delays-ba | [Tuzla's announcement](https://grad.tuzla.ba/vijesti/grad-tuzla-prvi-u-fbih-uvodi-pracenje-kretanja-autobusa-u-realnom-vremenu-putem-digitalne-platforme/) describes passenger tracking. [Sarajevo](https://vlada.ks.gov.ba/node/125808) also describes a passenger app. The [OnTrack API](http://ontrack.baguette.pirnet.si/openapi.json) describes feeds and diagnostics without a grant from GIPS Tuzla or SatBUS Banja Luka for the estimates. One matched Tuzla prediction and eight Banja Luka updates don't establish rights. No usable Mostar or Centrotrans sample either. |
| delays-ee | [Elron](https://elron.ee/) has a journey planner. The [state register](https://andmed.eesti.ee/datasets/uhistranspordiregistri-avaandmed) lists line descriptions, schedules and stops. The [ministry](https://agri.ee/uudised/lehel-peatusee-saab-reaalajas-jalgida-maakonnaliinide-busside-asukohta) describes viewing county buses. Neither ministry source covers Elron positions turned into predictions by volunteers. The [archive](https://www.train-archive.eu/providers/ee-elron) explicitly warns about publishing raw data. All 19 trip IDs matched, but no operator grant for the relay was found. |
| delays-fo | [SSL](https://www.ssl.fo/en) publishes weather notices by route and offers [SMS](https://www.ssl.fo/en/customer-service/text-message-service-740-740). Its booking conditions and [Tórshavn's bus page](https://www.torshavn.fo/byur-og-ferdsla/vegir-og-ferdsla/bussleidin/) give no right to republish alerts. No trip IDs. The [unofficial converter](https://github.com/faroe-islands-planner/faroe-islands-planner.github.io) cannot grant those rights. |
| delays-gi | [GBCL](https://www.bus.gi/map) and the [government launch notice](https://www.gibraltar.gov.gi/press-releases/live-bus-tracker-launches-as-bigger-buses-and-electric-upper-town-minibuses-join-the-fleet-9472026-12641) describe access to a tracker. A stop closure on route 9 is identifiable, but no licensed export or paired timetable was found. [Citibus](https://www.citibus.gi/) publishes carriage conditions. |
| delays-gg | [Buses.gg](https://buses.gg/terms-of-service/) covers passenger fares and carriage. No UrbanThings data grant found. [data.gg](https://data.gg/Developers) supplies harbour movements with delay and cancellation flags but [refers reuse to suppliers](https://data.gg/Help). [Brittany Ferries](https://transport.data.gouv.fr/datasets/horaires-des-traversees-brittany-ferries) lists a schedule, no link between those sailing IDs and trips. |
| delays-lv | [Pieturas](https://gsvalbe.id.lv/pieturas/avoti.html) permits use of its own combined data with credit to pieturas.lv or gsvalbe.id.lv. It also labels a Riga input closed. The [state search](https://data.gov.lv/dati/lv/dataset?q=GTFS-RT) returned three CC0 ZIP listings, and the Riga operator page returned 403. Pieturas' merged trip IDs go with its own schedule. Neither its attribution offer nor the [CC0 rail schedule](https://data.gov.lv/dati/eng/dataset/iekszemes-dzelzcela-vilcienu-kustibas-saraksts-gtfs-formata) establishes rights to redistribute the Riga or Vivi observations. |
| delays-lt | [VINTRA's public directory](https://visimarsrutai.lt/gtfs-realtime/) lists trip updates, alerts and positions. [Dataset 1929](https://data.gov.lt/datasets/1929/) grants CC BY 4.0 for schedule tables. [VINTRA rules](https://teisora.lt/lt/eTar/TAR.6E6B6CEF5E55) §§44–45 point to [reuse law](https://teisora.lt/lt/eTar/TAR.FA13E28615F6) art. 8, allowing copying, processing and redistribution of obtained data with source and retrieval date, respecting third-party rights, without distortion, direct advertising or implied endorsement. §§25.2–3 specify an agreement or standardised terms for repeated supply. No confirmation that anonymous polling of this directory qualifies. Of 201 unmatched trips, 200 were in Vilnius. |
| delays-me | [ePodgorica](https://epodgorica.me/pravila-i-uslovi-koriscenja) permits republication of its own portal content with credit, except material attributed elsewhere. The [bus service](https://podgorica.me/novi-servis-na-portalu-epodgorica-gradani-mogu-pratiti-autobuse-u-realnom-vremenu/) uses a separate transport API. No terms found for polling and adapting that API. The [open catalogue](https://podgorica.me/otvoreni-podaci/) lists only static GTFS. Five arrivals lacked trip IDs and timestamps and the sample calendar had expired. |
| delays-mk | [JSP Skopje](https://skopjebus.mk/en/general-conditions/) restricts service use to personal, noncommercial purposes. No separate Modeshift data licence established for [updates](https://mobilitydatabase.org/feeds/gtfs_rt/mdb-3067) or [positions](https://mobilitydatabase.org/feeds/gtfs_rt/mdb-3068), even though all 241 sampled trips and 6,522 calls matched. |
| delays-rs | The Serbian open licence on Belgrade's [urban](https://data.gov.rs/sr/datasets/gradski-javni-prevoz-u-beogradu-gtfs/) and [suburban](https://data.gov.rs/sr/datasets/prigradski-javni-prevoz-u-u-beogradu-gtfs/) schedules doesn't extend to the [Secretariat's notices](https://www.bgprevoz.rs/izmene-rezima/aktuelne-izmene). Route links alone don't license the prose. [Niš](https://data.gov.rs/sr/datasets/javni-prevoz-i-gtfs/) and [Kragujevac](https://data.gov.rs/sr/datasets/gtfs-kragujevats/) list schedule data too. [Srbijavoz](https://webapi1.srbvoz.rs/RedvoznjeSV/uslovi/sr) directs official users to request access. |
| delays-si | The [national SIRI record](https://nap.si/en/datasets_details?id=d2c5d697-1bec-fbe7-37a6-5dad1d47c035) explicitly names CC BY-SA 4.0 for dynamic data. The [interface](https://nap.si/resources/doc/b2b.siri.api.en.pdf) needs authentication. [DERP](https://rt.gtfs.derp.si/) computes forecasts every 30 seconds with TransitClock from SIRI vehicle monitoring. No grant found for those forecasts, including its other conversions for Marprom and Arriva. It lists no IJPP alerts, despite the [community listing](https://raw.githubusercontent.com/public-transport/transitous/main/feeds/si.json). [LPP](https://data.lpp.si/doc/) has a separate API key. |

## Other blocked feeds and alternatives

| Audit ID | Evidence and decision |
|---|---|
| delays-ad | [FEDA Solucions](https://fedasolucions.ad/avis-legal) reserves copying, redistribution and transformation without permission. The [Mou-te conversion](https://github.com/hoermalmeister/andorra_gtfs_rt) is CC BY-NC-SA 4.0, excluding commercial use. [Passenger notices](https://bus.ad/informem/) supply no alternative licence. |
| delays-be | [BMC](https://data.belgianmobility.io/en/data.html) covers SNCB, De Lijn, STIB and LETEC. [Default CC BY 4.0](https://data.belgianmobility.io/en/terms.html) with operator, Open Data and update date. Anonymous testing is capped at 100/day and 10/minute, well below one poll a minute. Regular access requires registration and a non-transferable key. |
| delays-bg | [BDŽ](https://sipbg.gov.bg/bgnap/portal/en/catalog/710c84db-9f73-46b2-9731-d0df793a6133) lists Trip Updates and SIRI. [BGNAP instructions](https://sipbg.gov.bg/bgnap/portal/en/instructions) and the [API specification](https://sipbg.gov.bg/bgnap/consumption/swagger/doc.json) describe authenticated downloads. The [terms link](https://bgnap.bg/terms) failed DNS resolution. No dataset grant established from free access or the API's Apache label. [Yambol](https://sipbg.gov.bg/bgnap/portal/bg/catalog/76ac4c90-54b8-4a31-a111-a09a33ef41db) lists static files only. [LiveTransport](https://gtfs.livetransport.eu/) labels both protobufs CC BY 4.0, but operator authority for these conversions is unverified. Sofia stays on. |
| delays-ch, delays-li | [Swiss terms](https://opentransportdata.swiss/en/terms-of-use/) permit commercial use, processing and publication. Cite opentransportdata.swiss, publish processed results under one's own name and respect source refresh intervals. The [paired feed](https://data.opentransportdata.swiss/dataset/gtfsrt) and [alerts](https://opentransportdata.swiss/en/cookbook/event-cookbook/gtfs-sa/) require a key, [five requests per minute](https://opentransportdata.swiss/de/limits-and-costs/). This also blocks [Liechtenstein](https://opentransportdata.swiss/en/cookbook/neighbours-timetables/). [TPG](https://www.tpg.ch/fr/OpenDataTPG) refers live times back to the national platform. |
| delays-dk | [Rejseplanen](https://labs.rejseplan.dk/hc/en-us/articles/24750139021341-Oversigt-over-udstillede-data) directs SIRI-ET users to register with Dataudveksleren. [CC BY 4.0](https://labs.rejseplan.dk/hc/en-us/articles/21553298043165-Retningslinjer-for-Labs) and attribution to Rejsekort & Rejseplan A/S do not remove that step. Avoid misleading changes. |
| delays-fi | [HSL](https://www.hsl.fi/en/hsl/open-data) CC BY 4.0 requires HSL and delivery date. The sample lacked trip IDs and used other stop and route IDs. [Fintraffic national](https://www.fintraffic.fi/fi/digitaalisetpalvelut/fintrafficin-datapalvelut/liikkumisen-tietopalvelut/joukkoliikenteen-tietopalvelut/koontipalvelu) and [Waltti](https://opendata.waltti.fi/getting-started) require keys. [Digitraffic rail](https://www.digitraffic.fi/en/railway-traffic/) has separate CC BY data but [0 of 101 trips matched our national file](2026-12-transit-followup.md#what-to-try-next). |
| delays-gb | [Darwin](https://www.nationalrail.co.uk/developers/darwin-data-feeds/) requires Rail Data Marketplace registration, subscription and acceptance of terms. [Translink](https://www.translink.co.uk/legal-information/freedom-of-information-and-open-data/public-transport-api) requires a key. [DfT](https://www.gov.uk/guidance/find-and-use-bus-open-data) offers commercial reuse of bus locations, not trip delays. [TfL](https://tfl.gov.uk/corporate/terms-and-conditions/transport-data-service) permits adaptation under amended OGL with TfL, OS and Geomni credits and a 500 calls/minute limit per feed. No paired timetable or usable disruption targets in the sample. |
| delays-gr | [OSETH](https://data.gov.gr/dataset/dedomena-astikon-sygkoinonion-p-e-thessalonikis) lists static GTFS. [OASTH](https://www.oasth.gr/en/terms-and-conditions/) restricts copying and republishing its services. The [Staseis converter](https://github.com/angelospk/staseis-rt) supplies no separate operator grant. [OASA](https://www.oasa.gr/όροι-χρήσης/) limits use to personal purposes without written permission. |
| delays-hr | The 27 December [ZET](https://www.zet.hr/odredbe/datoteke-u-gtfs-formatu/669) check found Croatia's [open licence](https://narodne-novine.nn.hr/clanci/sluzbeni/2017_07_67_1577.html) for GTFS and realtime (credit, dataset and licence links, update date and changes), but the live endpoint was marked for testing. All 379 updates matched. The page timed out on 28 December. [Zagreb](https://data.zagreb.hr/dataset?q=ZET) and the [national catalogue](https://data.gov.hr/ckan/dataset?q=ZET) returned stop locations only for ZET. Production polling remains unresolved. |
| delays-hu | [BKK](https://opendata.bkk.hu/data-sources) specifies “Data source: BKK Zrt., CC BY 4.0” and requires a valid key for live use. [MÁV, page 13](https://www.mavcsoport.hu/sites/default/files/gtfs_zip_gtfs-rt_felhasznalasi_feltetelek_v1_0.pdf), as [previously checked](../data-sources/transit.md#łódź-gdynia-budapest-and-estonia), restricts onward transfer. [Szeged](https://szegedimenetrend.hu/) offers its unofficial GTFS with credit, without establishing rights to the operators' alert content. [Mór](https://helyi.morikozlekedes.hu/fejlesztoknek.html) already supplies notices. |
| delays-ie | [NTA](https://data.gov.ie/en_GB/dataset/nta-gtfs/resource/93512c4f-962c-47bc-ae1d-709d81c89ee6) CC BY 4.0. Its [current policy](https://developer.nationaltransport.ie/usagepolicy) requires tokens, one request per token per 60 seconds, attribution, source link and accuracy disclaimer, and restricts commercial exploitation without added value. [Luas](https://data.gov.ie/dataset/luas-forecasting-api) CC BY 4.0 stop forecasts lack reliable trip linkage. [Irish Rail](https://api.irishrail.ie/realtime/index.htm) documents estimates and scheduled fallbacks without an explicit live relay licence on that page. |
| delays-im | [Bus Vannin](https://www.iombusandrail.im/about-us/cookies-privacy/) allows links. [Kivoon §§6–7](https://kivoon.im/terms/) requires written consent for automated extraction and reserves third-party rights. |
| delays-is | [ASHB](https://www.straeto.is/en/open-data) permits commercial adaptation with “Based on data from ASHB” and licence reference where possible. The [Swiftly agreement](https://www.goswift.ly/api-license-agreement) separately requires approval, a key and binding end-user terms, and restricts modification and onward distribution. |
| delays-je | The [official catalogue](https://opendata.gov.je/dataset/live-bus-times) and [API](https://sojbuslivetimespublic.azurewebsites.net/Help) list stops, routes and bus locations. [OGL-J 1.0](https://www.gov.je/ServiceManual/opendata/Pages/open-government-licence-jersey-ogl-j-v1-0.aspx) allows commercial copying and adaptation with attribution and a licence link where possible. The official stop lookup failed upstream on 27 December, and no trip pairing was verified. The [government](https://www.gov.je/government/freedomofinformation/pages/foi.aspx?ReportID=9510) refers timetable enquiries to Liberty Bus. The [OpenData.je alternative](https://opendata.je/docs/endpoints/buses/stop-info/) lacked a clear grant and returned no departures then. DNS failed on recheck. |
| delays-mc | The [CAM live record](https://www.data.gouv.fr/datasets/donnees-temps-reel-de-circulation-des-bus-de-monaco-via-le-reseau-cam) has conditional access and [unspecified licence](https://www.data.gouv.fr/api/1/datasets/donnees-temps-reel-de-circulation-des-bus-de-monaco-via-le-reseau-cam/). The [Licence Ouverte schedule](https://transport.data.gouv.fr/datasets/gtfs-3) has no live resource. |
| delays-md | [Tranzy](https://api.tranzy.ai/v1/opendata/openapi.json) requires an account. [General terms](https://apps.tranzy.ai/accounts/terms-and-conditions.en.md) limit the grant geographically to Romania and Moldova. [RTEC](https://apps.tranzy.ai/accounts/terms-and-conditions-rtec-chisinau.en.md) and [PUA](https://apps.tranzy.ai/accounts/terms-and-conditions-pua-chisinau.en.md) have additional conditions. Positions alone are insufficient. [Ungheni](https://unghenitransport.md/retea-de-transport/open-data/) offers CC BY 4.0 for static GTFS. |
| delays-mt | [Malta Public Transport](https://www.publictransport.com.mt/copyright/) allows a private copy and requires prior written permission to modify or redistribute [Tallinja](https://www.publictransport.com.mt/real-time/) material. No licensed live alternative identified. |
| delays-ro | [TPBI](https://gtfs.tpbi.ro/regional/) permits commercial use with credit, mandates buffering, requires consent for added service load and prohibits resale in any form. No clear redistribution grant or active Bucharest timetable. The good V2 match (1,106/1,119) doesn't resolve this. |
| delays-se | [Trafiklab](https://www.trafiklab.se/api/gtfs-datasets/gtfs-sweden/) requires a key. [SL deviations](https://www.trafiklab.se/api/other-apis/sl/deviations/) are technically keyless but the [SL licence](https://www.trafiklab.se/api/other-apis/sl/licence/) requires registration and acceptance. Commercial reuse with attribution is subject to additional limits including only temporary cache copies. |
| delays-sk | [ŽSR](https://tis.zsr.sk/elis/pohybvlaku?jazyk_stranky=en) prohibits unauthorised automated extraction or processing for third parties. Its [schedule licence](https://data.slovensko.sk/datasety/ebeeedf1-aca2-451a-bdc0-35d536714888) cannot override that. [IDS BK](https://www.idsbk.sk/system/open-data/) lists schedules. No distinct right to relay [Ubian](https://mapa.idsbk.sk/pomoc-a-podpora) live data found. |
| delays-sm | [AASS](https://www.aass.sm/site/home/articolo50005889.html) posts cable-car notices. The [bus timetable](https://www.aass.sm/site/home/trasporti/servizio-autobus/servizio-autobus-di-linea-e-scolastico/orari.html) and [Bonelli/Benedettini shuttle](https://www.bonellibus.it/en/shuttle-rimini-san-marino-2/) provide no reusable structured live feed. |
| delays-tr | [İzmir announcements](https://acikveri.bizizmir.com/tr/dataset/otobus-hattina-ait-duyurular) and [GTFS](https://acikveri.bizizmir.com/en/dataset/toplu-ulasim-gtfs-verileri) use [CC BY 4.0](https://acikveri.bizizmir.com/en/license) with [portal terms](https://acikveri.bizizmir.com/en/terms-of-use) including replacing superseded data. The ESHOT bus file timed out in the audit. No safe assignment of the 132 messages to the available rail schedules. |
| delays-va | [Vatican Museums](https://www.museivaticani.va/content/museivaticani/en/info/come-raggiungerci.html) lists approaches. No timetable IDs or live export for the excursion train. Rome city routes only cover approaches. |
| delays-xk | [Trafiku Urban](https://trafikurban-pr.com/2022/njoftim-3/) posts notices without a live reuse grant. [GjirafaTravel](https://travel.gjirafa.com/en/blogs/gjirafatravel-joins-forces-with-google-maps) describes a Google integration. [Trainkos](https://trainkos.com/orari) lists timetables and the [conversion](https://hoermalmeister.github.io/gtfs-rehost/trainkos/LICENSE.txt) is noncommercial and share-alike. No paired licensed alert or prediction feed. |

## What changed since the audit

[PR #1212](https://github.com/JannikHerter/openwebmap/pull/1212) merged on
27 December. It changed realtime settings on 24 timetable records in 11 countries.
The following decisions include the other candidates in those audit rows.

| Audit ID | In use and alternatives |
|---|---|
| delays-at | [Zuugle](https://wiener-linien-gtfs-rt.zuugle-services.com/) credits Stadt Wien and Wiener Linien, CC BY 4.0. Alerts only. Most sampled trip times were hours away. [ÖBB actuals](https://mobilitydata.gv.at/en/daten/zugfahrten) are historical in the weekly export. |
| delays-cy | [CYNAP](https://www.traffic4cyprus.org.cy/dataset/publictransportrealtime_gtfs_rt) CC BY 4.0 with Public Works Department credit and logo. Six timetables share one request. No Pame Express sample. |
| delays-cz | [PID](https://pid.cz/o-systemu/opendata/) CC BY covers directly downloaded notices. The separate [Golemio API](https://api.golemio.cz/docs/static/vp-output-gateway/openapi.json) calls for a personal token even if anonymous requests succeed. No independent live licence established from PID's statement. |
| delays-de | [DELFI](https://data.gov.de/suche/daten/delfi-realtime-gtfs-rt-trip-updates?ids=7715b556-2d87-4747-9c50-8e3d4a8fa5e3) trip updates and alerts are in use under CC BY-SA via the [mirror](https://stc.traines.eu/mirror/german-delfi-gtfs-rt/LICENSE.txt), with the original batch to avoid stale observations. Direct Mobilithek access still needs a certificate. [gtfs.de](https://gtfs.de/de/realtime/) explicitly grants CC BY-SA 4.0 for the combined stream, rebuilt every ten seconds. It lists separate agreements, DL-DE BY and Swiss attribution among its inputs. No explicit production polling allowance at that cadence or detailed pass-through instructions. Its IDs match [its own schedules](https://gtfs.de/de/feeds/), so keep it as a fallback. |
| delays-es | [Renfe](https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia) long and medium distance, including French AVE, and [Metro Bilbao](https://data.ctb.eus/dataset/metro-bilbao-online) under CC BY 4.0. [Suburban feeds](2026-12-transit-followup.md#spain) already enabled. [Bizkaibus](https://data.ctb.eus/dataset/bizkaibus-viajes-alertas-retrasos-online) had no measured delays and empty alerts in two samples. |
| delays-fr | [Montpellier](https://transport.data.gouv.fr/datasets/offre-de-transport-tam-en-temps-reel-gtfs-rt-urbain-et-suburbain), [Rennes](https://transport.data.gouv.fr/datasets/versions-des-horaires-theoriques-des-lignes-de-bus-et-de-metro-du-reseau-star-dans-les-formats-gtfs-et-netex-ainsi-que-les-urls-dacces-au-gtfs-rt-1) and [Angers](https://transport.data.gouv.fr/datasets/angers-loire-metropole-reseau-irigo-gtfs-gtfs-rt-siri) use the [French ODbL conditions](https://doc.transport.data.gouv.fr/presentation-et-mode-demploi-du-pan/conditions-dutilisation-des-donnees/licence-odbl). Credit and link, share qualifying database changes through the access point in the original format. [Île-de-France Mobilités](https://prim.iledefrance-mobilites.fr/fr/apis) requires login for live departures and messages. See Normandy below. |
| delays-it | [Tuscany](https://dati.toscana.it/dataset/rt-oraritr) has updates and alerts under CC BY 4.0. [Rome's CC BY-SA dataset](https://dati.comune.roma.it/catalog/dataset/c_h501-d-9000) explicitly lists Trip Updates and Vehicle Positions, overriding the [portal default](https://dati.comune.roma.it/od/it/legal.page). The [city copies](https://dati.comune.roma.it/catalog/api/3/action/package_show?id=c_h501-d-9000) still dated from 11 November on 28 December. [#1240](https://github.com/JannikHerter/openwebmap/pull/1240) uses the same publisher's [live Trip Updates](https://romamobilita.it/sistemi-e-tecnologie/open-data/) under the dataset licence for bus and tram journey information. The publisher limits use to travel assistance and warns about aggregation. No separate grant established for wider redistribution from that endpoint. Positions are unused and the catalogue does not cover alerts. |
| delays-lu | [AVL](https://data.public.lu/fr/datasets/mobilite-avl-autobus/) CC0 notices are in use. The [ATP API](https://data.public.lu/en/datasets/api-mobiliteit-lu/) is CC BY 4.0 but requires a personal key for departure boards. |
| delays-no | [Entur realtime](https://developer.entur.no/open-data/realtime) is in use with client identification, including Agder. [NLOD](https://developer.entur.no/terms-of-service) permits commercial reuse with credit, licence link and changes marked. |
| delays-pl | [ZTP](https://gtfs.ztp.krakow.pl/) and [Gdańsk](https://ckan.multimediagdansk.pl/dataset/tristar) CC BY 4.0, [Poznań](https://www.ztm.poznan.pl/otwarte-dane/dla-deweloperow/) with source, update time and modifications indicated. Other candidates below. |
| delays-pt | [GO Hub](https://go.tmlmobilidade.pt/hub/docs/api) specifies CC BY 4.0 and explicitly documents [v1 alerts](https://go.tmlmobilidade.pt/hub/docs/api/v1/alerts). Already enabled. Its [version table](https://go.tmlmobilidade.pt/hub/docs/api/versions) distinguishes Carris Metropolitana v2. No need to rely on the [older service's code licence](https://github.com/carrismetropolitana/api). |

### Normandy

**Enable only trip updates.** Syndicat mixte Atoumod lists [resource 82297](https://transport.data.gouv.fr/resources/82297)
under real-time data in its [own dataset](https://transport.data.gouv.fr/datasets/base-de-donnees-multimodale-des-reseaux-de-transport-public-normands). [Licence Ouverte 2.0](https://www.data.gouv.fr/pages/legal/licences/etalab-2.0)
allows commercial copying, storage, transformation and redistribution with
source and last update, without endorsement or share-alike. The live credits
link the dataset and show the update time. Use the public access point's proxy
at the relay's normal interval. No key or additional polling condition was
specified there. The separate vehicle file adds no trip predictions.

Atoumod sends calls out of order. Its numbers can skip ahead relative to the
timetable, even within a trip. In a **28 December** replay against the 22 December
file, there were 2,364 indexed trips over three service days after the
[seven-network filter](../data-sources/transit-timetable.md#regional-collections).
The first snapshot produced zero usable trips with the existing strict matcher.
Sort by reported sequence, reject missing or duplicate numbers and require
unique stop IDs in increasing timetable order. Only take timestamped predictions.
Keep the existing date, age, delay and time checks. Never infer cancellations.

| UTC | Regional updates | Trips matched in the imported networks | Retained calls | Trips accepted by MOTIS 2.11.4 |
|---|---:|---:|---:|---:|
| 10:16:30 | 1,168 | 17 | 148 | 5 of 5 |
| 10:23:05 | 1,119 | 16 | 99 | 4 of 4 |

The matches were in Alençon and Saint-Lô. No evidence here of live coverage in Caen.
Of the 24 rejected updates, four were over five minutes old. In the other 20,
the reported delay differed by more than a minute from the difference between
the absolute event time and the timetable at one or more stops.

To reproduce, prepare just `fr-agregat-normandie` with its `only_agencies`, build
the three-day index with `transit-realtime.py`, replay the protobuf through
`prepareRt` at the header time and serve that output over loopback to an isolated
MOTIS import. Compare `total_entities_success` with the number retained.

### Other realtime addresses

- [FlixBus and FlixTrain](https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1) also list [updates](https://transport.data.gouv.fr/resources/84253) under the French ODbL
  conditions. Of 1,518 updates at 10:18:30 UTC on 28 December 2026, 1,511
  named **27 or 28 December 2027**. The remaining seven were undated. Don't
  guess the year or apply the delays to a different departure.
- [VBB](https://production.gtfsrt.vbb.de/) permits CC BY 4.0 reuse with informative client identification.
  Seven compressed or two uncompressed requests per minute, IPv6 quota per /64.
  Partial coverage overlaps DELFI. [Fahrinfo](https://opendatavbb.github.io/hafas-api-doku/index.html) occupancy requires separate
  production access. [NS](https://apiportal.ns.nl/) requires subscription, and the [DB portal](https://developers.deutschebahn.com/db-api-marketplace/apis/)
  was in maintenance. No new crowding grant found.
- [ATM Messina](https://www.dati.gov.it/view-dataset/dataset?id=af23d33e-53dc-45ee-b71b-b8701b4eee8c) lists CC BY 4.0 for ZIPs. [Annacati](https://rt.annacati.com/) reported polling
  disabled and named two other operators. No ATM live grant found.
- [BKV depot trips](https://github.com/gy-mate/gtfs-feeds) use CC BY 4.0 in the repository. No independent grant
  verified for BKV plans and BKK polling still requires a key.
- [Jarosław](https://github.com/rozkladnik/gtfs-pwik-jaroslaw) describes an unofficial schedule based on [PWiK](https://pwik-jaroslaw.pl/rozklad-jazdy/).
  No operator grant for alerts found. For MPK and PKS Rzeszów, [the listed
  host](https://www.mpkrzeszow.pl/) redirected to a tracker, and [MPK](https://www.mpkrzeszow.pl/gtfs/) and [PKS](https://www.mpkrzeszow.pl/gtfs-pks/) directories
  returned file not found. Neither [ZTM](https://ztm.rzeszow.pl/) nor [PKS](https://www.pks.rzeszow.pl/) established the
  claimed CC BY terms for either stream.
- [Kuranowski](https://mkuran.pl/gtfs/) lists CC0 on Ełk and WKD conversions. [MZK](https://www.mzk.elk.pl/) did not
  establish a live grant and [WKD](https://www.wkd.com.pl/) required browser verification.
  Polish train updates additionally cite CC BY and [PKP PLK terms](https://bip.plk-sa.pl/ponowne-wykorzystywanie).
  For covered sites including Portal Pasażera these require precise source,
  creation and retrieval times and informing PLK of processing. No notice
  sent. The converter also reports freezes exceeding an hour. All three
  lack an enabled matching timetable.
- Each of these French catalogue pages places its realtime files under Licence
  Ouverte 2.0. [Rubis](https://transport.data.gouv.fr/datasets/rubis-grand-bourg-mobilites-offre-de-transport-theorique-et-temps-reel), [both Sankéo copies](https://transport.data.gouv.fr/datasets/gtfs-sankeo),
  [T2C](https://transport.data.gouv.fr/datasets/syndicat-mixte-des-transports-en-commun-de-lagglomeration-clermontoise-smtc-ac-reseau-t2c-gtfs-gtfs-rt) and [ZOU](https://transport.data.gouv.fr/datasets/trains-zou-en-provence-alpes-cote-dazur) already have the same
  addresses on their retained timetables. [Transdev's ZOU](https://transport.data.gouv.fr/datasets/zou)
  duplicates scheduled trips but uses a different live URL. Its [validator](https://transport.data.gouv.fr/resources/83256)
  reports 128 mismatched trip start times and 128 missing timestamps. No pairing
  established with the retained file. [U Vagabondu](https://transport.data.gouv.fr/datasets/u-vagabondu) still lacks an enabled
  timetable after the empty import. The [live inspection](https://transport.data.gouv.fr/resources/84069)
  showed one alert and zero trip updates at 11:30 Paris time on 28 December.
- The same Licence Ouverte 2.0 appears on [Agglobus](https://transport.data.gouv.fr/datasets/agence-agglobus),
  [Alternéo](https://transport.data.gouv.fr/datasets/donnees-du-reseau-alterneo), [Car Jaune](https://transport.data.gouv.fr/datasets/horaires-theoriques-au-format-gtfs-et-horaires-temps-reel-au-format-gtfs-rt-du-reseau-car-jaune-a-la-reunion), [CarSud](https://transport.data.gouv.fr/datasets/referentiel-topologique-reseau-carsud),
  [Centre](https://transport.data.gouv.fr/datasets/gtfs-urbain-de-la-zone-centre), [Nord](https://transport.data.gouv.fr/datasets/gtfs-urbain-de-la-zone-nord-cap-nord) and
  [Sud](https://transport.data.gouv.fr/datasets/gtfs-urbain-de-la-zone-sud). These networks are outside the European map.
