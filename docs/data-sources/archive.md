# The feed archive

What the live feeds said, recorded so that we can learn from it: how fast each measured road is at which
hour of the week, and how late public transport runs. Why it is built this way: [ADR 0031](../decisions/0031-feed-archive.md).
Code: `apps/archive`, and `apps/traffic/src/archive-feed.ts` for what it asks.

## Running it

```bash
mkdir -p data/archive      # once, as the user the containers run as
docker compose <the usual -f files> --profile archive up -d --no-build archive
docker compose <…> --profile archive ps archive   # "healthy": something was written in the last 45 minutes
docker compose <…> --profile archive logs archive # each stream's error, once
docker compose <…> --profile archive exec archive node apps/archive/src/stats.ts   # files, size, lines per stream
```

`ARCHIVE_MAX_GB` (20) and `ARCHIVE_MIN_FREE_GB` (30) in `infra/.env` limit it. At a limit it stops recording and its
health check fails. Stopping the container writes the trips under way first (up to 30 s). `docker compose stop archive`
switches it off without any effect on the other services.

## What is in it

`data/archive/<stream>/<year-month>/<start of the file>.ndjson.zst`, times in UTC. Read it with `zstdcat` or `linesOf`
(`apps/archive/src/reader.ts`).
`linesOf` needs Node 24.22 or a later 24, and throws where Node stops after a file's first round (24.18, 25.9).
A file is readable while it grows. A new one starts every day and with every start of the service.

| Stream | One line is | Type |
|---|---|---|
| `flow/<source>` | one round: the change of every measurement's speed since the line before (`speedsOf` adds them up) | `FlowLine` |
| `shapes/<source>` | roads (the measurement's id, and per piece its road class and polyline with precision 6) that are new or changed in the round with the same `t`. Once in the whole archive: read all files | `ShapesLine` |
| `events/<source>` | the reports that are new or changed, and the ids of those that are gone. The first line of a file has all of them | `EventsLine` |
| `trips/<feed>` | a pattern (route and stops), or a trip that ended | `PatternLine`, `TripLine` |

- A measurement can have several pieces of road: they share its speed. An entry in `shapes` counts for the speeds from its `t` on,
  until the id's next one. (Speeds recorded before 26 December 2026, 10:00 can lack theirs: the roads came every six hours then.)
- `speedsOf` returns the recorded speed in `rawKph` (`-1` for no reading, 0 for a standing queue).
  Use `kph` for training. If an `ndw-traveltime` stretch exceeds 180 km/h, its length likely doesn't fit
  its travel time. From that round through the end of the file, `kph` gives `-1` for that stretch,
  even when traffic slows. Earlier rounds are unchanged and each file starts afresh.
  `free` is the publisher's speed without traffic, else the limit.
- Speeds are single readings every 5 minutes (most feeds publish the mean of the last minute), not means over the 5 minutes.
- `date` is the timetable's day. Many feeds leave it out (about 90 French networks, Sofia): then it is the feed's day in UTC.
  From midnight to 4:00 UTC only the cancellations of those trips are recorded, and their `date` can be a day late: a bus at 1:30 belongs to
  the timetable of the day before ([transit.md](transit.md#delays-that-cant-be-right)), and the recorder doesn't know the timetable. (Empty in trips recorded before 26 December 2026, 10:15.)
- `seen` is when the feed knew it, by the trip's own time (SNCF's can be hours old) or else the feed's, not when we asked. A trip's time later than `seen` was still a forecast when the feed last had it, and so were those in `ahead`: many feeds
  leave out a stop shortly before or after the vehicle was there, and `ahead` says how many seconds before. 0 there: past, but the feed itself calls the time uncertain (16 French networks). (Trips recorded before
  26 December 2026, 10:00 don't have it: there a time of a stop that isn't the last one can be a forecast.) A trip that was running when the service
  stopped is there twice, and so is one that changed or stayed in its feed after it was written (cancelled ones stay for days):
  the key is `date`, `trip` and `start`. The line with the latest `seen` counts for the stops it has; those it no longer has are in
  the older one (`mergeTrip` in `trips.ts` puts the two together).
- **Where a stop is isn't in the archive**, only its id in the timetable of that day (the timetable's times are: a time minus its
  delay). The Dutch ids change often. OpenOV keeps the timetables of the running year in
  [nl/archive](http://gtfs.ovapi.nl/nl/archive/) (210 MB each, `stops.txt` in it is 1 MB packed). Whether those of a year stay there after its end
  isn't known, so keep one `stops.txt` a month until the recorder does it itself.

## Licences

Read on 2026-12-24. Storing and learning from the data is allowed by all of these. What is published from it needs the credit
the source's section in [traffic.md](traffic.md) or [transit.md](transit.md) names.

| | |
|---|---|
| **Recorded** | NDW (CC0), CITA (CC0), Verkeerscentrum, MIV and GIPOD (Modellicentie Gratis Hergebruik), MobiData BW's roadworks and Hamburg (dl-de/by-2-0), Bison Futé, Bordeaux and Strasbourg (Licence Ouverte), Digitraffic, Eismoinfo and Vegagerðin (CC BY 4.0), A22 (CC0), and the trips of public transport, see below |
| **Recorded, but** Rennes | ODbL: patterns made from it have to be published under the ODbL, in a file of their own |
| **Not recorded** `autobahn` | no licence found (ADR 0010); the company's own offer on Mobilithek is restricted |
| **Not recorded** `bw-incidents` | the file refers to "conditions of the RVWD" that we couldn't find |
| **Not recorded** `dgt` | CC BY on one page, a ban on reuse on another |
| **Not recorded** `barcelona-flow` | the city publishes its own archive since 2017 |
| **Not recorded yet** `berlin`, `charente-maritime`, `zagreb`, `sct`, `saxony`, `brandenburg`, `schleswig-holstein`, `attiki-odos`, `vegvesen-flow`, `madrid-flow`, `bologna`, `copenhagen`, `dortmund`, `madrid-works`, `paris`, `pch`, `salzburg`, `south-tyrol`, `vegvesen`, `wales`, `zurich` | newer than this list: nobody has read yet whether their licences let us keep the data |

The questions to the publishers are in [licence-requests.md](licence-requests.md#feed-archive).

**Public transport has no list of its own here**, unlike the traffic sources: every feed the transit service relays is recorded, a new
one too. Each has an open licence (`rt_licence` in `scripts/data/transit-feeds.jsonl`), else it isn't relayed. On 26 December 2026:

| Licence of the live feed | |
|---|---|
| CC0 | OpenOV (Netherlands), Szczecin |
| CC BY 4.0 | Sofia, FGC (Catalonia), Gdynia, Mór (Hungary, only alerts) |
| Licence Ouverte 2.0 | the French networks |
| Łódź's open data terms | Łódź |
| **ODbL**: what is made from it has to be published under the ODbL, in a file of its own | SNCF's TGV, Intercités and TER |
| CC BY-SA 4.0 | DELFI (Germany): only alerts, which aren't recorded |

## Size

Measured on the morning of 24 December 2026 with the feeds of that day. The sums per day and year are an _(estimate)_
from it: an ordinary weekday has more traffic and more trips.

| Stream | Measured | Per day _(estimate)_ |
|---|---|---|
| `flow`, all sources | 46 KB per round, 40 KB of it `ndw-traveltime` (62,000 measurements, 44,000 of them changed) | 13 MB |
| `events`, all sources | 0.43 MB for the full state at the start of a file | 1 MB |
| `trips`, `nl-1` and `nl-2` | 3.5 bytes per stop with its times and delays | 8 MB |
| `shapes` | 5 MB once, then only changed roads | – |
| **Together** | | **about 25 MB, 9 GB a year** |

So the limit of 20 GB lasts about two years with these feeds. More of them (France's realtime) need more: look at `stats.ts` after a week.
Memory: on 28 December 2026, the first working day, the recorder held 92,000 to 102,000 trips of 296 realtime feeds: up to 255 MB of live heap, 341 MB before
a collection, 594 MB for the whole process (12:58 to 15:24). The heap may take 512 MB, the container 768. With 192 MB, set on the holidays, it died two minutes after its start.
