# 0007 — Self-hosted MOTIS 2 for public transport routing

Status: accepted (2026-11-20)

## Context
Public transport directions are the biggest gap to Google/Apple Maps for people in DE/NL/BE/LU
without a car (research/2026-11-feature-gap.md, "Transit & shared mobility"). Timetables are
open data (GTFS), realtime partly (GTFS-RT). Candidates:

| | MOTIS 2 (self-hosted) | Transitous API | OpenTripPlanner 2 |
|---|---|---|---|
| Licence | MIT | (MOTIS, run by volunteers) | LGPL |
| Privacy | our server | every trip query goes to a third party | our server |
| Limits | our hardware | ~720 plan requests/day, non-commercial, best effort | our hardware |
| DE + NL + LU (4.3M trips) | measured: ~9 min import, 8.1 GB peak, 4.7 GB serving | – | whole graph in the JVM heap; far more memory for a country this size |
| Realtime GTFS-RT, alerts | yes | yes | yes |
| Street routing for first/last mile | own (osr, from OSM) | – | own (from OSM) |
| Departures endpoint (stop times) | yes | yes | yes (GraphQL) |
| Runtime | one C++ binary, mmap'ed data | – | JVM |

## Decision
Run **MOTIS 2** ourselves (`ghcr.io/motis-project/motis`, pinned version) behind the gateway
(`/api/transit/*`, only plan/stoptimes/trip/map-stops). Feeds are the key-free ones from
Transitous' feed list (scripts/data/transit-feeds.sh); importing is a script like the other
data steps.

- Transitous is a great project, but sending each user's trip queries to a volunteer-run
  third party contradicts ADR 0004 (privacy, no third-party requests) and its quota is far
  below a public app's traffic.
- OTP is the long-established alternative, but it keeps its whole graph in the JVM heap,
  which for a Germany-wide network doesn't fit comfortably next to Valhalla and Photon on one
  32 GB server; MOTIS memory-maps its data and was built for this size (it powers Transitous
  for all of Europe). Measured here: 0.2–0.4 s per plan request, 7–30 ms for departures.
- MOTIS also brings what we'd want later: GBFS bike/scooter sharing, on-demand transport,
  intermodal (bike + ride) routing.

## Consequences
- One more service and import step (~25 min downloads + ~9 min import the first time, ~3 min
  per timetable update; docs/data-sources/transit.md has the measurements).
- The client is typed against a hand-written subset of MOTIS' OpenAPI (`apps/web/src/transit/
  motis.ts`) and converts to our own model, so a MOTIS API version bump touches one file.
- MOTIS has its own OSM street graph (osr) besides Valhalla's. Walking legs in transit
  itineraries come from it, not from Valhalla — they can differ slightly from a pure walking
  route. It's also most of MOTIS' memory and disk. MOTIS 2.11.4 already accepts first/last-mile
  times computed elsewhere (`POST /api/v6/plan` with `fromOffsets`/`toOffsets`), so Valhalla
  could replace osr at the cost of bike/scooter sharing. Researched, not built; recommended
  before going beyond Europe (docs/data-sources/transit.md#memory).
- Upstream MOTIS reads the timetable and osr's `routing.bin` into the heap (3.2 GB that can't
  be reclaimed without swap). We build a patched image that maps them copy-on-write
  (`scripts/data/build-transit-motis.sh`, patches + upstream PR draft in
  `scripts/data/transit-motis/`). It gives identical results at the same speed, with ~3 GB
  less heap. Full speed needs a 7 GB container limit with realtime and sharing (6 GB without);
  upstream is slower at the same limit. Drop it once upstream has the change.
- SNCB, De Lijn, STIB, TEC (all of domestic Belgium) and DELFI's realtime delays need a
  registration/API key; they are documented as "owner must register" and can be added to
  transit-feeds.sh once keys exist.
