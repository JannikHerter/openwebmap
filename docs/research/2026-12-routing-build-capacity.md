# Building a larger routing graph (December 2026)

The [earlier tests](2026-12-routing-build-scale.md) used a 200 MB tile cache per
reader. On a larger graph Valhalla 3.9.3 can exceed that target by several GB.
The [complex turn restriction pass](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/restrictionbuilder.cc#L282-L325)
loads many tiles without asking the default cache to trim them.

## Build options

On a dedicated build host, in its main checkout, with a current `download.sh osm`
result, this stages a full-detail graph for inspection. It replaces any previous
staged build. Keep the usual build settings unless memory or disk is a constraint.

```bash
SWAP=0 VALHALLA_BUILD_THREADS=2 VALHALLA_BUILD_MEMORY=4g \
  VALHALLA_BUILD_HARD_CACHE=1 scripts/data/build-routing.sh
```

- The hard cache [evicts the least recently used tiles on insertion](https://github.com/valhalla/valhalla/blob/3.9.3/src/baldr/graphreader.cc#L343-L376).
  Each reader gets `VALHALLA_BUILD_CACHE_MB` decimal MB (default 200). One oversized tile
  fails the build. The largest finished tile in the trial was 100.10 MB. Allow room for
  active tiles, other allocations and the filesystem cache. The container memory limit
  covers these too. A tight limit can greatly increase disk reads.
- On Btrfs with `btrfs-progs` and `chattr`, optionally add `VALHALLA_BUILD_STORAGE=btrfs-zstd`.
  This enables copy-on-write and zstd only for Valhalla's temporary files and loose
  tiles. The two archives stay outside that directory. A successful build removes the
  loose copy, which the remote upload already skips. The default is `plain`.
- The builder works in `data/valhalla-next.building`. It checks both archives are
  nonempty, verifies country codes and restores the 1 GB serving cache with hard LRU
  disabled before renaming the directory to `data/valhalla-next`. A swap checks the
  ordered input names and countries again. This requires the updated builder on
  the serving host too. `remote-build.sh` sends the swap wrapper only. Keep the
  region definitions in sync on both hosts.

## Matching borders to roads

Different versions of a border road can [survive an Osmium merge](https://docs.osmcode.org/osmium/latest/osmium-merge.html).
Before merging or reusing a merge, the downloader compares PBF replication times.
It warns for an undated source. Check its date before publishing. Only a date
common to all inputs goes into the merge. To replace a merge without that header,
run `FORCE=1 scripts/data/download.sh merge` with the dated country files available.

The default keeps downloading complete country relations from the OSM API. If a
required outline is unavailable, the build stops before tile creation. For
borders from the same snapshot as the roads, set `OSM_BOUNDARY_OVERPASS` for both
`download.sh osm` and `build-routing.sh`. Use `offline` to forbid requests for missing
members, or the HTTPS URL of a historical Overpass interpreter that permits this use.
Keep the ISO codes in `OVERTURE_COUNTRIES` in the same order as `COUNTRY_RELATIONS`.
The [checker](../../scripts/data/complete-boundaries.py) requests only missing ways
and nodes at the merge timestamp, keeps local objects, verifies IDs and coordinates,
and checks that inner and outer rings close separately. It reuses checked borders
for an unchanged PBF and rebuilds the admin database. A missing member or open
outline stops the build. For example, the Dutch extract omits islands in the Caribbean.

## What the 20-country trial established

The trial used one merged PBF from 20 extracts dated 15 December, with elevation,
hierarchy, shortcuts and turn restrictions enabled. A single historical query
supplied 384 missing ways for France and the Netherlands. The checker verified
8,567 ways and 613,536 nodes in total. The public region and limits stayed unchanged.

| Valhalla 3.9.3 build | Soft cache | Hard LRU |
|---|---:|---:|
| Threads / container limit, no swap | 3 / 6 GiB | 2 / 4 GiB |
| Sampled peak anonymous memory during elevation | 5,035 MiB | 1,544 MiB |
| During complex turn restrictions | 5,313 MiB, stopped | 1,409 MiB |
| During validation and binning | — | 1,753 MiB |

The first attempt was stopped under host memory pressure. The completed build
reached the 4 GiB limit including file cache with zero out-of-memory kills. The two
native commands took **5 h 39 min** together, excluding a pause between them.
Local tile construction alone involved **over 15 TB of device reads**. Thread count,
memory limits and host load all changed, so the table cannot isolate the cache's
effect. The largest sampled file total was 102.89 GB before compression, including
the merged input and heights. Budget separately for downloads and the old graph.
In a separate five-country test, a static Btrfs snapshot of the validation files
occupied 3.63 GB plain and 1.19 GB with zstd. The physical disk peak of the
20-country build remains unverified.

The 18.07 GB routing archive and 1.62 GB traffic archive agreed on all 5,813 tile
IDs and edge counts. All 309 required elevation cells were present. The completed
graph passed 94 short drives with elevation and country checks, one per country
and both directions across 37 land borders, after correcting four probe locations.
This tests connectivity. It cannot establish identical route results or complete
support for conditional restrictions. The original builder reported unsupported
time ranges, and [repeat builds can differ](2026-12-routing-build-scale.md#valhalla-393-is-not-deterministic).

A separate five-country test compared three plain builds with two using zstd,
all with the normal cache. All 290 routes selected near affected junctions kept
their geometry and distance across the five builds. In the first pair nine car
or truck costs changed and four bicycle times differed by a second. Running the
enhancement pass eight times per setting on identical input reproduced the
variation in stop-sign flags under both settings.

## Building in map order (23 December)

**Why it read 15 TB.** The build stage goes tile by tile, but `ways.bin`, `edges.bin` and
`edge_shapes.bin` are in the order of the OSM way ids, so each edge of a tile is somewhere else in
files of tens of GB. While they fit into memory that costs nothing. Belgium with 500 MB of memory
(1.3 GB of files, 2 threads) had read 384 GB when it was stopped at about 60 % of the tiles.

`build-routing.sh` now builds with [our patched `valhalla_build_tiles`](../../scripts/data/valhalla-build/README.md),
which numbers the ways in map order first and deletes the large temporary files after their last reader.

**The same graph** (`build.patch` alone; `border-control.patch` changes the shortcuts on
purpose). Belgium, on one GitHub runner, two builds each: the patched graph differs from
upstream's in 49 of 138 tiles, two upstream builds differ in the same 49, in the
[sections known to vary](2026-12-routing-build-scale.md#valhalla-393-is-not-deterministic).
0 of 700 requests are answered differently, also with the patched build limited to 700 MB.
With enough memory it costs no time (334–338 against 337 CPU seconds) and the disk peak falls
from 1.94 to 1.27 GB.

**Germany** (4.9 GB of OSM data, 13.5 GB of temporary files), both on one GitHub runner,
4 threads, limit 2 GB, up to the build stage:

| | Upstream | Patched |
|---|---:|---:|
| Build stage | 738 s | 132 s |
| Read in the build stage | 293 GB | 25 GB |
| `parsenodes`, which now also orders the ways | 317 s | 419 s |
| All stages up to there | 25.7 min | 17.1 min |
| Highest disk use, without the OSM file | 19.2 GB | 14.9 GB |

The rest is parsing the OSM file, which stays as it was. With 3 GB instead of 2, upstream's build
stage read 105 GB (patched 18 GB): how much the patch saves depends on how far the files exceed
the memory. All stages with 3 GB, without elevation, took 23.4 min patched, and the disk peak of
all stages was 21.3 GB upstream (in `validate`) and 14.8 GB patched. Times from different runners
don't compare: the same `parseways` took 1,158 CPU seconds on one and 1,894 on another.

A 50 MB tile cache with 2 threads makes `enhance` load the same tiles over and over (Belgium:
1,240 s instead of 9 s, upstream was no faster). Leave `VALHALLA_BUILD_CACHE_MB` at 200.
