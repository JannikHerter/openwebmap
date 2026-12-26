# Parking occupancy

Car parks in the "Parking" nearby list and on place cards show **free spaces** where the
operator publishes them ("212 of 540 free · 3 min ago"). The places service
(`apps/places/src/parking.ts`) keeps the sites in memory and answers
`GET /api/places/v1/parking?bbox=w,s,e,n` (at most 0.25 square degrees, like charging). The
app matches an OSM car park to the nearest feed site within 120 m and lists feed sites OSM
lacks. Browsers never contact the operators.

Android splits a Nearby area over the limit into two boxes. These use `cachedBbox` in
place of `bbox`, with the same area limit. The service returns Dutch facilities with
counts it already has (up to 30 minutes old), or just the site when no recent count is
available. Neither half makes requests to RDW. Older servers reject `cachedBbox` safely.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| DE (Baden-Württemberg and beyond) | [MobiData BW ParkAPI v3](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?purpose=CAR) | per publisher (`/v3/sources` → `attribution_license`): only Datenlizenz Deutschland, CC BY 4.0 and CC0 sources are used; attribution "MobiData BW and its publishers" | ✅ `realtime_free_capacity`, `realtime_opening_status` | ParkAPI aggregates 71 publishers; 50 state no licence (e.g. `pbw`, Stuttgart's car parks, and `apcoa`) and are left out. Used (2026-11-25): Karlsruhe, Freiburg, Heidelberg, Konstanz, VRS P+R sites, Deutsche Bahn, BFRK. Paged by `start=<next_id>`, `limit=1000`; refreshed every 5 minutes. |
| NL | [RDW SPDP](https://npropendata.rdw.nl/parkingdata/v2/) (Specificaties Parkeervoorzieningen, national access point) | CC0 | ✅ for ~300 facilities | The index lists every facility with a static and, for some, a dynamic URL. Facilities marked `limitedAccess` (~220 of the ~550 with a dynamic URL, checked 2026-12-09) answer their live count only with an account (HTTP 401) and are left out. Static data (name, position, capacity) is loaded daily with 4 requests at a time and cached on disk (`parking-rdw.json`); live counts are fetched for the sites in a request's bbox (at most 40, cached 5 minutes) and, for the [usual charts](#how-full-it-usually-is), all of them every 15 minutes, 2 at a time (`PLACES_PARKING_COUNT_NL=0` turns that off). |
| BE (Ghent) | [data.stad.gent "Real time bezetting parkeergarages Gent"](https://data.stad.gent/explore/dataset/bezetting-parkeergarages-real-time/) (Mobiliteitsbedrijf Gent) | [Modellicentie Gratis Hergebruik](https://www.vlaanderen.be/digitaal-vlaanderen/onze-oplossingen/open-data/voorwaarden-voor-het-hergebruik-van-overheidsinformatie/modellicentie-gratis-hergebruik) v1.0 (commercial reuse allowed; name the licensor, don't suggest official approval; compatible with CC BY) | ✅ 15 city car parks and P+R sites | One Opendatasoft request (`/api/explore/v2.1/…/records?limit=100`), polled every 5 minutes; the data changes about every minute. A site's id is the last path segment of its page (`gent:parking-sint-michiels`; the feed's `id` is that page's URL, the only stable key). `isopennow: 0` or `temporaryclosed: 1` → closed. Credited as "Mobiliteitsbedrijf Gent". |
| BE (rest), LU | — | | ❌ | No open national feed with occupancy found. Other cities (Antwerp) publish their own; candidates for later. |

`PLACES_PARKING=0` turns it off. Feed texts (names) are rendered as text.

## How full it usually is

The places service also learns from these counts how full each car park usually is per hour
of the week (`occupancy-history.ts`, saved to `parking-history.json`) and answers
`GET /api/places/v1/parking/typical?id=…`. The card shows it as a bar chart per hour with the
live count against the usual ("Fuller than usual"). An hour appears once it was counted on two
days. MobiData BW and Ghent sites are counted at every poll, RDW facilities every 15 minutes
(`PLACES_PARKING_COUNT_NL=0`: not at all; charts already learnt stay until
`parking-history.json` is deleted). Counts fetched because someone looks at a map are
not learnt from, so a chart never shows when people looked. The file takes ~5 KB per car park
(~6 MB for 1,100) and ~20 MB of heap; saving it blocks the service for ~0.3 s every 15
minutes and on shutdown (`docker stop` → SIGTERM → save → exit). Background and
alternatives: [research/2026-12-popular-times.md](../research/2026-12-popular-times.md).

## Parking at the end of a drive

“Park near destination” asks only on a tap. It is also available on arrival and when
stopped in the last 1.5 km, after the last intermediate stop. Driving off closes the
search. The list compares the estimated drive plus walk. Picking a site opens ordinary car
directions, keeping earlier stops and bringing an arrival deadline forward by the walk.
At the car park “Walk” opens directions from the usual parked-car pin to the original
destination. The connection between the two belongs to this trip in the app. A link to
the car route only describes the drive.

- The search index supplies up to 50 named OSM car parks within 1 km. The transit list
  only knows hikers’ and park-and-ride sites. An occupancy feed alone cannot show that
  visitors may park there. Require explicit public access and leave out restricted access,
  finite stay limits (we don't know how long the visit is), known clearances below 2 m,
  unrecognised height limits and, for immediate drives, sites reported closed or full.
  For a planned drive a site closed now needs hours that explain the closure and
  show it open at arrival.
  Show known heights.
  The car profile has no height setting. Drivers still need to check the signs. An
  older index lacks some tags including height and maximum stay until the next import.
- One parking box supplies operator reports. Two Valhalla matrices compare up to eight
  candidates, one from the car to each site and one from each site to the destination.
  When planning, keep the chosen drive up to the last 5 km or the last stop, whichever
  comes later. This includes the time spent at stops and bounds the work even for a
  drive across Europe. The actual route to the selected site can differ.
- Leave out missing routes, walks over 20 minutes, sites whose stated hours we cannot
  evaluate and sites closed at arrival or closing before a walk there and back.
  Missing hours, fees and free counts are unknown. For up to four results, ask for a
  weekly chart only where a site matched. Use the local weekday and hour at the end
  of the drive. The usual percentage occupied and the free count now are distinct.
  Neither reserves a place.

### Local sample, 26 December 2026

The web app's `parkWalk` against the shared DE/BE/NL/LU stack (index of 23 December,
before the additional tags). Each origin was 0.03° west of the point shown, leaving on
Tuesday 29 December at 12:00 local time. CPU is the increase in the Valhalla container's
`cpu.stat` usage during both matrices together, rounded to milliseconds. Other users
of the shared stack can add work. Requests include search, parking and history, but
exclude the original route and the directions after picking a site.

| Destination (latitude, longitude) | Offers | With live counts | Requests | Matrix pairs | Router CPU (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ghent (51.054, 3.722) | 4 | 3 | 7 | 16 | 59 |
| Utrecht (52.09, 5.12) | 4 | 1 | 5 | 16 | 95 |
| Karlsruhe (49.009, 8.403) | 4 | 3 | 7 | 16 | 74 |
| Bonn (50.735, 7.102) | 4 | 0 | 4 | 16 | 60 |
| Eupen (50.63, 6.03) | 4 | 0 | 4 | 16 | 35 |
| Valkenburg (50.864, 5.83) | 4 | 0 | 4 | 16 | 36 |
| Monschau (50.55, 6.24) | 1 | 0 | 4 | 8 | 18 |
| Bastogne (50, 5.715) | 3 | 0 | 4 | 6 | 26 |
| Cochem (50.146, 7.166) | 4 | 0 | 4 | 10 | 25 |
| Durbuy (50.352, 5.457) | 2 | 0 | 4 | 4 | 13 |
| Thorn (51.161, 5.841) | 1 | 0 | 4 | 2 | 13 |
| Wassenberg (51.10, 6.156) | 2 | 0 | 4 | 4 | 22 |

All 12 centres had a routable answer, 7 of 37 offers had a live count, none had a
usual value for the arrival hour. This measures the search on these feeds and this
index. It cannot verify the entrances, actual access or spaces on the ground.
