# What limits adding countries (2026-12-09)

Follow-up to `2026-11-cost-reduction.md`. Question: openwebmap.org (netcup VPS Lite 3:
8 vCPU, 16 GB, 320 GB) serves DE + NL + BE + LU. What stops us from adding countries, and
what can shrink it without losing quality?

Measured on the live box on 2026-12-09 (up 4 days since the 2026-12-05 reboot, load 0.1),
unless marked _(estimate)_. Page-cache residency with `scripts/dev/page-cache.py`
(mincore, read-only). Nothing on the box was changed.

## Short answer

The serving stack is not the limit. Real use takes a fraction of the box. On paper it looks
full because the memory limits add up to 14.8 of 16 GB, and they were sized from a
benchmark of uniformly random trips over all four countries. What actually limits growth:

1. **The daily timetable import runs on the box** and peaks at 8.2–8.7 GB against a 9 GB
   cap (`TRANSIT_IMPORT_MEM`). Any country with a sizeable GTFS feed breaks it, and DELFI's
   own growth may break it first.
2. **~2.3 GB of Valhalla's memory was allocator waste**, not data: glibc kept freed memory
   in the worker threads' arenas. Fixed with jemalloc (Finding 1).
3. **The monthly build runs on a home PC** (31 GB RAM, already in swap; disk 90 % full)
   and pushes ~19–27 GB over a 40 Mbit/s uplink. For Europe that would be ~100 GB, 6 h or
   more _(estimate)_.
4. Disk is fine for now (66 of 314 GB). The offline regions (21 GB) grow fastest.

## What the box really uses

| | Limit | In use now | Of which |
|---|---|---|---|
| Valhalla | 9.5 GB | 4.2 GB (peak 6.2) | **3.46 GB anonymous**, of which 3.37 GB transparent huge pages (THP) |
| MOTIS | 2 GB | 0.34 GB (peak 0.4) | |
| geocoder | 1.25 GB | 6 MB (peak 17 MB) | its index pages are charged to other cgroups, see below |
| traffic | 832 MB | 469 MB (peak 832) | 3,491 `memory.max` events (reclaim at the limit), no OOM |
| places | 640 MB | 328 MB (peak 564) | |
| transit | 512 MB | 124 MB (peak 169) | |
| gateway | 128 MB | 62 MB (peak 101) | |
| Box | 16 GB | 5.5 GB used, 10.4 GB available | no swap |

What the services touched in four days (resident in the page cache; nothing was evicted,
since memory was free the whole time):

| Data | On disk | Resident |
|---|---|---|
| Routing tiles (`valhalla_tiles.tar`) | 6.41 GB | **2.27 GB (35 %)**: level 0 59 %, level 1 53 %, level 2 33 % |
| Search index | 5.69 GB | 2.53 GB (44 %), most of it likely from cutting the offline regions |
| Timetable (`transit/live`) | 2.07 GB | 1.32 GB (64 %) |
| Elevation (`valhalla-elevation`) | 2.27 GB | **0** (no `/height` or bike/walk profile since the reboot) |
| Basemap / terrain / offline regions | 8.8 / 1.4 / 20.7 GB | 0.02 / 0 / 0 GB |

The routing residency includes the traffic service's map matching of every feed, so real
users touched even less. Data on disk costs RAM only once a request reads it. More
countries add RAM where people actually route, search and plan, not in proportion to the
extract size.

## Finding 1: Valhalla's anonymous memory is allocator waste

`2026-11-cost-reduction.md` measured 0.5–1 GB anonymous memory with
`thor.clear_reserved_memory`. On the box it is 3.46 GB after four days. Measured on
2026-12-10 with `scripts/bench/` (fix: `hosting.md#valhalla-memory`):

- **14 glibc malloc arenas, not 53** (corrected; the first version of this note counted
  the 64 MB heaps as arenas). glibc maps an arena in heaps of 64 MB; `scripts/bench/
  valhalla-arenas.py` groups them by the arena each heap's header points to. Four arenas of
  12–14 heaps each hold 3.2 GB, ~800 MB each; the other ten are small. `valhalla_service
  … 4` runs 4 workers of each kind (20 threads), and a thread keeps using its arena: memory
  a request frees in the middle of one stays there for that thread's next requests. So the
  arena count is not the cause: `glibc.malloc.arena_max=4` only folds the small arenas
  into the big ones (−0.2 GB after 2 h, below).
- **THP is not the cause either.** On the dev machine the four big arenas were as large
  with only a third of them in huge pages. In a 2 h soak, THP off for Valhalla alone
  (`prctl(PR_SET_THP_DISABLE)`) ended at 1,689 MB against glibc's 1,765 MB.
- **No single request explains it.** The heaviest single requests (60-minute car isochrone,
  Rostock–Freiburg by car, 150 km by bike), 4 at a time on a fresh process, took it to
  160–380 MB. The waste builds up over many requests.
- **What is data:** jemalloc returns freed pages, and with it the process sits at
  ~1.1 GB when idle after 2 h of load. That is what Valhalla holds (graph tile objects,
  caches, per-thread state). The waste on the box was ~2.3 GB of the 3.46.

A second Valhalla next to the live one (same tiles, read-only, `--cpus 4 --memory 5g`),
600 requests in the production mix (the traffic service's map matching from a copy of its
match cache: 20 % of the mix, 70 % of the requests in the live log, but mostly short; the
transit service's trees and matrices; the app's routes with live speeds and alternatives,
bike and walk with elevation, isochrones, `/height`). Memory over 2 h: 10-minute cycles of
2 min at 8 clients, 3 min at 2, 5 min idle.

| Variant | Anonymous MB under load, avg (max) | Idle | Throughput, p95 |
|---|---|---|---|
| glibc (before) | 1,778 (1,891) | 1,752, never lower | |
| THP off | 1,673 (1,789) | 1,650 | ≈ glibc |
| `arena_max=4` | 1,557 (1,712) | 1,533 | ≈ glibc |
| jemalloc | 1,362 (1,588) | 1,218 | p95 at 8 clients 5–8 % worse in most runs |
| **jemalloc + `background_thread:true`** | **1,335 (1,552)** | **1,140** | **as glibc or better** |
| `mmap_threshold=1 MiB` (fixed) | | | −60 % throughput |

Speed in interleaved rounds: glibc, then jemalloc + background thread right after it,
120 s per client count; glibc → jemalloc:

| Round (UTC) | 1 client | 4 clients | 8 clients |
|---|---|---|---|
| 12:44 | 11.9 → 12.8 req/s, p95 325 → 295 ms | 37.3 → 44.8 req/s, 421 → 375 ms | 38.9 → 42.2 req/s, 598 → 564 ms |
| 13:04 | 12.8 → 13.5 req/s, 295 → 294 ms | 41.8 → 45.2 req/s, 371 → 369 ms | 44.6 → 45.2 req/s, 517 → 540 ms |
| 17:23 ¹ | 12.5 → 12.2 req/s, 294 → 321 ms | 40.3 → 32.7 req/s, 372 → 506 ms | 44.5 → 36.9 req/s, 532 → 674 ms |
| 17:36 | 10.1 → 9.6 req/s, 361 → 383 ms | 32.5 → 36.2 req/s, 490 → 462 ms | 33.9 → 38.0 req/s, 657 → 643 ms |
| 17:49 | 11.0 → 10.9 req/s, 321 → 353 ms | 31.2 → 35.6 req/s, 507 → 475 ms | 35.2 → 37.7 req/s, 640 → 662 ms |
| Median change | −1 % req/s, p95 +6 % | +11 %, −6 % | +7 %, +3 % |

¹ The live site got busier during this round: glibc's next run was as slow.

No measurable loss: the changes are inside glibc's own spread between rounds (at 1 client
10.1–12.8 req/s, p95 294–361 ms). The one pattern is the p95 at 1 client, 6–10 % higher
in three of five rounds; at 4 and 8 clients jemalloc is ahead in four of five.

Errors: one car route of the 600 finds no path since 2026-12-10, in every variant (most
likely a closure in the live `traffic.tar`, which the benchmark reads).

The soaks ran one after another on a box that serves the live site, so their latency depends
on the hour; only the interleaved rounds compare speed. 2 h shows the difference but not the
box's four-day state: re-measure the live process once it has run for a few days with
jemalloc (every deploy restarts it). On the dev machine (load ~100 on 12 cores, 29 of 31 GB
swap on 2026-12-09) a benchmark wasn't possible.

Not looked into: the other services' anonymous memory (traffic 596 MB, of it 295 MB THP;
MOTIS 323 / 256; places 326 / 131).

## Finding 2: the hard limits don't divide the page cache the way the docs say

`hosting.md#a-16-gb-box` says a container's limit "also covers the page cache of the files
it reads". The kernel charges a page to the cgroup that first read it. The geocoder cgroup
holds 1.2 MB of file pages while 2.5 GB of its index is resident. Another process read
those pages (rsync on deploy, or the containers cutting offline regions), and when that
cgroup ended they moved to the parent, outside any limit. So the limits protect less than
intended. On the other hand, the kernel's global LRU keeps whatever is hot. For expansion
that means: size the box by what is resident under real use (the table above, re-measured
over a week), not by the sum of limits from the uniform benchmark. Keep hard limits on the
processes that can grow without bound (the Node heaps, MOTIS realtime).

## Finding 3: the daily MOTIS import is the hard ceiling

`journalctl --user -u owm-transit-refresh`: peak 8,218 MiB (12-06), 8,681 (12-07), 8,711
(12-08), against `TRANSIT_IMPORT_MEM=9g` (9,216 MiB). That leaves 0.5 GB, and the box has no
swap. Austria, Switzerland or France would add their timetables to the same import.
Options:

1. **Import elsewhere, every day.** A GitHub Actions runner (public repo: free, 16 GB RAM,
   14 GB disk) fits today's import (8.7 GB, ~3 min, 2.1 GB output) and pushes it to
   `transit/live.next` through a key limited by `rrsync`. The box keeps the swap and its
   health check. Costs: a key in the repo's secrets, and a dependency on GitHub (if it fails,
   yesterday's data stays). Bigger regions will exceed 16 GB: then the hourly build server,
   ~€0.05 per day _(estimate)_.
2. **Stopgap: swap for the import only.** A swap file on the box with `--memory-swap` above
   `--memory` for the import container. The services keep `memswap_limit = mem_limit` and
   don't swap. A slower import at 05:00 UTC, no change in quality.
3. Not helpful: a shorter window (a trip stores a fixed 512-day bitfield).

## Finding 4: most of the monthly upload doesn't need the home PC

`monthly-update.sh` builds everything locally and pushes it. Parts of it are only
downloads or light builds the box could do itself on its 1 Gbit/s line:

| Part | Today | Could be |
|---|---|---|
| Basemap, world-low, terrain (~11 GB) | `pmtiles extract` at home, then upload | the same `pmtiles extract` on the box (`data/bin/pmtiles` is there), into `.incoming-tiles` |
| Search index (5.7 GB) | import at home, then upload | on the box at night: peak RSS 3.8 GB, ~16 GB temporary disk, `nice` (as `build-offline.sh` does) |
| Routing graph (~7 GB) | build at home, then upload | stays off the box (10–12 GB peak); hourly server for bigger regions |

That cuts the upload from ~19–27 GB to ~7 GB today, and for Europe from ~100 GB to the
graph alone (~28 GB) _(estimate)_.

## Finding 5: disk

| On the box | Size | Note |
|---|---|---|
| Offline regions | 20.7 GB | **15 GB of it uncompressed routing tiles** (`*.routing.tar`) |
| Basemap + world-low + terrain + overlays | 11.3 GB | |
| ~~Routing tiles, loose~~ | ~~6.5 GB~~ | `data/valhalla/valhalla_tiles/` next to the tar Valhalla reads: a leftover of the first rsync. Deleted on 2026-12-09: nothing reads it (`hosting.md#deploying`) |
| Routing tiles, tar + traffic.tar | 7.1 GB | |
| Search index | 5.7 GB | |
| `transit/build` | 2.4 GB | the import's working copy (it skips unchanged steps with it): needed |
| Elevation | 2.3 GB | untouched in four days |

- The offline routing tars compress well: zstd -3 on the first 300 MB of
  `nederland.*.routing.tar` gave 128 MB (2.35×). Served compressed and unpacked on the phone
  (Android has gzip built in), the 15 GB would be ~6.5 GB, and downloads would be half as
  big for the same data. That needs an Android change.
- With more countries, the offline regions and the basemap are what grows. Both are static
  files, so a bigger disk is the cheap answer, not a bigger box.

## Rough size of a bigger region _(estimate)_

Scaled by the OSM extract (DE + NL + BE + LU: 7.2 GB of PBF; Geofabrik sizes for the others
from `2026-11-region-expansion.md`, unverified). Central Europe = the four + FR, AT, CH,
DK, CZ, PL ≈ 16.5 GB PBF (2.3×); Europe ≈ 31 GB (4.3×).

| | Now | Central Europe | Europe |
|---|---|---|---|
| Disk, live data | ~60 GB | ~110 GB | ~210 GB (~170 with compressed offline tars) |
| Disk, peak during a monthly swap | ~80 GB | ~160 GB | ~310 GB: too much for 320 GB without the compression and clean-up |
| Process memory (with jemalloc) | ~3–4 GB | ~4–5 GB | ~5–6 GB |
| Page cache | resident set of real use: ~6 GB now | grows with users and where they go, not with area | same |
| Daily transit import | 8.7 GB | well above 9 GB | well above 16 GB |

At today's number of users, a 16 GB box plausibly serves Central Europe once Finding 1 is
fixed and the transit import is off the box. Measure before relying on it.

## Looked at and left (they would cost quality)

Cutting the basemap to z14 (POIs and buildings are z15), polygon tile extracts (less detail
across the border), dropping elevation (bike/walk costing and profiles), Transitous instead
of our own MOTIS (`2026-11-cost-reduction.md`), dropping Valhalla's pedestrian or bicycle
data.

## Open points

1. ~~Measure Finding 1 with a committed Valhalla benchmark~~ (`scripts/bench/`,
   2026-12-10). Deploy the jemalloc image and re-measure the live process's anonymous
   memory once it has run for a few days (every deploy restarts it).
2. Move the daily import off the box (Finding 3), or add swap for it first as a stopgap.
3. `download.sh tiles`/`terrain` and the search import on the box as part of
   `monthly-update.sh` (Finding 4).
4. ~~Delete the leftover loose routing tiles on the box (6.5 GB, disk only).~~ Done
   2026-12-09.
5. Compressed offline routing tars (server and Android).
6. Re-run `scripts/dev/page-cache.py` on the box after a week of normal use, before
   choosing the box size for new countries.
