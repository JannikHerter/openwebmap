# All of Europe on one machine: everything together (2026-12-23)

Can the serve host (netcup VPS Lite 3: 8 vCPU, 16 GB, no swap) serve all of Europe with every
service running at once under the memory limits of `infra/compose.16gb.yml`, as well as it serves
today's seven countries? The parts were measured one by one before; this is the first time they
share one machine and one page cache.

Measured with the "Serving load test" workflow (`docs/development.md#serving-load-test`) on GitHub
runners (4 vCPU, 16 GB), unless marked _(estimate)_.

## Short answer

**Not proven yet, and not with today's limits.** Europe's routing graph wasn't built when this was
written. Everything else of Europe was measured, with the seven countries' graph and requests:

1. **With today's limits, no.** MOTIS at 2 GB reads its timetable from the disk again and again
   (27 GB for 100 plans and departure boards), and at 5 times today's busiest minute half of the plans in
   a city take over a second, the slowest 30 s. Nothing is killed.
2. **With 4 GB for MOTIS and 7.5 GB for Valhalla, it holds, but slower than today.** The disk is quiet, and
   up to 5 times the busiest minute every plan, departure and search is answered. But a typical plan takes
   2 to 5 times as long as today, a search 4 to 6 times.
3. **That rest is CPU, not memory:** for the same requests one at a time, MOTIS needs 5 times the CPU with
   Europe's timetable and the geocoder 5 times with Europe's index (at 5× both about 4 times). A bigger limit doesn't change that.
4. One at a time, map tiles and departures take about as long as today, routes up to a quarter longer. Under load
   routes get slower too (up to twice as long at 5×). Probably because MOTIS and the geocoder compete for the
   processor: the router itself answers as fast as main's (see below).
5. The gateway is killed when over a thousand requests wait, with today's data too (fixed in #746).

## Today's data and Europe's on the same machine

Each run measured today's data first, then Europe's, on one runner with the same requests from the seven
countries. The graph is today's in both. "Europe" is a timetable of 1,225 feeds (Transitous' whole set, 20 GB instead of 2.2) and the search index of
all of Europe (15 GB instead of 3.3).

That timetable is an upper bound: about 740 of the feeds have a licence we could use. And it also has more *inside* the
seven countries: today's has only the feeds of Germany, the Netherlands, Luxembourg and Switzerland. How much
of a plan's extra time comes from that, and how much from Europe's size, isn't separated.

- **A** ([51377064540](https://github.com/JannikHerter/openwebmap/actions/runs/51377064540)): today's
  limits and images, MOTIS with the first version of the search patch (without it MOTIS is killed at
  2 GB). CPU: EPYC 9V74.
- **B** ([51382665346](https://github.com/JannikHerter/openwebmap/actions/runs/51382665346)):
  `MOTIS_MEMORY=4g VALHALLA_MEMORY=7.5g`, for Europe the images of the branch with all of December's Europe
  changes (`t3/europe-together` with #744, without #742), and the reviewed MOTIS patches. CPU: EPYC 7763, slower.

p50 / p95 in ms, today → Europe:

| One request of a kind at a time, everything cached | A: today's limits | B: 4 GB for MOTIS |
|---|---|---|
| plan in a city | 143 → 531 / 365 → 4,720 | 168 → 375 / 430 → 1,191 |
| plan 30–300 km | 340 → 5,238 / 1,679 → 29,906 | 380 → 1,764 / 1,832 → 10,766 |
| plan 300–900 km (7 plans) | 599 → 11,238 / 3,033 → 26,444 | 698 → 3,273 / 3,487 → 16,179 |
| departures | 13 → 49 / 40 → 566 | 16 → 18 / 52 → 41 |
| search, a typing round | 9.9 → 26 / 27 → 65 | 14 → 55 / 37 → 132 |
| car 30–150 km | 96 → 104 / 275 → 292 | 120 → 149 / 388 → 444 |
| car 150–600 km | 187 → 203 / 371 → 472 | 227 → 267 / 499 → 699 |
| map tile | 1.8 → 1.5 / 6.4 → 4.8 | 2.5 → 2.9 / 9.6 → 9.6 |
| read from the disk by MOTIS | 0 → 27.1 GB | 0 → 1 MB |
| all processes waiting for the disk | 0.1 → 42 % of the time | 0 → 0 % |

| 5 times the busiest minute | A: today's limits | B: 4 GB for MOTIS |
|---|---|---|
| plan in a city (26) | 217 → 1,226 / 645 → 18,975 | 244 → 806 / 822 → 4,366 |
| plan 30–300 km (8) | 493 → 12,767 / 1,000 → 30,045 | 620 → 2,516 / 1,278 → 8,196 |
| departures (33) | 5.5 → 257 / 11 → 6,842 | 6.5 → 18 / 19 → 63 |
| search, a typing round | 14 → 498 / 256 → 2,555 | 12 → 71 / 45 → 734 |
| car 30–150 km | 124 → 150 / 757 → 896 | 148 → 261 / 958 → 1,480 |
| map tile | 1.3 → 1.8 / 45 → 129 | 1.4 → 2.0 / 4.4 → 6.8 |
| failed, of 9,883 | 0 → 1 (plan, time limit) | 0 → 2 (see below) |
| cores busy, of 4 | 1.4 → 1.6 | 1.8 → 2.9 |

At the busiest minute itself (1×) nothing failed in either run; in B a typing round took 31 instead of
8.7 ms (p95 83 instead of 26), a plan in a city 482 instead of 227 ms (5 plans). At 10× run A failed 79 plans and
boards and refused 862 searches; in run B the runner's 4 cores were full with today's data already (3.9
busy), so its 10× says nothing about Europe.

The two failures in B are one trip in Antwerp, with and without a jam, and not the data's or the images' fault: its start can only be
left at certain hours, the requests say "now", and this was the first phase after 18:00 that sent it. The same requests sent to
main's Valhalla and to the combined branch's (#730, #744) on one machine
([51395778935](https://github.com/JannikHerter/openwebmap/actions/runs/51395778935)) gave the same answer
1,497 of 1,497 times, these refusals included, and took equally long (112 s in all, one at a time). Another car route
"round a jam" never exists; it is the one HTTP 400 in the cold and warm phases of A and B, and the two at 10×.

CPU seconds for the same requests in run B, today → Europe:

| | one at a time (900 requests) | 5× (9,883 requests) |
|---|---|---|
| MOTIS | 18 → 90 | 13 → 49 |
| geocoder | 3 → 17 | 20 → 86 |
| Valhalla | 29 → 32 | 114 → 134 |

**Only the search index changed**
([51391081592](https://github.com/JannikHerter/openwebmap/actions/runs/51391081592), main's images, today's graph
and timetable, a faster CPU: Xeon 6975P): a typing round takes 9.5 → 30 ms one at a time (p95 28 → 63) and 7.1 → 21 ms
at 5× (23 → 79), for 4 times the CPU. Routes, plans, departures and tiles take as long as before, and nothing
failed. So the larger index makes the search itself slower and nothing else.

## Memory

Highest process memory and the file cache at the end, at 5× (at 10× in parentheses), run B with Europe's
data. "Feeds" are the services that hold live feeds in production and don't here.

| Container | Limit today | Needed for Europe | Proposed |
|---|---|---|---|
| Valhalla | 9.5 GB | process 1.3 GB (1.4) with #744, 2.6 without; cache 3.1 GB of today's graph. **Europe's graph: not measured** | **7.5 GB** |
| MOTIS | 2 GB | process 1.1 GB (1.3) with the search patch (#751), cache 3 GB; without the patch killed at 2 GB | **4 GB** |
| geocoder | 1,280 MB | process 0.2 GB (0.4), the rest cache; held at its limit from 10× on | 1,280 MB |
| traffic (feeds) | 1,088 MB | with #742 521 MB at its highest with today's feeds, 1,040 with three times as many. Europe's open feeds are 1.2–1.5 times today's _(estimate)_: ~650 MB | 896 MB, not enough for three times the feeds |
| places (feeds) | 768 MB | 435 MB at its highest with three times the chargers (#720). The rain radar's work with OPERA comes on top: 207 and 277 MB when measured alone, so up to ~710 MB if both peak together _(estimate)_ | 768 MB |
| transit (feeds) | 768 MB | 678 MB at its highest with 1,044 sharing systems (#727) | 768 MB |
| gateway | 128 MB | 32 MB (75); killed when over a thousand requests wait, 52 MB with 2,000 of them and #746 | 128 MB |
| **Together** | **15.44 GB** | | **15.25 GB** |

- **Valhalla gives MOTIS its 2 GB.** In all runs it used at most 6.0 GB of its 9.5 (process and cache), with
  #744 4.8.
- **The sum is tighter than it looks today:** openwebmap.org has 15,998 MB, which is 15.62 GB in the units of
  the limits. If every service filled its limit, today's would leave 190 MB for the system, the
  proposal 380 MB. That is why traffic gives back 192 MB: it doesn't pay for MOTIS. Its heap cap
  (`TRAFFIC_HEAP_MB`, 768) has to come down with the limit, or Node may be killed before it cleans up.
- The proposal for MOTIS and Valhalla ran in B. The one for traffic comes from its pull request's
  numbers and didn't run here.

## What this doesn't say

- **Anything about Europe's routing graph** (~35 GB _(estimate)_, 7.9 today). Its hot part has to share Valhalla's
  7.5 GB with the process. Long routes across Europe, and requests from other countries, weren't measured either:
  transit plans need the graph for their walks.
- **How fast the server is.** It has 8 vCPU instead of 4, and another disk; the load generator doesn't
  run there. More cores help with many requests at once, not with one plan that computes for 1.8 s.
  Memory use carries over, times only as "today → Europe" within one run.
- **Whether answers are as good:** the test counts answers, errors and plans without a connection (as many as
  today), not what is in them.
- Live speeds, realtime and shared vehicles were off: no public feed was asked. A process that does
  nothing held the memory they take (1.3 GB with the services' own). MOTIS' realtime memory isn't in the 1.1 GB.
- The map file held random bytes, 8 GB of them.
- **The road matchings repeated themselves:** 394 different ones, so at 5× each was sent about 7 times and
  came from memory. The test now draws 15 times as many, which matters for Europe's larger graph.
- Routes leave "now", so the two halves of a run ask for slightly different times of day.
- **Two runs can't be compared.** The same data and requests at 10× took up to five times as long (p95) on
  an EPYC 7763 as on an EPYC 9V74
  ([51368062484](https://github.com/JannikHerter/openwebmap/actions/runs/51368062484),
  [51373487050](https://github.com/JannikHerter/openwebmap/actions/runs/51373487050)).
  So A and B can only be compared by their arrows.

## The last step: Europe's graph

Run 51338860306 builds it (artifact `graph-europe-14g`). When it is there, on a branch that has #720, #727,
#742 and #744 (`version=build` makes its images; on main, once they are merged, leave it out):

```bash
gh workflow run serving-load-test.yml --ref <branch> -f version=build \
  -f before="51350500530/graph-seven 51350500530/timetable-seven 51337545767/index-new-seven" \
  -f routing=51338860306/graph-europe-14g -f timetable=51337300123/data \
  -f search=51337545767/index-new-europe -f motis_image=51375340112/image \
  -f limits="MOTIS_MEMORY=4g VALHALLA_MEMORY=7.5g" -f rates="1 5" \
  -f countries="de nl be lu at ch li; all"
```

It sends the seven countries' requests to both datasets, then requests from 42 countries to Europe's. The artifacts
expire: the timetable on 24 December 2026, 13:24 UTC, index and MOTIS image on 26 December, the seven
countries' on 30 December. Later, name newer ones.

## Load

What production gets was read from its logs and cgroups on 2026-12-23 (nothing was sent to it).
Valhalla logs every request, so for 08:49–13:50 UTC:

| In the busiest minute | Requests |
|---|---|
| `/route` | 57 |
| `/trace_route` (lanes) | 17 |
| `/expansion` (walks to stops, two a plan) | 5 |
| `/trace_attributes` (the traffic service's road matching, speed limits) | 282 |
| all together | 297 |

In the whole five hours: 1,608 routes, 446 lane lookups, about 5,300 road matchings, 230 walking
trees, 22 each of isochrones, matrices and optimized routes. Busiest second: 14 requests. Valhalla
used 1,159 CPU seconds, 6 % of one core. These visitors are probably mostly our own tests.

"1×" is about that busiest minute, every minute (each action at its own maximum, so 356 requests for Valhalla instead of 297):

| Stream | A minute | From |
|---|---|---|
| routes, lanes, speed limits, isochrones, matrices | 91 | the log: 57 + 17 + 17 |
| road matching (straight to Valhalla, as the traffic service asks) | 265 | the log: 282 − 17 |
| public transport plans | 3 | the log: 5 walking trees |
| departure boards | 3 | _(estimate)_: as many as plans, not logged |
| searches (typing rounds of up to 4 requests, reverse lookups) | 120 | _(estimate)_: about 10 trips a minute, each types two places in 6 rounds |
| map tiles | 500 | _(estimate)_: 10 sessions, 50 tiles each |

5× and 10× are there because one busy minute of a site with few visitors says little about a site for
all of Europe. They aren't a forecast. (At 30× a runner's 4 cores are too few for today's data already.) Requests arrive independently of each other and of the
answers, so a queue shows up as latency instead of slowing the test down. They are drawn from a
seed: 110 cities in 42 countries, the large ones more often, routes of the shares above (bike and walking
routes included, 1 in 100 a car route of 600–1,400 km), plans of which 60 % stay in a city, 30 % go
30–300 km and 10 % go 300–900 km (our own shares, plans aren't logged by distance).
