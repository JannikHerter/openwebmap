# MOTIS patches

The daily timetable import needs `nigiri.ticketing.patch`, a backport of
[nigiri#465](https://github.com/motis-project/nigiri/commit/6d53260ba1998a542df64ef47d1120cd296c89bb).
MOTIS 2.11.4 writes into two empty bitmaps on `ticketing_type=1`. Grow them to the
timetable's trip and location counts as each feed loads, preserving earlier feeds' bits.
This only changes the importer. Rebuild older `-mmap` images used for imports. Once
MOTIS pins a nigiri with that fix, drop this patch from the build and keep the
[offline regression check](../../../docs/data-sources/transit.md#import).

## Walks between stops

`nigiri.walks.patch` is ours (`src/loader/add_walks.cc`), for the import only. At the end of an
import it copies the default footpaths to nigiri's foot profile (`useRoutedTransfers=true` in
MOTIS' API, otherwise empty here) and adds walks between stops that nothing links yet, with the
times in the file `NIGIRI_WALKS`. It lists the pairs it lacks in `NIGIRI_WALKS_WANTED`.
`import-transit.sh` sets both, `transit-walks.py` asks Valhalla for the list. How it picks the
pairs, and what it brings and costs:
[Walks between stops](../../../docs/data-sources/transit.md#walks-between-stops).

The default profile and the timetable's format stay as they are: any 2.11.4 server reads the
result. Without the patch or its variables an import has no such walks, and MOTIS falls back
to the default profile. MOTIS can compute routed transfers itself (`osr_footpath`), but only
with its own street graph, which we don't have (ADR 0012).
`scripts/ci/smoke-transit-walks.py` checks it on a tiny feed.

## The same train in two feeds

`nigiri-merge.patch` changes which copy stays when two feeds have the same train
(`merge_dupes_inter_src`). nigiri keeps the copy whose days include all of the other's. On equal days,
and for the common days when each has days of its own, it is usually the one whose feed id comes later in
the alphabet (MOTIS sorts them). It doesn't look at the copies' boarding rules, so a
ride that one feed allows can disappear: a TGV that the Swiss feed lets people board in Mulhouse for Basel
was replaced by SNCF's copy, which forbids it that day.

With the patch a copy can stand for the other one only if passengers can board and alight wherever the
other one lets them. When each allows something the other doesn't, both stay. Copies with the same
rules are merged as before, and so are copies within one feed. One more rule, for a file added later next to
the countries' main ones: of two copies that are equally good, the one from a feed named in
`NIGIRI_MERGE_KEEP` stays (blanks between the ids; `import-transit.sh` names the `required` feeds), on all
days it has. The times to change at a station come from the file its stop is from, so a Swiss train that moves to the French
file's stop loses the Swiss ones. Near the French border this keeps connections by bus and train at Basel, and SBB's occupancy
forecasts, that were lost without it: 18 of 11,469 connections got worse, all for another reason
(2026-12-24, [the rest](../../../docs/data-sources/transit.md#france-fr)).
The patch also changes what the server does with delays (`gtfsrt_update.cc`). Of a train that two feeds have
one copy stays, with its feed's stops. The other feed's updates still found the train, but not its stops when they
name them by id only (SNCF, ZOU): the train had no delay. Now an update of all stops has them in the train's order, and
otherwise a stop is the closest of the train's remaining ones. Both only up to 600 m away (as far as two copies' stops may be
apart). The train keeps its own stop and platform. If both feeds have an update for the train, that of the feed whose copy
stayed counts, whichever comes first: ZOU's file has stops that SNCF has cancelled. The later one still counts when the other
feed numbers its stops or cancels the whole train, and between two feeds when a third one's copy stayed.
An update that numbers its stops, and every update for a feed's own copy, works as before (`rt.merged_copy_update_*`).

nigiri's `master` still has the old rule (2026-12-23). An image built before this patch has the same name, so rebuild older `-mmap`
images, for imports and on the server. The patch has tests (`loader.merge_inter_src_*`, `rt.merged_copy_update_*`); the image
build doesn't run them.

## Alerts for a train without its day

`nigiri-alerts.patch` (`src/rt/gtfsrt_alert.cc`, for the server only) finds the trains that SNCF's alerts name. Such an alert has only
the beginning of the trip id ("OCESN7375F", in the timetable "OCESN7375F1187_F:OUI:…") and no day, so nigiri found none of the 4,534
trains of a feed (2026-12-24, [#837](https://github.com/JannikHerter/openwebmap/issues/837)). Its active period doesn't say the day either: it starts when the alert was
written, often the evening before.

When no trip has the alert's trip id and the alert has no day or time, the patch looks at the trips of the same feed whose ids begin that
way (never cutting a number in two). If exactly **one run** of them is in the alert's period, with the period's last day counted whole,
the alert belongs to it. With several, or without a period, nothing is shown: a train that runs must not look cancelled.
Alerts for weeks (works, carriage positions) are left out that way.

The timetable begins the day before the import, so earlier runs are missing in the count: an alert for weeks would look clear on its
last day. That's why a period may begin at most three days before the timetable does. Measured on SNCF's feed of 24 December with
the timetable of that day: of the older notices 57 named other days than the train's and none its own. Of the others 136 named the
train's day, 58 another one or a range of days. With a timetable that begins one day later the older ones were 508 to 28.

An alert alone doesn't make a train "on time" (`has_rt_data`).

**A cancelled train stays cancelled.** nigiri kept an alert with the train's real-time copy, and made one if there was none. That copy
doesn't know of a cancellation, and the search uses it: on 2026-12-24 it offered cancelled Eurostar trains, and with SNCF's alerts found, 7
of its cancelled trains ran again. The other way
round, a train cancelled after its alert was read was still offered. The patch keeps an alert with the scheduled train (`alerts::transport_`),
for all GTFS-RT feeds, and makes no copy (VDV AUS and SIRI, which we have none of, still do). `motis.patch` is the one line of MOTIS that asks for it. Tests: `alert_id_start.*`.

The same happened without an alert, when a train had a real-time copy from a delay and was then cancelled in the same round, by the same
feed or another one: `cancel_run` only set a flag on the copy, which the search doesn't read. `nigiri-rt.patch` closes the trip's stops in
the copy too, as nigiri does with a skipped stop. Boards still list the train as cancelled. Other trips of the same block (`block_id`: one
stays seated) share the copy and are still offered. (The flag is the whole copy's,
so boards show them as cancelled until they get an update of their own, as before the patch.) A cancellation without a copy takes the whole block out, as nigiri does it.
If a feed reports on the train again after that, in the same round, the last message counts: the stops it names are open again (one alone isn't enough
for a train), and a train without a copy gets a new one with all its stops. Tests:
`cancel_after_delay.*`.

## Memory patches

MOTIS 2.11.4 (the latest release, and `master` as of 2026-11-18) reads its two biggest files
into the heap with `cista::read`: the timetable `tt.bin` (1.4 GB for DE + NL + LU) and the
street graph's `osr/routing.bin` (1.7 GB). Together that's ~3.1 GB of anonymous memory, which
the kernel can only swap out, never drop. These patches map both files **copy-on-write**
(`MAP_PRIVATE`) instead. Deserialization still rewrites the stored offsets into pointers, but
that only touches the pages that hold pointers (15 MB of `tt.bin`, < 1 MB of
`routing.bin`). The rest stays page cache: the kernel drops it under memory pressure and
reads it back from disk when it's needed again.

| Patch | Change |
|---|---|
| `cista.patch` | `mmap::protection::PRIVATE` (Linux/macOS `MAP_PRIVATE`, Windows `PAGE_WRITECOPY` + `FILE_MAP_COPY`; never resizes or writes the file) and a `prot` parameter for `read_mmap()` |
| `nigiri.patch` | `timetable::read()` uses `read_mmap(…, PRIVATE)` and doesn't compare the file's checksum, which would read all of it on each start (cista's `SKIP_INTEGRITY`; the box compares every uploaded file's SHA-256 already, `refresh-transit.sh`) |
| `osr.patch` | `ways::routing::read()` uses `read_mmap(…, PRIVATE)` |

Effect (`docs/data-sources/transit.md#memory`): 0.2 GB heap instead of 3.2 GB, identical
responses, same speed; full speed needs 6 GB instead of 7 GB for DE + NL + LU, and below that
it slows down instead of running out of memory.

The patches are against the dependency commits pinned by MOTIS v2.11.4 (cista `f89fd09`,
nigiri `18bf63c`, osr `248b798`). `scripts/data/build-transit-motis.sh` builds
`localhost/openwebmap-motis:2.11.4-mmap` from them. It uses the build image and upstream
image pinned by digest, and checks afterwards that the patches are still applied.
`MOTIS_IMAGE` selects it for the `motis` service and for `import-transit.sh`; how it gets to
the server: `docs/data-sources/transit.md#memory`.

**Data files must not be rewritten in place while a server maps them** (with `MAP_PRIVATE`,
pages that were never touched show the new file contents). That rule already applies to
every other MOTIS file (they're all `mmap`ed). `import-transit.sh` writes into
`data/transit/build` and swaps in a copy, so the files the server maps are never touched.

When an upstream release includes the memory and ticketing fixes, the server can go back to the
upstream image. The import needs its own image as long as it has `nigiri.walks.patch`.

## Search and realtime patches

Two patches to nigiri make the server's memory and time depend on what a query touches, not
on how big the timetable is. The answers stay the same.

| Patch | Before | Now |
|---|---|---|
| `nigiri-search.patch` | Every search fills arrays for all stops: arrival labels per transfer round and via stop, copied once more as PONG's bounds, and a travel time bound to the destination for every stop of the timetable | The labels are copy-on-write pages of a small prefilled file: only touched ones take memory, and only touched blocks of 64 stops are cleared. The bounds are used in place. The lower bounds are searched only as far as the query asks. Once a search knows an arrival, it drops the stops it had put aside before that and that can't beat it any more. And it searches by time first, then back from the arrival ([below](#search-by-time-first-then-back)) |
| `nigiri-rt.patch` | Each realtime update (every minute) copies the operating days of all transports: 4 bytes each | It keeps only those that realtime changed. (The patch also has the fix for [trains cancelled after a delay](#alerts-for-a-train-without-its-day)) |

All of Europe (1,225 feeds, 21.8 M trips, 4.0 M stops, `tt.bin` 10.6 GB), 2026-12-23 on
GitHub runners: 125 plans with walks to several stops at both ends (92 within a city, 19
between cities, 14 across Europe), one at a time, second pass. "Before" is this image
without the two patches; "now" is a first version of them, before the last speed-up below.

| Plan p50 / p95 | in a city | between cities | across Europe | highest heap, 4 clients |
|---|---|---|---|---|
| no memory pressure, before | 1,167 / 2,908 ms | 1,098 / 2,689 ms | 2,726 / 7,377 ms | 4.4 GB |
| no memory pressure, now | **272 / 1,005 ms** | 986 / 2,690 ms | 2,950 / 7,781 ms | **1.4 GB** |
| 2 GB limit, before | 1,231 / 2,813 ms | 5,213 / 23,293 ms | 22,505 / 29,731 ms | killed |
| 2 GB limit, now | **386 / 1,803 ms** | 2,821 / 10,336 ms | 8,288 / 27,680 ms | **1.2 GB** |
| 3 GB limit, now | 300 / 1,620 ms | 1,237 / 2,650 ms | 3,398 / 8,374 ms | not measured |

- **Same answers:** with enough memory and time (180 s) all 125 are identical.
- **2 GB is not enough for all of Europe.** Long trips then read the timetable from the disk
  again and again (~100 GB for the 125 plans, before ~190 GB), and some hit the 20 s limit: 3 of
  the 125 answers lost journeys (before: 10). At 3 GB all 125 are complete, asked one at a
  time. Give it `MOTIS_MEMORY=4g`: the 125 plans touch 2.7 GB of `tt.bin`, and four clients
  need 1.4 GB of heap next to it.
- Reading `tt.bin` without read-ahead (`MADV_RANDOM`) is worse: at 2 GB 16 answers differ, and
  plans between cities take 11 s (p50).
- Long trips cost as much time as before in this first version: the search spreads over large parts
  of the network. The search by time below is for them.

On a small timetable (DE, NL, LU and CH, 669,000 stops, `tt.bin` 1.5 GB) they save memory and
time. Both servers on one GitHub runner, 2 GB and one CPU each, huge pages on like on the
server, asked in turns (220 plans, 160 departure boards, 204 trips; 2026-12-24). None of the
440 plans took over 10 % and 50 ms more:

| | before | now | same answers |
|---|---|---|---|
| Plan p50 / p95, no realtime | 620 / 2,048 ms | **142 / 1,545 ms** | 584 of 584 |
| Plan p50 / p95, with realtime | 579 / 2,023 ms | **189 / 1,693 ms** | 581 of 581 |
| CPU time, all plans / longest twentieth, no realtime | | −49 % / −27 % | |
| CPU time, all plans / longest twentieth, with realtime | | −39 % / −22 % | |
| 120 plans from four clients, without / with realtime | 53.5 / 51.9 s | **31.4 / 32.4 s** | 240 of 240 |
| Highest heap, without / with realtime | 374 / 476 MiB | **210 / 342 MiB** | |

### Search by time first, then back

A search used to look up to five days ahead, round by round (one more line each), until it knew its first
arrival, and spread over the whole network meanwhile. Now, for each start time:

1. **By time:** when can one be there at the earliest, with any number of lines? This search goes through the
   stops in the order in which one reaches them, like a clock, and stops when it gets to the destination. It
   never looks further ahead than needed.
2. **Back:** from that arrival it searches by rounds back to the start: with how few lines, and who leaves last?
   The times of step 1 keep it on the stops that one can reach in time.
3. **Fewer lines:** slower connections with fewer changes get a search of their own, only where one is possible.

When there is a long wait on the way (the last train is gone), step 1 would spread over the whole network until the
morning. So it stops now and then and searches back from the next vehicles that get to the destination, with a
limited amount of work: from a village in the morning that's quick. If nothing goes for a day or longer (a holiday),
one search by rounds that ends with the next vehicle tries the same from the front. If no search back finds
anything (too many lines for the query's `maxTransfers`), the old full search runs.

The next start time goes on from what is known: whoever starts later isn't there earlier. That's not true for
walks and rides to a stop that change with time (`td_start_`, `td_dest_`; our apps send none), so searches with
those don't do this.

Earlier pages of a "depart at" search and later pages of an "arrive by" one work differently: MOTIS
runs nigiri's range search for them, which goes through the departures one by one, further and further
away ([below](#earlier-and-later-pages)). For the first one it tries short time limits: twice the lower bound of the travel time plus an hour, then three times as much,
after a day the full limit. If no vehicle gets to the destination within the longest travel time (a village with only
a school bus, in the holidays), it skips the departure. Searches with a station on the way (`via`) or with
nigiri's wheelchair profile use none of this.

Measured on one GitHub runner against the image before it (2026-12-24), today's countries with and without France's
timetables, three CPUs per server, p50 / p95. "Slow" are ten questions chosen because they were slow:

| | without France, before | now | with France, before | now |
|---|---|---|---|---|
| in a city (40) | 21 / 163 ms | 27 / 203 ms | 24 / 176 ms | 30 / 236 ms |
| 30–300 km (40) | 241 / 1,215 ms | **204 / 524 ms** | 270 / 1,263 ms | **227 / 599 ms** |
| 300–900 km (40) | 654 / 2,276 ms | **436 / 1,264 ms** | 733 / 2,464 ms | **511 / 1,369 ms** |
| slow, depart at (10): p50 / highest | 1.6 / 3.0 s | **1.1 / 2.1 s** | 2.0 / 3.5 s | **1.3 / 2.5 s** |
| slow, arrive by (10): p50 / highest | 0.7 / 1.4 s | **0.6 / 1.0 s** | 0.9 / 1.5 s | **0.6 / 1.0 s** |
| all 140 from four clients | 35.4 s | **22.3 s** | 42.8 s | **27.3 s** |
| highest heap | 236 MiB | 255 MiB | 279 MiB | 320 MiB |

- **Same answers:** all 280 are identical, and with France also the 140 with (saved) live data.
- **Trips in a city** take 6 ms longer (p50): the search by time and the one back are two searches instead of one.
  The slowest city trip takes 1.2 s instead of 1.8 s.
- **Hard cases** (40 questions each with France: at night, the last connection, arrive-by, villages, holidays, wheelchair,
  park and ride, long walks, `via`, one connection only, two pages later and two earlier): all 440 answers are identical.
  Each kind needs less CPU in total, from 7 % less (one connection only) to 50 % (villages). 44 of the 440 cost over 10 % and
  50 ms more, at worst 0.4 s.
- **Still slow:** `via` (p95 5.2 s). Our apps don't ask for it.

The CPU work alone, from nigiri's own benchmark, which counts the same instructions on every run (24 trips each, in
today's countries, with France, walks at both ends):

| Instructions | before | now |
|---|---|---|
| in a city | 6.2 G | 6.2 G |
| 30–300 km | 55 G | **38 G** |
| 300–900 km | 177 G | **91 G** |

Time gains less than instructions: the search by time jumps around in memory more.

The random questions on small timetables never get to the search for days without service: it needs more work done
first than they have. It was tested with those limits set to nearly zero (30,000 such searches, same answers).

Look at this again after changing `raptor.h`: asking for the lower bound at every departure in
`get_earliest_transport` cost up to 10 % more than it saved.

`nigiri-search.patch` replaces the earlier `nigiri-raptor.patch` (buffers by the number of
via stops), which had stayed off because mixed requests lost journeys at the usual timeout.

Nigiri's own tests pass with all patches (312, on the CPU; the CUDA code only follows the
changed types and wasn't compiled). The patches add tests of their own: the lower bounds
against the full search on 200 random graphs, the prefilled memory, the changed operating
days, that a search leaves out the stops that became too late (it counts the lines), and
both searches as they are now against the range search without all this on 300 random timetables.
Many of those are busy, with slow and fast lines and walks between the same stops, or need many lines: first
versions lost journeys only there.

The new search is also for the foot profile, which has the [walks between
stops](#walks-between-stops) that our plans ask for. Half of the random questions use it. On the real
timetable with 350,000 walks, 254 questions with them (depart at, arrive by, night, a holiday, a
4-hour window) got the answers of MOTIS without the search patches, in about half the time.

**One intended difference:** with a walk profile other than the default one (`useRoutedTransfers`)
and realtime data, the old search stopped riding a live trip at the
first stop that it thought had no way to the destination. It judged that by the default walks, so
it could miss a connection. The new one finds it.

### One look-up per line

At each stop that one reaches in time, the search asked for the line's next vehicle again: 5 times per line in Germany,
28 times in Britain, where the buses run often. Now it remembers what the last look-up found, and which vehicle was just missed.
Vehicles of a line never overtake each other (the loader puts one that does on a line of its own). So the next one stays the
same until the missed one can be caught again (`is_same_search()`).

And it skips lines without service on the days from the start to the latest arrival that is still of use: about a third of
all lines it looked at.

Measured on one GitHub runner against the image before it (2026-12-25), three CPUs per server, p50 / p95:

| | without France, before | now | with France, before | now |
|---|---|---|---|---|
| in a city (60) | 27 / 243 ms | 25 / 208 ms | 29 / 271 ms | 28 / 241 ms |
| 30–300 km (60) | 221 / 731 ms | **188 / 568 ms** | 247 / 792 ms | **216 / 618 ms** |
| 300–900 km (60) | 522 / 1,499 ms | **419 / 1,156 ms** | 587 / 1,626 ms | **483 / 1,230 ms** |
| slow, depart at (10): p50 / highest | 1.3 / 2.4 s | **1.0 / 1.8 s** | 1.5 / 3.1 s | **1.1 / 2.1 s** |
| all 200 from four clients | 36.4 s | **28.3 s** | 43.1 s | **33.5 s** |

The timetables of 23 countries (441 feeds, 3 GB per server) cost less this way, too. 420 trips in the countries served today,
CPU time of the server:

| | today's timetable | 441 feeds, before | 441 feeds, now |
|---|---|---|---|
| p50 / p95 | 197 / 945 ms | 268 / 1,369 ms | **238 / 1,013 ms** |
| highest | 2.8 s | 4.1 s | **2.8 s** |
| all 420 | 125 s | 171 s | **138 s** |

- **Same answers:** all 2,140 are identical: these, the hard cases from above, 140 with (saved) live data and 560 earlier
  or later pages. So are 159,000 random questions on small timetables. Of 809 million times that it used the last look-up's
  result, none was another vehicle than a new look-up would have found.
- **Dearer:** one of the 2,140 cost over 10 % and 50 ms more (+85 ms). Hard cases need 11 to 22 % less CPU, `via` too, and
  earlier or later pages 21 to 28 % less.

### Earlier and later pages

The range search asks for every departure near the start: is one there sooner than with the departures after it? Each
question is cheap, because it keeps the times of the last one. But where few of them lead to a connection, it asks
hundreds: from a city centre to a village it searched for up to 20 seconds.

So it stops when it doesn't get ahead: after 200,000 lines, once each connection it has found cost more than its first
departure did. A search from the other end goes on (`page_search()`). It takes the arrivals of what is known so
far, and asks, as above by time and then back: who leaves last to be there before that? It never looks at a departure that isn't
part of a connection.

1. The first turn only finds the quickest connection for each arrival. That tells how far the page goes.
2. The second turn finds those with fewer lines within the page.

A page can reach further than the five days a trip may take. So at a stop, this search looks for the next ride as many
days ahead as the page may need (`set_max_wait()`, at least 6). Otherwise it can miss a trip on a line without service
for days.

If MOTIS's time limit (20 seconds) ends the search, the page ends where everything is known, and the next one goes on
from there.

A page that the range search finishes quickly costs the same as before. It also does the whole page if one can walk
to the destination, or for queries with `via`, `slowDirect`, a wheelchair or walks that change with time.

Measured as above on one GitHub runner against the image before it (2026-12-25): the first two earlier pages of the
same trips (later ones for "arrive by"), each asked alone, p50 / p95. For the slow ones p50 / highest:

| | without France, before | now | with France, before | now |
|---|---|---|---|---|
| in a city (80) | 19 / 1,148 ms | 18 / **476 ms** | 22 / 1,406 ms | 20 / **636 ms** |
| 30–300 km (80) | 236 / 1,575 ms | 239 / **1,055 ms** | 247 / 1,677 ms | 253 / **1,120 ms** |
| 300–900 km (80) | 720 / 2,691 ms | 700 / **1,783 ms** | 754 / 3,201 ms | 749 / **1,883 ms** |
| slow, depart at (20) | 0.9 / 5.5 s | 1.0 / **2.7 s** | 1.1 / 6.6 s | 1.1 / **3.0 s** |
| slow, arrive by (20) | 0.9 / 18.5 s | 0.9 / **1.8 s** | 1.0 / 22.9 s | 1.0 / **2.2 s** |
| all 280 from four clients | 112 s | **65 s** | 121 s | **77 s** |
| highest heap | 167 MiB | 233 MiB | 223 MiB | 271 MiB |

- **Same answers:** all 280 without France and 279 with it are identical. For the other one, the old search gave up after
  MOTIS's 20 seconds, so its page ended earlier; neither has a trip on it.
- **With live data** (saved, asked in turn): 274 of 280 are identical, the other six have the same trips and times. There one
  of the two servers had missed a part of the live data, so delays are missing (either side).
- **Hard cases** (the 440 questions from above): all identical. Two pages in each direction took 10.4 s before and take 2.1 s
  now (p95 of the slowest of the four); the other kinds cost the same as before.
- **Dearer:** 14 of the 280 with France cost over 10 % and 50 ms more, at worst 0.6 s (1.7 instead of 1.1 s). The range
  search was close to its end when the other one took over.
- With a walk to the destination that limits the travel time, and a stop at one end (our apps always send
  places), the page can end at another departure: the range search counts a connection that takes too long and drops it
  afterwards. No connection is lost, the next page has it (10 of 475,000 random questions, all with a stop at one end or a
  longest travel time).

## Several departures in one request

`nigiri.departures.patch` and `motis.departures.patch` are ours: one request to `POST /api/v6/plan`
may carry up to a dozen departures to the same destination, each with stops, a time and a longest
travel time of its own. The transit service asks for the ways on after [missed
changes](../../../docs/data-sources/transit.md#missed-changes) with it.

- **Request:** `departures: [{time, maxTravelTime, fromOffsets}]` in the body, next to `toOffsets`,
  with `directModes=` empty, no `arriveBy` and no `numLegAlternatives` (MOTIS would look for a leg's
  alternatives from the request's stops, not from the departure's).
- **Answer:** `departure` on every itinerary is the index of its departure.
  `debugOutput.n_departures` is how many were searched. `departuresTimeout` (milliseconds, in the
  body) ends the request between two of them. A single search of nigiri's doesn't look at the time, so
  none starts if the longest one so far wouldn't fit in: an answer that comes too late would lose
  what the others found.
- **An older MOTIS** ignores the field and leaves `n_departures` out. The service then asks for one
  departure at a time, as it used to (`Motis.departures`), until it restarts.

Each departure is a search of its own and finds what it would find alone. Only the preparation is
shared: the destination's stops, the lower bounds of the travel times to them, and the memory. That
was more than a quarter of the work. What takes longer than 0.1 s is finished by up to four threads,
as four requests at a time were before. Departures without a `maxTravelTime` get them from the start:
these are long searches. All requests together get at most half as many extra threads as there are
processors, but never fewer than the three of one request. There's no [search with less
time](#search-by-time-first-then-back) first, because these searches have a short time limit anyway.

Tried and left out (129 plans with 1,025 departures, the timetable with France, 2026-12-24):

- **One search back from the destination**, to leave out the stops that are of no use to the
  forward searches. It alone looked up about as many departures as all the forward searches
  together, also when it only went where somebody could be by then.
- **30 minutes first, then two hours:** 3 to 18 % more work.
- **8, 12 or 24 hours before no limit**, in the second request: 2 % less with all trains, up to 11 %
  more with regional ones.
- **The [search by time](#search-by-time-first-then-back) first**, then the search by rounds until an
  hour after the earliest arrival: the same ways on, but as much work as a search each. Only in the
  second request: 2 to 4 % more.
- **Keeping the lower bounds** for the second request of a plan: 2 to 3 % less.

The ways on after those 1,025 departures were all as good as with a search each, in 70 % (all trains)
to 75 % (regional) of the processor time with one thread. nigiri's test asks for random departures on
150 random timetables, half of them with delayed and cancelled trips, and compares each with a search
of its own.

## The chances of a trip

`nigiri.strategy.patch` and `motis.strategy.patch` are ours: with `strategy` in the body of `POST /api/v6/plan` MOTIS doesn't look for trips but says of
trips that it is given when one gets there, with the chance of each minute: with the trip for as long as its changes work out, and with
what is best from there when a vehicle is too late, was missed or doesn't run. The transit service makes the
[chances](../../../docs/data-sources/transit.md#chances) of a plan's connections from it.

- **Request:** `strategy: {now, until, trips, delays}` next to `fromOffsets` and `toOffsets`, with `timetableView=false`, `directModes=` empty, and no `arriveBy`.
  A trip names its rides by trip id, stops and planned times. `delays` are the measured delays by place, kind of vehicle, how late it is and how far ahead
  (`Delays` in `openapi.yaml`), so MOTIS has no file of its own for them; elsewhere it uses the service's guess. Coaches, planes and ride sharing, and ships, cable cars and the rest, are two kinds
  that are measured nowhere: they don't borrow the curves of trains or buses.
  With `trouble` and `again` they also say how that changes for somebody who has already been let down (step 4).
  A vehicle has the delays of the place where it was an hour before, if they were measured there. In November 2026 32 % of the ICEs from Germany came to Basel 15 minutes late or
  more, and 1 % of the Swiss trains; one to two hours further it was 10 %, and after that they ran like Swiss trains.
- **Answer:** `strategy: {trips}`, and no itineraries. For each trip, in the same order: `arrivals` (minute and chance), `never` (not there by `until`)
  and `guessed` (no delays measured where one gets on or off, on the trip or for 1 in 100 or more behind it). No `arrivals`: the trip isn't there any more, or arrives after `until`, or MOTIS gave up.
- **Limits:** it gives up after `timeout` seconds (the service asks for 8), which it looks at in each step (but not within its first two searches over all stops, which can't be stopped, as in a plan), and when there are more than 3 million rides from stop to stop to look at, or ways to go on worth keeping: some 350 MB. Paris to Berlin
  has 6.6 million (1 GB and 7 to 9 s on a busy laptop), and 2 of the 81 plans measured below have too many. The service asks for one plan's chances at a time.
- **What it costs on all timetables of openwebmap.org** (434 feeds, 2026-12-26, a GitHub runner; 60 trips between 28 cities from Stockholm to Madrid, every third one to a
  neighbour): 0.9 s in the middle, one in ten 1.7 s, 2.3 s at most; the same connections' plans took 0.3, 1.0 and 3.3 s. With a plan at the same time, 40 trips: 0.8, 2.7 and 3.3 s. Anonymous memory
  went from 0.40 GB to 0.71 GB at the peak, with a plan beside it to 0.96 GB (plans alone: 0.46 GB). It gave up on 15 of the 60, all of them where it had to look 18 hours ahead or more. These servers had no memory
  limit; on the server look at it as [hosting.md](../../../docs/hosting.md#a-new-motis) says.
- **On the way:** `aboard` with a trip says that one already sits in the vehicle of its first ride. Its chances then start in that vehicle, and `fromOffsets` are the stops it still gets to, for what
  else one can do ([following a trip](../../../docs/data-sources/transit.md#following-a-trip)).
- **An older MOTIS** ignores the field and leaves `strategy` out. The service then gives no chances.
- With a bike: yes. Vias, cars on board, "no reservation" and transfer time settings: refused, instead of a wrong answer.

How it works (`src/routing/strategy.cc`):

1. Two searches bound what is of use: when one can be at each stop at the earliest, and has to be there at the latest. Both leave out what can't
   get to the other end in time (`one_to_all` with `towards_destination`).
2. All vehicles between the two are collected, also those that should have left up to a quarter of an hour before one gets there: they may be late, and an ordinary
   search never names them.
3. Back from the destination: the expected arrival with each of them (Dibbelt, Strasser, Wagner: Delay-Robust Journeys in Timetable Networks with
   Minimum Expected Arrival Time). A missed change counts with its chance and with what is left then. A train that is in the timetable twice (split on the way, or in the files of both countries)
   counts once: who has missed it has no second chance with its copy. That holds while both have the same times: when only one country's file gets live delays, a late train
   counts as two.
4. Forward again with each trip: who catches the next vehicle stays with the trip, who misses it does what is best at that stop. What is
   less likely than one in ten thousand isn't followed any further but arrives when it can be expected to.
   Trouble comes together, so from somebody's first ride on, the next vehicles have the delays that vehicles had on past days after such a one at the same stop: one that came in time, 10 minutes late or more
   (by the timetable), or didn't run, and whether there had been trouble before that. Each one in a row to the same next stop that didn't run makes it less likely that the next one there does (for two hours). Nobody is let down by a vehicle
   that left before they got there. The search back from the destination (step 3) doesn't know what happened before, so what is best there is still chosen as if nothing had.

The first version answered with the vehicles worth to take, as itineraries, and the service worked out the chances. For that they had to be limited to 120, and that was too few: in 55 of 81
questions more than 120 were worth to take, and the "95 %" of 46 of 365 connections was off by more than 5 minutes, one by two hours.

What it costs, for a plan's five connections with the timetables of Germany with buses, the Netherlands, Luxembourg, Switzerland, Czechia and France of 24 December 2026 (random trips between
big stops, without live delays, one core of a busy laptop, so read it as a comparison):

| | Plan, median / 90 % / most | Chances, median / 90 % / most | Rides from stop to stop looked at, median / most |
| --- | --- | --- | --- |
| Across town (2 to 15 km) | 0.04 / 0.09 / 0.16 s | 0.08 / 0.2 / 0.6 s | 48,000 / 420,000 |
| 30 to 300 km | 0.3 / 0.4 / 0.6 s | 0.6 / 1.4 / 2.3 s | 500,000 / 1.8 million |
| 300 to 900 km | 0.4 / 1.3 / 1.5 s | 0.8 / 1.8 / 2.8 s | 630,000 / 3 million (the limit) |

So the chances cost about twice a plan. Not measured: the timetables of all our countries, which have more walks between stops.
nigiri's tests (`strategy.*`) compare it with the search in `apps/transit/replay`, which was itself compared with trying out everything, and cover late and cancelled trains, bikes and borders. MOTIS'
test (`motis.strategy`) covers the request: trains that go on under another number, or are split, and somebody who is in the train already.

## Optional build: compact import

`MOTIS_COMPACT_IMPORT=1` (off by default) allocates GTFS Flex, frequency, stay-seated and
ticketing fields on demand and releases intermediate times and trip lookups after their last
use. It adds `-compact` to the image tag and to `data/transit/motis-src`; use a separate
directory when overriding `MOTIS_SRC`. The timetable format is the same.

Germany and Luxembourg, 16 December 2026 (MOTIS 2.11.4, DELFI and ATP, 60 days, before the
ticketing backport; three CPUs, 6,400 MiB, no swap): peak anonymous memory sampled every
200 ms fell from 4,520–4,561 to 3,660–3,679 MiB in two runs each. At 4 GiB the compact
import finished and the kernel killed the control. The imports matched on 104 logical
fields, feed metrics and ten shape files, and gave the same 440 answers. Even control
imports can differ in binary layout.

## Repeating the checks

Serve the same import with both images, one private server at a time, with realtime off (or
with saved copies of the realtime feeds) and a fresh output directory per run. For a changed
importer, serve both imports with the same image. Set `API` to the server's URL ending in
`/api`, `DATA` to the directory containing `timetable_metrics.json` and `DE` and `LU` to
the GTFS zips or unpacked feeds.

```bash
bench=scripts/data/bench-transit.py
"$bench" direct --raptor "$API" "$OUT/serial" "$DATA" "de=$DE" "lu=$LU"
for clients in 1 4; do
  "$bench" load --clients "$clients" --profile mixed --details "$OUT/details-$clients.json" \
    "$API" "$OUT/mixed-$clients.json" "$DATA" "de=$DE"
done
cmp "$OUT/mixed-1.json" "$OUT/mixed-4.json"
```

Then run `"$bench" compare "$A/serial" "$B/serial"` and
`cmp "$A/mixed-4.json" "$B/mixed-4.json"` on the two output directories. A search that runs
into the time limit (20 s) between interval extensions still returns HTTP 200, with fewer
journeys: check interval extensions, cursors and itinerary hashes in the details files.

## Upstream PR draft

For the owner to open. Three small PRs (cista first, then nigiri and osr, then a MOTIS dependency
bump), or one MOTIS PR that bumps all three. Not opened yet.

> **Map tt.bin and routing.bin copy-on-write instead of reading them into the heap**
>
> `motis server` reads `tt.bin` (nigiri) and `osr/routing.bin` with `cista::read`, so both
> live in anonymous memory. For Germany + Netherlands + Luxembourg that's 1.4 + 1.7 GB of
> heap. It can't be reclaimed without swap, and a host with less RAM than "all of MOTIS'
> data" thrashes. All other big MOTIS files are already `mmap`ed.
>
> Both structures use `cista::raw` containers, so deserialization writes pointer fixups
> into the buffer, and a read-only `MAP_SHARED` mapping (`cista::read_mmap`) doesn't work.
> This adds `cista::mmap::protection::PRIVATE` (`MAP_PRIVATE`, `PROT_READ | PROT_WRITE`;
> `PAGE_WRITECOPY` / `FILE_MAP_COPY` on Windows) and lets `read_mmap()` take the
> protection. `nigiri::timetable::read()` and `osr::ways::routing::read()` use it. Only
> the pages with pointers become anonymous; everything else stays file-backed page cache.
>
> Measured with v2.11.4 on DE + NL + LU (4.35M trips, 60 days), Linux 6.18, 12 cores:
>
> | | v2.11.4 | patched |
> |---|---|---|
> | anonymous memory after start | 3.09–3.24 GB | 0.18–0.20 GB |
> | anonymous memory after 150 plan/stoptimes requests | 3.4–3.6 GB | 0.39–0.53 GB |
> | `tt.bin` / `routing.bin` written pages | – | 15 MB / < 1 MB |
> | startup until first answer | 6–12 s | 6–8 s |
> | plan p50 / p95 (21 city pairs, 6 runs each, alternating) | 127.5 / 346.8 ms | 122.8 / 343.7 ms |
> | stoptimes p50 / p95 | 1.9 / 3.9 ms | 1.9 / 3.9 ms |
> | responses (50 queries: plan, stoptimes, trip, map/stops) | | identical (apart from `debugOutput` timings) |
>
> Under a container memory limit (no swap, page cache evicted before each run), plan p50 / p95:
>
> | limit | v2.11.4 | patched |
> |---|---|---|
> | none | 142 / 370 ms | 147 / 404 ms |
> | 7 GB | 154 / 361 ms | 174 / 416 ms |
> | 6 GB | 370 / 893 ms | 144 / 388 ms |
> | 5 GB | 851 / 1157 ms | 516 / 1237 ms |
> | 4 GB | 3.6 / 5.0 s | 1.2 / 2.0 s |
> | 3 GB | out of memory at start | 2.2 / 4.4 s |
>
> The data a broad query mix touches stays the same size, but the kernel can now evict
> its cold parts, so full speed needs 1 GB less. Below that MOTIS slows down gradually
> instead of being killed. Routing speed with enough RAM doesn't change measurably. The patch loses the transparent huge pages the heap
> copy got: Linux refuses huge pages for a `MAP_PRIVATE` file mapping once it has
> copy-on-write pages. We also tried getting them back: re-map the clean 2 MB chunks
> without an `anon_vma`, then `MADV_HUGEPAGE` + `MADV_COLLAPSE`. That worked (1.32 of 1.34
> GB of `tt.bin` PMD-mapped) but made no measurable difference either, so it's not part of
> this PR.
>
> Caveat: like every other mmapped MOTIS file, `tt.bin` and `routing.bin` must not be
> rewritten in place while a server uses them (import into another directory and swap it in).
