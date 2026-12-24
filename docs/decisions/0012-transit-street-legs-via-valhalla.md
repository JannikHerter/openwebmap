# 0012 — Walks and shared vehicles for public transport via Valhalla (apps/transit)

Status: accepted (2026-11-27)

## Context
MOTIS (ADR 0007) brings its own street graph (osr) for the walks to and from the stops and
for bike/scooter/car sharing. It duplicates Valhalla's road network and was most of MOTIS'
memory: with it MOTIS needed a 7 GB container limit for full speed (with realtime and the 62
sharing feeds), without it 1.5 GB. That kept the whole stack on a 16 GB box. For the world
map it would be worse: osr scales with the OSM network (roughly 60–80 GB of disk and tens of
GB of hot cache for the planet), on top of Valhalla's planet tiles, which car and walking
directions need anyway.

MOTIS 2.11.4 already takes precomputed ways to and from the stops: `POST /api/v6/plan` with
`fromOffsets`/`toOffsets` (`{stopId, duration, mode}`, the query parameters as for GET).
Without a street graph (`street_routing: false`) MOTIS can't plan from coordinates on its
own, and it can't use GBFS (rental routing runs on osr).

## Decision
A small service, `apps/transit` (Node, like traffic and places), serves `/api/transit/v6/plan`
with MOTIS' query parameters and response format, so the web app is unchanged:

1. **Walks:** one Valhalla shortest-path tree per start and destination (`/expansion`, action
   isochrone, pedestrian costing at osr's 1.2 m/s) instead of one route per stop. The stops
   around (MOTIS `/api/v6/map/stops`) are placed on the tree; their times, rounded up to
   whole minutes like MOTIS did, become the offsets. The walk legs' geometry comes from the
   same tree. The direct walk too, when it is short.
2. **Sharing:** the service polls the GBFS feeds itself (`src/gbfs/`, v1–v3, geofencing, same
   rules as MOTIS' parser) and combines walk → vehicle → ride → return → walk: per operator
   the nearest vehicles (and the nearest per direction), one bike tree per vehicle (shared by
   vehicles within 100 m), reverse trees towards the destination and the return stations
   near it, point-to-point times for shared cars and direct trips. Ride times match osr's
   4.2 m/s (Valhalla `cycling_speed` 18 km/h, calibrated on 130 rides from MOTIS answers),
   30 s to unlock and 30 s to return as in osr, and a ride has to beat walking
   it.
3. MOTIS plans the public transport part with these offsets; the service puts the walking and
   sharing legs back into its answer. Departures, trips and map stops still go straight to
   MOTIS.

Rejected: rewriting osr or MOTIS (the memory is the street data, not the code); one
Valhalla matrix per side (`sources_to_targets`: 1×160 stops took 170–200 ms against 30–50 ms
for a tree, and the public matrix limit of 100 pairs would have needed batches); a second
internal Valhalla process with higher limits (not needed: `/expansion` runs under the
isochrone limits, and the gateway doesn't expose it).

## Consequences
- MOTIS needs **1.5 GB instead of 7 GB** for full speed (with realtime), its data is **2.1 GB
  instead of 8.4 GB**, and an import takes ~1 min instead of ~10 (no OSM preparation, no
  street graph). The transit service uses ~0.2 GB idle, ~0.45 GB at most under parallel
  sharing requests (512 MB limit). The whole stack is as fast as before or faster on a
  **12 GB box** (`infra/compose.12gb.yml`), and on 16 GB Valhalla keeps all its data cached.
  It runs on 8 GB (`infra/compose.8gb.yml`) with ~25 % slower routing at p95 (Valhalla's
  cache is too small there); docs/hosting.md#smaller-boxes.
- Results on random trips (same timetable, same frozen sharing data;
  docs/data-sources/transit.md#streets): walking-only plans arrive at the same time ±1 min
  in 145 of 195 trips, earlier by more than 2 min in 18, later in 17; walking times per stop
  +5 s on average. With sharing, earlier in 31 of 154 trips and later in 25, and 2.5× faster
  at p95. On an idle server a plan without sharing costs ~10–30 ms more; under load it is
  faster.
- Differences that remain: Valhalla and osr read OSM differently in places (a path osr walks
  that Valhalla doesn't, or the other way round), which moves single trips by minutes either
  way; Valhalla walks slower on steep slopes and rides avoid some main roads. Shared cars would use Valhalla's car times (~1.6× osr's in cities); all car
  feeds in the list are round-trip only, so no car legs are offered — MOTIS offered them as
  one-way direct rides, which the operators don't allow. Wheelchair and elevator
  routing and indoor levels from osr are gone (not used by the app).
- Valhalla does more work: a plan with sharing asks for up to ~35 trees. The service limits
  its parallel Valhalla requests and sharing computations (`TRANSIT_VALHALLA_CONCURRENCY`,
  three sharing plans at a time).
- MOTIS can't work out walks between two stops while changing (`osr_footpath` needs the street
  graph). Since 2026-12 the import adds them from times Valhalla gave
  (docs/data-sources/transit.md#walks-between-stops).
- `TRANSIT_STREET_GRAPH=1` in `scripts/data/import-transit.sh` builds the old setup (osr and
  GBFS in MOTIS); then route `/v6/plan` to MOTIS (`TRANSIT_PLAN_UPSTREAM=motis:8080`).
