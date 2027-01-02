# 0019 — Outings are put together in the clients

Status: proposed (2026-12-11)

## Context
An **Outing** (GLOSSARY.md) plans a day out from door to door: the **Approach** to the start
of a **Tour** (by public transport, on foot or by car), the Tour itself (on foot or by bike)
and the **Return** from its end, with one overall time (issue #114). Every part already has
an API: Valhalla for the Tour and for car legs, the transit service for public transport.
What is new is the timing between them: the Return is searched from the Tour's estimated end
(DIN 33466 for walks with heights, or the longer route time at a personal walking speed),
the last Return that still gets home is shown, and
after an Approach by car the Return goes back to the parked car first.

Options looked at:
1. **In the clients** (chosen): the web app and the Android app call the existing APIs and
   combine the answers. Android ports the web module file by file, as it does for routing
   and navigation (ADR 0013).
2. **A server endpoint** (`/api/outing` in `apps/transit`) that returns the whole Outing: the
   timing logic exists once, but a feature that only combines public APIs becomes a server
   dependency, and the endpoint would have to repeat every routing option the clients
   already send (travel modes, hiking difficulty, bike type, avoidances).

## Decision
- The Outing logic (order of the requests, the Tour's duration, the Return from its end,
  back to the car) lives in the clients, in the web app and its Kotlin port, with the same
  tests on both sides.
- New ways to reach public transport that need the street graph next to the timetable
  (park-and-ride, a bike taken on board) go into `apps/transit` as access modes, like walking
  and shared vehicles (ADR 0012). They are ordinary options of a public transport plan,
  not Outing logic.
- Data that no client can build from tiles goes to the server too: the index of waymarked
  routes and their stages for discovery is built from the overlay extract and served by
  `apps/transit`.

## Consequences
- The Return after the Tour needs both the Approach's arrival and the Tour's duration.
  The search for the last connection home only needs the day and the two endpoints. For a
  daytime departure by transit, the clients can start that search during a slow Approach.
  They check the day against the actual departure before using the answer or retrying with
  longer walks. If the early search has already failed, they ask at the usual time.
  That failure, a failed Approach or a departure on another day can waste one request.
  Arrive-by trips and park and ride wait for the Approach, which can change the day or
  leave the car at a different stop.
- The timing rules exist twice (TypeScript and Kotlin) and must change together; the ported
  test keeps them in step.
- On Android, the Tour can be planned again offline (on-device Valhalla; its heights come
  from the routing tiles, ADR 0017) while the Approach and the Return keep the times from the
  last plan made online.
