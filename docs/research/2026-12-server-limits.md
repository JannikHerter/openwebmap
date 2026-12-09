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
2. **~3 GB of Valhalla's memory is allocator waste**, not data.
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
`thor.clear_reserved_memory`. On the box it is 3.46 GB after four days:

- `/proc/<pid>/smaps`: **53 glibc malloc arenas of 64 MB each, every one fully resident and
  backed by huge pages** (53 × 64 MB = 3.4 GB). Valhalla has 20 threads. glibc creates up to
  8 arenas per core when threads contend for a lock and never deletes one, and each arena
  keeps its peak.
- On the box THP is `always` with `khugepaged/max_ptes_none=511` (Debian 13's default).
  glibc frees the top of an arena with `MADV_DONTNEED` but leaves the mapping read-write,
  and khugepaged then turns those empty 2 MB ranges back into zero-filled huge pages. So the
  memory `clear_reserved_memory` frees comes back over hours. The November runs lasted
  minutes, so they couldn't see it.
- On the dev machine (7 h up, other threads' tests): 58 arenas, 3.3 GB, only 1.1 GB of it
  THP. So the arena count is the main cause, and THP makes it worse.
- Smaller, same pattern: traffic 295 MB THP of 596 MB anonymous, MOTIS 256 of 323, places
  131 of 326.

Fix candidates. None is measured yet, and each needs a throughput check, because
`MALLOC_ARENA_MAX=2` cost throughput with 4 parallel clients in November:

| Option | Where | Expected | Risk |
|---|---|---|---|
| `GLIBC_TUNABLES=glibc.malloc.arena_max=8` (or 4) for `valhalla` | compose env, no image change | 3.4 → ~1 GB _(estimate)_ | less throughput if too low |
| THP `madvise`, or keep `always` and set `max_ptes_none` to 0 | the box, at boot (kernel command line or tmpfiles) | stops the refilling for every service | change on the host; restart services afterwards |
| jemalloc via `LD_PRELOAD` | own Valhalla image | returns memory over time by itself | one more image to maintain |

How to measure: a second Valhalla on spare RAM (not the busy dev machine: 23 GB in swap on
2026-12-09) with 4 and 8 parallel clients, throughput and anonymous memory after several
hours of load. The November benchmark scripts (`data/experiments/`, `data/verify/`) are
gone and need rewriting. That is worth doing once and committing (see Open points).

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
| Process memory (after the allocator fix) | ~3–4 GB | ~4–5 GB | ~5–6 GB |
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

1. Measure Finding 1 (arena count, THP) with a committed Valhalla benchmark, then apply
   it on the box and re-measure anonymous memory after a few days.
2. Move the daily import off the box (Finding 3), or add swap for it first as a stopgap.
3. `download.sh tiles`/`terrain` and the search import on the box as part of
   `monthly-update.sh` (Finding 4).
4. ~~Delete the leftover loose routing tiles on the box (6.5 GB, disk only).~~ Done
   2026-12-09.
5. Compressed offline routing tars (server and Android).
6. Re-run `scripts/dev/page-cache.py` on the box after a week of normal use, before
   choosing the box size for new countries.
