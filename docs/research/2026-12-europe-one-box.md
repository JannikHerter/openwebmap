# All of Europe on one machine: everything together (2026-12-23)

Can the serve host (netcup VPS Lite 3: 8 vCPU, 16 GB, no swap) serve all of Europe with every
service running at once under the memory limits of `infra/compose.16gb.yml`, as well as it serves
today's seven countries? The parts were measured one by one before; this is the first time they
share one machine and one page cache.

Measured with the "Serving load test" workflow (`docs/development.md#serving-load-test`) on GitHub
runners (4 vCPU, 16 GB), unless marked _(estimate)_.

## Short answer

**With new limits and December's Europe changes, the memory was enough in a test of 14 minutes without live data. The server's
processor is probably fast enough too, but could be full at five times today's busiest minute _(estimate)_. How its slower disk copes with days of use isn't proven.**

1. **Everything of Europe runs together in 16 GB** (run C below): routing graph (34 GB), timetable (20 GB) and search
   index (15 GB), with 4 GB for MOTIS and 7.5 GB for Valhalla. Nothing was killed, and at 5 times today's busiest minute 0 of 9,883 requests
   from the seven countries failed, and 2 of 9,883 from 42 countries.
2. **For today's seven countries, a typical (p50) route, search, map tile or departure board takes about as long as today. Plans take longer:**
   1.3 times in a city, 2 to 3 times between cities, because MOTIS computes 2.8 times as much.
3. **With today's limits it doesn't work** (run A): MOTIS at 2 GB reads its timetable from the disk again and again, and
   plans take up to 30 s.
4. **The server takes two to four times as long as these runners** ([measured on 24 December](#what-the-server-would-need); this note first
   said five to seven, which was wrong). With Europe, today's busiest minute would then take 1 to 2.5 of its 8 cores, five times that 3 to 8 _(estimate)_.
   With the faster MOTIS of #751, #770 and #773 most plans are quicker than production's were before it: with Europe's data on a runner (run D), and
   with today's on the server.
5. The gateway is killed when over a thousand requests wait, with today's data too (fixed in #746).

## All of Europe together (run C)

[51400778077](https://github.com/JannikHerter/openwebmap/actions/runs/51400778077), CPU Xeon 6975P. First today: main's images
and today's data. Then Europe: its graph, timetable and index, the images of the branch with all of December's Europe changes
(`t3/europe-together` at `108bb674e`, with #720, #727, #730, #742, #744, #745, #746 and #748) and MOTIS with #751's patches. Today
ran with today's limits, Europe with `MOTIS_MEMORY=4g VALHALLA_MEMORY=7.5g`. The last column asks Europe's data for places in 42 countries: other requests, so not to be compared with the first two.

| p50 / p95 in ms, one of a kind at a time, everything cached | Today | Europe, the same requests | Europe, 42 countries |
|---|---|---|---|
| plan in a city | 161 / 349 | 208 / 650 | 134 / 971 |
| plan 30–300 km | 456 / 1,170 | 1,202 / 2,772 | 1,128 / 3,754 |
| plan 300–900 km (5 and 4 plans) | 983 / 1,375 | 2,208 / 3,375 | 1,449 / 4,916 |
| departures | 14 / 35 | 14 / 39 | 27 / 85 |
| search, a typing round | 9.5 / 25 | 7.1 / 28 | 7.2 / 25 |
| car 30–150 km | 100 / 414 | 99 / 483 | 68 / 181 |
| car 150–600 km | 150 / 299 | 160 / 336 | 164 / 338 |
| car 600–1,400 km (1 and 8 routes) | 265 | 223 | 286 / 305 |
| map tile | 1.8 / 5.9 | 2.4 / 5.8 | 2.1 / 5.9 |

| 5 times the busiest minute | Today | Europe, the same requests | Europe, 42 countries |
|---|---|---|---|
| plan in a city (21, 23) | 230 / 481 | 227 / 994 | 244 / 617 |
| plan 30–300 km (9, 11) | 91 / 1,632 | 1,682 / 4,466 | 1,418 / 2,673 |
| plan 300–900 km (6, 2) | 781 / 1,402 | 2,559 / 6,900 | 45 / 3,189 |
| departures (33) | 5.4 / 12 | 6.3 / 25 | 15 / 51 |
| search, a typing round | 7.3 / 24 | 6.3 / 36 | 11 / 73 |
| car 30–150 km | 103 / 688 | 109 / 762 | 102 / 454 |
| car 150–600 km | 218 / 666 | 257 / 657 | 175 / 556 |
| map tile | 0.8 / 2.5 | 0.8 / 2.8 | 0.8 / 3.0 |
| failed, of 9,883 | 0 | 0 | 2 |
| all processes waiting for the disk | 1.2 % | 2.0 % | 5.1 % |
| cores busy, of 4 | 1.3 | 1.6 | 1.6 |

- **Plans look a little too good for today:** 17 of 60 found no connection there and were quick (Belgium and Austria aren't in
  today's timetable), with Europe's 6.
- **The slowest plans** aren't in the p95: with 42 countries, one in a city took 7.2 s at 1× and one 8.2 s at 5×.
- **MOTIS needed 2.8 times the CPU, in run B below 5 times.** B had an earlier build of the patches and other plans, so the two can't be compared.
- **Search is as fast as today** with the new geocoder (#745, #748) and needs less CPU than today's with today's index. Main's geocoder took
  three times as long with Europe's index on the same CPU model (search-only run below).
- **From a cold start** (nothing cached) nothing failed either: plans 30–300 km p95 3.3 s (4.9 with 42 countries), car routes 30–150 km 0.5 s (0.2).
- **Both limits are used up with requests from 42 countries.** Valhalla's process took 1.2 GB and its cached files 6.3 GB, so at 5× it
  had to drop some and read 3.5 GB in two minutes; MOTIS 0.9 and 3.1 GB, which read 0.7 GB
  again even with one request at a time. All containers together read 48 MB/s at 5×. The runner's disk is quick enough for that (190 MB/s in
  random 4 kB reads); [the server's](#the-servers-disk) is slower. (This note first gave twice these amounts: the kernel lists each read twice
  on this kind of runner, once for the disk and once for the device on top of it.)
- **Not explained:** three map matchings in 42 countries got HTTP 400 (one at 1×, two at 5×). And 21 of 400 car trips there had no route,
  6 of 400 in the seven countries (islands or closed borders would explain them, not checked).

## With the faster MOTIS and our own feeds (run D)

[51501243789](https://github.com/JannikHerter/openwebmap/actions/runs/51501243789), 24 December, CPU EPYC 7763. First today's data with the MOTIS
production had until then, then Europe's graph and index with the timetable of all feeds we may use (11 GB unpacked) and the MOTIS of #751, #770 and
#773. Limits as in run C. p50 / p95 in ms, one of a kind at a time, everything cached, the seven countries' requests:

| | Today | Europe |
|---|---|---|
| plan in a city (40) | 204 / 417 | 142 / 287 |
| plan 30–300 km (14) | 489 / 1,533 | 253 / 488 |
| plan 300–900 km (6) | 526 / 1,722 | 352 / 1,310 |

- No plan failed, at 5× neither, and nothing was killed. MOTIS took at most 0.4 GB of its own and 2.0 GB of cached files, where run C's took 0.9 and 3.1
  (with more feeds).
- Valhalla was at its limit again with requests from 42 countries at 5×, and read 3.6 GB in two minutes.
- Which part of the gain is the faster search and which the smaller timetable isn't separated.

## What the server would need

The same single requests, sent to openwebmap.org by hand while it was idle and to runners. How many times as long the server took:

| | Server ÷ runner | Measured with |
|---|---|---|
| MOTIS | **2.1** (median; 2.0–2.8 for the 11 plans that took over 0.4 s on the runner) | 14 plans, 24 December, one at a time, both before #751; the server with live data, the runner without ([51435999856](https://github.com/JannikHerter/openwebmap/actions/runs/51435999856)) |
| Valhalla, long bike rides | **2.4** (median; 2.2–2.8) | 6 rides of 260–440 km, 24 December, the graph of twelve countries with lower bounds, each asked a second time. For four of them the runner's number is CPU time, not time on the clock |
| Valhalla, other routes | **3.1–4.1** (medians on nine runners; single routes 2.7–6.6) | 9 routes by bike, truck, car and on foot, 23 December, no lower bounds; asked once on the server and a second time on the runners, which makes the server look slower than it is |
| geocoder, gateway | not compared | |

The runners were EPYC 9V74 and 9V45, Xeon 6975P and 8370C, and differ among themselves. This note first said five to seven times. That came from
CPU seconds per request in production's log and in run C, and those were different requests; and from one bike ride (#730's research note).

With two to four times the runner's CPU time _(estimates)_:

| | Runner, cores busy, runs C and D | Server, of 8 |
|---|---|---|
| today, busiest minute | 0.3–0.5 | 0.6–2 |
| Europe, today's busiest minute | 0.4–0.6 | 0.8–2.4 |
| today, five times that | 1.3–1.6 | 2.6–6.4 |
| Europe, five times that | 1.6 | 3.2–6.4 |
| Europe, five times that, requests from 42 countries | 1.6–2.0 | 3.2–8 |

Run D's numbers are the higher ones, without the load generator (C's include its 0.1). Its CPU (EPYC 7763) is a slower one, so its factor should be nearer to two, but none was measured on it. And the geocoder is counted with the
others' factors.

- **Plans, measured on the server:** asked a second time, 15 plans took 2.3 s (median, 6.7 s the slowest) with today's timetable, and 0.6 s (5.8 s) after #751, #770 and #773
  went live on 24 December. MOTIS stops searching after 20 s.
- **Several at once:** the four slowest plans asked together took up to 23 % longer than alone. On a runner with 3 CPUs for them it was
  2.2 times as long, so the server's 8 cores do help there.

What these numbers can't show is Europe's data under the server's own traffic for days.

### The server's disk

Random reads past the page cache on 24 December, a few seconds each, twice on the server and on two runners
([51535053098](https://github.com/JannikHerter/openwebmap/actions/runs/51535053098)):

| | Server | Runner |
|---|---|---|
| 128 KiB, one after another | 0.76–0.84 ms (p50), 1,066–1,231/s | 0.21–0.28 ms, 2,446–4,442/s |
| 128 KiB, four at a time | 4,043–4,790/s | 3,030–5,999/s |
| 4 KiB, one after another | 0.24–0.28 ms (p50), 3,287–3,708/s | 0.13 ms, 6,349–7,539/s |
| 4 KiB, four at a time | 8,625–14,492/s | 19,873–30,069/s |

- **One read waits two to four times as long as on a runner,** but four at a time get three to four times as much. In blocks of 128 KiB
  that is 500 MB/s and more, where run C read 48. In single pages of 4 KiB, as the geocoder mostly reads, it is only 35–59 MB/s.
- What gets slow is a request that reads thousands of blocks one after another: the first long route after a start.
- Runners' disks differ, and the server's was measured in one minute of a quiet morning.

## Timetable and index alone (runs A and B)

Before Europe's graph was there, three runs changed only some of the parts. Each measured today's data first, then Europe's, on one runner with the same requests from the seven
countries. The graph is today's in both. "Europe" is a timetable of 1,225 feeds (Transitous' whole set, 20 GB instead of 2.2) and the search index of
all of Europe (15 GB instead of 3.3).

That timetable is an upper bound: about 740 of the feeds have a licence we could use. And it also has more *inside* the
seven countries: today's has only the feeds of Germany, the Netherlands, Luxembourg and Switzerland. How much
of a plan's extra time comes from that, and how much from Europe's size, isn't separated.

- **A** ([51377064540](https://github.com/JannikHerter/openwebmap/actions/runs/51377064540)): today's
  limits and images, MOTIS with the first version of the search patch (without it MOTIS is killed at
  2 GB). CPU: EPYC 9V74.
- **B** ([51382665346](https://github.com/JannikHerter/openwebmap/actions/runs/51382665346)):
  for Europe `MOTIS_MEMORY=4g VALHALLA_MEMORY=7.5g` and the images of the branch with all of December's Europe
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

Highest process memory and the file cache at the end with Europe's data at 5×, runs B and C (B's 10× in parentheses). "Feeds" are the services that hold live feeds in production and don't here.

| Container | Limit today | Needed for Europe | Proposed |
|---|---|---|---|
| Valhalla | 9.5 GB | process 1.3 GB (1.4) with #744, 2.6 without; cache 4.2 GB with the seven countries' requests, 6.3 with 42 countries' and then full (run C) | **7.5 GB** |
| MOTIS | 2 GB | process 1.0–1.1 GB (1.3) with the search patch (#751), cache 3 GB, and full; without the patch killed at 2 GB | **4 GB** |
| geocoder | 1,280 MB | process 0.2 GB (0.4), the rest cache; held at its limit from 10× on | 1,280 MB |
| traffic (feeds) | 1,088 MB | with #742 521 MB at its highest with today's feeds, 1,040 with three times as many. Europe's open feeds are 1.2–1.5 times today's _(estimate)_: ~650 MB | 896 MB, not enough for three times the feeds |
| places (feeds) | 768 MB | 435 MB at its highest with three times the chargers (#720). The rain radar's work with OPERA comes on top: 207 and 277 MB when measured alone, so up to ~710 MB if both peak together _(estimate)_ | 768 MB |
| transit (feeds) | 768 MB | 678 MB at its highest with 1,044 sharing systems (#727) | 768 MB |
| gateway | 128 MB | 32 MB (75); killed when over a thousand requests wait, 52 MB with 2,000 of them and #746 | 128 MB |
| **Together** | **15.44 GB** | | **15.25 GB** |

- **Valhalla gives MOTIS its 2 GB.** With today's graph it used at most 6.0 GB of its 9.5 (process and cache), with
  #744 4.8. With Europe's it fills the 7.5 it has left, and more would help a little: that much less is read again.
- **The sum is tighter than it looks today:** openwebmap.org has 15,998 MB, which is 15.62 GB in the units of
  the limits. If every service filled its limit, today's would leave 190 MB for the system, the
  proposal 380 MB. That is why traffic gives back 192 MB: it doesn't pay for MOTIS. Its heap cap
  (`TRAFFIC_HEAP_MB`, 768) has to come down with the limit, or Node may be killed before it cleans up.
- The proposal for MOTIS and Valhalla ran in B and C. The one for traffic comes from its pull request's
  numbers and didn't run here.

## What this doesn't say

- **How fast Europe is on the server.** It has 8 slower vCPU instead of 4, and [another disk](#the-servers-disk). More cores help with many requests at
  once, not with one plan that computes for a second. Memory use carries over, times only as "today → Europe" within one run.
- **What days of use do.** The run with Europe's data took 14 minutes. Over days more different parts of the 34 GB
  graph and the 20 GB timetable are asked for than fit in memory, so more is read from the disk.
- **Long routes with their speed-up:** none of these runs had #730's extra files for long routes (the lower bounds, 21 GB for the graph of 48
  countries built on 24 December). They share Valhalla's 7.5 GB too.
- **Whether answers are as good:** the test counts answers, errors and plans without a connection,
  not what is in them.
- Live speeds, realtime and shared vehicles were off: no public feed was asked. A process that does
  nothing held the memory they take (1.3 GB with the services' own). MOTIS' realtime memory isn't in the 1.1 GB.
- The map file held random bytes, 8 GB of them.
- In A, B and the search-only run the road matchings repeated themselves: 394 different ones, so at 5× each was sent about 7 times and
  came from memory. C has 15 times as many.
- Routes leave "now", so the two halves of a run ask for slightly different times of day.
- **Two runs can't be compared.** The same data and requests at 10× took up to five times as long (p95) on
  an EPYC 7763 as on an EPYC 9V74
  ([51368062484](https://github.com/JannikHerter/openwebmap/actions/runs/51368062484),
  [51373487050](https://github.com/JannikHerter/openwebmap/actions/runs/51373487050)).
  So A and B can only be compared with each other by their "today → Europe", and C not with them: its requests
  are others.

## Running it again

All of the Europe changes and the workflow are on main now, so without `--ref` and `version` it tests main's newest images:

```bash
gh workflow run serving-load-test.yml \
  -f before="51350500530/graph-seven <run id>/<today's timetable> 51337545767/index-new-seven" \
  -f routing=51338860306/graph-europe-14g -f timetable=<run id>/<Europe's timetable> \
  -f search=51337545767/index-new-europe \
  -f limits="MOTIS_MEMORY=4g VALHALLA_MEMORY=7.5g" -f rates="1 5" \
  -f countries="de nl be lu at ch li; all"
```

It sends the seven countries' requests to both datasets, then requests from 42 countries to Europe's.

- **The two timetables have to be built first,** by a trial workflow: they are kept for [a day at most](../development.md#serving-load-test),
  so the ones of run C are gone.
- **The other artifacts expire too:** the search indexes on 26 December 2026, the seven countries' graph on 30 December, Europe's graph on
  6 January. Later, name newer ones, such as `part-routing` and `part-search` of a "Region data" run.
- `motis_image` is only needed for a MOTIS that main's daily import hasn't built yet.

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
