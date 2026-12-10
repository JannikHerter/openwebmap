# The routing graph build at 5x (2026-12-10)

Follow-up to `2026-12-server-limits.md`. Question: Europe is 36 GB of OSM extracts, 5x the
7.2 GB of DE + NL + BE + LU. What does Valhalla's graph build need (memory, disk, time,
upload), where is its peak, and what lowers it without changing a single route?

Measured on the dev machine (12 cores, 31 GB, shared with ~20 agent threads: load ~55,
RAM in swap), with `ghcr.io/valhalla/valhalla-scripted:3.9.3`, unless marked
_(estimate)_. Timings on that machine are noisy: CPU seconds (the cgroup's `cpu.stat`) are
the number to compare, wall-clock times only between runs back to back.

## Short answer

1. **The peak is the tile cache, not the input.** In the stages after the graph is formed
   (enhance, elevation, validate) every build thread keeps its own cache of tiles,
   `mjolnir.max_cache_size`, Valhalla's default **1 GB per thread**. The anonymous memory
   grows with the threads (Belgium, enhance: 1 thread 0.63 GB, 4: 1.78, 8: 2.8–3.0, 12:
   3.1). Everything else in the peak is file-backed (the build's memory-mapped temporary
   files and the tiles it writes) and is reclaimed under a memory limit.
2. **A 200 MB cache per thread** (build-routing.sh, `VALHALLA_BUILD_CACHE_MB`) cuts that
   part by 40–60 % (Belgium, 8 threads, enhance: 2.8 → 1.8 GB; 50 MB: 1.1 GB) at the same
   CPU time, and the graph is the same: the tiles differ only as much as two runs with the
   same settings do (Valhalla 3.9.3 is not deterministic, below), and **0 of 1,200
   requests** answered differently. The setting applies to the build only; serving keeps
   Valhalla's default.
3. **A memory limit works**: Belgium built under a 1.5 GB cgroup limit (unlimited peak
   1.8 GB, of which 1.1 GB anonymous) without OOM and no slower (236 vs 260 CPU s, 112 vs
   118 s). `VALHALLA_BUILD_MEMORY` sets one; the container now prints its peak, so the next
   monthly build gives the four-country number this note can only estimate.
4. **Pre-filtering the PBF does not pay**: osmium costs as much time as it saves in
   Valhalla's parsing, peaks at 2.3–3.4 GB itself, and a simple tag filter is not lossless
   (Valhalla routes some ways without a `highway` tag).
5. **Nothing in the 6.9 GB can be switched off losslessly** except the bounding circles
   (2.3 %), and those make `/locate` ~35 % faster. 81 % of the graph is directed edges,
   nodes and shapes, which every costing reads.
6. **The upload now travels compressed** (`rsync -z`, zstd): ~2.8 instead of 7.5 GB for the
   routing graph, ~10 instead of ~25 min at 40 Mbit/s _(estimate from the measured ratio)_.
7. **For Europe the limit is disk, not RAM**: the build writes ~4x the finished tar in
   temporary files (Belgium 2.0 GB for a 0.5 GB tar), ~140 GB for Europe _(estimate)_,
   plus ~72 GB of extracts and merged PBF. That fits neither the home machine (~90 GB free)
   nor a CCX33 (240 GB); a Hetzner CPX62 by the hour (16 vCPU, 32 GB, 640 GB, €0.18–0.21/h)
   builds it in ~1 h _(estimate)_.

## How it was measured

`scripts/bench/valhalla-build/run.sh <name> <pbf> <threads> <limit>` runs each stage of
`valhalla_build_tiles` (`-s X -e X`, in the order util.cc runs them) in its own container
with a memory limit (`--memory`, no swap), then `valhalla_build_extract -t`. Inside,
`stage.sh` reads the container's cgroup: `memory.peak` (exact, page cache included), and
every 0.2 s `memory.stat` for the largest anonymous (`anon`) and file-backed (`file`,
`file_mapped`, `file_dirty`) amounts; `cpu.stat`, `io.stat`, `memory.events` (OOM kills)
and the disk the build has written so far. `summary.py` prints one row per stage. The
sampled anon is a lower bound: a stage under a second (all of Luxembourg's) is missed.

Inputs (read-only): Luxembourg (56 MB, 45 MB of tiles, 9 s per build: only good for
identity checks) and Belgium (826 MB, 499 MB of tiles, ~2 min), with the live
`admins.sqlite`, `timezones.sqlite`, `default_speeds.json` and elevation tiles. 21 builds
in all, raw numbers and logs in `~/.t3/projects/openwebmap/data/research/scale-2026-12/routing/`
(not in the repo).

"The same graph" was checked twice:
- `scripts/bench/valhalla-tiles.py diff a.tar b.tar`: tile by tile, byte by byte, except the
  header fields that name the build (dataset_id, build id, date); for differing tiles, which
  section and (with the records decoded) which fields.
- `scripts/bench/valhalla-compare.py <url A> <url B> --bbox ...`: both graphs served by
  Valhalla with the live service settings, the apps' requests sent to both (car with 2
  alternates and live speeds, truck, the four bike profiles and walking with
  `elevation_interval`, wheelchair, isochrones, `trace_attributes` as the traffic service
  and the route details ask it, `/locate`, a matrix), whole JSON answers compared.

### Valhalla 3.9.3 is not deterministic

Two builds with identical input and settings do not give identical tiles. Seen between
such pairs (Luxembourg, Belgium):
- the complex restrictions copied to hierarchy levels 0 and 1 (other via edges for the same
  restriction, in 6 of 20 Luxembourg tiles and 52 of 143 Belgian ones), and unused time
  fields of restrictions without a time (uninitialised bits);
- single flags: `except_destination` of 2–4 access restrictions, one node's
  intersection/type bits, one edge's `deadend` or `stop_sign`.

The likely cause: RestrictionBuilder and the other stages shuffle their tile queue with
`std::random_device` (restrictionbuilder.cc) and read neighbouring tiles that other threads
are rewriting, so the result depends on timing. Every comparison below is therefore
against this noise: a change passes if its tiles differ from the baseline only in these
ways and no request answers differently. Two identical Luxembourg builds answered 366 of
366 requests the same, Belgium at 4 vs 8 threads 470 of 470.

## Where the peak is

Belgium, 4 threads, Valhalla's default cache (`be-j4`), per stage:

| Stage | Wall s | CPU s | Peak MB | Anon MB | File MB | Disk MB |
|---|---:|---:|---:|---:|---:|---:|
| parseways | 29.0 | 103.6 | 1,158 | 246 | 933 | 964 |
| parserelations | 1.3 | 8.9 | 176 | 137 | 15 | 973 |
| parsenodes | 15.6 | 25.6 | 109 | 88 | 17 | 973 |
| constructedges | 1.8 | 1.8 | 466 | 111 | 376 | 1,305 |
| build | 5.3 | 16.9 | 931 | 357 | 573 | 1,827 |
| **enhance** | 4.6 | 18.0 | **2,221** | **1,779** | 423 | 1,827 |
| hierarchy | 5.9 | 5.9 | 1,114 | 587 | 591 | 1,982 |
| shortcuts | 1.5 | 1.5 | 164 | 108 | 61 | 1,991 |
| elevation | 2.7 | 9.7 | 1,938 | 1,290 | 600 | 1,998 |
| restrictions | 5.4 | 6.0 | 1,159 | (missed) | | 1,991 |
| **validate** | 7.4 | 7.4 | **2,209** | **1,705** | 499 | **2,033** |
| extract | 0.5 | 0.5 | 564 | 13 | 499 | 2,577* |

\* the loose tiles and the tar side by side; build-routing.sh's image runs the cleanup
stage (temporary files deleted) before the extract, so its disk peak is validate's.

The file-backed part is the parser's memory-mapped `ways.bin`/`way_nodes.bin` (0.93 GB for
Belgium), the tiles being written, and the page cache of the PBF: reclaimable, and
reclaimed when a limit is set (below).

Anonymous memory of the big stages by threads (Belgium, MB; c1000 = Valhalla's default
1 GB cache, c200 = 200 MB):

| Stage | 1 | 2 | 4 | 8 | 12 |
|---|---:|---:|---:|---:|---:|
| enhance, c1000 | 633 | | 1,779 | 2,791–2,966 | 3,108 |
| enhance, c200 | | 675 | 1,145 | 1,767–1,953 | 2,685 |
| enhance, c50 | | | | 1,075 | |
| validate, c1000 | | | 1,705 | 2,202–2,312 | |
| validate, c200 | | 511 | 923 | 1,645 | |
| elevation (either) | | 613 | 1,042–1,290 | 1,607–1,812 | |
| restrictions (either) | | 599 | 808 | 1,080–1,147 | |
| hierarchy | | 464 (c200) | 475 (c200), 587 | 472 (c200), 587 | 590 |
| build | 240 | 256 | 326–357 | 538–686 | 847–860 |
| parseways | | 238 | 246–249 | 282–290 | |

Per thread: enhance and validate ~180–190 MB with the 200 MB cache, ~320 MB with the
default at Belgium's size (where a thread's cache never fills: the whole graph is 0.5 GB).
On a bigger graph each thread's cache grows to its limit: ~1.05 GB with the default
_(estimate)_. Elevation (~185 MB per thread) and restrictions (~85 MB per thread) don't
follow the cache. Hierarchy is single-threaded.

**The model** (anonymous memory, the cache-bound stages; G = finished tar, t = threads,
c = cache per thread):

    peak ≈ I(G) + t × (min(c, what a thread's tiles add up to) + ~0.05–0.15 GB)

with I(G) the part that grows with the graph (Belgium ~0.3 GB, Luxembourg ~0.1 GB: two
points, too few to say whether it stays small; the parse stage adds ~0.1 GB per GB of PBF
on top of ~0.16, its own peak). Checked against the known ~10–12 GB of
DE + NL + BE + LU with 6 threads and the default cache: 0.3–1 + 6 × 1.15 ≈ 7–8 GB anonymous
plus the file-backed pages of a 6.9 GB graph (Belgium: ~0.45 GB for 0.5 GB of tiles,
~6 GB scaled) ≈ 12–14 GB _(estimate)_: consistent, if I(G) stays around 1 GB.

| _(estimate)_ anonymous peak | default cache (1 GB) | 200 MB cache |
|---|---:|---:|
| DE NL BE LU, 6 threads | ~7–8 GB | ~2–3 GB |
| DE NL BE LU, 12 threads (update-region.sh's default here) | ~13–15 GB | ~3–4 GB |
| Europe, 16 threads | ~19–21 GB | ~5–8 GB (parse ~4 GB; I(G) unmeasured) |

What it does not cover: how I(G), hierarchy and restrictions grow beyond Belgium (they did
not depend on threads or cache). The next monthly build prints the container's peak;
`scripts/bench/valhalla-build/run.sh` on the four-country extract on an hourly server
(~€0.20) would measure it per stage.

## What lowers it without changing the graph

| Lever | Measured | Verdict |
|---|---|---|
| Tile cache 200 MB per thread | Belgium t=8: enhance 2.8 → 1.8 GB, validate 2.2 → 1.6 GB, peak 3.5 → 2.4 GB; CPU 258 vs 266 s (noise); tiles: noise only (`be-j8` vs `be-cache200-j8`); 0 of 1,200 requests differ | **adopted** (build-routing.sh) |
| Tile cache 50 MB | enhance t=8 1.1 GB, CPU 26.3 vs 26.7 s | not adopted: a dense level-2 tile is up to 13 MB, and enhance reads a tile's neighbours too; 50 MB would thrash on Germany's dense tiles _(estimate)_ |
| Fewer threads | anon grows ~0.2–0.3 GB per thread (above), wall time falls (Belgium t=2/4/8: 177/118/79 s) | a trade-off: `VALHALLA_BUILD_THREADS` |
| Memory limit | t=4, c200, limit 1.5 GB (peak without: 1.8): no OOM, 236 vs 260 CPU s, 112 vs 118 s wall; default cache under 2 GB (peak without 2.2): no OOM, 242 CPU s | **available**: `VALHALLA_BUILD_MEMORY` (no default until the four-country peak is known) |
| Pre-filtering the PBF (osmium tags-filter) | Belgium 826 → 170 MB; Valhalla's parse 138 → 99 CPU s (46 → 38 s), osmium 62 CPU s, 9 s, peak 3.4 GB (2.3 GB even for Luxembourg: a bitmap up to the highest node id); Luxembourg's graph lost 2 ways | **rejected**: no time saved, more memory, and not lossless (below) |
| Temporary files elsewhere | they are memory-mapped: a faster disk helps time, not memory; on btrfs no copy-on-write (`chattr +C`, already done) | unchanged |
| Building in stages, freeing files early | ways.bin, way_nodes.bin, nodes.bin, edges.bin and edge_shapes.bin aren't read after the `build` stage (util.cc), but the disk peak is already at its end | not worth a custom pipeline (~10 % of the disk peak) |

Why the pre-filter is not lossless: Valhalla keeps a way that has no `highway` tag when
other tags switch a travel mode on (graph.lua: `service=driveway` without `access`,
`bus:backward`, `cycleway=opposite*`, `oneway:bicycle=no`, ...). Luxembourg's ways
72849923 (`razed:highway=service` + `service=driveway`) and 95025026 (`was:highway=service`
+ `service=driveway`) are routable edges in the normal build and were dropped by
`w/highway w/route=ferry,shuttle_train r/type=connectivity,route,restriction
r/highway=pedestrian`. A filter that keeps everything Valhalla might read would have to
mirror graph.lua; with no time to gain, not worth it.

### The script itself, end to end

The numbers above come from the bench runner (one container per stage). `build-routing.sh
build` itself, as it was before and as it is now, each run once on Luxembourg in a copy of
the data folder (`results/09-e2e-build-routing.log`, `e2e-old.log`, `e2e-new.log`):

- the new one logs "tile cache 200 MB each" and the container's peak (517 MB, 0 OOM kills),
  and its exit code and the two archives are checked as before;
- the tiles differ from the old script's in 6 of 20 tiles, in the ways two identical builds
  differ (above) and no other (`diff-e2e.txt`);
- the `valhalla.json` left for serving is the same but for one value: `mjolnir.concurrency`
  is `"4"` (a string) where it was `4`, because the image merges its settings into the file
  it finds. Valhalla reads both alike, and `max_cache_size` is 1 GB again.

The four countries were not built with it: the first monthly build's log shows its time
and peak against the last one's (24 min, 10–12 GB).

## Build time

CPU seconds per stage are steady on the loaded machine; wall times only between runs back
to back. Belgium, 200 MB cache: 244 CPU s with 2 threads (177 s), 260 with 4 (118 s); 258
with 8 (79 s, default cache). 64 % of the CPU is parsing (parseways alone 104–130 s, lua
per way, parallel); parsenodes (~22 s), hierarchy (~7 s) and restrictions (~7 s) are
single-threaded.

Model: parsing scales with the PBF (Belgium x8.7 for DE + NL + BE + LU, x43 for Europe),
the rest with the graph (x13.8, x70); parallel parts divided by the threads. For the four
countries with 6 threads: parseways 174 s + parsenodes 191 + parserelations 17 + parallel
rest 152 + serial rest 260 ≈ 13 min, against the known ~15 min (24 min with the first
elevation download): **it holds**. Europe on 16 threads ≈ 50 min, on 8 ≈ 60 min _(estimate)_,
~5 CPU hours; the single-threaded parts (parsenodes ~16 min, hierarchy and restrictions
~17 min) set the floor, more cores don't help beyond ~16.

## Disk

The build writes ~4x the finished tar (Luxembourg 4.3x, Belgium 4.1x): ways.bin and
way_nodes.bin (Belgium 0.93 GB), nodes.bin, edges.bin, edge_shapes.bin, the node maps of
the hierarchy and the loose tiles. DE + NL + BE + LU ≈ 28 GB, Europe ≈ 140 GB _(estimates)_,
plus the extracts and the merged region.osm.pbf (2 x the PBF; the build hard-links it) and
the elevation tiles (Europe ~29 GB, `footprint.py`).

| _(estimate)_ build machine disk | DE NL BE LU | + FR DK CZ PL | Europe |
|---|---:|---:|---:|
| graph build (4x tar) | 28 | 67 | 140 |
| extracts + merged PBF | 14 | 34 | 72 |
| elevation tiles | 2.4 | 11 | 29 |
| total | ~45 | ~112 | ~240 |

The home machine (~90 GB free) can't build "+ FR DK CZ PL" or Europe. The cheapest
machine that can: **Hetzner CPX62** by the hour (16 vCPU, 32 GB, 640 GB; €0.18–0.21/h,
`hcloud-build-server.sh`'s default): ~1 h, well under €1 _(estimate)_. A CCX33 (240 GB)
is too small for Europe.

## What the 6.9 GB are made of

`python3 -I scripts/bench/valhalla-tiles.py sections data/valhalla/valhalla_tiles.tar`
(reads each tile's header: Valhalla 3.9's `baldr/graphtileheader.h`), the live graph of
2026-11-20, DE + NL + BE + LU:

| Section | MB | Share | What reads it |
|---|---:|---:|---|
| directed edges (48 B each, 78.7 M) | 3,775 | 54.9 % | every costing, every request |
| edge info | 1,467 | 21.3 % | |
| – shape (encoded polyline) | 727 | 10.6 % | route shapes, map matching, /locate |
| – way id + flags (12 B per record, 39.5 M) | 474 | 6.9 % | way ids (traffic service), speed limits, bike networks |
| – encoded elevation + padding | 140 | 2.0 % | `elevation_interval` (bike and walking routes in the web app) |
| – name references | 125 | 1.8 % | street names, refs |
| nodes (32 B each, 33.0 M) | 1,055 | 15.3 % | every request |
| edge bins (the spatial index, level 2) | 323 | 4.7 % | /locate, every request's snapping |
| bounding circles (3.9's `build_bounding_circles`) | 161 | 2.3 % | snapping (a pre-filter) |
| node transitions | 42 | 0.6 % | the hierarchy (levels 0/1/2) |
| text (names) | 25 | 0.4 % | names |
| access restrictions, signs, turn lanes, complex restrictions, admins | 34 | 0.5 % | trucks, guidance, turn restrictions, countries |

By level: 0: 0.16 GB, 1: 0.63 GB, 2: 6.09 GB (1,327 level-2 tiles). There are no
predicted speeds, no lane connectivity and no extended directed edges in it. The graph is
directed edges, nodes and shapes: 81 % of it is the plain road network that every costing
reads. `traffic.tar` (0.63 GB) is one 8-byte slot per directed edge (78.7 M x 8).

Can a build option turn something off that no costing or feature reads, without changing
a route? Valhalla 3.9.3's options (`valhalla_build_config --help`) for what's in the graph:
`include_driveways` (driveways are where car routes to an address start and end), the
`data_processing` inferences (they change routes), `hierarchy`/`shortcuts` (levels 0/1 are
0.8 GB; long car routes need them), elevation (grades for `use_hills`, and the web app asks
for `elevation_interval`): none of them is lossless. The one that is: 3.9's
`build_bounding_circles` (161 MB, 2.3 %). Without it (Luxembourg): all routes, isochrones,
matrices and trace_attributes the same (366 requests); `/locate verbose` reports
`bounding_circle` 0 (no app reads it). But the circles are a pre-filter for snapping:
without them `/locate` took ~35 % longer (20 points: median 13.6 → 18.2 ms and 9.2 → 12.4
ms in two rounds, A and B alternating) and `trace_attributes` 5–10 % longer. Not worth
2.3 %; kept.

Bolder ideas, not pursued: packing tiles (Valhalla memory-maps the tar and reads the tiles
in place), dropping the shapes of levels 0/1 (they are copies, but Valhalla has no option
and routes are drawn from them).

## The upload

`remote-build.sh` sent the routing directory uncompressed (rsync without `-z`), so a
monthly local build pushes 6.9 GB of tiles and 0.63 GB of `traffic.tar` over the 40 Mbit/s
uplink (~25 min).

How it packs, 48 evenly spaced 4 MiB chunks of the live tar
(CPU time per core on the loaded machine):

| | Size | Speed |
|---|---:|---:|
| zlib -6 (rsync `-z` before 3.2) | 40.2 % | 15 MB/s |
| zstd -1 | 41.6 % | 140 MB/s |
| zstd -3 (rsync `-z` since 3.2) | 40.8 % | 86 MB/s |
| zstd -6 | 39.0 % | 39 MB/s |
| zstd -19 | 34.5 % | 2 MB/s |
| lz4 | 58.7 % | 194 MB/s |
| `traffic.tar`, zstd -3 | 0.2 % | 395 MB/s |

rsync itself, through a local stand-in for ssh (`rsync -a -z --debug=NSTR --stats -e
fake-ssh`, which runs the "remote" rsync locally so the wire bytes are real): it negotiates
`zstd (level 3)`, 210 MB of the tar went over the wire as 85.7 MB (40.9 %) for 3.2 CPU
seconds (both ends); `--compress-choice=zlib` 40.0 % for 15.6 s. A mix of tar, a `.hgt`
elevation tile and `timezones.sqlite` (464 MB) went as 50 %.

So `-z` is now the default for the upload of a local build (`RSYNC_COMPRESS`,
remote-build.sh): ~2.8 GB instead of 7.5 GB, **~10 instead of ~25 min at 40 Mbit/s**
_(estimate from the measured ratio)_, Europe ~14 GB instead of ~38 GB (~50 min instead of
~2 h 10 min). One zstd core does ~65 MB/s, 13x the uplink. Between data centres (a build
host by the hour) it stays off by default: on a 1 Gbit/s link (125 MB/s) one compressing
core would be the slower part.

Storing it packed on the serve host is no option: Valhalla memory-maps the tar and needs
it uncompressed (only the offline regions are served packed, `pack-routing.py`).
