# Licence requests and registrations

Sources we can technically use but may not (yet): no licence stated, or the licensed version
needs an account. This page tracks who has been asked and what is still open. Update the status
column when an answer arrives, and move the answer's substance into the source's own page
(traffic.md, imagery.md, …). The requests went out from the maintainer's mailbox; the texts
are not kept here.

## Status

| Request | To | Status (2026-12-05) | Unblocks |
|---|---|---|---|
| Mobilithek account + organisation | Mobilithek (BMV) | Account created; organisation "OpenWebMap" **waiting for review** | See [Mobilithek](#mobilithek) |
| Licence of the DOP20 WMS | LVGL Saarland, `poststelle@lvgl.saarland.de` | Asked 2026-12-05 | Imagery `de-sl` |
| Licence of the Luchtmeetnet API | Luchtmeetnet partners (RIVM, DCMR, GGD, …), `info@luchtmeetnet.nl` | Asked 2026-12-05 | Dutch air quality (weather.md) |
| Licence of the Blue-bike GBFS feed | Blue-mobility NV, `info@blue-bike.be` | Asked 2026-12-05 | Blue-bike in transit trips |
| Polling interval and pass-through licences of the free GTFS-RT stream | gtfs.de (Patrick Brosi), `info@gtfs.de` | Not asked: only needed if the Mobilithek feed doesn't work out | Fallback for German delays |
| Licence of the open OCPI locations file (live EVSE states, Belgium) | Road (E-Flux), `roaming-dev@road.io` | Not asked | Live charging for 3,580 Belgian locations (charging.md#belgium) |
| Token and terms for the Belgian AFIR DATEX II API | Eco-Movement, `support@eco-movement.com` | Not asked. Its per-EVSE status limit (2/min per EVSE, 1 request/10 s per IP) makes it unusable for a map unless they offer a bulk status feed: ask for that too | Live charging and prices for "selected CPOs" in Belgium |
| Terms of the AFIR endpoint (redistribution in a public app) | Monta, `datacompliance@monta.com` (needs an app in the Monta portal) | Not asked | Live Monta chargers in Belgium |
| Recommended polling for the OCPDB; a status filter on the time the OCPDB received a state (or a bulk status feed); adding the AFIR sources it lacks (E.ON, Shell, Pfalzwerke, Mercedes-Benz, …) | MobiData BW, `mobidata-bw@nvbw.de` | Not asked: we stay within the API's bulk limit | No missed late reports (3 % now); more German live coverage without our own Mobilithek subscriptions |
| Dott, Zeus GBFS outside Baden-Württemberg | — | **Not asked.** Dott's partner API terms forbid passing data on; Zeus publishes no feed or terms. Wait for their feeds on Mobilithek (EU 2024/490 obliges operators to publish on the national access point) | — |
| Licence of the live pool and sauna occupancy (swm.de/baeder/auslastung) | Stadtwerke München (M-Bäder contact form, cc `data.opengov@muenchen.de`) | Drafted 2026-12-09, not sent | Live and usual occupancy of Munich's pools ([popular times](../research/2026-12-popular-times.md)) |
| Licence of the Seatfinder numbers | KIT-Bibliothek, `infodesk@bibliothek.kit.edu` (same text for Uni Kassel, ULB Darmstadt) | Drafted 2026-12-09, not sent | Free study places in university libraries |
| Showing hourly footfall counts per site | hystreet.com GmbH (contact form) | Drafted 2026-12-09, not sent; lowest priority (counts streets, not places) | How busy a shopping street is |
| SNCB, De Lijn/TEC, STIB, KNMI, mobiliteit.lu | Their portals | Not started (transit.md, weather.md) | Belgian transit, NL weather key, LU realtime |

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

Settled without asking:

- **BASt LCL / ECL** (the German ALERT-C location table) is now CC BY 4.0, a direct download
  listed on Mobilithek (`715244494674382848`), no ordering. The old "no passing on" terms are gone.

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
| AFIR-recharging-dyn-* (≥ 43 operators: Tesla, EnBW, VW Group Charging, Wirelane, GP Joule, Qwello, …) | Mostly CC0, some CC BY 4.0; 7 state no licence (skip them) | Mostly no | Live charging in Germany beyond what MobiData BW's OCPDB already republishes (charging.md#germany-live): E.ON Drive, Shell, Pfalzwerke, Mercedes-Benz, Qwello, GP Joule, … |

Also there, not needed yet: DELFI GTFS-RT service alerts (`747118037921857536`, so far only
Bremen/Lower Saxony), BW Landesmeldestelle traffic reports (`857132682132226048`, open data,
every 10 min), BASt motorway roadworks (`608447464874934272`, CC BY 4.0, twice a day, approval).
