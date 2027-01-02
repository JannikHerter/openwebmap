# 0031 — What the live feeds say is recorded, by a service of its own

Status: proposed (2026-12-24)

## Context
Every poll of a feed overwrites the one before. So there is no history: nothing says how fast a road
usually is on a Monday at 8:00, and nothing can be learned about it. History can't be fetched later, so
each day without a recording is lost.

Looked at:

1. **Recording inside the traffic and transit services**: they have the data in memory. But then a full disk, a leak or
   a bug of the recording is one of live traffic.
2. **A recorder that asks the publishers itself**: independent, but a second round of requests to every feed, and it
   would have to match the speeds to roads again.
3. **A recorder that asks our own services** (chosen): they hold what is needed already.
4. **Raw feeds**: simplest, and nothing is lost to a wrong idea of what matters. The Dutch travel times alone are 2.2 MB
   every minute, 3 GB a day.

## Decision
- `apps/archive` is a container of its own, off unless started (`--profile archive`). Every 5 minutes it asks the traffic
  service for its speeds and reports (`/internal/archive/*`, closed to the outside), every 2 minutes the transit
  service for the realtime feeds it relays to MOTIS. One request at a time, never one to a publisher.
- **It is the first to go.** A memory limit, half a core at the lowest share, first in line for the
  kernel's out-of-memory killer. It stops writing at a size limit and while the disk has less than 30 GB free. It never
  deletes anything. Its health check fails then, so the monitoring reports it.
- **History is keyed by the publisher's id of the measurement plus the road's shape**, never by
  Valhalla's edge ids, which change with every build. A shape can be matched to any later graph.
- **Speeds** are kept as whole km/h per measurement and round, as differences to the round before.
  **Reports** when they change, without what somebody wrote by hand (title, description, direction). **Trips** once, after they ended, with the last known arrival and
  departure at each stop.
- **Nothing about persons**: no vehicle ids, licence plates, positions, entity ids or trips added to the timetable. They are
  dropped before anything is written.
- **A traffic source is recorded only when somebody has read its licence**: `sources.ts` has a line for each, and a
  new source without one is a type error. The trips of a realtime feed are recorded as soon as the transit service relays
  it: it relays only feeds with an open licence of their own (`rt_licence`).
- Files are JSON lines in zstd frames, appended to one file per stream and day (the roads' shapes: per month). Binary columns would save about a quarter
  more; `zstdcat` reading everything for years to come is worth more.

## Consequences
- About 25 MB a day _(estimate from the first hours, see [archive.md](../data-sources/archive.md#size))_: 20 GB last for two
  years or so. More countries make it more.
- The server's `data/` now has one folder that can't be built again. It needs a backup, which doesn't exist yet.
- What a service doesn't match or drops as too old isn't in the archive either.
- Single trips should be turned into numbers per line, stop and hour after about 13 months, and be deleted: on a line with two buses even
  delays point to a driver.
