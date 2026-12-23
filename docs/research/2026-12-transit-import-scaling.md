# Public transport for more countries: import and serving memory (2026-12-10)

Follow-up to `2026-12-server-limits.md` (Finding 3). Question: the daily MOTIS import (GitHub
runner: 4 vCPU, 16 GB, `TRANSIT_IMPORT_MEM=13g`) and the `motis` service (openwebmap.org,
16 GB) carry DE + NL + LU today. How do they grow with more countries, what lowers them
without changing a single answer, and when does the runner stop being enough?

Measured on the dev machine (12 cores, 31 GB, shared with ~20 other jobs, load 30–60) with
the feeds of 2026-12-10 and the upstream image `motis:2.11.4` unless marked _(estimate)_.
Each import ran in its own container with a memory limit and no swap, on 4 cores like the
runner. The heap is the cgroup's anonymous memory, sampled every 0.5 s; `memory.peak` also
counts page cache, which the kernel drops at the limit. Timings on this machine vary by
±20 %: compared A/B, repeated. Scripts and raw results:
`data/research/scale-2026-12/transit/` on the dev machine (`bin/imp.sh` one import,
`bin/cmp.sh` two servers + `bench-transit.py direct` + compare, `bin/phases.py` heap per
import phase).

> **Update 2026-12-23:** measured instead of estimated. All of Europe (1,225 feeds) imports
> into the free runner's memory in 13 min with swap: 17.1 GB of heap, `tt.bin` 10.6 GB
> ([data-sources/transit.md](../data-sources/transit.md#import-memory)). So point 4's cloud
> server isn't needed for the memory. The workflow's disk doesn't hold the feeds yet.

## Short answer

1. **The import's peak was a zip artefact.** MOTIS (nigiri) unpacks each file of a zipped
   feed into its heap, the whole `stop_times.txt` at once (DELFI: 4.5 GB of text), while it
   builds the trips from it. From an unpacked folder it maps the files: page cache the kernel
   can drop. In addition, about a fifth of the trips run on none of the 60 imported days, but MOTIS
   reads them anyway and keeps their ids in `tt.bin`. Unpacking (`transit-prepare-feed.py`)
   and leaving those trips out brings DE + NL + LU from **7.79 GB to 4.56 GB of heap** (−41 %).
   It finishes at a 5.06 GB limit, where the zip import is killed. `tt.bin` shrinks from
   1.43 to 1.33 GB. The answers are identical (1,367 of 1,367), and it is just as fast.
2. **The heap peak follows the largest feed; `tt.bin` follows the sum.** LU + NL needs
   the heap of NL alone plus 4 %. DE + NL + LU peaks while DE is read, with nothing before
   it. `tt.bin` of LU + NL is exactly LU's plus NL's. A feed loaded before the largest
   one adds what it keeps: with Switzerland (loaded first, alphabetically) DE's peak rose
   from 4.56 to 5.30 GB, while `tt.bin` grew by CH's 0.76 GB.
3. **More threads, allocator settings, importing in pieces:** no help, see below.
4. **Ten countries** (DE, NL, LU, BE, AT, CH, FR, PL, DK, CZ) fit the runner after this change,
   with room left: ~6–9 GB of heap _(estimate)_. **All of Europe** doesn't
   (~15–25 GB _(estimate)_; Transitous needs a 190 GB server for the world). Next steps
   then: an hourly cloud server for the import, and a nigiri change upstream (below).
5. **Serving** grows with `tt.bin` (the sum of the feeds): MOTIS reads all of it at start,
   then keeps what queries touch as page cache. Ten countries: ~5 GB `tt.bin`, a `motis`
   limit of ~5–6 GB instead of 2 GB _(estimate)_.

## 1. What the import's memory is made of

Heap per import phase (`bin/phases.py`), DE + NL + LU:

| Phase | zip | folder | folder, window |
|---|---|---|---|
| DE: Read Trips (3.4 M trips; 2.8 M with the window) | 3.2 GB | 2.8 GB | 2.8 GB |
| DE: Read Stop Times (71 M rows) | **7.8 GB** | 3.6 GB | 3.0 GB |
| DE: Expand/Write Trips (timetable being built) | 5.2 GB | **5.2 GB** | **4.5 GB** |
| after DE (its timetable) | 1.7 GB | 1.5 GB | 1.4 GB |
| NL: its trips + stop times on top | 4.0 GB | 3.3 GB | 3.0 GB |
| Finalizing (footpaths, lower bounds, write `tt.bin`) | 3.5 GB | 3.3 GB | 3.1 GB |

- `trips.txt` is small on disk, but not in memory: reading DELFI's 294 MB takes the heap
  from ~0.5 to 2.8 GB (nigiri keeps a struct with a dozen vectors per trip, plus hash maps
  from trip ids). With a fifth fewer trips it was no lower in this phase, but every later phase was.
  The 71 M stop times add ~1 GB.
- From a zip, the 4.5 GB text of `stop_times.txt` sits on top of that while it is read.
- Shapes: NL without `with_shapes` needs 0.4 GB less (1.94 → 1.54 GB). That would cost the
  line geometry of every leg, so they stay.

Per feed and together (heap, GB):

| Feeds | zip | folder | folder, window | `tt.bin` (folder / window) |
|---|---|---|---|---|
| LU | 0.13 | 0.08 | | 10.9 MB |
| NL | 2.68 | 1.94 | 1.77 | 305 / 287 MB |
| LU + NL | 2.69 | 2.02 | 1.84 | 316 / 297 MB |
| DE + NL + LU | 7.79 | 5.17 | **4.56** | 1,433 / 1,325 MB |
| CH (2026 + 2027 timetables, no window) | | 3.03 | | 759 MB |
| CH + DE + NL + LU (CH without window) | | | **5.30** | 2,087 MB |

Proof at a limit (exit status): DE + NL + LU at 5.67 GB, zip killed by the kernel after
20 s, folder finished in 72 s. NL at 2.24 GB, zip killed after 6 s, folder done in 13 s. With
the window, DE + NL + LU finished at 5.06 GB in 66 s, and with CH added at 5.80 GB in
124 s. At 11 GB: 109 s (zip), 98 s (folder),
63 s (window). The window variant also reads 17 % fewer stop times.

## 2. What lowers it, and what doesn't

| Tried | Result |
|---|---|
| Import from an unpacked folder instead of the zip | **−34 %** (7.79 → 5.17 GB), identical answers. Adopted |
| Leave out trips with no day in the window (± 7 days) | **another −12 %** (→ 4.56 GB), `tt.bin` −7 %, identical answers. Adopted |
| 2 / 4 / 8 cores (`--cpuset-cpus`) | 1.94 / 1.94 / 1.97 GB (NL): no effect |
| `MIMALLOC_PURGE_DELAY=0` (the release binary links mimalloc) | −4 % in three pairs (1.86–1.92 vs 1.94–1.97 GB): not worth a setting |
| Dropping shapes | −0.4 GB for NL, but loses the leg geometry: not done |
| Dropping columns MOTIS doesn't read | Pointless from a folder: the text is page cache, not heap |
| Importing in pieces | Not possible without loss: nigiri builds one timetable from all feeds (cross-border trips are merged across feeds, `merge_dupes_inter_src`), and two MOTIS instances couldn't plan across a border |
| Shorter `num_days` | `tt.bin` keeps a 512-day bit set per trip (`transit.md#memory`). The window filter is what makes fewer days pay: it removes whole trips |

How "identical" was checked: two MOTIS servers (patched image, as on the box) on the two
imports, the same queries to both (`scripts/data/bench-transit.py direct`): stop-to-stop
plans from stops drawn with a fixed seed from each feed's `stops.txt`, departures at those
stops, the trip of each first itinerary, plans across feeds. Compared with `compare
--ignore-source`: only `source` (the GTFS file and line numbers of a trip, a debug field no
client reads) differs. Zip vs folder: 403 answers for DE + NL + LU, 248 for LU + NL, 120 for
LU, 117 for NL. Folder vs window: 1,367 for DE + NL + LU (480 plans, 450 departures, 437
trips) and 117 for NL. Each server also answered the same set twice with the same result. Speed, two
rounds A B A B: plan p50 347 / 326 ms, then 410 / 476 ms (folder / window), noise in both
directions.

What the change costs: unpacking takes 68 s for DE (single-threaded Python, 381 MB RSS) and
55–70 s for NL, and the import got faster by about as much. It needs ~7 GB of disk during
the import (the runner has ~84 GB free; the box ~220 GB). The folders are deleted afterwards.

## 3. Serving

The patched `motis` (box image) on each import, without realtime, cgroup after start and
after the comparison queries:

| Import | heap after start | heap after queries | page cache after start |
|---|---|---|---|
| LU | 24 MB | 158 MB | 35 MB |
| NL | 28 MB | 168–209 MB | 291 MB (= `tt.bin`) |
| LU + NL | 30 MB | 217–231 MB | 301 MB |
| DE + NL + LU | 124 MB | 322–413 MB | 1,375 MB (= `tt.bin`) |

- MOTIS reads all of `tt.bin` at start (its page cache is charged to the container right
  away), the kernel can drop it again (patched image: copy-on-write mapping, `transit.md#memory`).
- What queries keep hot: after squeezing the container's page cache out (a limit just
  above its heap, then back), 150 random stop-to-stop plans across DE + NL + LU brought
  86 % of `tt.bin` back. Random country-wide pairs are a worst case. Real use on the box:
  1.32 of 2.07 GB of `transit/live` resident after four days (`2026-12-server-limits.md`), and
  full speed with a 1.5 GB limit (`transit.md#memory`). (A later squeeze test on this
  machine gave 13 %: the busy host had reclaimed the pages again, so that one doesn't count.)
- So serving needs about `tt.bin` + 0.5–1 GB of heap (more with realtime), and `tt.bin` grows with the
  **sum** of the feeds.

## 4. Ten countries, all of Europe

Feed sizes from the central directories of the zips Transitous serves (`api.transitous.org/gtfs/`,
read with HTTP range requests, a few KB each; their copies are post-processed, e.g. DELFI
without shapes):

| Country | Feeds | `stop_times.txt` | Note |
|---|---|---|---|
| DE (ours) | 1 | 4.45 GB, 71 M rows | measured |
| NL (ours) | 1 | 1.21 GB, 20 M rows | measured |
| LU (ours) | 1 | 0.04 GB | measured |
| CH | 2 (2026 + 2027 timetable) | 3.64 GB | SBB |
| AT | 20 (regions, 2026 + 2027) | 3.36 GB | + 4.4 GB of shapes |
| BE | 4 (De Lijn, TEC, STIB, SNCB) | 2.20 GB | need registration (`transit.md`) |
| CZ | 8 | 0.52 GB | |
| DK | 1 | 0.21 GB | |
| PL | 153 | ~1.2 GB _(estimate)_ | only the biggest feed read |
| FR | 530 | ~7 GB _(estimate)_ | only Île-de-France read (1.09 GB) |
| **Ten countries** | | **~24 GB, ~380 M rows** _(estimate)_ | today 5.7 GB, 92 M |

Model (from the measurements above; folder + window):

- `tt.bin` ≈ 17 bytes per stop time kept (DE + NL + LU: 1.33 GB for 77 M rows). The window
  keeps 83 % (DE) to 88 % (NL) of a feed that covers one timetable year, about half of one
  published as two years (CH, AT).
- Import heap ≈ the larger of two phases. **Loading:** the largest feed's own peak (DE:
  4.5 GB) plus what the feeds loaded before it keep, about their `tt.bin` (CH: 0.76 GB of
  `tt.bin`, +0.74 GB on DE's peak). **Finalizing:** 3.1 GB for 1.33 GB of `tt.bin`,
  3.5 GB for 2.09 GB with CH, so +0.5 GB of heap per GB of `tt.bin` added. Two points
  only: for the projection below the upper end assumes 1.7× `tt.bin` (the ratio with CH).
- Switzerland on its own (both years, no window: CH publishes 2026 and 2027 as two
  feeds) peaks at 3.03 GB, 40 s, while reading its trips. Feeds that cover two timetable
  years should be windowed like ours: about half their trips run outside the 60 days.
- Ten countries by that model: AT, BE, CH and CZ load before DE (~1.6 GB of `tt.bin`
  _(estimate)_), so DE's peak becomes ~6 GB. Finalizing with ~5 GB of `tt.bin`: 3.5 +
  0.5 × 2.9 ≈ 5 GB, at most 1.7 × 5 ≈ 8.5 GB. Europe: `tt.bin` 10–14 GB gives 7–24 GB
  for Finalizing and ~15 GB for loading (all of it before the last big feed).

| | Today | Ten countries _(estimate)_ | Europe _(estimate)_ |
|---|---|---|---|
| Stop times after the window | 77 M | ~280 M | ~600–800 M |
| `tt.bin` | 1.33 GB | ~5 GB | ~10–14 GB |
| Import heap | 4.6 GB (7.8 before) | ~6–9 GB | ~15–25 GB |
| Runner (13 GB limit) | fits | fits | **no** |
| `motis` serving | 2 GB limit | ~5–6 GB | ~12–15 GB: more than the box can spare |

Sanity check against Transitous (worldwide MOTIS 2.11.4, `api.transitous.org/gtfs/data/`,
2026-12-09): 2,337 feeds, 33 M trips, 7 M stops, 395 days. `tt.bin` 19.6 GB, shapes
12.1 GB, `tt` import step 25 min. It runs on a server with 190 GB of RAM (their wiki,
"Hardware Resources"). European feeds are 8.7 of their 12 GB of zips, so a Europe-only
`tt.bin` of 10–14 GB is plausible. Two more limits from their numbers: a 14 GB file needs a box
larger than 16 GB to serve at speed. nigiri addresses at most 2²³ = 8.4 M stops
(`footpath::kMaxTarget`; Transitous uses 83 % of it, we use 7 %).

**When the runner is outgrown** (a heap above ~11 GB in the workflow log, which leaves
the page cache 2 GB; by the model, somewhere between ten countries and Europe, FR being the
biggest step): the import goes to an hourly cloud server
with 32 GB (`hcloud-build-server.sh`, the same three steps as the workflow, the same
upload key). That is a few cents a day _(estimate)_, and the serve host still needs a bigger
box for Europe. Before that, the cheapest lever is upstream: nigiri's per-trip struct while
loading (~2.3 GB of heap for DELFI's `trips.txt`) and its finalize step. Either is a change to
nigiri; an image we build ourselves would also have to run on the runner. Not done here.

## Changes made

- `scripts/data/transit-prepare-feed.py` (new, with `scripts/data/test/transit-prepare-feed.test.ts`):
  unpacks a feed into a folder, leaves out trips (and their stop times and frequencies)
  with no day in the window ± 7 days, classes long-distance trains coded as plain rail (the
  former `classify_routes`). It copies the rows it keeps byte for byte.
- `scripts/data/import-transit.sh`: imports from `data/transit/build/feeds/<id>/`
  (`TRANSIT_FEED_WINDOW=0` keeps every trip), deletes the folders after a successful
  build, and prints the import's heap peak next to `memory.peak`.
- `scripts/data/bench-transit.py direct` and `compare --ignore-source`: the check above.
- Docs: `data-sources/transit.md#import-memory`, `hosting.md`, the workflow's comment.

## Open points

1. Measure the first runs on GitHub Actions: the workflow log now prints the heap.
2. Before adding a big country: unpack its feed and run `bin/imp.sh` with the others, as
   in the table above, and compare with the model.
3. nigiri upstream: a smaller per-trip loading struct (or streaming stop times into it)
   would lower the peak for every MOTIS user. Worth an issue with these numbers.
