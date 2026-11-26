# EV charging

Place cards of charging stations and the "Charging" nearby list show **live availability**
per plug ("CCS · 150 kW DC · 2 of 4 free"). The places service (`apps/places/src/charging`)
polls the feeds every 5 minutes, keeps them in memory (a 0.05° grid) and answers
`GET /api/places/v1/charging?bbox=w,s,e,n`. The bbox is at most 0.25 square degrees, so the
endpoint is no bulk download. The app matches an OSM charging station to the nearest feed
location within 60 m. Browsers never contact the operators.

| Country | Source | Licence | Live? | Notes |
|---|---|---|---|---|
| NL | NDW DOT-NL (national access point under AFIR): `https://opendata.ndw.nu/charging_point_locations.geojson.gz` | CC0 | ✅ per connector type: `total` / `available`, `power_max`, `connector_type` | ~85,000 locations, ~5 MB gz, refreshed every few minutes. A bbox API exists too (`dotnl.ndw.nu/…/charge-point-data/v1/features`, ≤ 1 deg², 10 req/s), still "under development". OCPI 2.2.1 locations/tariffs snapshots on the same host. |
| LU | Chargy KML (data.public.lu "Bornes de chargement publiques pour voitures électriques") | CC0 | ✅ per connector: `AVAILABLE` / `CHARGING` / `FAULT` … | ~520 stations, 0.7 MB. The URL contains an API key, published on the open data portal. Chargy calls its fast chargers "Type 2" too; ≥ 50 kW is treated as DC (CCS). |
| DE | Bundesnetzagentur **Ladesäulenregister** (CSV, Latin-1, `;`) | CC BY 4.0, attribution "Bundesnetzagentur" | ❌ static | ~119,000 locations in operation with operator, plugs and power. The file's URL changes with each release, so the service reads it from the BNetzA "Ladesäulenkarte" page; fetched daily, cached on disk for 30 days. Live availability is published per operator on Mobilithek (AFIR, DATEX II, registration with client certificate) — not included. |
| BE | transportdata.be AFIR DATEX II (Eco-Movement, selected operators) | open (verify) | partly | Not integrated yet. |

Only "free" connectors count as available (Chargy: `AVAILABLE`; DOT-NL: `available`).
Feed texts (names, addresses) are rendered as text, never as HTML.

## Charging stops on long drives

With "Electric car" and a range in the route options (URL `ev=<km>`), the directions panel
plans charging stops (`apps/web/src/directions/ev.ts`):

- Usable range is 80 % of the given range (start full, arrive with reserve); a stop is
  looked for when the battery would fall below that, between 60 % and 100 % of the usable
  range driven since the last charge.
- Candidates come from `GET /v1/charging/along?line=<polyline, precision 5>&within=2000&minKw=50`
  (DOT-NL, Chargy, BNetzA): one request for that stretch of the route (up to 300 km, a
  point every 500 m), answered from the same grid. Of those, fast CCS chargers (≥ 50 kW DC)
  within 1.5 km of the route, the most powerful first, then the nearest; ones the live
  feeds report as fully taken only as a last resort.
- The suggested stops are drawn on the map, numbered as in the list.
- "Add them to the route" inserts the stops as via points in order, so Valhalla routes
  through them and the times include the detour (charging time itself isn't modelled).

The same panel shows an energy estimate for the route (petrol litres and CO2, or kWh for
an electric car; `fuel.ts`), and "Eco" routing caps the speed at 100 km/h (Valhalla
`top_speed`), which usually costs a few minutes and saves fuel.
