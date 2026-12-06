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
| `bw-roadworks.xml` | MobiData BW roadworks (DATEX II v2, `roadworks_svzbw.datex2.xml`): five situations, ALERT-C blocks removed, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Ministerium für Verkehr Baden-Württemberg (MobiData BW) |
| `bw-incidents.xml` | MobiData BW traffic reports of the Landesmeldestelle BW (DATEX II v2, `incidents_lmsbw.datex2.xml`): seven situations, OpenLR/ALERT-C blocks removed, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Ministerium für Verkehr Baden-Württemberg (MobiData BW) |
| `hamburg-meldungen.json` | Polizei Hamburg traffic reports (api.hamburg.de `verkehrsinformation/meldungen_linien`): six reports, lines thinned | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Freie und Hansestadt Hamburg, Polizei Hamburg |
| `hamburg-verkehrslage.json` | Verkehrslage Hamburg (WFS `geodienste.hamburg.de/wfs_hh_verkehrslage`, GeoJSON, 2026-12-06 08:55 UTC): nine segments (two motorway, two `dicht`, two `zäh`, a main road, and two features sharing an id), coordinates rounded to 6 decimals | [Datenlizenz Deutschland – Namensnennung 2.0](https://www.govdata.de/dl-de/by-2-0), © Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende |
| `gipod-hindergevolg.json` | GIPOD WFS, layer `GIPOD:HINDERGEVOLG` | Modellicentie Gratis Hergebruik v1.0, © Digitaal Vlaanderen – GIPOD |
| `ndw-sites.xml`, `ndw-trafficspeed.xml`, `ndw-traveltime.xml`, `ndw-closures.xml`, `ndw-bridges.xml` | NDW open data (NL) | [NDW terms of use](https://docs.ndw.nu/algemeen/data-gebruiksvoorwaarden), free reuse with attribution, source: NDW |
| `ndw-bridges-locate.json` | Answers of our own Valhalla `/locate` for the bridges in `ndw-bridges.xml` | Contains OpenStreetMap data, © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright) |

Before adding a sample of a new feed, check that its licence allows republishing. If it
doesn't say, write the fixture by hand like the two above.
