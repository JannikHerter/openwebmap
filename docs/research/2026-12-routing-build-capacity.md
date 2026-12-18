# Building a larger routing graph on the same machine (2026-12-16)

The [earlier measurements](2026-12-routing-build-scale.md#disk) put a Europe build at
roughly 240 GB before allowing for the old graph or other jobs. Two options reduce
disk use on the build machine. A third limits memory in the tile readers. All
three keep a single connected graph and leave the serving configuration alone.

Run in the **main checkout**. This leaves a new graph in
`data/valhalla-next` for inspection. It replaces a previous staged build.

```bash
scripts/dev/heavy-lock.sh -- env OSM_KEEP_EXTRACTS=0 VALHALLA_BUILD_STORAGE=btrfs-zstd \
  SWAP=0 bash -c 'scripts/data/download.sh osm && scripts/data/build-routing.sh'
```

For `monthly-update.sh` or `remote-build.sh`, pass
`BUILD_ENV='OSM_KEEP_EXTRACTS=0 VALHALLA_BUILD_STORAGE=btrfs-zstd'`. On other filesystems
use just `OSM_KEEP_EXTRACTS=0`.

* **One merged input.** Country downloads go in `data/osm/.merge`. Completed downloads
  survive an interrupted download or failed merge. Re-run `osm` to resume. After the same
  `osmium merge` in the same order, only the temporary inputs are removed. A fresh copy in
  the usual `data/osm` cache is reused by hard link and stays there. The merge stamp uses
  the oldest input's modification time so a retry can reuse a fresh result without
  extending the normal update interval. `FORCE=1` still refreshes every input. Routing,
  boundaries, overlays, venue outlines and low-emission zones all use the merged file.
  Both storage modes [check the PBF replication times](2026-12-twenty-country-trial.md#roads-from-the-same-day)
  before a merge. `osm` downloads older cached neighbours again if needed.
  If the times still differ, wait for the other extracts to update and retry.
  The `merge` command only checks, so it remains usable offline.
* **Compressed scratch.** On Btrfs with `btrfs-progs` and `chattr`, only
  `valhalla-next/valhalla_tiles/` has copy-on-write and
  [zstd compression](https://btrfs.readthedocs.io/en/latest/Compression.html) enabled by
  this option. [Valhalla 3.9.3](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/util.cc#L620-L665)
  puts its large temporary files there alongside the loose tiles. The image builds the
  usual two tars outside it. A successful build drops the redundant loose tiles, which
  the upload already skipped. The serving instance needs no filesystem changes.
* **Evict old tiles during the build.** Add `VALHALLA_BUILD_HARD_CACHE=1`
  on any filesystem. The default cache can exceed its budget until a caller
  asks it to trim. Valhalla 3.9.3 [reads many tiles without trimming](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/restrictionbuilder.cc#L282-L325)
  when it finalises turn restrictions. With this option the
  [least recently used tiles are evicted on insertion](https://github.com/valhalla/valhalla/blob/3.9.3/src/baldr/graphreader.cc#L343-L376).
  Each reader gets `VALHALLA_BUILD_CACHE_MB` decimal MB. A single tile larger
  than that budget fails the build. In the
  [twenty-country trial](2026-12-twenty-country-trial.md#the-finished-routing-graph)
  the largest local tile took 99.70 MB initially, 91.94 MB after elevation
  and 100.10 MB after validation. Reducing the budget can also increase reads.
  Leave room for tiles still in use, elevation data and other allocations.
  `VALHALLA_BUILD_THREADS` controls parallel work and `VALHALLA_BUILD_MEMORY`
  caps the whole build container including its file cache. The script resets
  both LRU flags and the cache size before marking the graph ready to serve.

The routing build now checks the ordered merge inputs and requires every configured
country code at admin level 2. A neighbour or duplicate polygon can hide a missing
country in a count. For new countries check [Valhalla's admin rules](https://github.com/valhalla/valhalla/blob/3.9.3/lua/admin.lua)
and the resulting [SQLite database](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/adminbuilder.cc).
Only a completed build writes `valhalla-next/region.inputs`. Before a staged
swap, the serving host checks that list against the operator's configuration,
checks both archives and runs the same country check on the received database.
To repeat the country check alone, run
`python3 -I scripts/data/check-coverage.py --admins data/valhalla-next/admins.sqlite`.
The ISO code check verifies that a country polygon exists. Route probes are still
needed to test actual road coverage.

## Checks on real extracts

* **Input, two countries.** Compared the previous downloader with the new option in
  empty directories, replaying the same Geofabrik extracts of
  [Luxembourg](https://download.geofabrik.de/europe/luxembourg.html) and
  [Liechtenstein](https://download.geofabrik.de/europe/liechtenstein.html) through
  native osmium 1.19.1. The input files retained after merging fell from 104.14 to
  52.44 MB (−49.6%). Both `region.osm.pbf` and `region.inputs` were byte-identical.
  An immediate retry worked with downloads disabled. The merge itself still needs both
  inputs and output. A pre-existing country cache still takes space.
* **Graph, Luxembourg.** Used the pinned Valhalla 3.9.3 image in rootless Podman,
  three threads, a 200 MB tile cache per thread, a 1.5 GiB limit and all four elevation
  tiles. Built twice per setting. Every archived tile matched its loose file byte for
  byte (80 checks). All 21 file payloads in `traffic.tar` matched across runs.
  Tar timestamps varied.
  Comparing independent builds with `scripts/bench/valhalla-tiles.py diff` found
  differences in the same six tiles both within and across settings, confined to
  build headers, checksums and the complex turn restrictions that already vary
  [between identical runs](2026-12-routing-build-scale.md#valhalla-393-is-not-deterministic).
* **Routing responses.** `scripts/bench/valhalla-compare.py --pairs 60` found zero
  differences in 730 requests against the plain and compressed builds. This included
  39 identical error responses. Running `build-routing.sh` itself on both settings in
  isolated checkouts and serving the second graph from the archives alone gave another
  549 matching responses (`--pairs 45`, same seed, including 27 matching errors).
  The checks cover routes, alternatives, elevations, wheelchair access, isochrones,
  edge IDs, map matching, locate and matrices. Both scripts accepted the real
  `admins.sqlite` country code LU. The compressed run kept 48.09 MB of archives
  and released 44.08 MB of loose tiles. All 20 tile payloads in the Android
  Luxembourg recipe from `offline-virtual.py` matched the archive.

## Five more countries in one graph

I repeated the experiment on Bosnia and Herzegovina, Croatia, Montenegro,
Serbia and Slovenia, in that input order. These are five of the additional
countries in the [twenty-country example](2026-12-country-capacity.md#inputs-for-a-twenty-country-trial).
This was a separate graph. It excludes the current seven countries.

The [Geofabrik extracts](https://download.geofabrik.de/europe.html) dated
15 December totalled 961,011,338 bytes and passed the publisher's MD5 checks.
I used [osmium getid -r](https://docs.osmcode.org/osmium/latest/osmium-getid.html)
on each of the five local extracts to populate the boundary cache in both
test directories. All five relations and their referenced objects were
present. Check that first when repeating the experiment. Other extracts can
cut off part of a relation, for example the Netherlands. These boundary
files also include nested relations and occupy part of the 428 MB remaining
after releasing the downloads.

| Retained after merging, decimal MB | Keep downloads | Release downloads |
|---|---:|---:|
| Country files and boundary data | 1,389.11 | 428.10 |
| Merged routing input | 961.37 | 961.37 |
| Total | 2,350.48 | 1,389.47 |

Both merged files had SHA-256
`5c34ebe1bc6488e7d91a680bfa206313a7b2ba86e89c798e3fa80cb201dc8d3f`.
The administrative PBF and input stamps also matched, and a second run with
downloads blocked reused the merged file.

I ran the two builds with Valhalla 3.9.3 under rootless Podman, three CPUs,
three threads, a 200 MB tile cache per thread and a **4 GiB cap without
swap**. Both touched the memory limit including file cache, with no kills.
They processed 27,301,684 nodes on routable ways. The first downloaded 50
elevation tiles. The second reused those files with networking disabled.
Both produced the five required country codes, a 781,475,840-byte graph
and a 64,655,360-byte traffic archive. All 678 traffic archive members
matched byte for byte. The two builds logged the same 38 Valhalla and
RTTOPO warnings, including problems parsing time restrictions, reclassifying
ferry connections and handling unusually large elevation differences.

Both servers passed all five city routes and all seven land crossings, each
inside a 1,536 MiB container with one Valhalla worker. All **40 intercity
requests** matched across builds, including all 182,539 height samples.
These were the 20 ordered pairs of capitals by car and truck, from 139 to
848 km, with a 100 m elevation interval. I checked the actual geometry
against the requested endpoints. All endpoints were within 120 m.

The standard `valhalla-compare.py --pairs 12` run around each capital and
four borders added **1,323 matching answers**. Of these, 1,279 succeeded and
44 were matching wheelchair routing errors. The test checks equality and
leaves the errors visible. It does not establish that every requested
journey was possible. The service tests used the upstream allocator and
the freshly built configuration, before applying the public service limits.

### What the random routes missed

I repeated the plain build using the original entry point and the same
elevation files, with no network. All 40 intercity and 1,323 other checks
agreed again. The **graphs themselves differ**. After excluding build IDs,
90 of 677 tiles differed between the first plain and compressed builds.
88 differed between the two plain builds. Most differences were in the
same sections for complex turn restrictions as in the
[earlier study](2026-12-routing-build-scale.md#valhalla-393-is-not-deterministic).

I decoded the [directed edges](https://github.com/valhalla/valhalla/blob/3.9.3/valhalla/baldr/directededge.h#L1260-L1292)
in the three other tiles. Three stop-sign flags and two scores for the
delay when turning differed between builds. I then picked 58 pairs of
points along roads at those junctions, at 55% and 85% of the distance
from the junction along each road. I tested car routing, car and truck
routing with the live speed types at a fixed departure, cycling and walking.
All **290 routes** succeeded. The geometry, distance and directions
matched. Nine car or truck results changed only in routing cost, and four
bicycle trips changed by one second, two in each direction. The other
277 responses matched completely. These deliberately selected trips
measure the effect at the affected junctions. Their ratio tells us
nothing about how often a rider encounters it.

I made two more complete graphs, bringing the total to three plain and
two compressed. Running the same 290 requests on each gave **1,450
successful routes** with the same paths and distances across all five.
Even within one storage setting, two bicycle times varied by a second
at the junction near 16.248353° E, 46.489356° N. This happened for
both settings. The remaining eleven changes near 19.417631° E,
45.250088° N still lined up with the storage choice in these five runs.

The three affected stop signs all lie just across tile boundaries. The
OSM nodes 8342667447, 3700982714 and 4699409111 all carry
`highway=stop` and `direction=forward`. Valhalla 3.9.3
[checks the neighbouring tile](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/graphenhancer.cc#L563-L601)
for temporary information about the sign. It also
[clears temporary fields before storing a tile and shuffles the queue](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/graphenhancer.cc#L1238-L1301).
That makes processing order a possible cause.

To isolate that step, I stopped a fresh build after `-e build` and saved
all 510 level-2 tiles. I restored them for each run, checked every SHA-256,
then ran just `-s enhance -e enhance` with three workers. Eight runs used
plain files and eight used Btrfs compression, in alternating groups of
four. The other 24 work files had the same hashes at the end.

| Stop sign on way | Plain runs with the flag | Compressed runs with the flag |
|---|---:|---:|
| 1435593815 | 5/8 | 5/8 |
| 366118305 | 3/8 | 4/8 |
| 101764515 | 2/8 | 3/8 |

Both storage settings produced both values at all three junctions.
The turn impact on ways 373230484 and 874171947 followed the adjacent
flag exactly (4 without it, 5 with it). Five of the seven distinct
hashes of the entire enhanced tile set appeared under **both** settings.
That reproduces the differences in the enhancer with identical input
and rules out a fixed change in those stop signs from compression. It
doesn't establish the cause of every difference between two builds.

For example, send the following body to `/route` on each private graph.
The first bicycle time was 58.678 s and the second 59.678 s for 153 m.
Repeat with `auto` to compare the cost field.

```json
{
  "locations": [{"lon": 19.417659, "lat": 45.249559}, {"lon": 19.416428, "lat": 45.250196}],
  "costing": "bicycle",
  "directions_options": {"units": "kilometers", "language": "en-US"}
}
```

### Repeating the five-country comparison

For replication, use just these five country rows and the wider box in a
private copy of the [sample configuration](2026-12-country-capacity.md#inputs-for-a-twenty-country-trial).
The following probes can go after `BORDERS` in the same copy of
`check-coverage.py`. They work with `--router`, `--search` and the
[`--countries all` routing benchmark](2026-12-country-capacity.md#testing-geographically-distributed-routing)
before creating any offline regions. These are test inputs, with longitude
first. A rollout would also need checks at borders with other countries.

```python
TRIPS.update({
    "si": ("Ljubljana", (14.50513, 46.05249), (14.5314, 46.0613)),
    "hr": ("Zagreb", (15.9813, 45.80639), (16.002, 45.798)),
    "ba": ("Sarajevo", (18.40961, 43.85621), (18.386, 43.851)),
    "me": ("Podgorica", (19.263, 42.4405), (19.243, 42.431)),
    "rs": ("Београд", (20.45942, 44.81069), (20.436, 44.813)),
})
BORDERS.update({
    ("si", "hr"): ((15.591, 45.905), TRIPS["hr"][1]),
    ("hr", "ba"): ((18.015, 45.157), (17.993, 45.137)),
    ("hr", "rs"): ((18.999, 45.351), (19.231, 45.126)),
    ("hr", "me"): ((18.218, 42.585), (18.533, 42.452)),
    ("ba", "rs"): ((19.339, 44.187), (19.378, 44.19)),
    ("ba", "me"): ((18.343, 42.713), (18.533, 42.452)),
    ("me", "rs"): ((19.75, 43.028), (19.651, 43.39)),
})
```

## When requests spread across the map

The same graph takes more memory when people use distant parts of it.
I tested the five-country graph with the public service limits from
`valhalla-limits.sh`, jemalloc with background threads, four Valhalla
workers, three CPUs and no swap. Both archives were uncompressed. For each
new server I discarded cached pages of the two private files only and
verified that zero pages remained with `scripts/dev/page-cache.py`.

The [Valhalla reader](https://github.com/valhalla/valhalla/blob/3.9.3/valhalla/midgard/sequence.h#L748)
normally lets Linux read ahead. As an experiment I changed just the
[memory access hint](https://man7.org/linux/man-pages/man2/madvise.2.html)
to `POSIX_MADV_RANDOM` for the two archives. I intercepted
`posix_madvise` in the test process and checked `VmFlags` in
`/proc/PID/smaps` on all 16 archive mappings in each run. **This
experiment is outside the release.**

At each limit I started four servers in sequence, normal, random, random,
normal. Four clients sent 200 requests near Zagreb, 200 across the five
capitals, then the same 200 across the capitals again. I used the 13
request kinds from `valhalla.ts requests --total 200 --seed 76` with
`--countries hr` and `--countries all` in the test configuration above.
Time-dependent requests used 23 December at 09:00. All **9,600 HTTP
responses** succeeded and matched the corresponding response in the first
run after sorting JSON object keys.

| Limit, MiB | Peak cgroup, normal → random, MiB | First mixed p95, ms | Repeated mixed p95, ms | Repeated batch, s |
|---:|---:|---:|---:|---:|
| 1,536 | 787 → 563 | 270 → 281 | 178 → 222 | 2.67 → 3.63 |
| 896 | 764 → 567 | 338 → 540 | 387 → 324 | 5.70 → 4.74 |
| 576 | 576 → 570 | 260 → 252 | 240 → 220 | 3.16 → 3.06 |
| 512 | 512 → 512 | 417 → 295 | 402 → 241 | 5.84 → 3.01 |

These are medians of two observations per setting on a shared machine.
With 1,536 MiB, the two archives together had about 144 MiB resident after
the local requests and 383 MiB after the first mixed batch. With the new
hint that fell to 60 and 178 MiB. The trade-off was **23,020 major page
faults** per run, up from 114. At 896 MiB, the first mixed batch took
considerably longer at the 95th percentile.

At 512 MiB, the original had to load previously evicted pages again.
The median [file refault counter](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory)
finished at 1,559,632 with the normal hint and 38,372 with random access.
The two normal runs saw 715 and 1,120 attempts to exceed the limit. The
other two saw zero and five. Both settings filled the available memory.
The result warrants further tests on a larger graph **if** repeated file
eviction is slowing the server. It gives no reason to change read-ahead
on the production host today.

## What to budget

These are static sizes of the same Luxembourg files at three points in the build.
For each snapshot of `valhalla_tiles/`, the test packed two fresh filesystem images
with [`mkfs.btrfs --rootdir`](https://btrfs.readthedocs.io/en/latest/mkfs.btrfs.html)
7.1 (`--compress no` and `--compress zstd:1`). The totals use `bytes_used` from the
superblocks plus both uncompressed tar sizes where present. The live build also showed
encoded extents in `way_nodes.bin` with `filefrag -v`.

| End of stage | Plain (MB) | Compressed (MB) |
|---|---:|---:|
| Build | 168.84 | 46.67 |
| Validate | 187.33 | 57.66 |
| Extract, before loose tile removal | 92.45 | 69.94 |

The largest snapshot shrank from 4.25 to 1.59 times the routing tar (−62.7%).
If this ratio held for the [earlier scenarios](2026-12-routing-build-scale.md#disk),
1.6 times the tar plus one merged PBF and the elevation files would total about
55 GB for the “+ FR DK CZ PL” scenario (previous estimate 112 GB), or 121 GB for
Europe (previously 240 GB).
Allow extra room for the previous graph, existing caches, other jobs and filesystem
reservations. Compression and copy-on-write can change build time and transient disk
usage. Measure the live peak on a larger region before sizing a disk from this table.

The five-country experiment repeated the same filesystem test. To keep the
validation snapshot, the plain run stopped after `validate`, hard-linked the
files and ran `cleanup` separately. The compressed build used the standard
entry point without that extra step.

| End of stage, five-country graph | Plain (MB) | Compressed (MB) |
|---|---:|---:|
| Validate | 3,634.14 | 1,194.91 |
| Extract, before loose tile removal | 1,629.75 | 1,237.60 |

The larger of the two snapshots fell by **66%**. The compressed snapshot
was 1.58 times the routing tar, close to Luxembourg's 1.59. Both tests
measure static snapshots. Neither includes unobserved temporary writes,
the merged input, the old graph or the elevation cache.

For the [twenty-country trial](2026-12-country-capacity.md#inputs-for-a-twenty-country-trial),
the 18.82 GB of OSM downloads project to an 18.34 GB routing tar. Allowing one
25,934,402-byte elevation file for every degree square in its rectangle, even
at sea, gives 32 × 18 files, or 14.94 GB. Using that allowance in both cases
gives about **126 GB** for four times the tar plus the extracts, merged input
and heights, or **63 GB** for 1.6 times the tar plus the merged input and
heights. During the earlier merge both sets of OSM files coexist. That step
needs about 53 GB including the same heights. These figures cover only the
new routing build. Keep separate space for the live graph, traffic, old
downloads, admin files, the rest of the system and transient writes.

The [actual build](2026-12-twenty-country-trial.md#the-finished-routing-graph)
produced an 18.07 GB routing tar, within 2% of the estimate. The elevation
cache used 9.23 GB. The largest observed total before compression, with
the merged file and without the country extracts, was 102.89 GB. The
20-country run confirms the file sizes before compression. The **63 GB**
figure above remains an estimate of compressed disk requirements.
