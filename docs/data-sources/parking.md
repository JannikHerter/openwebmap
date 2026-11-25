# Parking occupancy

Car parks in the "Parking" nearby list and on place cards show **free spaces** where the
operator publishes them ("212 of 540 free · 3 min ago"). The places service
(`apps/places/src/parking.ts`) keeps the sites in memory and answers
`GET /api/places/v1/parking?bbox=w,s,e,n` (at most 0.25 square degrees, like charging). The
app matches an OSM car park to the nearest feed site within 120 m and lists feed sites OSM
lacks. Browsers never contact the operators.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| DE (Baden-Württemberg and beyond) | [MobiData BW ParkAPI v3](https://api.mobidata-bw.de/park-api/api/public/v3/parking-sites?purpose=CAR) | per publisher (`/v3/sources` → `attribution_license`): only Datenlizenz Deutschland, CC BY 4.0 and CC0 sources are used; attribution "MobiData BW and its publishers" | ✅ `realtime_free_capacity`, `realtime_opening_status` | ParkAPI aggregates 71 publishers; 50 state no licence (e.g. `pbw`, Stuttgart's car parks, and `apcoa`) and are left out. Used (2026-11-25): Karlsruhe, Freiburg, Heidelberg, Konstanz, VRS P+R sites, Deutsche Bahn, BFRK. Paged by `start=<next_id>`, `limit=1000`; refreshed every 5 minutes. |
| NL | [RDW SPDP](https://npropendata.rdw.nl/parkingdata/v2/) (Specificaties Parkeervoorzieningen, national access point) | CC0 | ✅ for ~500 facilities | The index lists every facility with a static and, for some, a dynamic URL. Static data (name, position, capacity) is loaded daily with 4 requests at a time and cached on disk (`parking-rdw.json`); live counts are fetched **on demand** for the sites in a request's bbox (at most 40, cached 5 minutes), so the 500 dynamic feeds aren't polled when nobody looks. |
| BE, LU | — | | ❌ | No open national feed with occupancy found. Cities (Ghent, Antwerp) publish their own; candidates for later. |

`PLACES_PARKING=0` turns it off. Feed texts (names) are rendered as text.
