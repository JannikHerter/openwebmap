# Parking occupancy

Car parks in the "Parking" nearby list and on place cards show **free spaces** where the
operator publishes them ("212 of 540 free · 3 min ago"). The places service
(`apps/places/src/parking.ts`) keeps the sites in memory and answers
`GET /api/places/v1/parking?bbox=w,s,e,n` (at most 0.25 square degrees, like charging). The
app normally matches an OSM car park to the nearest feed site within 120 m and lists feed sites OSM
lacks. Browsers never poll the operators. Cards and lists credit each publisher of the displayed counts.

Android splits a Nearby area over the limit into two boxes. These use `cachedBbox` in
place of `bbox`, with the same area limit. The service returns Dutch facilities with
counts it already has (up to 30 minutes old), or just the site when no recent count is
available. Neither half makes requests to RDW. Older servers reject `cachedBbox` safely.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| DE (Baden-Württemberg and beyond) | [MobiData BW ParkAPI v3](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?purpose=CAR) | per publisher (`/v3/sources` → `attribution_license`): only Datenlizenz Deutschland, CC BY 4.0 and CC0 sources are used; attribution "MobiData BW and its publishers" | ✅ `realtime_free_capacity`, `realtime_opening_status` | ParkAPI aggregates 71 publishers; 50 state no licence (e.g. `pbw`, Stuttgart's car parks, and `apcoa`) and are left out. Used (2026-11-25): Karlsruhe, Freiburg, Heidelberg, Konstanz, VRS P+R sites, Deutsche Bahn, BFRK. Paged by `start=<next_id>`, `limit=1000`; refreshed every 5 minutes. |
| NL | [RDW SPDP](https://npropendata.rdw.nl/parkingdata/v2/) (Specificaties Parkeervoorzieningen, national access point) | CC0 | ✅ for ~300 facilities | The index lists every facility with a static and, for some, a dynamic URL. Facilities marked `limitedAccess` (~220 of the ~550 with a dynamic URL, checked 2026-12-09) answer their live count only with an account (HTTP 401) and are left out. Static data (name, position, capacity) is loaded daily with 4 requests at a time and cached on disk (`parking-rdw.json`); live counts are fetched for the sites in a request's bbox (at most 40, cached 5 minutes) and, for the [usual charts](#how-full-it-usually-is), all of them every 15 minutes, 2 at a time (`PLACES_PARKING_COUNT_NL=0` turns that off). |
| BE (Ghent) | [data.stad.gent "Real time bezetting parkeergarages Gent"](https://data.stad.gent/explore/dataset/bezetting-parkeergarages-real-time/) (Mobiliteitsbedrijf Gent) | [Modellicentie Gratis Hergebruik](https://www.vlaanderen.be/digitaal-vlaanderen/onze-oplossingen/open-data/voorwaarden-voor-het-hergebruik-van-overheidsinformatie/modellicentie-gratis-hergebruik) v1.0 (commercial reuse allowed; name the licensor, don't suggest official approval; compatible with CC BY) | ✅ 15 city car parks and P+R sites | One Opendatasoft request (`/api/explore/v2.1/…/records?limit=100`), polled every 5 minutes; the data changes about every minute. A site's id is the last path segment of its page (`gent:parking-sint-michiels`; the feed's `id` is that page's URL, the only stable key). `isopennow: 0` or `temporaryclosed: 1` → closed. Credited as "Mobiliteitsbedrijf Gent". |
| LU (Luxembourg City) | [Ville de Luxembourg](https://data.public.lu/fr/datasets/mobilite-emplacements-de-parking-libres/) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | ✅ free spaces, open and full flags | One [JSON list](https://feed.vdl.lu/circulation/parking/feed.json) updated every minute, polled every 5 minutes. `vdl:<id>` uses the city's number. `actuel` is the free count, `total` the capacity. The whole list shares `last_build_date`. On 2026-12-26, 24 of 29 sites had usable counts. The five faulty counters (`panne`) also said full, so we exclude them. The 09:03 and 09:11 UTC lists both gave 24 usable counts, with changes between them. |
| BE and LU (rest) | — | | ❌ | No open national feed with occupancy found. Other cities (Antwerp) publish their own; candidates for later. |

Luxembourg's list expires with its counts after two hours. That keeps the city's
credit with any garage the feed adds to the map, even during an outage. Ignore a bulletin
older than the last one or more than five minutes ahead of the server.

In Luxembourg City a 120 m match by proximity gave three other garages a count on
their cards in a comparison with local search on 27 December. Require a matching name
from 20 m on, allowing up to 200 m for another entrance. This matched 21 of the 24 sites
to search results, up from 18. The other three can appear as the city's own pins.

`PLACES_PARKING=0` turns it off. Feed texts (names) are rendered as text.

## Additional public counters

The adapters in `apps/places/src/parking/` poll each publisher independently, every five
minutes unless indicated. Each appears in `/v1/sources` under `parking-<key>`. The service
keeps one snapshot per feed. It checks the **observation time** before learning or serving
a count. Entries normally expire after 15 minutes, even if requests still succeed. Strasbourg allows 20 minutes. Bologna and
Rijeka allow 25 minutes for publication delay plus a ten-minute poll. Hamburg's
individual counters update irregularly, so we allow 30 minutes there. Clock skew
over one minute into the future, duplicate keys, invalid coordinates, missing or negative counts
and counts over capacity are excluded. Local clocks use the city's time zone. We drop the
ambiguous hour when clocks go back. A closed garage or a missing counter never means full.

Both clients match these sites by name or signed parking number within 200 m. Proximity
alone paired a garage with the neighbouring hotel in Cork and a car park with a bus lot
in Salzburg. A site with no match gets its own pin. Its `city:<key>.<id>` stays tied to
that counter. The publisher, licence, modification notice and UTC update date travel with
the count, with a link to the dataset on the card. Only new observations with a capacity
contribute to the usual occupancy chart, in the hour measured.

| Key | Publisher and terms | What is counted |
|---|---|---|
| bordeaux | [Bordeaux Métropole](https://opendata.bordeaux-metropole.fr/explore/dataset/st_park_p/) · [Licence Ouverte 2.0](https://static.data.gouv.fr/resources/licence-ouverte-2-0/20240711-152120/licence-ouverte.pdf) | Entire export, over 100 rows. Connected public hourly, free and park-and-ride facilities only, keyed by `gid`. Check `etat` and `mdate` even when counts remain. |
| turin | [Città di Torino / 5T srl](https://www.muoversiatorino.it/it/open-data/) · [IODL 2.0](https://www.dati.gov.it/iodl/2.0/) | [24-hour garages](https://www.muoversiatorino.it/wp-content/uploads/2026/10/scheda_pk-1.pdf), by ID and main vehicle entrance. XML interval end, status 1 and explicit Free. Exclude camper and bus parking. |
| basel | [Parkhäuser Basel-Stadt](https://data.bs.ch/explore/dataset/100088/) · CC BY 4.0 | Only `offen` garages, by ID, dated by `published`. Closed garages reported both zero and more than capacity. |
| cork | [Cork City Council](https://data.gov.ie/dataset/parking) · CC BY 4.0 | CKAN identifier, Dublin local time. Counts continue outside opening hours. Accept 24/7 or the council's weekday and Sunday intervals, expire at closing. No inference for unrecognised hours or special holiday exceptions. |
| bologna | [Comune di Bologna](https://opendata.comune.bologna.it/explore/dataset/disponibilita-parcheggi-vigente/) · CC BY 4.0 | Every ten minutes, by GUID. Check occupied + free. The [archive](https://opendata.comune.bologna.it/explore/dataset/disponibilita-parcheggi-storico/) jumps from 01:59 to 03:09 on 29 March 2026 despite the UTC suffix. Read Rome wall time. |
| hamburg | [Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende](https://suche.transparenz.hamburg.de/dataset/parkhaeuser-hamburg17) · [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0) | WFS members by GML ID, requested in EPSG:4326 (latitude first). Use `frei`, `gesamt` and local receipt time. Check nearby ParkAPI sites for duplicates. |
| salzburg | [Stadt Salzburg, Parkplätze in der Stadt Salzburg](https://www.data.gv.at/katalog/datasets/9087fe9a-1dd4-49a1-98b4-8a8c659eb64f) · [CC BY 3.0 AT](https://creativecommons.org/licenses/by/3.0/at/) | WFS point ID, local update, upstream contributor including Yunex-Traffic. No capacity inferred from rounded percentages. |
| rijeka | [Grad Rijeka / Rijeka plus](https://data.gov.hr/ckan/hr/dataset/slobodna-parkirna-mjesta-trenutni-uvid) · CC BY 4.0 | Every ten minutes. Garages and gated car parks by parking ID, live flag and system OK, local update. |
| stavanger | [Opencom.no / Stavanger kommune](https://opencom.no/nb_NO/dataset/stavanger-parkering) · [NLOD 2.0](https://data.norge.no/nlod/en/2.0) | Local clock and numeric vacancies by site name. No capacity. Ignore “Open”. |
| valencia | [Ajuntament de València - Dades Obertes](https://opendata.vlci.valencia.es/es/dataset/parkings) · CC BY 4.0 | ArcGIS `id_aparcamiento` and epoch milliseconds. Negative codes and old positive counts coexist with live readings. |
| gdynia | [Zarząd Dróg Miejskich / ZDiZ](https://otwartedane.gdynia.pl/pl/dataset/aktualne-dostepne-wolne-miejsca-parkingowe) · [CC BY, catalogue link](https://opendefinition.org/licenses/cc-by/) | This DATEX II table defines the number as vacancies. Key by point, Warsaw record time. Positive only, as unexplained drops to zero cannot establish full status. No capacity. |
| utrecht | [Gemeente Utrecht, P-route](https://open.utrecht.nl/dataset/p-route-parkeren/3b37d18c-f1f0-44a4-b015-eb5ba552f5ff) · CC0 1.0 | Daily intersection of the [municipal IDs](#utrecht-p-route) with the current Technolution directory in central Utrecht. Public SPDP v1 counts by UUID, fetched serially. Avoid duplicates with RDW. The directory includes other cities outside this grant. |
| fintraffic | [Fintraffic, LIIPI](https://parking.fintraffic.fi/docs/index.html) · CC BY 4.0 | Daily operational car directory joined to one bulk utilization list by ID. Vehicle entrance or small polygon's bounding box centre. Use only open CAR records. Never add P+R and commercial quotas. Prefer the public tariff at mixed sites. P+R has a distinct key and label. [Retirement planned by summer 2027](https://www.fintraffic.fi/sites/default/files/2026-11/Joukkoliikenteen_liityntapysakointitietojen_lisaaminen.pdf). |
| nantes | [Nantes Métropole](https://data.nantesmetropole.fr/explore/dataset/244400404_parkings-publics-nantes-disponibilites/) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | Status 5 only, public capacity after reservations by group ID. Respect the operator's full threshold. |
| star | [STAR – Keolis Rennes](https://data.explore.star.fr/explore/dataset/tco-parcsrelais-star-etat-tr/) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | P+R by `idparc` and `lastupdate`. Only open sites with a known fill state. Accept `COMPLET` only with zero ordinary spaces free. |
| strasbourg | [Eurométropole de Strasbourg](https://data.strasbourg.eu/explore/dataset/occupation-parkings-temps-reel/) · [Licence Ouverte 1.0](https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf) | `libre` of `total` by `ident`. Exclude unknown (0) and closed (2). Keep full (3) with zero free. Even when open (1), the sign (`infousager`) can say `COMPLET` before the last spaces are taken. |

**Rennes** reserves its eight park-and-ride facilities for [STAR riders](https://www.star.fr/reseau-star/parc-relais/fonctionnement).
Both apps request `riders=1` and show the restriction with the count (`standardSpacesFor`).
Clients that omit this parameter receive no rider-only counts. The
[entrance signs](https://data.explore.star.fr/api/explore/v2.1/catalog/datasets/tco-parcsrelais-star-etat-tr)
report ordinary spaces separately (`jrdinfosoliste` of `capacitesoliste`). Never add EV,
accessible or carpool spaces. On 28 December 2026 one carpool counter showed 19 free
with a capacity of zero. The [portal terms](https://data.explore.star.fr/terms/terms-and-conditions/)
refer reuse to the dataset licence. On 28 December 2026 at 18:48 UTC the whole
portal had reached its daily limit of 150,000 calls. When STAR sends HTTP 429
with a daily `reset_time`, skip polls until then. Counts still expire after 15 minutes.

**Nantes and STAR** are separate databases under ODbL 1.0. Servers running this version
offer the entire adapted snapshot of each as JSON for free
([Nantes](https://openwebmap.org/api/places/v1/parking?cachedBbox=-1.75,47.1,-1.35,47.4),
[STAR](https://openwebmap.org/api/places/v1/parking?cachedBbox=-1.85,47.95,-1.5,48.25&riders=1)).
We publish the transformations in
[`cities.ts`](../../apps/places/src/parking/cities.ts) and
[`readings.ts`](../../apps/places/src/parking/readings.ts). Each record carries the licence URL. Neither database contributes to history.

**Strasbourg's clock.** The [export](https://data.strasbourg.eu/api/explore/v2.1/catalog/datasets/occupation-parkings-temps-reel/exports/json)
puts `+00:00` on Paris wall time. On 28 December 2026 all 36 IDs, states, capacities and
counts at `15:45:30+00:00` matched the [SIRAC bulletin](https://jadyn.strasbourg.eu/GPS/dynn.xml)
dated `15:45:30.004+01:00`. The export arrived at 14:53 UTC. All 36 matched again at
`15:51:30.003+01:00` in the export received at 14:57 UTC. We use only the licensed
export, interpret that field in `Europe/Paris` and skip missing or repeated hours.
The [city](https://data.strasbourg.eu/api/explore/v2.1/catalog/datasets/occupation-parkings-temps-reel)
updates every three minutes and its cache can add five. An export received at 14:46:36 UTC
already contained readings from 14:36:30 UTC. Allow 20 minutes from measurement so
these counts survive until the next five-minute poll.

### Utrecht P-route

The city lists real-time car counts under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
Its [car directory](https://data.utrecht.nl/sites/default/files/open-data/p-route-autoparkeren.json)
is a static file last modified on 25 January 2022. On 28 December 2026 its redirect to
`open.utrecht.nl` returned HTTP 403 from the service host. We distribute just the 17
public central Utrecht IDs extracted from the 57 entries. Recheck the city grant and
review the ID diff when the city updates the file. Run this command on a downloaded copy.

```sh
node apps/places/scripts/utrecht-parking.ts p-route-autoparkeren.json
```

Check access, coordinates and the dynamic URL again in the
[current SPDP directory](https://opendata.technolution.nl/opendata/parkingdata/v1).
Only its HTTPS endpoints supply counts. On 28 December five IDs matched. Jaarbeurs
P1, P2 and P4 had current counts, P3 had zero capacity and Paardenveld returned 404.
The three counts were distinct from the ten RDW garages in the same area.
La Vie and Springweg had different IDs in the two directories and no RDW counts.
We do not infer permission from a matching name.

## How full it usually is

The places service also learns from these counts how full each car park usually is per hour
of the week (`occupancy-history.ts`, saved to `parking-history.json`) and answers
`GET /api/places/v1/parking/typical?id=…`. The card shows it as a bar chart per hour with the
live count against the usual ("Fuller than usual"). An hour appears once it was counted on two
days. MobiData BW and Ghent sites are counted at every poll. Luxembourg City counts once
per new bulletin, for the hour the city reports. RDW facilities are counted every 15 minutes
(`PLACES_PARKING_COUNT_NL=0`: not at all; charts already learnt stay until
`parking-history.json` is deleted). Counts fetched because someone looks at a map are
not learnt from, so a chart never shows when people looked. The file takes ~5 KB per car park
(~6 MB for 1,100) and ~20 MB of heap; saving it blocks the service for ~0.3 s every 15
minutes and on shutdown (`docker stop` → SIGTERM → save → exit). Background and
alternatives: [research/2026-12-popular-times.md](../research/2026-12-popular-times.md).
