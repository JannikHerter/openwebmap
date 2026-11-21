# Roadmap

## Now (MVP — done)
- Vector map, search with autocomplete, place details with opening hours
- Directions (car/bike/foot), alternatives, stops, avoid options, shareable URLs
- Live traffic from Autobahn GmbH (DE) and NDW (NL: speeds, travel times, closures), used in routing
- Browser turn-by-turn navigation with voice and rerouting
- Navigation: speed limits + speedometer, lane guidance, exit signs (2026-11)
- Route profiles: motorcycle, moped, truck with dimensions, bike types, wheelchair (2026-11)
- Optimise stop order, "reachable within" (isochrones), 3D buildings (2026-11)
- Public transport routing + station departures with realtime (self-hosted MOTIS; DE, NL, LU
  — Belgium needs feed registrations, see data-sources/transit.md) (2026-11)

Feature gap analysis and the next batches: [research/2026-11-feature-gap.md](research/2026-11-feature-gap.md)

## Next

- **Top blocker for Germany: Mobilithek registration** (needs the project owner). Germany
  currently gets closures and a handful of motorway jam warnings, but no measured flow.
- **Traffic**: decode ALERT-C via the open Dutch VILD table (+18k NDW detector sites);
  migrate Autobahn to official DATEX II via Mobilithek; add city feeds (Cologne, Düsseldorf,
  Hamburg)
- Route line coloured by traffic; predicted speeds for trips planned ahead (depart at / arrive
  by and scheduled roadworks are in, durations are still typical speeds)
- Historical speed profiles from archived NDW/Autobahn data → `valhalla_add_predicted_traffic`
- **Public transport for Belgium**: register for SNCB, De Lijn, STIB, TEC open data (owner)
- Offline-capable PWA (service worker caching the app shell + visited tiles)
- E2E tests (Playwright) in CI against a tiny test region

## Later
- Opt-in anonymous probe data from navigating users (k-anonymous edge speeds) — the only way
  to get city-wide live traffic
- Incident reports by users (with moderation / confirmation by others)
- Mobile apps (MapLibre Native + Ferrostar)
- More regions; distributing live speeds to multiple Valhalla replicas
- Lane guidance, speed limits and speed cameras where legal
- Open reviews via Mangrove Reviews
