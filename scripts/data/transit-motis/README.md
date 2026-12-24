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
| `nigiri-search.patch` | Every search fills arrays for all stops: arrival labels per transfer round and via stop, copied once more as PONG's bounds, and a travel time bound to the destination for every stop of the timetable | The labels are copy-on-write pages of a small prefilled file: only touched ones take memory, and only touched blocks of 64 stops are cleared. The bounds are used in place. The lower bounds are searched only as far as the query asks. Once a search knows an arrival, it drops the stops it had put aside before that and that can't beat it any more. And it tries a tight time limit first ([below](#quick-search-first)) |
| `nigiri-rt.patch` | Each realtime update (every minute) copies the operating days of all transports: 4 bytes each | It keeps only those that realtime changed |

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
  of the network. The quick search below is for them.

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

### Quick search first

A search used to look up to five days ahead until it knew its first arrival, and spread over
the whole network meanwhile. Now it first allows only twice the lower bound of the travel time
plus an hour. If it finds nothing, it tries three times as much, and after a day the full
limit. What it finds limits the rest of the search. Slower connections with fewer changes get a
search of their own, only where one is possible. Each start time does all of this for itself: that
nobody who left at 10:00 was there before noon doesn't mean that nobody who leaves at 10:20 is. For
a stop reached on foot the search forgets the vehicles that get there later, and the walks from them.

Earlier pages of a "depart at" search and later pages of an "arrive by" one do the same. MOTIS
runs nigiri's range search for them, which goes through the departures one by one. If no vehicle
gets to the destination within the longest travel time (a village with only a school bus, in the
holidays), it skips the departure. Those were the slowest pages.

Hard cases, where the quick search may find nothing: at night, the last connection, arrive-by,
villages, holidays, wheelchair, park and ride, long walks, one connection only, a station on
the way (`via`), and two pages later and two earlier (40 questions each, same runner):

- All 880 answers are the same (440 without, 440 with realtime), paging included.
- Each kind needs less CPU in total: 39 to 52 % less without realtime, 35 to 49 % with it, `via`
  22 and 23 %.
- **15 of the 880 cost over 10 % and 50 ms more**, at worst 0.7 s, or 1.9 times as much. Nothing
  goes there for about a day or more (a holiday, a weekend): the searches with less time find
  nothing, and then the full one does their work again.
- Searches with `via` don't use the quick search. The slowest ones (over 3 s) take as
  long as before (0.90 to 1.05 times).

The CPU work alone, from nigiri's own benchmark, which counts the same instructions on every
run (24 trips each, in today's countries). "All of Europe" starts from the first version of the
patches and ends with an earlier version of the quick search:

| Instructions | today's timetable | all of Europe |
|---|---|---|
| in a city | 26.6 → **5.4 G** | 77 → **15 G** |
| 30–300 km | 200 → **49 G** | 591 → **101 G** |
| 300–900 km | 299 → **152 G** | 1,195 → **479 G** |

With more countries, trips inside today's (40 questions each, three CPUs per server, no realtime,
p50 / p95). "Our feeds" are those of `transit-feeds.jsonl` for all countries, 2026-12-24; "Transitous'
set" is bigger (1,225 feeds):

| | today's timetable, before | our feeds, now | Transitous' set, now |
|---|---|---|---|
| in a city | 90 / 559 ms | **33 / 390 ms** | 58 / 710 ms |
| 30–300 km | 790 / 2,214 ms | **385 / 1,968 ms** | 480 / 2,522 ms |
| 300–900 km | 1.4 / **2.6 s** | **1.0** / 4.3 s | 1.9 / 7.8 s |
| all 120 from four clients | 46.8 s | 44.7 s | 78.3 s |

So with our feeds only the slowest long trips are clearly slower than before: rides of 10 hours or
more, most with a night, a weekend or a holiday in between. Until the search knows an arrival, it
spreads over the continent, sometimes first with a day's limit for nothing and then with the full
one. One question of Transitous' set reaches the 20 s time limit. What could help next: going on with
a search where its limit stopped it instead of starting again, or searching from both ends.

Look at this again after changing `raptor.h`: asking for the lower bound at every departure in
`get_earliest_transport` cost up to 10 % more than it saved.

`nigiri-search.patch` replaces the earlier `nigiri-raptor.patch` (buffers by the number of
via stops), which had stayed off because mixed requests lost journeys at the usual timeout.

Nigiri's own tests pass with both patches (296, on the CPU; the CUDA code only follows the
changed types and wasn't compiled). The patches add tests of their own: the lower bounds
against the full search on 200 random graphs, the prefilled memory, the changed operating
days, that a search leaves out the stops that became too late (it counts the lines), and
both searches with the quick search against the range search without it on 250 random timetables.
Half of those are busy, with slow and fast lines and walks between the same stops: first versions
lost journeys only there.

The quick search is also for the foot profile, which has the [walks between
stops](#walks-between-stops) that our plans ask for. Half of the random questions use it. On the real
timetable with 350,000 walks, 254 questions with them (depart at, arrive by, night, a holiday, a
4-hour window) got the answers of MOTIS without the search patches, in about half the time.
Wheelchair plans (a profile of their own) don't get the quick search.

**One intended difference:** with a walk profile other than the default one (`useRoutedTransfers`)
and realtime data, the old search stopped riding a live trip at the
first stop that it thought had no way to the destination. It judged that by the default walks, so
it could miss a connection. The new one finds it.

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
  body) ends the request between two of them: a single search of nigiri's doesn't look at the time.
- **An older MOTIS** ignores the field and leaves `n_departures` out. The service then asks for one
  departure at a time, as it used to (`Motis.departures`), until it restarts.

Each departure is a search of its own and finds what it would find alone. Only the preparation is
shared: the destination's stops, the lower bounds of the travel times to them, and the memory. That
was a third of the work. What takes longer than 0.1 s is finished by up to four threads, as four
requests at a time were before. Departures without a `maxTravelTime` get them from the start: these
are long searches. All requests together get at most half as many extra threads as there are
processors. There's no [quick search](#quick-search-first) first, because these
searches have a short time limit anyway.

Tried and left out (129 plans with 1,025 departures, the timetable with France, 2026-12-24):

- **One search back from the destination**, to leave out the stops that are of no use to the
  forward searches. It alone looked up about as many departures as all the forward searches
  together, also when it only went where somebody could be by then.
- **30 minutes first, then two hours:** 3 to 18 % more work.
- **8, 12 or 24 hours before no limit**, in the second request: 2 % less with all trains, up to 11 %
  more with regional ones.
- **Keeping the lower bounds** for the second request of a plan: 2 to 3 % less.

The ways on after those 1,025 departures were all as good as with a search each, in two thirds of
the processor time. nigiri's test asks for random departures on 150 random timetables, half of them
with delayed and cancelled trips, and compares each with a search of its own.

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
