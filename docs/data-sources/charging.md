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
| DE | — | | ❌ | Live data is published per operator on Mobilithek (AFIR, DATEX II, registration with client certificate). The static BNetzA Ladesäulenregister (CC BY 4.0, monthly CSV) is a possible next step; OSM's `socket:*` tags already show plugs. |
| BE | transportdata.be AFIR DATEX II (Eco-Movement, selected operators) | open (verify) | partly | Not integrated yet. |

Only "free" connectors count as available (Chargy: `AVAILABLE`; DOT-NL: `available`).
Feed texts (names, addresses) are rendered as text, never as HTML.
