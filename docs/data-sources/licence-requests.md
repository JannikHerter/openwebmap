# Licence requests and registrations

Sources we can technically use but may not (yet): no licence stated, or the licensed version
needs an account. This page tracks who has been asked and what is still open. Update the status
column when an answer arrives, and move the answer's substance into the source's own page
(traffic.md, imagery.md, …). The requests went out from the maintainer's mailbox; the texts
are not kept here.

## Status

| Request | To | Status (2026-12-11) | Unblocks |
|---|---|---|---|
| Mobilithek account + organisation | Mobilithek (BMV) | Account created; organisation "OpenWebMap" **waiting for review** | See [Mobilithek](#mobilithek) |
| Licence of the DOP20 WMS | LVGL Saarland, `poststelle@lvgl.saarland.de` | Asked 2026-12-05 | Imagery `de-sl` |
| Licence of the Luchtmeetnet API | Luchtmeetnet partners (RIVM, DCMR, GGD, …), `info@luchtmeetnet.nl` | Asked 2026-12-05 | Dutch air quality (weather.md) |
| Copernicus Atmosphere Data Store account (free) + API key | ECMWF, ads.atmosphere.copernicus.eu | **To register**, steps [below](#air-quality-for-the-rest-of-europe) | A modelled air quality surface and a four-day forecast for all of Europe (CAMS Europe, weather.md#map-layer) |
| Licence of the up-to-date (E2a) air quality data | European Environment Agency, [enquiry form](https://www.eea.europa.eu/en/about/contact-us/ask) | **To send**, text [below](#air-quality-for-the-rest-of-europe) | Measured air quality in about 25 more countries, the Netherlands and Austria among them (weather.md) |
| Licence of the Blue-bike GBFS feed | Blue-mobility NV, `info@blue-bike.be` | Asked 2026-12-05 | Blue-bike in transit trips |
| Polling interval and pass-through licences of the free GTFS-RT stream | gtfs.de (Patrick Brosi), `info@gtfs.de` | Not asked: only needed if the Mobilithek feed doesn't work out | Fallback for German delays |
| Licence of the open OCPI locations file (live EVSE states, Belgium) | Road (E-Flux), `roaming-dev@road.io` | Sent 2026-12-10, no answer yet. Road's German AFIR feed on Mobilithek is open data: ask for the same terms in Belgium | Live charging for 3,580 Belgian locations (charging.md#belgium) |
| Terms of the AFIR endpoint (redistribution in a public app) | Monta, `datacompliance@monta.com` (needs an app in the Monta portal) | Sent 2026-12-10, no answer yet. Monta's German dynamic AFIR offer on Mobilithek is CC0 (its static offer names no licence) | Live Monta chargers in Belgium |
| Dott, Zeus GBFS outside Baden-Württemberg | — | **Not asked.** Dott's partner API terms forbid passing data on; Zeus publishes no feed or terms. Wait for their feeds on Mobilithek (EU 2024/490 obliges operators to publish on the national access point) | — |
| Publishing the 360° panoramas of the 2025 street survey (and of 2021/22) under an open licence, or importing them into Panoramax | SenMVKU Berlin, `post@senmvku.berlin.de` (answered by Abt. IV D) | Sent 2026-12-10, answered the same day: **not a no, nothing soon.** The Senate holds the rights, but publishing a city-wide survey needs a legal check first (privacy, a duty of care; Street View's backlash). The data sits with a contractor and is huge. Berlin works with other cities on a common data standard for mobile-mapping surveys, with publication as a goal. If published, then first on Berlin's own platform (raw data, maybe without a viewer), not straight into Panoramax. Our follow-up (2026-12-10) pointed to the 2025 agreement that OSM contributors may use the 2021/22 images (OSM wiki "Berlin/Straßenbefahrungsbilder-Freigabe") | Street photos in Berlin ([street imagery](../research/2026-12-street-imagery.md)) |
| Licence of the live pool and sauna occupancy (swm.de/baeder/auslastung) | Stadtwerke München (M-Bäder contact form, cc `data.opengov@muenchen.de`) | Drafted 2026-12-09, not sent | Live and usual occupancy of Munich's pools ([popular times](../research/2026-12-popular-times.md)) |
| Licence of the Seatfinder numbers | KIT-Bibliothek, `infodesk@bibliothek.kit.edu` (same text for Uni Kassel, ULB Darmstadt) | Drafted 2026-12-09, not sent | Free study places in university libraries |
| Showing hourly footfall counts per site | hystreet.com GmbH (contact form) | Drafted 2026-12-09, not sent; lowest priority (counts streets, not places) | How busy a shopping street is |
| SNCB, De Lijn/TEC, STIB, KNMI, mobiliteit.lu | Their portals | Not started (transit.md, weather.md) | Belgian transit, NL weather key, LU realtime |
| Account for the Austrian GTFS (rail + 8 transport authorities); ask whether a script may download with it (token?) | Mobilitätsverbünde Österreich, `data.mobilitaetsverbuende.at`, `services@mobilitaetsverbuende.at` | Not started. Licence checked 2026-12-10: reuse, commercial use and changes allowed with attribution; downloads need the account | Austrian transit (research/2026-12-next-countries.md) |
| API key for GTFS-RT and traffic messages | opentransportdata.swiss | Not started; also read the traffic messages' terms | Swiss transit delays, Swiss traffic |
| Personal API key for the charging register, and whether a public app may show its live states | E-Control, `admin.ladestellen.at`, `support@ladestellen.at` | Not started. The only reuse statements found (2026-12-11) are E-Control's CC BY 4.0 waiver and consent **for OpenStreetMap** (OSM wiki); ask for the same terms for an app | Live charging in Austria |
| Reuse of the Spritpreisrechner's prices | E-Control, `support@spritpreisrechner.at` | Not asked. Its FAQ refuses it for apps and websites ("Leider nein", read 2026-12-23, [fuel.md](fuel.md#left-out)): only a changed law or an exception would help | Fuel prices per station in Austria |
| Access to the goriva.si API (reuse is allowed, access on request) | Slovenia's ministry for energy, `gp.mzie@gov.si` | Not started (2026-12-23) | Fuel prices per station in Slovenia ([fuel.md](fuel.md#left-out)) |
| Reuse terms of the state's fuel price site | Croatia's ministry of economy | Not started: none found (2026-12-23) | Fuel prices per station in Croatia |
| A live interface and licence for Austria's air quality measurements | Umweltbundesamt (AT), `umweltbundesamt.at` | Not started: current values are on its map, no documented API or licence found (2026-12-11) | Air quality in Austria |
| A live interface and licence for NABEL's hourly values (and, through Cercl'Air, the cantons' networks) | BAFU, `bafu.admin.ch` | Not started: query page and "current situation" tables only; the station list is on opendata.swiss | Air quality in Switzerland |
| Whether a warnings API exists yet (announced for Q2 2026 at the earliest) | MeteoSwiss, `opendatadocs.meteoswiss.ch` | Not needed now: its warnings come through MeteoAlarm since 2026-12-23 ([weather.md](weather.md#meteoalarm)) | Swiss warnings from the source |
| Using the area outlines (geocodes file) of the Redistribution Hub | MeteoAlarm / EUMETNET, `meteoalarm@geosphere.at` | **To send**, text [below](#meteoalarms-area-outlines). The warnings' own terms are clear and met | Weather warnings in Belgium, and in about 25 other countries whose warnings name their area by a code |
| Licence of the traffic reports as DATEX II v3.7 (`incidencias-dgt-datex2-v3-7`): read the dataset page, ask only if it names none | DGT, `nap.dgt.es` | Not read yet: the portal answered 503 and 504 on 2026-12-23. Search results name CC BY for the DGT's older version of the feed and for its safety messages on datos.gob.es | Spain's traffic reports by default (`dgt`, traffic.md) |
| Free API key for traffic events + roadworks | Vejdirektoratet, `nap.vd.dk` | Not started. Licence checked 2026-12-22: [CC BY 4.0](https://du-portal-ui.dataudveksler.app.vd.dk/data/416/overview) (state roads, every 60 s) | Danish traffic |
| Nothing any more: the timetable | Rejseplanen Labs, `labs.rejseplan.dk` | Not needed since 2026-12-25: its [guidelines](https://labs.rejseplan.dk/hc/en-us/articles/21553298043165-Retningslinjer-for-Labs) say CC BY 4.0, and the file is a free download without a request | Danish transit, [on](transit.md#denmark-lithuania-sofia-and-cyprus) |
| Signed terms of use, then a subscription | ŘSD (Czech roads), `mobilitydata@rsd.cz`, [registr.dopravniinfo.cz](https://registr.dopravniinfo.cz/en/providers/cz-ndic/) | Not started. Terms v1.0.2 read 2026-12-22: free, also commercial, as part of our product. Raw data only passed on with written consent (our API's event texts need a look), revocable at any time | Czech traffic: events of the whole country as a [pull snapshot](https://registr.dopravniinfo.cz/en/sources/cz-ndic_d2-common-pull/). Measured speeds are push-only |
| Account; licence of the traffic datasets | Slovenia's access point, [nap.si](https://www.nap.si/en/datasets) | Not started. The national GTFS is [CC BY-SA 4.0](https://nap.si/en/datasets_details?id=6fc3966a-5e3f-cf10-1df3-70d3af14d03d); the traffic licence isn't confirmed | Slovenian traffic and transit |
| Free API key for the orthophoto WMS/WMTS | Danish Climate Data Agency, `dataforsyningen.dk` | Not started (2026-12-23) | Aerial photos of Denmark |
| Free API key for the orthophoto WMTS | National Land Survey of Finland, `maanmittauslaitos.fi` | Not started (2026-12-23) | Aerial photos of Finland |
| Access to the orthophoto service without its watermark (registered users), and whether a public app may use it | Državna geodetska uprava, `geoportal.dgu.hr` | Not started (2026-12-23); the licence itself is open | Aerial photos of Croatia |
| Whether a public app may show the orthophoto service through a cache | GUGiK (`geoportal.gov.pl`), NŽT (`geoportal.lt`), LGIA (`lgia.gov.lv`), Lantmäteriet (`lantmateriet.se`) | Not started (2026-12-23); what each says now: [imagery.md](imagery.md#not-available-yet) | Aerial photos of Poland, Lithuania, Latvia, Sweden |
| Nothing to ask, look again: the services of Slovenia (`si`, off: hangs) and Slovakia (down, terms not read) | GURS, `ipi.eprostor.gov.si`; ÚGKK, `zbgisws.skgeodesy.sk` | Checked 2026-12-23 | Aerial photos of Slovenia, Slovakia |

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

## MeteoAlarm's area outlines

Read on 2026-12-23: the terms' §5 lets everyone use and pass on the "Information" (the warnings).
The outlines behind their area codes are "downloadable data", so "Content", which §4 says "is
owned by EUMETNET" with a licence for the MeteoAlarm Participants only. The Redistribution Hub
offers the file "for redistributors interested in redistributing warnings", but neither it nor
the Redistribution Guide v1.0 says what one may do with it. Until there is an answer the code is
there and off (`PLACES_METEOALARM_AREAS`, weather.md#meteoalarm), and nothing derived from the file is in the
repository. To send to `meteoalarm@geosphere.at`:

> **Subject: Use of the MeteoAlarm geocodes file by a redistributor (OpenWebMap)**
>
> Dear MeteoAlarm team,
>
> OpenWebMap (https://openwebmap.org) is a free, open-source map of Europe. We show the warnings
> from your Atom/CAP feeds at a place or along a route, with "EUMETNET – MeteoAlarm", the national
> service, the time of issue, the link and the disclaimer of your Terms and Conditions (§5).
>
> Many warnings name their area only by a code (EMMA_ID, NUTS). To know whether a place is inside,
> we would need the files "Geocodes" and "Geocodes Aliases" of your Redistribution Hub. §5 covers
> the warnings, and §4 says that other content, including downloadable data, is owned by EUMETNET.
> So we ask before using them:
>
> 1. May our server download the two files and use them, in memory only, to decide which warnings
>    apply to a place? The outlines themselves would not be passed on.
> 2. May we also pass on the outlines, or a simplified version of them, for example to draw a
>    warned area on the map, or as a file in our public source code repository? If so, under which
>    licence and with which credit?
> 3. The map in our app draws the polygons inside your warnings slightly simplified. One tap shows
>    the warning's original text and its original polygon. Do we understand §5 ("along with the
>    same Information without any material change") correctly?
> 4. Is there an address that always has the newest version of the files?
> 5. May we show the disclaimer about time delays in the reader's language? Today it is in English
>    for everyone, word for word as in §5.
>
> Until you answer, we show only the warnings that carry polygons, and mark the other countries
> on the map as "not available".
>
> Kind regards

If the answer to 1 is yes: set `PLACES_METEOALARM_AREAS=1` in the server's `.env` and restart
places. (4 matters because the file's name has its date: `meteoalarm-areas.ts`.)

## Air quality for the rest of Europe

Two sources, for two different things. The EEA has **measurements** at stations, as we show them
now. CAMS has a **model**: values everywhere and a forecast, but nothing measured at that place, so
it needs a labelled view of its own ([weather.md](weather.md#map-layer-air-quality-in-the-layer-picker)).

### EEA: ask for the licence

Its [legal notice](https://www.eea.europa.eu/en/legal-notice) (read 2026-12-25) puts "EEA materials"
under CC BY, but "for material where the copyright lies with a third party, one should consult the
accompanying notice". The hourly values belong to the countries that report them, and neither the
notice nor the download service names a licence for them. To send through the
[enquiry form](https://www.eea.europa.eu/en/about/contact-us/ask):

> **Subject: Licence of the up-to-date (E2a) air quality data for an open-source map**
>
> Dear EEA team,
>
> OpenWebMap (https://openwebmap.org) is a free, open-source map of Europe. It shows the air
> quality measured at stations in Germany, Belgium and the United Kingdom, from the national
> services. We would like to add the other countries with the up-to-date hourly data (dataset
> E2a) of your Air Quality Download Service.
>
> 1. Under which licence is the up-to-date data? Does the CC BY licence of your legal notice cover
>    it, or do the terms of each reporting country apply? If so, where can we find them?
> 2. May our server download the latest values every hour, keep them in memory and show them
>    publicly (value, time, station, and an index computed from them)?
> 3. Which credit do you ask for: the EEA, the reporting country's agency, or both?
> 4. Is the Parquet download the right interface for the latest values of all stations, and is
>    there a limit on requests? A single file with the last hours of all stations would spare both
>    sides many requests.
>
> We would mark the values as not validated.
>
> Kind regards

If they say yes: a new store in `apps/places/src/air`. First measure how old the values are per
country, since each country delivers at its own pace.

### CAMS: register

Nothing to ask: the dataset [European air quality forecasts](https://ads.atmosphere.copernicus.eu/datasets/cams-europe-air-quality-forecasts)
is CC BY 4.0 (its catalogue entry, 2026-12-25), but "download of Content requires prior
registration", and a licence accepted there "only applies to its named holder". So it has to be the
operator:

1. Create a free ECMWF account at [ads.atmosphere.copernicus.eu](https://ads.atmosphere.copernicus.eu/)
   (name, email, country, sector).
2. Open the dataset's download form while logged in and accept its licence. Without that the
   API refuses every request.
3. Copy the API key from the profile page. It is a secret: into the server's `.env`, never into the
   repository. No code reads it yet, so tell the thread that builds the layer.

Before building: read the current request limits in the ADS documentation, and how the credit has
to name Copernicus and ECMWF.

## Mobilithek

Subscribing needs an organisation (only its "Bestellmanager" sees "Abonnieren"); regular
downloads need a **machine account with a client certificate** (Mobilithek FAQ; the
certificate can be uploaded or requested in the portal by the organisation admin). Mobilithek
blocks some `User-Agent` values (e.g. `Python-urllib`) with 403. The certificate belongs on
the server like other secrets, never in the repo.

Offers to subscribe to once the organisation is approved (checked 2026-12-05):

| Offer (Mobilithek id) | Licence | Provider approval | Replaces / adds |
|---|---|---|---|
| DELFI-Realtime GTFS-RT Trip Updates (`858688352316981248`), every minute | CC BY-SA, open data | No | Delays for German transit; trip ids match the DELFI GTFS we import. Coverage "Germany-wide, limited, growing" |
| Verkehrsmeldungen mit Verlustzeiten und Sperrungen auf BAB (`110000000003091005`), DATEX II, every minute | Restricted use, free of charge (terms visible after login) | Yes, Autobahn GmbH | The unofficial Autobahn JSON (ADR 0010) |
| Arbeitsstellen längerer Dauer (AlD) auf BAB, aktuelle und in den nächsten 14 Tagen beginnende (`641228542228467712`), every 15 min | Same | Yes | Motorway roadworks |
| AFIR-recharging-dyn-* and -stat-* (52 live offers) | Mostly CC0, some CC BY 4.0; Eulektro's state no licence or restricted use (skip them) | Mostly no | Live charging in Germany beyond MobiData BW's OCPDB: see [AFIR charging offers](#afir-charging-offers) |

Traffic flow offers (checked on GovData 2026-12-06, see
[research/2026-12-traffic-flow-gap.md](../research/2026-12-traffic-flow-gap.md)):

| Offer (Mobilithek id) | Licence | Adds |
|---|---|---|
| Stadt Köln: Verkehrslage Strecke dynamisch (`110000000002900001`), Streckenabschnitte dynamisch (`110000000002900003`), the two static network offers, Detektordaten dynamisch (`110000000002899003`) | dl-zero-de/2.0 | Traffic levels on Cologne's main roads every 5 min, detector speeds |
| Verkehrslage Potsdam (`1059538226858844160`) + Stammdaten (`1059534705187004416`) | CC0 / CC BY 4.0 | Traffic state in Potsdam (DATEX II v3.6) |
| Autobahn GmbH: Fahrstreifendaten (q und v) von Messstellen auf BAB im Bereich der NL Nord (`781571665935880192`) + its "Verortung" offer | GeoNutzV | Raw detector speeds on the motorways of the Nord branch |

Also there, not needed yet: DELFI GTFS-RT service alerts (`747118037921857536`, so far only
Bremen/Lower Saxony), BW Landesmeldestelle traffic reports (`857132682132226048`, open data,
every 10 min), BASt motorway roadworks (`608447464874934272`, CC BY 4.0, twice a day, approval).

### AFIR charging offers

The open AFIR offers that MobiData BW's OCPDB doesn't republish yet (checked 2026-12-09 with
Mobilithek's public search, no login: `POST https://mobilithek.info/mdp-api/mdp-msa-metadata/v2/offers/search`
with `{"searchString": "AFIR-recharging-dyn"}`, then `GET …/v2/offers/<id>` for
`standardLicense` and `contractOffer.providerApprovalRequired`). Each
operator has a dynamic offer (states, prices) and a static one (locations); both are needed.
MobiData BW adds no sources for now (2026-12-15, above), so subscribe once the organisation is
approved:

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
| Ampeco EDRI, ELU Mobility, Grid & Co, m8mit (msu solutions) | see the script's output | Open data, licence not named | No | ? |

"Register points": the register's charge points in operation under that operator's name.
"?": the operator isn't in the register under that name, or the feed is a platform's whose
customers register under their own names. Stadtwerke Leipzig (890 points) has only a static
offer so far. Two private persons' feeds (one or two charge points each) are left out.

**Not on Mobilithek under their own names** (2026-12-09): E.ON Drive (4,400 points),
Mercedes-Benz (3,300), Shell (2,500; Shell Recharge is partly in Eco-Movement's feed),
Pfalzwerke (2,500), ALDI (2,500), eze.network (2,300), TankE (1,900), Westenergie (1,900),
Servipark (1,500), Kaufland (1,100).
They may publish through a platform that has its own offer. A Mobilithek subscription doesn't
bring them, and MobiData BW doesn't know where these feeds are either (2026-12-15).
