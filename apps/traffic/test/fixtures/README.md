# Traffic fixtures

Trimmed samples of the feeds the parsers read (`docs/data-sources/traffic.md` has each source's
publisher, licence and quirks). Feeds whose licence allows republishing are real samples. Feeds
without a stated licence are **hand-written**: the feed's structure with invented ids, times,
texts, coordinates and location codes, so the repo doesn't republish their data.

| File | Source | Licence |
|---|---|---|
| `autobahn-sample.json` | **Hand-written** in the structure of verkehr.autobahn.de's JSON (`warning`, `closure`, `roadworks`); place names are invented. | The feed states no licence, and its warnings come from INRIX ([ADR 0010](../../../../docs/decisions/0010-autobahn-traffic-feed.md)) |
| `verkeerscentrum-situations.xml` | **Hand-written** in the structure of the Verkeerscentrum Vlaanderen DATEX II v3 feed (Lambert 72, ALERT-C table 601), written before AWV confirmed the licence | Modellicentie Gratis Hergebruik v1.0, © Vlaams Verkeerscentrum (a real sample may replace it) |
| `cita-situations.xml` | CITA (LU), DATEX II v3.6 situation records | [CC0](https://data.public.lu/en/datasets/cita-evenements-trafic-en-datex-ii-v3-6/) |
| `cita-trafficstatus.xml` | CITA (LU) detector speeds (DATEX II v2 `trafficstatus_a1` + one site of `trafficstatus_a13`, 2026-12-06 08:50 UTC; a ramp of the A1 and eight sites of `trafficstatus_a7`, 2026-12-09 14:38 UTC): 18 sites (both directions at three points of the A1, an impossible 4 km/h reading, the Howald tunnel, a ramp, a site without vehicles; both directions of the A7 through the Grouft tunnel and on either side of it), ALERT-C blocks and equipment names removed | [CC0](https://data.public.lu/en/datasets/5c701a900f7fb027d89849db/) |
| `miv-config.xml`, `miv-verkeersdata.xml` | Meten-in-Vlaanderen (BE) configuration and 1-minute values (2026-12-06 08:54 UTC): the 15 lanes of five cross-sections of the E19 near Mechelen (both directions), a ramp lane and a rush-hour lane | [Modellicentie Gratis Hergebruik v1.0](https://overheid.vlaanderen.be/hergebruik/licenties/v1-0/html/modellicentie-gratis-hergebruik), © Agentschap Wegen en Verkeer |
| `bw-roadworks.xml` | MobiData BW roadworks (DATEX II v2, `roadworks_svzbw.datex2.xml`): five situations, ALERT-C blocks removed, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Ministerium für Verkehr Baden-Württemberg (MobiData BW) |
| `bw-incidents.xml` | MobiData BW traffic reports of the Landesmeldestelle BW (DATEX II v2, `incidents_lmsbw.datex2.xml`): seven situations, OpenLR/ALERT-C blocks removed, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Ministerium für Verkehr Baden-Württemberg (MobiData BW) |
| `hamburg-meldungen.json` | Polizei Hamburg traffic reports (api.hamburg.de `verkehrsinformation/meldungen_linien`): six reports, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Freie und Hansestadt Hamburg, Polizei Hamburg |
| `hamburg-verkehrslage.json` | Verkehrslage Hamburg (WFS `geodienste.hamburg.de/wfs_hh_verkehrslage`, GeoJSON, 2026-12-06 08:55 UTC): nine segments (two motorway, two `dicht`, two `zäh`, a main road, and two features sharing an id), coordinates rounded to 6 decimals | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende |
| `dgt-situations.xml` | **Hand-written** in the structure of the DGT's DATEX II v3.7 feed (ES); roads, places and ids are invented | Not confirmed when it was written (the portal was down), see `docs/data-sources/traffic.md` |
| `bison-fute-events.xml` | Bison Futé events (FR, DATEX II v2 in a SOAP envelope, `Evenementiel-DIR/grt/RRN/content.xml`, 2026-12-23): eight situations | [Licence Ouverte 2.0](https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf), Bison Futé |
| `bison-fute-refdir.csv`, `bison-fute-qtv.xml` | Bison Futé counting stations and their 6-minute values (FR, `refDir.csv`, `qtvDir.xml`, 2026-12-23), a few stations | as above |
| `gipod-hindergevolg.json` | GIPOD WFS, layer `GIPOD:HINDERGEVOLG` | Modellicentie Gratis Hergebruik v1.0, © Digitaal Vlaanderen – GIPOD |
| `ndw-sites.xml`, `ndw-trafficspeed.xml`, `ndw-traveltime.xml`, `ndw-closures.xml`, `ndw-bridges.xml` | NDW open data (NL) | [NDW terms of use](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden), free reuse with attribution, source: NDW |
| `ndw-bridges-locate.json` | Answers of our own Valhalla `/locate` for the bridges in `ndw-bridges.xml` | Contains OpenStreetMap data, © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright) |

Before adding a sample of a new feed, check that its licence allows republishing. If it
doesn't say, write the fixture by hand like the two above.
