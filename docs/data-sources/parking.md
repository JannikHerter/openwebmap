# Parking occupancy

Car parks in the "Parking" nearby list and on place cards show **free spaces** where the
operator publishes them ("212 of 540 free · 3 min ago"). The places service
(`apps/places/src/parking.ts`) keeps the sites in memory and answers
`GET /api/places/v1/parking?bbox=w,s,e,n` (at most 0.25 square degrees, like charging). The
app matches an OSM car park to the nearest feed site within 120 m and lists feed sites OSM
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
