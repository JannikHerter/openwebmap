# Public transport and hiking routes as coverage grows (2026-12-16)

The 16 GB profile gives transit 768 MiB with a 256 MiB V8 heap and MOTIS 2 GiB. This work
keeps those limits, the full 60-day timetable, trip shapes, transfer rules and cross-border
routing in a single timetable. Measurements below are local. Nothing was deployed.

## Hiking routes

The first hard limit was unrelated to the timetable. The service packed each route number
and segment position into one signed 32-bit integer. At 65,536 routes the entire hiking
index failed to load. A long line could disappear on its own. A dense grid also meant that
adding two distant extracts could exceed 32 million cells even when both were small.

`HikingRoutes` now assigns runs of 256 segment numbers to each line, with more runs for
longer lines. A lookup table records which route owns each run. Its unsigned 32-bit
address space allows up to 16,777,216 short routes, fewer when long routes take several
runs. Available memory will be the practical limit well before that.

The index allocates blocks of 16 × 16 cells only where a route passes. Each visited cell
records the start and length of a run of consecutive segments. All of them still take
part in the nearest-point calculation. Wide jumps store their bounding boxes separately.
A query merges each into the first cell where the dense grid would have found it, in
segment order. This matters when a route doubles back and two segments tie. The point
precision, cumulative distances and projection are unchanged.

The overlay builder streams the same JSON array with one route per line. Transit keeps
the bytes and row offsets, with up to 250,000 points or 5,000 decoded routes cached
(a single longer route can occupy the cache by itself). Old files still load through the
compact JSON reader. A rebuild enables the lower-heap reader. On reload, index construction
yields to other requests every 512 rows while the old index stays available.

A route crossing many stations also used to build and sort a list of every plausible
pair of stops. Discovery only consumes the first three per route. For a route chosen on
the map, height lookups only consume the first 24, with a place reserved for the best
pair in each 2 km length band. We score every pair as before, keep those short lists and
the band winners, and use the original order to break ties. After reserving the band
winners, the top 24 always contain enough other pairs to fill the remaining slots.
The nested loop still takes quadratic time, but no longer needs quadratic memory.

With 800 stops 30 m apart and a 2–8 hour time range, the old code materialized
506,232 candidate pairs on a single route. In fresh Node processes, discovery peaked
at 176 MB before and 88 MB after (265 and 34 ms). A route chosen on the map peaked at
158 and 88 MB (247 and 31 ms). On 400 more seeded cases varying stop order, ties and
time ranges, all 4,847 selected pairs, scores and lengths matched the full sort.

### Results on real route lines

The seven-country `hiking-routes.json` served on 2026-12-16 contained 34,538 routes
and 2,644,571 points, with 6,163 points in the longest line. Inserting the line breaks
took the file from 14,129,568 to 14,164,107 bytes. I compared the old index with the
new one on both file formats. Every route's id, name, reference, network, coordinate
bytes and cumulative-distance bytes matched. All three builds returned the same 15,560
ordered hits on 4,442 queries, including searches within 600 m of every Luxembourg GTFS
stop. The source file's SHA-256 was
`6f8f480c9b88d434e050720e9ebaf12e1fa20d5058e884361e037c3ad891c784`.
An additional 1,920 searches on synthetic lines with large jumps and repeated points
matched all 3,366 hits, including their order.

I also searched near the first, middle and last point of every route, in geographic
batches, at 600 m for endpoints and 2,000 m for middle points. All 103,614 searches
matched, including the 626,271 hits in order. The SHA-256 of their JSON was
`cb3eba8912a85c3c988e317b40f7ee0848b03c745b14a6da2a2031dfb43f225c`.

| Seven-country file, process RSS | Loaded | After lookups | Peak through reload |
| --- | ---: | ---: | ---: |
| Old index | 247 MB | 324 MB | 430 MB |
| New index, one route per line | 131 MB | 313 MB | 331 MB |

These runs used Node 24.18.0 on Linux, `MALLOC_ARENA_MAX=2` and a 256 MiB V8 heap.
MB are decimal. A second lookup pass without hashing took 3.03 s before and 1.85 s
after. The test machine was shared and busy. The synthetic timing below went in the
other direction, so the timings should be treated as examples.

I read hiking and foot relation members from local Luxembourg and Liechtenstein OSM
extracts with pyosmium, then ran `hiking-routes.ts` on those ways. The resulting 386 + 79
routes contained 31,442 points. The old and new index agreed exactly on the points,
cumulative distances and reversed middle 60% of each line. At each of the 2,823 Luxembourg
GTFS stops I searched within 10 m, 600 m and 2,000 m, plus searches within 600 m of
the first, middle and last point of every route. All 9,864 results matched, including
the order, distances and offsets of the 28,513 hits.

Three discovery requests and twelve individual-route requests produced 23 identical
Stages in total, comparing full responses with fixed walking, travel-time and elevation
fixtures. This checks how the index feeds the ranking and geometry. It does not exercise
live travel times or the production GDAL conversion.

### Repeating the size and equality check

From the repository root, with dependencies installed, on Linux with Node 24. The test
generates 34,538 routes per region, the count in the [hiking data
guide](../data-sources/transit.md#hikes). It uses 90 clusters of synthetic lines per
region, with gaps of 45° longitude between regions. Each run does 100,000 lookups in
batches of 1,000 per city and reports a SHA-256 digest of the ordered route numbers,
distances along the line and offsets. Two further passes skip hashing. Peak RSS includes
the Node runtime and loading a replacement while the original is still live. The benchmark
runs the hiking index on its own, without the GBFS feeds or a concurrent plan request.
The `reference` command loads each queried synthetic city with the old index, restores
the original route numbers and prints the digest to compare with `near 0`. The gaps
between cities are wider than the longest possible line plus the search radius.

| Synthetic input, process RSS | Loaded | After lookups | Peak through reload |
| --- | ---: | ---: | ---: |
| Old, 34,538 routes | 229 MB | 319 MB | 423 MB |
| New, 34,538 routes | 131 MB | 354 MB | 375 MB |
| New, 172,690 routes | 268 MB | 452 MB | 552 MB |

The smaller file had 2,590,382 points. The old and new index returned the same 130,211
hits with identical digests. Two passes without hashing took 0.47–0.48 s before and
0.92–1.20 s after. Decoding a line on a cache miss takes extra work. On the larger file,
with 12,943,701 points, those passes took 0.92–1.24 s. The old index rejected this
many routes in a single grid. The separate per-city reference matched all 118,553
hits with SHA-256 `a39716c326771992d0ea6452c4cece29fc8af5abf980073f2bab72ab919c0ac3`.
Keeping all cumulative distances precomputed in another trial pushed
peak RSS on the larger file to 650 MB. The version here computes distances on demand.
The benchmark leaves the full service's headroom under concurrent traffic unverified.

```bash
scripts/dev/heavy-lock.sh -- bash -c '
set -euo pipefail
export MALLOC_ARENA_MAX=2
mkdir -p data/research
bench=$(mktemp -d data/research/hiking.XXXXXX)
ln -s "$PWD/apps/transit/node_modules" "$bench/node_modules"
git show fa1a944c:apps/transit/src/hikes.ts > "$bench/hikes.ts"
git show fa1a944c:apps/transit/src/geo.ts > "$bench/geo.ts"
script=apps/transit/scripts/bench-hikes.ts
node "$script" generate "$bench/one.json" 1
node "$script" generate "$bench/five.json" 5
node --expose-gc --max-old-space-size=256 "$script" run "$bench/one.json" 1 "$bench/hikes.ts"
node --expose-gc --max-old-space-size=256 "$script" run "$bench/one.json" 1
node --expose-gc --max-old-space-size=256 "$script" run "$bench/five.json" 5
node --max-old-space-size=128 "$script" reference "$bench/five.json" 5 "$bench/hikes.ts"
'
```

## MOTIS query memory

A different constraint affects each active CPU query, including requests between two
nearby stops. In MOTIS v2.11.4, Nigiri `18bf63c` sized four vectors for two via stops even
when a query had none. The algorithms already select zero, one or two vias before allocating
their labels. `nigiri-raptor.patch` passes that count to `raptor_state::resize` and defers
allocating the bounds matrix until PONG needs it for its return search. RAPTOR and
one-to-all never read that matrix.

A label is a two-byte time. Two temporary labels plus 16 rounds of arrivals cost 36
bytes per location. PONG writes one row of bounds per round needed by the return search.
The patch takes the row count from the existing call to `fill_bounds`. Each row costs
two bytes per location, with space reused across iterations. The return search takes
a new view after each fill. Multiply these costs by one plus the number of via stops.
The maximum of 14 transfers and support for two via stops stay unchanged.

I compiled the pinned `raptor_state.cc` and its actual headers before and after the patch.
At 700,000 locations, the four vectors in a fresh state held the following amounts. MB are
decimal. These figures exclude the timetable, bitmaps, lower bounds and server overhead.

| Via stops | Before, either algorithm | RAPTOR | PONG with 4 rows | PONG with all 16 rows |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 142.8 MB | 25.2 MB | 30.8 MB | 47.6 MB |
| 1 | 142.8 MB | 50.4 MB | 61.6 MB | 95.2 MB |
| 2 | 142.8 MB | 75.6 MB | 92.4 MB | 142.8 MB |

The final column forces the entire original row count as a stress test. The actual
PONG search requests one plus the highest transfer count among its outward results.

MOTIS creates a new CPU state per request. PONG shares one state between its two search
directions, which use the same dimensions. The check wrote and reread the final location
and final round through all four views and verified that repeated calls kept their
addresses. Reusing the same state across 0, 1, 2, 0, 2, 1 vias initially retained 190.4 MB
because vectors doubled their capacity on growth. The patch releases the old vectors
before changing the label count. The repeated test retained exactly the sizes above.
Reusing a PONG state for RAPTOR with the same dimensions can retain the PONG matrix.
Each one-to-all call creates a fresh state with zero vias.

The via-count build passed all 288 enabled Nigiri tests against the pinned
source. Seven tests were already disabled. At each via count the new
test requests 3, 1, 4, 2 and 16 rows of bounds, writes the final location and round,
then verifies them through the other direction's read-only view. It also checks
that a repeated resize with the same dimensions keeps the views valid.

Vector capacity and process RSS differ. In the native check each fresh, zero-via
process peaked at about 147 MB before and 51 MB after, including the forced 16-row
PONG allocation. The unusual sequence reusing a state across all dimensions peaked
at 164 MB after the change, up from 147 MB. That high-water mark includes allocator
retention despite the smaller live vectors. The serving binary uses a different
allocator and creates a fresh state per request.

### Comparing real journeys

I compiled both versions of the pinned Nigiri CPU router with assertions enabled and
read the same 60-day Luxembourg timetable imported by MOTIS v2.11.4. The GTFS zip had
SHA-256 `ea3aa1ae63157246b275a350368951255ed5788feeb0ccdd90d78a767b23a9e1`.
The comparison called the routing functions directly, without the HTTP server or live
updates. It used the 16 sampled stops from the HTTP benchmark below, in groups of four,
at 06:30 UTC on 2026-12-23. Each group supplied two endpoints and up to two via stops.

I reused one state for all 48 plans, alternating RAPTOR and PONG in both orders,
forward and backward, with 0–2 via stops and stays of zero or five minutes. Both
versions returned journeys for the same 45 plans. All 277 journeys matched, including
five with the maximum 14 transfers. The output included all 1,820 transit legs and
1,543 walking legs, times, stop ranges, transport and day indices. No journey had an
error. Eight separate one-to-all searches checked each location's fastest duration and
transfer count, plus all 16 round times at each of the 2,832 internal locations
(362,496 times). The combined 2,912,269-byte outputs matched byte for byte, with
SHA-256 `b13672406dfb05ed0c1e3f478388ae1a57023f2c691153853d26fc022a36bfb6`.

### Comparing the images

**The query patch is opt-in.** `MOTIS_RAPTOR_BY_VIA=1` selects the version
sized by via count. The normal build, serving configuration and GitHub
import job keep their current settings. Both complete v2.11.4 images built locally
with the pinned compiler and base image. Docker was unavailable, so I ran the
build script through a rootless Podman adapter with private image names, the
same source and dependency revisions and three build jobs. The baseline built
2,219 targets and the second build reran 293 steps with the extra patch.
Both builds checked the patches again after compilation. Separate tests verified
that a missing requested patch and a baseline build on modified RAPTOR sources
both stop before tagging an image.

I ran a single server at a time with four threads, three CPUs, 2 GiB and no swap,
using the same read-only import for each image. The first import contained
Luxembourg's 2,823 stops and 30,949 trips. The second added a deliberately
disconnected GTFS dataset of 700,000 stops, with one trip serving each group
of 100. This increases the sizes of the arrays indexed by stop. It does not
reproduce the timetable, transfers, realtime traffic or page cache of a
700,000-stop rail and bus network. All queries used the real Luxembourg stops.

On both imports, the two images agreed on **all 217 HTTP responses**.
The benchmark requested 88 plans (81 with journeys), 81 trips, 40 departure
boards and eight one-to-all searches. Only `debugOutput` was excluded after
checking that MOTIS used the algorithm requested. This includes both directions
of RAPTOR and PONG, 0–2 via stops, zero- and five-minute stays and the v1
one-to-all endpoint used by the hiking service.

### Four clients on the larger timetable

Each run used a fresh server. I alternated the original image (A) and the
one with buffers sized by via count (B) in the order A B B A B A A B. All
896 responses matched the reference hashes, with no container limit events.
These are the medians of four runs per image, with the range in parentheses.
RSS is the Linux process high-water mark in MiB. The last two columns give
the 95th percentile of request time for each run, in milliseconds.

| Profile | Baseline peak RSS | By via count | Baseline p95 | By via count p95 |
|---|---:|---:|---:|---:|
| 32 PONG plans without vias | 1,053 (1,032–1,168) | 564 (550–568) | 976 (739–1,704) | 399 (340–496) |
| 24 direct requests | 1,100 (1,048–1,132) | 550 (521–563) | 1,030 (808–1,131) | 577 (449–676) |
| 56 mixed requests | 1,064 (1,007–1,183) | 867 (822–949) | 1,580 (1,105–1,818) | 1,352 (755–1,474) |

The PONG profile repeats eight searches four times. Direct uses eight PONG,
eight RAPTOR and eight one-to-all searches. Mixed adds 32 plans with one or
two intermediate stops. At two via stops the labels need their original
width. The first, separate mixed run actually had a longer p95 with the
patch (1,744 vs 1,411 ms). On the shared machine, timings varied substantially
and the mixed ranges overlap. The memory difference was more consistent.

### Exceeding the 2 GiB limit

I replaced the synthetic feed with two million served stops and 20,000 trips.
The same four clients made the same 32 PONG or 56 mixed requests. At 2 GiB
the original server failed twice on each profile. The kernel reported four
out-of-memory kills in the test containers. To obtain reference answers,
I also ran the original image with 3,584 MiB on the same import. Its peak RSS
was 2,638 MiB on PONG and 2,814 MiB on mixed requests.

The image with buffers sized by via count completed both profiles twice at
**2 GiB**, with all 176 response hashes matching the larger reference run.
PONG peaked at 1,341–1,355 MiB RSS, mixed at 1,901–1,979 MiB. The highest
cgroup peak was 1,472 MiB, with no limit events. The kernel can charge shared
file pages to a different cgroup. The RSS and cgroup readings tell different
parts of the story. These results demonstrate a limit from query buffers
even with a small timetable file. They do not predict how many real countries
the host can handle.

### Allocating times as a search reaches each area

The first experiment still reserves every transfer round for **every** stop.
I tried a second build that keeps the label width and PONG row changes and
allocates the large matrices in blocks of 256 consecutive location IDs.
IDs need not be geographically close. A read from a missing block returns
the same initial time the original search used for that direction. Writing
the first time in a block allocates and initializes its rows. When folding
rounds, the search skips blocks where all times are still at that initial
value. The exception for time-dependent walking connections still applies,
including for stops in those blocks.

The two small temporary arrays still cover all stops. The other arrays can
grow to the full sizes in the table above plus block pointers and at most
255 locations of padding per matrix. Blocks are reused between passes of
one search. They are reset even when the direction or number of rows changes.
The GoogleTest covers missing blocks, a partial last block, all via counts,
the last round and both directions, including shrinking and regrowing a bounds
matrix. The [direct journey comparison](#comparing-real-journeys) produced
the same 2,912,269 bytes again.

The second experimental image used the same compiler, timetable, limits and
request profiles. On both the original and the 700,000-stop import it matched
all 217 responses twice. I then repeated the four-client experiment against
fresh controls in the same order. All 896 responses matched again.

| 700,000 extra stops | Baseline peak RSS (MiB) | With blocks (MiB) | Baseline p95 (ms) | With blocks p95 (ms) |
|---|---:|---:|---:|---:|
| 32 PONG plans without vias | 1,175 (1,128–1,255) | 387 (382–392) | 351 (333–394) | 54 (51–65) |
| 24 direct requests | 1,151 (1,076–1,190) | 377 (370–382) | 355 (270–364) | 80 (70–111) |
| 56 mixed requests | 1,123 (984–1,201) | 454 (445–462) | 661 (592–826) | 292 (210–374) |

With the **two million** added stops this version also completed all four
runs at 2 GiB and matched all 176 responses. Peak RSS was 887–895 MiB
on PONG and 1,028–1,047 MiB on the mixed profile. No cgroup limit events
occurred. This fixture strongly favors the second approach because the
extra stops are disconnected. The machine was quieter for this experiment,
so compare timings only with the controls in the same table.

### Germany and Luxembourg together

I repeated the comparison without synthetic stops. This import used the
[DELFI and ATP feeds](../data-sources/transit.md#in-use) with the normal
60-day window starting on 16 December, shapes, footpaths and merging of
duplicate journeys across feeds. The DELFI zip had SHA-256
`bf24126e783ea339cbf23f4450bf76a390b7f70342b89507a6802eacb9fff417`.
The existing window filter kept 61,801,195 of 76,340,463 German stop times.
Germany contributed 510,044 locations and 2,904,321 trips. Luxembourg
contributed 2,823 and 30,949. The timetable file was 1,006,108,600 bytes.
Real-time updates were off and all three versions used the same files.

All **440 responses** in the serial run on the original engine and the first
via-count patch matched after checking the algorithm
and removing `debugOutput`. There were 186 plans (158 with journeys, 788
itineraries in total), 158 trips, 80 departure boards and 16 one-to-all
results. Eight of the ten plans between feeds returned journeys. Median
plan time rose from 788 to 991 ms. The 95th percentile was 11.78 and
11.88 seconds respectively. These are one run each on a shared machine.

The version with blocks returned **the same 788 itineraries** and matched
439 of the 440 full responses. Only `previousPageCursor` differed on one
Luxembourg request with no journeys. The original searched 106 departure
times across two interval extensions and the new build searched 34 across
one. Both exceeded the nominal 20 seconds. The version with blocks had
a plan median of 814 ms and a 95th percentile of 11.00 seconds.

With four clients, each image ran the 32 PONG requests without intermediate
stops twice on a fresh server, in A B B A order. All responses matched.
Median peak RSS fell from 1,546 to 1,232 MiB. The two 95th percentiles
were 3.02 and 4.83 seconds before, 3.68 and 3.70 seconds with the patch.

In another run alternating all three versions (A B C C B A), **all 192
PONG answers matched**. Each row gives two fresh servers at the normal
2 GiB limit and four simultaneous clients.

| Version | Peak RSS (MiB) | Request p95 (s) | Total for 32 requests (s) |
|---|---:|---:|---:|
| Original | 1,569–1,571 | 2.14–2.68 | 9.8–11.5 |
| Sized by via count | 1,227–1,235 | 1.99–2.28 | 10.1–10.4 |
| Also using blocks | 1,189–1,193 | 2.55–2.66 | 10.5–11.3 |

**The mixed test needs a separate quality check.** With four clients,
the first two servers differed on three of the 56 answers despite all
returning HTTP 200. Repeating the unmodified server on its own also
produced different answers. The [pinned MOTIS routing endpoint](https://github.com/motis-project/motis/blob/v2.11.4/src/endpoints/routing.cc)
passes the configured 20-second limit to the planner when the client gives
no shorter timeout. [Nigiri's search loop](https://github.com/motis-project/nigiri/blob/18bf63c29457e78761428c1383bc5abbe78235ae/include/nigiri/routing/search.h)
checks elapsed time between search intervals. It can stop extending the
interval and return what it has found so far. A single interval can also
take a request past the limit. Check answer hashes and interval counts
alongside response time before considering a rollout.

In three four-client runs per version, the original differed from its serial
reference on 4, 1 and 2 of 56 responses. The first patch differed on 3, 1
and 1, the block version on 2, 1 and 1. These were all RAPTOR queries. In
one case the original stopped after one interval extension at 20 seconds and
returned no journeys. Both test versions extended a second time and found
two. In another all three returned two journeys under load and four serially.

For diagnosis only I changed `limits.routing_max_timeout_seconds` to 180 in
a private copy. With the same four clients, **all 56 answers on each of the
three versions matched each other and the serial reference**. Peak RSS was
1,529, 1,364 and 1,357 MiB respectively. The p95 times were 25.69, 26.65
and 34.84 seconds. That is a reason for caution even though the answers
matched. Neither the production timeout nor the app's client deadlines
changed. This test does not establish equal quality under load at 20 seconds.

I reissued the seven serial plans where a build had taken at least 18 seconds
of planner time or returned a different answer. With the diagnostic limit,
all three builds agreed on every field outside `debugOutput`, including
the paging cursors. The longer search changed only `previousPageCursor`
on the two affected requests, both with no journeys. On the slowest of
these queries the original took 66 seconds, the via-count version 67 and
the version with blocks 122. The extra memory savings on the disconnected
fixture come with a real risk on searches that reach many stops.
I left the block experiment out of the build. With the 20-second limit
unchanged, I would also hold off enabling the via-count option until the
country mix passes a four-client comparison at that limit.

### Cold starts and two busy areas

The test with two million extra locations shows what the query buffers
cost. It touches very little timetable data outside Luxembourg. I also
tested a second large, active area by importing DELFI twice, shifting the
second copy's stops and shapes 60 degrees west. Both copies had 510,044
locations and 2,904,321 trips. Alongside the real Luxembourg feed they
made a 2,001,728,832-byte timetable. The synthetic area has the same
source schedule but sits on a different part of the globe. This is a
memory stress test. It cannot simulate the connections between two real
countries. The two German feeds even differed slightly in the importer's
transport-day count (38,665,486 and 38,665,477).

I discarded cached pages for the private timetable files before starting
each server. `mincore` reported zero resident pages for `tt.bin` every time.
The images started in A B C C B A order. Each used the same timetable,
three CPUs, a 2 GiB limit and no swap. Four clients requested 32 plans
in Germany, then 32 alternating between the two areas, then the same
alternating batch again. The eight distinct PONG requests per area used
no intermediate stops. I checked the actual algorithm, departure and
arrival searches and the complete responses except for `debugOutput`.
All 576 answers agreed with the corresponding control, with 104
itineraries per batch.

| Median of two runs | Germany p95, s | Both areas p95, s | Repeat p95, s | `tt.bin` resident after repeat, MiB | File refaults |
|---|---:|---:|---:|---:|---:|
| Original | 4.09 | 4.11 | 3.82 | 801 | 641,182 |
| Via count | 3.59 | 3.44 | 3.58 | 1,462 | 89,876 |
| Also using blocks | 3.30 | 3.61 | 3.74 | 1,529 | 78,344 |

Every cgroup reached its limit. The smaller buffers left more room for
useful timetable pages and reduced [file refaults](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory),
which count previously evicted pages the kernel needs again. Process RSS
alone can therefore give the wrong impression. On a shared machine,
differences in timing are less reliable than the pressure counters.

I repeated the Germany-only batch with the real German and Luxembourg
feeds at **1 GiB** as a second way to put the cache under pressure. All
192 answers agreed. File refaults fell from 933,430 to 73,551 with via
counts and 65,092 with blocks. The corresponding 95th percentiles were
4.01, 3.44 and 3.44 seconds. The tests exclude real-time updates and
mixed algorithms. They do not resolve the timeout differences above.

### Three hours from major stations

The hiking service can ask for all stops reachable in three hours. I tested
the largest supported window on the German and Luxembourg timetable with
`/api/v1/one-to-all` at 06:30 UTC for departures and 17:00 UTC for arrivals
on 23 December. I set `one` to the given station ID, `maxTravelTime=180` and
`arriveBy` to `false` and `true` respectively. The 16 response bodies matched
**byte for byte** on the original engine and both experimental builds.

| Station | ID on this import | Departing | Arriving |
|---|---|---:|---:|
| Berlin Hbf | `de_de:11000:900003201` | 40,346 | 39,669 |
| München Hbf | `de_de:09162:100` | 41,821 | 42,945 |
| Frankfurt (Main) Hbf | `de_de:06412:10` | 91,469 | 90,797 |
| Köln Hbf | `de_de:05315:11201` | 89,931 | 83,170 |
| Düsseldorf Hbf | `de_de:05111:18235` | 82,948 | 76,751 |
| Hannover Hbf | `de_de:03241:31` | 75,893 | 53,930 |
| Trier Hbf | `de_de:07211:1318` | 20,067 | 13,402 |
| Luxembourg Gare Centrale | `lu_000200405060` | 9,895 | 6,571 |

These are **results per query**, including platforms. Of 859,605 results
across the 16 calls, 15,858 used the other feed's stop ID prefix. Frankfurt's
largest result was 37% of the configured 250,000-stop limit. This threshold
depends on the density of service within the time window. Recheck hubs near
the new borders when their neighboring timetables are connected.

### Following the stops through hike discovery

I also ran the transit service's `discoverHikes` function against the original
MOTIS server on this import. It used the real nearby-stop and one-to-all HTTP
calls at Frankfurt, Köln, Trier and Luxembourg stations, a three-hour travel
budget and a hiking time of 30 minutes to four hours. To isolate discovery,
walking times to the start stops used straight-line distance at 1.2 m/s.
All runs used the same synthetic heights. The eight responses contained
9,786–89,967 stops each. This exercises the timetable reader, trail index and
ranking together. It does not check the street router or actual ascent.

| Hiking dataset | Routes | Peak RSS (MiB) | Cgroup peak (MiB) | Ordered Stages |
|---|---:|---:|---:|---:|
| Previous reader, original file | 34,538 | 302 | 265 | 39 |
| New reader, one route per line | 34,538 | 269 | 217 | 39 |
| New reader, same routes plus four distant copies | 172,690 | 381 | 331 | 39 |

The extra copies shifted the longitudes by 30°, 60°, 90° and 120° and used
distinct IDs. They test the cost of the larger index, leaving local trail
density unchanged. All three processes used the existing 256 MiB V8 heap
setting, a 768 MiB cgroup and no swap. No limit events occurred. The complete
Stage objects and the start stop IDs, times, budgets and result counts of all
eight timetable calls were byte-identical across the three runs.

### Repeating the HTTP comparison

The optional build uses a separate source directory and image tag. Export `DATA` as the
absolute path to an isolated import without realtime updates, with the usual listen address
`0.0.0.0:8080` in its config. Export `FEED` as the path to the exact GTFS folder or zip imported as
`lu`. This runs one server at a time on an unused loopback port.

```bash
scripts/dev/heavy-lock.sh -- bash -c '
set -euo pipefail
mkdir -p data/research
bench=$(mktemp -d "$PWD/data/research/raptor.XXXXXX")
MOTIS_SRC="$bench/base" MOTIS_RAPTOR_BY_VIA=0 scripts/data/build-transit-motis.sh
MOTIS_SRC="$bench/test" MOTIS_RAPTOR_BY_VIA=1 scripts/data/build-transit-motis.sh
for image in mmap mmap-raptor; do
  id=$(docker run --rm --detach --cpus=3 --memory=2g --memory-swap=2g -p 127.0.0.1::8080 \
    -v "$DATA:/data:ro" "localhost/openwebmap-motis:2.11.4-$image" /motis server -d /data)
  trap "docker stop $id >/dev/null" EXIT
  api="http://$(docker port "$id" 8080/tcp)/api"
  scripts/dev/wait-http.sh "$api/v1/health" --timeout 120
  scripts/data/bench-transit.py direct --raptor "$api" "$bench/$image" "$DATA" "lu=$FEED"
  docker stop "$id" >/dev/null
  trap - EXIT
done
scripts/data/bench-transit.py compare "$bench/mmap" "$bench/mmap-raptor"
'
```

To repeat the size experiment, use a separate import directory. Generate a
second feed there with `scripts/data/bench-transit.py pad PATH/TO/pad --stops 700000`.
The generated calendar runs from 1 October 2026 to 31 December 2027 by default.
Set `--first-day YYYY-MM-DD` to move it. Add `pad: {path: pad}` next to `lu` under
`timetable.datasets` in a copy of the import configuration. Import both feeds
together with MOTIS. Check `timetable_metrics.json` for the expected stop and trip
counts, then point `DATA` to that import. Keep `FEED` pointing to Luxembourg.
Do not install this fixture on a public server.

For four simultaneous clients use a fresh server for each profile and image.
Run the following command in place of the `direct` line in the loop, first with
`profile=pong`, then `direct` and `mixed`. Compare each pair of digest files with
`cmp` in place of `bench-transit.py compare`. Save `VmHWM` from the process's
`/proc/PID/status` and `memory.peak` and `memory.events` from its cgroup before
stopping it. The former counts resident file pages as well as heap pages,
including pages the cgroup may charge to a previous process.

```bash
scripts/data/bench-transit.py load --clients 4 --profile "$profile" \
  --details "$bench/$image.$profile.details.json" \
  "$api" "$bench/$image.$profile.json" "$DATA" "lu=$FEED"
```

For the Germany and Luxembourg comparison use `"de=$DE_FEED" "lu=$FEED"` as
the last two arguments of `direct` and only `"de=$DE_FEED"` for `load`.
The optional details file records the request path, timing, individual journey
hashes, page cursors and planner statistics in request order. Compare the
digest files first. If they differ, the two details files can show whether a
server spent less time extending the search. For example, from the directory
holding the four-client results, run

```bash
python3 -I - mmap.mixed.details.json mmap-raptor.mixed.details.json <<'PY'
import json, sys
from pathlib import Path

def describe(answer):
    debug = answer.get("debugOutput") or {}
    return (len(answer["itineraries"]), debug.get("interval_extensions"),
            round(answer["ms"]), answer.get("previous"), answer.get("next"))

a, b = [json.loads(Path(p).read_text()) for p in sys.argv[1:]]
for old, new in zip(a, b, strict=True):
    assert old["request"] == new["request"]
    if "itineraries" in old and any(old[k] != new[k] for k in ("itineraries", "previous", "next")):
        print(old["key"], describe(old), describe(new))
PY
```

The columns give journey count, interval extensions, request time in ms and
the cursors for earlier and later results. The snippet only examines plans.
The main digest also covers one-to-all and the rest of each response.

The patch affects transient memory only. Import peak, timetable page-cache pressure,
realtime updates and the actual mix of users still need separate budgets. See [the import
measurements](2026-12-transit-import-scaling.md) before adding a large feed. A successful
small-feed test cannot establish how many countries fit under production traffic.

Two independent limits still require checks on the combined feeds. Nigiri stores a
footpath destination in 23 bits, so it can address about 8.4 million locations. Hike
discovery's one-to-all request fails if it can reach over 250,000 stops at once, the
limit in `scripts/data/import-transit.sh`. Test three-hour searches from the most
connected stations, including cross-border hubs, before enabling new timetables.

## Import memory

The [previous import study](2026-12-transit-import-scaling.md#open-points)
suggested reducing how much the GTFS loader stores per trip. I tried this
on the prepared Germany and Luxembourg feeds above, keeping all 60 days,
shapes, transfers and stops. All variants used the same compiler and version
of the routing code. Only the loader differed. I pinned each import to three
logical CPUs in its own 6,400 MiB cgroup without swap. The numbers below
measure the importer, which runs separately from the 2 GiB serving process.

I first released the lookup table for trip IDs after resolving the last
stay-seated transfer. Once the loader had converted stop times to UTC,
I also released each trip's original times. A trip belonging to a block or
stay-seated chain kept them until the chain was complete. I freed the
sequence numbers and ticketing information after their final uses too.

In the order original, early release, early release, original, peak
anonymous memory was **4,540, 4,130, 4,089 and 4,537 MiB**. These are
the largest readings of `memory.stat anon` taken every 200 ms. All four
imports reached the cgroup limit including file cache. Each finished
without an out-of-memory event. All 288 Nigiri tests passed both ways.

The feed metrics and ten shape files were byte-identical. Even two
unmodified imports gave different hashes for `tt.bin` and `tags.bin`.
I loaded both files using the pinned MOTIS and Nigiri readers and compared
104 logical fields against the first import. This checks IDs, stop times,
footpaths, bitmaps, the spatial trees and both directions of the feed
lookup, ignoring padding, addresses and hash bucket placement. All four
imports agreed.

### Keeping optional trip fields out of ordinary trips

The second version includes the early releases and puts the containers
for frequencies, Flex, stay-seated transfers and ticketing in a single
object allocated on first use. Trip, stop and shape indices are unchanged.
When the first disabled ticketing flag occurs at the third stop, for
example, the loader keeps two leading false values and then the true one.
Most trips need no such flags. This version is available as
[`nigiri-compact.patch`](../../scripts/data/transit-motis/nigiri-compact.patch).

I repeated the comparison in the order compact, original, original,
compact. All four again reached 6,400 MiB including file cache. The
peak for anonymous memory fell by **19%**, about 870 MiB for this pair
of feeds. These timings are individual runs on the shared machine.

| GTFS loader | Peak anonymous memory, MiB | Elapsed seconds |
|---|---:|---:|
| Original | 4,520, 4,561 | 54.7, 51.5 |
| Compact | 3,660, 3,679 | 48.2, 48.0 |

With the same inputs and **4 GiB without swap**, the compact import
completed in 48.5 s, peaking at 3,654 MiB of anonymous memory. The kernel
log confirmed that the control process was killed at the memory limit
while writing German trips. The completed import still needed active
reclamation of file pages. All five completed imports matched the
original on the 104 logical fields, feed metrics and ten shape files.

I served the first compact import with the original memory-mapped server
under its normal 2 GiB limit. All **440** serial responses, including the
788 itineraries, agreed with the original import. All 859,605 results
from the 16 major stations matched too. The loader comparison used
the same build of the experimental block router on both sides. The
importer itself does not run journey searches.

I also rebuilt the actual `-mmap-compact` and `-mmap-raptor-compact`
images from the pinned sources with the build script. They passed all
288 and 289 enabled Nigiri tests respectively. Reusing the same source
directory with a previously applied option disabled stopped both builds
before they could produce a wrongly labelled image. The two fresh
imports under the 4 GiB cap took 80.9 s each, peaking at 3,626 and
3,637 MiB of anonymous memory. Both matched all 104 logical fields,
the metrics and ten shape files. The cgroup still reached its limit
including the file cache. Served with the standard `-mmap` image,
the `-mmap-compact` import again matched all 440 serial responses
and all 859,605 one-to-all results.

Both loaders passed all 289 enabled tests in this comparison. The extra
test covers true and false ticketing flags and a ticket ID. The first
comparison allocated two destination bitmaps in the fixture. Without them,
the original [pinned loader](https://github.com/motis-project/nigiri/blob/18bf63c29457e78761428c1383bc5abbe78235ae/src/loader/gtfs/ticketing.cc#L125-L145)
crashed on `ticketing_type=1`. I reproduced that with the upstream MOTIS
image using a two-stop feed. The project's [ticketing fix](../data-sources/transit.md#import)
now sizes both bitmaps as each feed loads. All image variants apply it.
The test uses the real loader to allocate them. Verify each new feed,
including its optional fields, on an isolated import before using it.

To reproduce the two independent build options from the main checkout,
use the following commands. Each builds a local image in a separate source
directory. They leave the configured service and daily image unchanged.

```bash
scripts/dev/heavy-lock.sh -- env MOTIS_COMPACT_IMPORT=1 scripts/data/build-transit-motis.sh
scripts/dev/heavy-lock.sh -- env MOTIS_RAPTOR_BY_VIA=1 scripts/data/build-transit-motis.sh
```

Use the `-mmap-compact` tag only for an isolated import. Give both
importers the same input paths, first day, window, shapes and transfer
options, with different output directories. Then serve each result with
the regular `-mmap` tag and run the [same HTTP comparison](#repeating-the-http-comparison).
Keep a separate budget for the largest feed. A feed with many optional
fields will save less.
