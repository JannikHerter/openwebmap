# Region expansion: which countries have usable traffic data? (2026-11-20)

The current region is Germany + Netherlands. This note covers what it would take to add more
countries, and for each one: which public traffic feeds exist, whether we need to register,
and whether the licence allows our use (server-side map matching, showing events on the map,
feeding speeds into the router, in an open-source app).

Facts marked _(verify)_ come from secondary sources or pages that didn't load, and need a
check before we build on them.

## Two different problems

1. **The base map (tiles, search, routing) is not a licensing question.** OSM (ODbL) covers
   the whole world. Adding a country means adding it to the three lists in
   `scripts/data/regions.sh`, widening `TILES_BBOX`/`REGION_BOUNDS`, and paying for the
   hardware. Photon has prebuilt dumps for each country. No registration is needed.
   Approximate Geofabrik extract sizes (Germany ≈ 4.4 GB, for scale): France ≈ 4.5 GB,
   Poland ≈ 2 GB, Czechia ≈ 0.9 GB, Austria ≈ 0.75 GB, Belgium ≈ 0.6 GB, Switzerland ≈ 0.5 GB,
   Denmark ≈ 0.5 GB, Luxembourg ≈ 0.05 GB _(verify)_. Adding the small neighbours
   (BE/LU/AT/CH/DK) costs about +50 % RAM/disk. Adding France roughly doubles it.
2. **Live traffic depends on each country's feeds.** Our pipeline already handles
   DATEX II v2.3 (NDW speeds) and v3 `SituationPublication` with coordinates (NDW closures),
   and it maps everything by coordinates through Valhalla map matching. So:
   - **DATEX II v3 with coordinates:** cheap to add, because the NDW closures parser is close.
   - **ALERT-C/TMC codes only:** we also need that country's location table, whose licence
     varies.
   - **Push-only feeds** (the NAP sends to *our* endpoint): we need a public HTTPS receiver.

## Overview

| Country | Feed | Content | Registration | Licence | Fit |
|---|---|---|---|---|---|
| 🇱🇺 LU | CITA on data.public.lu | DATEX II v3.6 events (every minute) + real-time traffic data | No | **CC0** | ✅ easy, neighbour |
| 🇧🇪 BE (Flanders) | Verkeerscentrum `verkeerscentrum.be/uitwisseling/datex2v3`; Meten-in-Vlaanderen (1-min loop data) | Motorway flow, incidents, roadworks, events | No (catalogue: "Publiek") | "Free reuse", **no explicit licence**, no availability guarantee | ✅ neighbour; ask AWV for the licence |
| 🇫🇮 FI | Digitraffic | TMS speeds (DATEX II 3.5), traffic messages (DATEX II 3.7, GeoJSON), open ALERT-C table, MQTT | No (`Digitraffic-User` header recommended, gzip required) | **CC BY 4.0** | ✅ best in Europe |
| 🇫🇷 FR | Bison Futé / data.gouv.fr | Speed + flow on the *non-conceded* national network (6 min), events (real time), DATEX II | No | Licence Ouverte / "opendata.fr" + Reg. 2015/962 terms (no altering of content) | ✅, but **toll motorways (Vinci, Sanef, APRR…) are not included** |
| 🇪🇸 ES | DGT NAP `nap.dgt.es` | Incidents on state roads, DATEX II v3.6 (v3 deprecated 2026-01) | No | Free; CC BY on datos.gob.es _(verify for v3.6)_ | ✅ excludes Basque Country + Catalonia |
| 🇸🇪 SE | Trafikverket open API | Situations, TrafficFlow, DATEX II | **Free API key** | **CC0** | ✅ after sign-up |
| 🇳🇴 NO | Statens vegvesen DATEX (v3.1) | Traffic messages, travel times (5 cities), weather | **Free registration** | **NLOD** (attribution) | ✅ after sign-up |
| 🇩🇰 DK | Vejdirektoratet Dataudveksler (= NAP), `data.vd-nap.dk` | Traffic events + roadworks, DATEX II 3.2 | **Free API key** (nap.vd.dk) | Not found _(verify)_ | 🟡 neighbour; check the terms |
| 🇱🇻 LV | National NAP (Latvijas Valsts ceļi) | Incidents, closures, roadworks, DATEX II v3 | Free account | **CC0** | ✅ small |
| 🇪🇪 EE / 🇸🇮 SI | National NAPs | DATEX II (SI: v3, 14 datasets) | Free registration | Not found | 🟡 |
| 🇬🇧 UK | National Highways Developer Portal; Traffic Scotland | Road/lane closures, diversions, incidents | Free registration | OGL (historically for NTIS) _(verify)_ | 🟡 good once registered |
| 🇩🇪 DE | Mobilithek (Autobahn GmbH, Länder) | DATEX II incidents, roadworks, flow | Free registration, **some offers need mTLS** | Set per offer _(check each one)_ | 🟡 already the top open item |
| 🇨🇿 CZ | NDIC / JSDI (ŘSD) | DATEX II ≥ v2.3 incidents | Free registration (registr.dopravniinfo.cz) | Not found | 🟠 **push-based**: we'd need a receiving server |
| 🇵🇱 PL | GDDKiA KPD | DATEX II 3.4–3.7: closures, diversions, speed limits | Registration + **client certificate** | Not found | 🟠 |
| 🇨🇭 CH | opentransportdata.swiss (FEDRO Traffic Data Platform) | Traffic counts; traffic messages _(verify)_ | API key | Platform terms, "reference required" style _(verify)_ | 🟠 |
| 🇦🇹 AT | ASFINAG content portal | DATEX II messages + data for all motorways | Registration **plus a contract**; some packages **paid** | Contract | 🔴 except for the open RSS feed (text only) |
| 🇮🇹 IT | No national open feed; South Tyrol, Bolzano, Turin (5T) | Regional | Mostly open | Varies | 🟠 cities only |
| 🇺🇸 US | State 511 APIs, WZDx feed registry | Incidents, work zones | API key per state | **Per-state agreements**; some non-transferable (511 SF Bay) or developer agreements (511NY) | 🟠 read each one |

German cities (on the roadmap already): Cologne flow (CC BY 3.0), Düsseldorf disruptions
(DL-DE-Zero-2.0), Hamburg WFS. Porto publishes events under ODbL.

## Location tables (ALERT-C/TMC)

| Country | Table | Access |
|---|---|---|
| NL | VILD 6.14 | Open (`opendata.ndw.nu`) |
| FI | Digitraffic TMC/ALERT-C locations | Open, CC BY 4.0 |
| SI | promet.si TMC table | Published _(verify licence)_ |
| DE | BASt LCL | Free, but you have to order it, and older licences **forbade passing it on to third parties**. Using it server-side without republishing is probably fine, but we have to read the current licence (the BASt page returned 404 on 2026-11-20). **Update 2026-12-05:** CC BY 4.0, direct download (Mobilithek offer `715244494674382848`). |

## Obligations we take on

- **Attribution** for CC BY (FI, ES), NLOD (NO), OGL (UK) and DL-DE-BY (Mobilithek offers).
  `TrafficLayer.tsx` already names the publisher for each source, and new sources need the
  licence text there too.
- **France:** the 2015/962 terms forbid altering content. Map matching and showing the text
  unchanged is fine. Rewriting messages is not.
- **Registration-only feeds:** the account and its terms belong to the operator (the project
  owner). API keys go in the traffic service's environment, never in the web bundle.
- Code (AGPL) and data licences are independent. None of the open licences above conflict
  with AGPL.

## Suggested order

1. **Luxembourg + Belgium:** neighbours, small extracts, open DATEX II v3, no sign-up. Before
   shipping Flanders, email AWV/Verkeerscentrum to get an explicit licence.
2. **Owner sign-ups (free, can happen in parallel):** Mobilithek (DE), Trafikverket (SE),
   Statens vegvesen (NO), Vejdirektoratet (DK), National Highways (UK).
3. **France:** open and rich, but it doubles the hardware and lacks the toll motorways.
4. **Austria/Switzerland:** add them to the base map (transit routes through the Alps) without
   live traffic until we have a contract or have checked the terms.
5. **Finland:** the best-quality feed, but it's far from the current region. Worth it once we
   run a "Nordics" region together with SE/NO/DK.

## Sources

- Open traffic collection: https://github.com/graphhopper/open-traffic-collection
- Luxembourg CITA: https://data.public.lu/en/datasets/cita-evenements-trafic-en-datex-ii-v3-6/ , https://cita.lu/en/its.html
- Flanders: https://www.vlaanderen.be/datavindplaats/catalogus/datex2-feed-verkeerscentrum-vlaanderen , https://www.vlaanderen.be/datavindplaats/catalogus/meten-in-vlaanderen-minuutwaarden-verkeersmetingen , https://newmobility.news/en/2026/05/07/flemish-traffic-center-makes-its-data-publicly-available/
- Digitraffic: https://www.digitraffic.fi/en/road-traffic/ , https://www.digitraffic.fi/en/news/2026/08/18/road-datex2-3-7-en.html
- France: https://www.data.gouv.fr/datasets/626113a9e7a3010e25422e7f , https://www.data.gouv.fr/datasets/62558686864eeafd3af07eac , https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html , https://www.bison-fute.gouv.fr/IMG/pdf/Licence_reutilisation_donnees_action_c_EN-2.pdf
- Spain: https://nap.dgt.es/en/dataset/incidencias-dgt-datex2-v3-6 , https://datos.gob.es/en/catalogo/e00130502-incidencias-de-trafico-srti-en-formato-lod-datex-ii1
- Sweden: https://www.trafikverket.se/e-tjanster/trafikverkets-oppna-api-for-trafikinformation/ , https://www.trafiklab.se/api/trafiklab-apis/trafikverket/
- Norway: https://www.vegvesen.no/en/fag/technology/open-data/a-selection-of-open-data/what-is-datex/ , https://dataut.vegvesen.no/en/dataservice/trafikkmeldinger-api
- Denmark: https://www.vejdirektoratet.dk/viden-og-data/planlaegning-og-drift/TrafficeventsandRoadworks-datafeed , https://github.com/Vejdirektoratet/sdk-web
- UK: https://developer.data.nationalhighways.co.uk/ , https://developer.data.nationalhighways.co.uk/faq
- Czechia: https://md.gov.cz/getattachment/Dokumenty/Veda-a-vyzkum/Certifikovane-metodiky/Ostatni-metodiky/Metodika-pro-poskytovani-dopravnich-informaci-exte/Metodika-pro-poskytovani-dopravnich-informaci-externim-odberatelum.pdf.aspx
- Poland: https://kpd.gddkia.gov.pl/index.php/en/profile-datex/ , https://kpd.gddkia.gov.pl/index.php/pl/metadata-datex
- Switzerland: https://www.astra.admin.ch/astra/en/home/topics/intelligent-mobility/mobility-data.html
- Austria: https://repo.datex2.eu/implementations/profile_directory/austrian-reference-profile-srti
- Slovenia: https://datex2.eu/2024/07/23/successful-project-deployment-in-slovenia , https://promet.si/portal/en/etd.aspx
- US: https://catalog.data.gov/dataset/work-zone-data-exchange-wzdx-feed-registry , https://511.org/sites/default/files/pdfs/511_Data_Agreement_Final_0.pdf , https://511ny.org/developers/daa , https://iowadot.gov/policies_and_statements/511-Data-Feed-Terms-and-Conditions
- Mobilithek: https://bayerninfo.de/en/about-bayerninfo-1/data-offer/private-transport-data
- BASt LCL (old terms): https://wiki.openstreetmap.org/wiki/DE:Kommunikation/BASt/LCL , https://docs.here.com/here-kb/docs/unable-to-find-or-download-the-german-location-code-list-lcl-and-event-code-list-ecl
