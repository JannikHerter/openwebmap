# A private build for twenty countries

The [capacity estimate](2026-12-country-capacity.md#how-much-disk-to-allow)
uses download sizes to predict how much space an expansion will need. This
test builds the large files to see where the estimate is accurate and where
it misses costs. The live region stays at seven countries.

The trial adds France, Monaco, Denmark, Czechia, Poland, Andorra, Bosnia
and Herzegovina, Croatia, Hungary, Montenegro, Serbia, Slovakia and Slovenia.
The [country rows and source names](2026-12-country-capacity.md#inputs-for-a-twenty-country-trial)
describe the inputs. All twenty use a single map rectangle from 7° W to
24.2° E and 41.2° N to 58.1° N. This covers the European extracts, including
Corsica. A country's overseas territories can lie outside this area.

The tests used private files on a shared Linux development machine. Each
memory limit below applies to the specified process group. Other services
can compete for the same filesystem cache. Elapsed times include contention
with other jobs. A successful build tests whether we can prepare the data.
It takes separate measurements to show how quickly the machine can serve it.

## Map and terrain

On 16 December, PMTiles 1.31.2 extracted the full rectangle from
[Protomaps](https://docs.protomaps.com/basemaps/downloads) build
`20261216.pmtiles`, schema 4.15.2, and the
[Mapterhorn](https://mapterhorn.com/data-access/) planet archive.
Both ran with two download threads, one after the other, under a
1,664 MiB limit, no swap and a 75% CPU quota. This part ran alongside
the search import.

| Archive | Zoom levels | Dry run, GB | Actual bytes | Addressed tiles | Directory entries | Peak RSS, MiB |
|---|---|---:|---:|---:|---:|---:|
| Basemap | 0–15 | 28 | 28,321,459,342 | 9,131,664 | 6,397,038 | 722 |
| Terrain | 0–12 | 7.2 | 7,207,064,532 | 135,211 | 102,486 | 67 |

Together these files took **35.53 GB**, within 1% of the dry runs.
The downloads took 24 min 50 s and 6 min 7 s. Both archives passed
`pmtiles verify` and the bounds, zoom, type and length checks in
`scripts/data/check-coverage.py`. I read one full-detail tile from
each archive at each capital. All 20 vector tiles contained the road
and building layer names and all 20 terrain tiles had the expected
WebP signature and length. These are sample checks. They do not prove
every building or height in the region is present.

The two extracts can be reproduced in a scratch directory with enough
space and the PMTiles CLI on the path. The terrain URL changes over time.

```bash
bbox=-7.0,41.2,24.2,58.1
pmtiles extract https://build.protomaps.com/20261216.pmtiles basemap.pmtiles \
  --bbox="$bbox" --download-threads=2
pmtiles extract https://download.mapterhorn.com/planet.pmtiles terrain.pmtiles \
  --bbox="$bbox" --maxzoom=12 --download-threads=2
pmtiles verify basemap.pmtiles
pmtiles verify terrain.pmtiles
```

### Road shields

The first full run produced 2,589,773 tiles with 626,103,937 bytes of
gzipped vector data. SQLite's integrity check passed. Conversion to PMTiles
also succeeded. Then `pmtiles verify` rejected the output because its
initial zoom, 6, was outside the populated range of 7–15.
The style allows shields at zoom 6. This map happened to have none
there. The builder used to record the style's starting zoom unconditionally.
It now derives the advertised zooms from the output tiles. Neither the
style nor the input zoom range changes.

The revised build processed the full 28.32 GB basemap with three workers
under the normal 1,984 MiB limit for that thread count and no swap.
The Node process peaked at **532 MiB RSS** and ran for 15 min 16 s.
Conversion took a further 26 s and peaked at 663 MiB RSS. The whole
group, including the filesystem cache, reached the memory limit and
recorded zero out-of-memory kills. The **630,307,299-byte** archive passed
`pmtiles verify` and the [coverage check](../../scripts/data/check-coverage.py).
Its centre zoom and minimum zoom are both 7. The maximum remains 15.

For comparison I extracted 0.18° × 0.18° areas from the very same basemap
at the 20 capitals and five borders. I ran the original builder on each
small input. At zooms 7–15, out of 15,831 addresses, the same 8,691
produced a shield tile. All 3,816,040 bytes of compressed tile payload
were identical. In this test the complete input ran under the same limit
as the small comparisons.

On the full input with three workers, the original builder reached the
1,984 MiB limit and the kernel killed it inside its test cgroup. The last
progress line showed 86,212 of 6,397,013 directory entries processed.
The old builder copied the list of jobs into the worker threads up front.
The new one sends another batch when the writer has accepted the last one.

I gave the original builder 3,072 MiB for a complete comparison on the same
map. It finished in 8 min 56 s and peaked at **2,475 MiB RSS**. The first
streaming run took 11 min 30 s at 520 MiB RSS and the one with corrected
zoom metadata took 15 min 16 s at 532 MiB. These runs happened at different
times with different contention and file-cache budgets. The streaming
versions also used more CPU time, 2,161 and 2,673 seconds against 1,809.

All three runs produced **the same 2,589,773 tiles**, including the exact
compressed bytes at every coordinate. I sorted the MBTiles rows by zoom,
column and TMS row, hashed those three integers and the tile length as four
little-endian unsigned 32-bit values followed by the tile bytes, and got
SHA-256 `2088c4b8b0e3b490c9898c926b220bcd6e2e77310e9682b0e5bbedcfb805b329`
each time. Only `minzoom`, `center` and the layer zooms in `json` changed
in the metadata. All builders reported 102 road features outside the
country rules, so identical files still leave those roads to check when
adding country-specific shield styles.

## Search

The 18 [Photon files](https://download1.graphhopper.com/public/europe/)
totalled 7,521,786,174 bytes. France and Monaco share a file, as do
Switzerland and Liechtenstein. I checked the length of each compressed
file, recorded its SHA-256 digest and streamed the files through Zstandard
in the order of the country list. The resulting index recorded 13 December
as its data date.

The first build used the dumps alone. I ran the release geocoder with the
normal extra tags, languages `de,nl,en,fr`, three parser threads and
`--mem-mb 1280`. That last argument sizes the sort and indexing buffers.
The whole import, including decompression, shared four logical CPUs and
a **3,584 MiB limit with no swap**. A first attempt stopped during the
import. I started again with an empty index and temporary directory.
The measurements below are from the complete run.

- Reading 96,456,552 lines found 26,193,702 named places and 74,613,455
  house numbers. The normal parser skipped 22,313 unnamed records without
  a street and reported zero bad lines.
- Grouping produced 18,089,387 documents, including 6,411,899 streets.
  The index contains 97,705,665 reverse points. The per-country counts
  add up to the exact document and house totals. The presence and shrink
  checks passed against the five-country index.
- The import took 1 h 46 min 17 s, used 3,390 MiB peak process RSS and
  reached the memory limit including cache, with no out-of-memory events.
  The highest sampled anonymous memory was 2,677 MiB. Sampling the output
  and temporary files together every 0.75 s found a peak of 11.70 GB,
  excluding the compressed input.
- The final index took **7,398,021,010 bytes**. Even before adding address
  registers, that is 20% above the 6.16 GB estimate based on scaling the
  original four countries by dump size. A fixed number of bytes per GB
  of input is a rough guide. An importer can group a street's house
  numbers together much more cheaply than an equal number of distinct
  named places.

### Looking up places in the expanded index

I ran the old release binary on the new index with three CPUs, four
workers, 3,072 MiB of memory and a 10 s search deadline to collect
reference answers. I repeated the test in old, new, new, old order at
the production **1,280 MiB limit and 1,500 ms deadline** with the same
CPU and worker counts. Swap was disabled. Before each run I evicted the
private index files with `POSIX_FADV_DONTNEED` and checked that none of
their pages were resident. Each run started with forward and reverse
lookups in every capital, then used four simultaneous clients.

| Workload, no address registers | HTTP requests per run | Old p95, ms | New p95, ms |
|---|---:|---:|---:|
| Germany | 263 | 26.9, 37.0 | 36.4, 35.1 |
| All twenty countries | 5,243 | 24.2, 28.4 | 27.2, 27.8 |
| Same requests again | 5,243 | 21.2, 15.5 | 20.0, 20.5 |

For each country the distributed sample included 48 place names and
48 addresses from the dumps, a reverse lookup at each of those points,
and 24 random points around the capital. The other 923 requests used
three- or seven-character prefixes. The four search languages alternated.
Half of the unshortened searches included a location, and one third a
bounding box. The names and addresses came from a fixed-seed reservoir
sample of records in the rectangle, including a separate pass over
Liechtenstein and Monaco records in their shared dumps.

All 40 capital checks passed on every run. **All 42,996 HTTP status and
body comparisons matched** the reference. The highest peak for the new
binary, including filesystem cache, was 1,161 MiB. No request reached
1,500 ms. The two versions used the same index, so this tests serving
under memory pressure. It does not show whether adding countries makes
an ambiguous search harder. In each distributed batch the same 68 random
points and seven house searches returned no features in every run.

### Offline neighbourhoods

I cut a 0.06° square centred on each capital's first probe, plus two
larger rectangles crossing Germany–Poland (`14.465,52.29,14.61,52.41`)
and Switzerland–Austria–Liechtenstein (`9.438,47.139,9.76,47.386`).
The [old and new cutters](2026-12-country-capacity.md#offline-search)
read the same expanded index with a 2,304 MiB memory limit and no swap.
I alternated which version ran first and evicted the private index
between cuts. At most 8 KiB remained resident before any run.

| 22 cuts | Original | With the grid |
|---|---:|---:|
| Median time, seconds | 46.30 | 0.67 |
| Total time, seconds | 1,060.10 | 16.47 |
| Total CPU time, seconds | 726.69 | 13.06 |
| Median peak RSS, MiB | 1,867 | 43 |
| Highest peak RSS, MiB | 2,153 | 80 |
| Total filesystem input reported by GNU time, GB | 47.47 | 0.45 |

**All 22 pairs were byte-identical** across 64,684,032 bytes of SQLite
output per version. Every file passed `PRAGMA integrity_check`. For a
small region the old cost is dominated by reading the rest of the world.
The speedup depends on the cut. In a larger region both versions still
have to process and write all of its local data.

### Converting the address registers

On 17 December I replayed all twelve [official registers](../data-sources/addresses.md)
already used by the project. These are additions to the original seven
countries' coverage. The trial assumes no new register for the other
thirteen. The downloads and extracted lookup tables totalled 753 MB.
The [Austrian source](../data-sources/addresses.md) was the 1 October
2026 release. I checked the date in the ZIP against all ten web and Android
notices. Both versions ran with the corrected date check from `e892086a`.

The original converter held a set of every distinct address until it
finished a register. On North Rhine-Westphalia, with 4,457,393 records,
it ran out of JavaScript heap under a 3 GiB limit with Node's automatic
heap sizing. The production setting of 2,560 MiB of old space worked.
The new converter puts exactly the same keys into a private SQLite index.
The first entry for a key still wins, and output stays in source order.

| North Rhine-Westphalia, cached source | Group limit, MiB | V8 old space, MiB | Peak process RSS, MiB | Seconds |
|---|---:|---:|---:|---:|
| In-memory set | 3,072 | 2,560 | 1,925 | 17.46 |
| Temporary index | 3,072 | 2,560 | 260 | 18.45 |
| Temporary index | 768 | 512 | 166 | 18.47 |

With four CPU cores available and swap disabled, the new converter
finished all twelve in sequence in 104.48 s under the production limit
and 104.56 s at 768 MiB. The largest process RSS in those runs was 325
and 196 MiB respectively. **Both output sets matched all 20,021,489
rows byte for byte**, totalling 2,859,307,328 bytes per run. These are
addresses before comparing with OSM. Many already exist in the index.

There is a disk cost. Sampling open temporary files every 140 ms found a
maximum of 146.15 MB in the address directory. The file is unlinked while
open, so `du` misses it. The sum of GNU time's filesystem output counts
for the converter processes was equivalent to 4.18 GB under the production
limit and 6.01 GB under the smaller limit. This includes the output files
and writes to the temporary database. It measures I/O, not extra disk
capacity needed at once. Flanders alone accounted for 2.71 GB at the
smaller limit. The group reached 768 MiB including file cache, with no
out-of-memory kills. Leave the production limit in place.

### Finding extra places without duplicates

The [Overture import](../data-sources/overture-places.md) looks up nearby
OSM features to avoid adding the same place twice. Two checks failed
when I extended the test area.

- In northern Denmark, at 57.68° N, two records 197 m apart fell two
  grid columns apart. A fixed longitude step gets narrower towards the
  poles. The query now chooses its step at the highest absolute latitude
  in the box, with room for an OSM neighbour just outside it. The final
  comparison still applies the original distance and similarity rules.
- In Serbia, stripping all letters outside the Latin alphabet left
  `Пекара 1` and `Апотека 1` with the same name, `1`. The bakery and
  pharmacy now remain distinct. Identical Cyrillic names also survive
  normalization so that a duplicate already in OSM can be recognized.

The old query also stored nine copies of each candidate with its full
list of words. The new one stores one and computes the eight neighbouring
cell addresses during the join. I separated this change from the two
corrections above by applying both corrections on each side of the
comparison. On a synthetic set of 9,200 candidates, DuckDB 2.0.1 with
one thread and a 200 MB memory budget produced the same 3,551 places.
The map file, search file and per-source counts were byte-identical.
The database after a checkpoint went from 5.78 to 4.73 MB. This small
input checks the result, with little pressure on temporary disk.

I then used the [Overture Places](https://docs.overturemaps.org/guides/places/)
release `2026-12-16.0` for the whole rectangle. I first saved the fields
used by the SQL query for the 9,279,524 records that passed its initial
country, location, confidence, opening status, name and taxonomy filters.
The 854,846,116-byte Parquet file let me use the regular
[`OVERTURE_PLACES` input](../../scripts/data/build-overture.sh) locally.
There was one network pass. The local query kept the normal category,
licence and duplicate checks across the full region. Splitting it by
country before counting how common a word is would change those checks.

| Selection | Records |
|---|---:|
| Named OSM places for comparison | 5,639,076 |
| Overture candidates after category and source checks | 4,857,896 |
| Matched to an OSM place | 1,784,460 |
| Further duplicates within Overture | 11,754 |
| Kept for the map and search | **3,061,682** |

All twenty countries contributed records. Of the retained places,
1,694,694 are in the original seven and 1,366,988 in the additional
thirteen. This is the importer's decision given these names, categories
and distances. It does not show that every business is open or that every
match was correct. The map input took 583,965,426 bytes and the search
input 1,248,242,960 bytes. Each search record had one place with an
Overture ID and one of the configured country codes.

Both steps used a 4 GiB limit with no swap and a 2,400 MB DuckDB setting.
Fetching the candidates with two threads took 8 min 16 s at 2,672 MiB
peak process RSS. Filtering and exporting from OSM, then comparing with
three DuckDB threads, took 17 min 4 s at 2,531 MiB peak process RSS.
DuckDB used the disk to stay within memory. A sample during the query
found 5.9 GiB of spill files in addition to the database and inputs.

## The road graph

The twenty [Geofabrik extracts](https://download.geofabrik.de/europe.html)
totalled 18,815,331,486 bytes. Each matched the publisher's checksum for
15 December and recorded the same replication time, **21:21:14 UTC**.
I used Osmium 1.19.1, the merge from `scripts/data/download.sh` and
`OSM_KEEP_EXTRACTS=0` inside a separate directory. All roads went into
a single 19,452,879,068-byte PBF. Merging took 11 min 18 s and the
peak RSS was 1,588 MiB. I retained separate test inputs to check the
result. Disk readings for this trial therefore include extra test files.

### Roads from the same day

On an expansion, a cached file from yesterday and a new one from today
can both count as fresh. [Osmium's merge](https://docs.osmcode.org/osmium/latest/osmium-merge.html)
keeps different versions of a shared border object. That risks sending
both versions of the same road to the router.

The new check reads the [replication times in the PBF headers](https://docs.osmcode.org/osmium/latest/osmium-fileinfo.html)
before merging. The `osm` command tries each older cached neighbour once
more. If the reported times still differ, the old merge stays in place.
The `merge` command stays offline and reports the mismatch immediately.
Try `osm` again after the publisher has updated all the extracts. A source
with no timestamp produces a warning and needs a manual date check.

I checked all twenty headers. I also ran the new merge command on the
Liechtenstein, Monaco and Andorra files. The decoded objects matched the
original merge byte for byte. Changing just Monaco's timestamp to the
previous day stopped the command and left the SHA-256 hashes of both the
previous graph input and its input list unchanged.

### Keeping the merge order for map layers

The [overlay and transit map builds](../data-sources/map-layers.md)
used to sort all the filtered objects in RAM and then merge a single
file. The [filter](https://docs.osmcode.org/osmium/latest/osmium-tags-filter.html)
preserves the original merge order. The new builder checks that order
in a streaming pass and retains the sort for unordered input.

I renumbered a three-country copy to keep the test small, made two
overlapping extracts and merged them like normal country files. The
extracts shared 349,449 objects. The merge contained 979,008 distinct
objects. All 77,092 objects in the overlays and all 23,375 in the
transit layer matched the original sort and merge byte for byte in
[OPL](https://osmcode.org/opl-file-format/) format. An intentionally
unsorted two-node extract took the fallback and came out in order.

The [public transport layer](../data-sources/map-layers.md) also uses
SQLite to group the ways by the lines on them. On the small merged test
area all 758 line features and four stops matched the previous builder byte
for byte. A constructed case with 14,000 ways covered all four groups,
including ferries. All 21,157 chains produced the same output. Assembly
took 0.60 s, up from 0.39 s. These tests check ordering and precision.
The input sizes are too small to estimate memory at national scale.

### Completing the borders

The [extracts](https://download.geofabrik.de/technical.html) can include
a country relation without all its boundary ways. I populated the test
copy's boundary cache at the timestamp of the road extracts. This avoids
using the [OSM editing API](https://operations.osmfoundation.org/policies/api/)
for bulk geometry and avoids mixing newer boundary versions into this test.

1. Use [`osmium getid`](https://docs.osmcode.org/osmium/latest/osmium-getid.html)
   on the merged PBF for the twenty country relations. Check `admin_level=2`
   and each ISO code. Read the direct boundary ways and nodes, including
   the ways' nodes, with `getid -r --id-file`. Subarea relations remain
   in the normal regional administrative extract where available.
2. The PBF supplied 8,183 ways and 578,098 nodes. The missing 384 distinct
   ways belonged to France and the Netherlands. A single historical query
   on the [VK Maps Overpass instance](https://wiki.openstreetmap.org/wiki/Overpass_API#Instances_with_global_data_coverage)
   supplied those ways and 35,438 nodes after two other endpoints returned
   errors. The query used the exact replication time and requested just
   those ids with their nodes. The successful response was 3.81 MB.
3. Check every required way and node id and verify that the number of
   way endpoints at each node is even for each country. All twenty passed.
   The XML cache took 158 MB. This tests that all the boundary pieces are
   present and their ends meet. It cannot prove the political correctness
   of a disputed border.

The combined input for `valhalla_build_admins` took 239,680,774 bytes.
Valhalla inserted 228 administrative areas, including all 20 expected
country codes at level 2. There were also incomplete neighbouring
polygons. A database row alone cannot establish that the roads cross
an international border correctly.

#### Repeating the outline check

The [download script](../../scripts/data/download.sh) now offers the same
method on the administrative subset. Set `OSM_BOUNDARY_OVERPASS` for both
the OSM download and the routing build, or include it in `BUILD_ENV` on
the monthly update. Use the HTTPS URL of an Overpass interpreter that
keeps historical data and accepts this use. With the value `offline`, the
check requires all the members locally. With the variable unset, the
existing download of complete relations and its 30-day cache still apply.

The merge keeps the timestamp when every input declares the same one.
If any members are missing and an older merge has no timestamp, rebuild
it using `FORCE=1 scripts/data/download.sh merge` with the dated inputs
available. The local method never asks for current objects to fill gaps
in a historical outline. It accepts a cached result for unchanged inputs
and rechecks the geometry on a new merge. It rebuilds the administrative
database for the graph instead of reusing it across monthly versions.
An incomplete response, wrong ISO code or open ring stops this build
and leaves the previous boundary extract in place.

I replayed the selection on the original relation and geometry files.
The [checker](../../scripts/data/complete-boundaries.py) generated exactly
the same query. With the saved response it verified all 8,567 ways and
613,536 nodes in 16.17 s at 106 MiB RSS. The patch took 3,608,320 bytes.
The check rejects missing coordinates, deleted objects and responses
from an out-of-date replica. It checks endpoint counts separately for
inner and outer rings.
In a small end-to-end test with Osmium 1.19.1, a node returned with
different coordinates by the test endpoint kept its original local
position. Repeating the build on those completed borders required no
request and gave an identical OSM object stream.

### Why the first build stopped

I ran the project's pinned Valhalla 3.9.3 image in rootless Podman.
It parsed 51,718,190 routable ways and 399,383 simple turn restrictions
and constructed 99,947,576 graph edges and 78,486,507 graph nodes.
The existing parser reported 31,998 time ranges it could not parse
and 18,597 with unsupported features. The build uses the usual speed
defaults, shortcuts, hierarchy and elevation settings. Passing route
probes cannot establish that every conditional rule is applied.

With three threads, a 200 MB tile budget per reader, a 6 GiB container
and no container swap, the builder finished the local tiles, hierarchy,
shortcuts and elevation. During the second level of complex turn
restrictions, sampled anonymous memory reached **5,313 MiB**. This
excludes file cache. I stopped that build under host memory pressure.
The host ran out of memory while other workloads were active and killed
a Java process during the hierarchy pass. It ran out again while the
next test was still queued. No results below use the partial graph.

Valhalla's [pass over the affected tiles](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/restrictionbuilder.cc#L282-L325)
reads them into a single cache. The [default cache](https://github.com/valhalla/valhalla/blob/3.9.3/src/baldr/graphreader.cc#L236-L247)
relies on the caller to trim it. This pass never requests a trim. The
[optional hard cache limit](2026-12-routing-build-capacity.md) lets the
reader evict tiles itself. It affects the builder only.

### Reading the same roads many times

The second build used two threads in 4 GiB without swap, with the hard
cache limit at 200,000,000 bytes. It built the same 4,220 local tiles,
totalling 15,880,170,728 bytes before enhancement. Both runs reported
78,486,507 nodes, 199,895,152 directed edges and 100,489,939 edge info
records. The tile manifest matched byte for byte. Both also warned about
seven simple turn restriction masks exceeding the limit and 135 ferry
connections where reclassification failed in both directions. Counts
alone cannot prove every edge has the right attributes.

The first native command, through construction of the local tiles, took
5 h 5 min. The time inside `BuildLocalTiles` rose from 5,660 to 13,992
seconds. The two runs had different thread counts, memory limits and
other jobs on the machine. The cache option affects later graph reads.
At this point the [tile workers](https://github.com/valhalla/valhalla/blob/3.9.3/src/mjolnir/graphbuilder.cc#L668-L717)
are following references into temporary arrays. For example, two
adjacent roads can have their names and shapes far apart in these files.

The temporary binary files occupied 49.76 GB before filesystem
compression. By the end of the first command, the builder's cgroup
recorded 15.46 **TB** read from the NVMe device, across 447 million
reads, and 75.89 GB written. At least 7.33 TB of those reads occurred
during the last 2 h 6 min of local tile construction. From the first
sample with 24 tiles until all 4,220, system CPU time accounted for
15,816 of 17,975 CPU seconds. The kernel recorded 22.38 million major
page faults. The group reached its 4 GiB limit including file cache,
with no out-of-memory kills. Sampled anonymous memory never exceeded
1,347 MiB in that command.

To let other jobs use the shared machine, I saved a copy at the boundary
between Valhalla's two native commands, before starting enhancement.
The test uses Btrfs reflinks to share the original file contents. The
saved intermediate files are extra space used for the experiment.

### The finished routing graph

The second command started from the saved 4,220 tiles. I checked the
country list, PBF identity, administrative and time zone databases, speed
defaults and Valhalla configuration against the first command. All
matched. The build again had two threads, 4 GiB including file cache,
no swap, and a hard limit of 200 MB per tile reader. The host had three
CPU cores available to the container. Both routing archives finished.
The [build script](../../scripts/data/build-routing.sh) restored the normal
serving settings, including the 1 GB cache and both LRU flags set to false.

| Stage | First attempt, peak anonymous MiB | Completed build, peak anonymous MiB | Completed build, seconds |
|---|---:|---:|---:|
| Local graph enhancement | 1,740 | 1,411 | 480 |
| Road hierarchy | 2,407 | 922 | 427 |
| Shortcuts | 1,609 | 795 | 49 |
| Elevation | 5,035 | 1,544 | 420 |
| Complex turn restrictions | 5,313, stopped | 1,409 | 277 |
| Validation and binning | — | 1,753 | 275 |

These are samples about four seconds apart. Anonymous memory excludes the
file cache. The completed build reached the 4 GiB limit including cache
without an out-of-memory kill. The first run used three threads and a
different memory budget. Contention on the machine also changed. The
table describes two builds, with several settings changing at once.

The two parts of the completed build took **5 h 39 min** together,
including the administrative import, archive creation and diagnostic
snapshots. This excludes downloads, the merge, the pause for other jobs
and reading the finished archives back for checksums. The largest sampled
total of ordinary file lengths was **102.89 GB**, including one merged
PBF, elevation and 74.00 GB of temporary files and loose tiles. This
excludes the diagnostic copies, original downloads and older builds.
Btrfs compressed the working files. The file lengths measure the amount
of data before compression, not the physical disk peak.

| Result | Bytes | Check |
|---|---:|---|
| Routing archive | 18,071,552,000 | 86,382,667 nodes and 201,958,490 directed edges |
| Traffic archive | 1,620,695,040 | Same 5,813 tile ids and same edge counts as the routing archive |
| Administrative, time zone and other files | 212,499,161 | All 20 countries present |
| Total for serving | **19,904,746,201** | Excludes the PBF, cached heights and loose tiles |

The two archives contained 47 tiles at level 0, 304 at level 1 and
5,462 at level 2. Binning adds tiles for looking up roads that cross tile
boundaries. I checked the graph headers, node and edge array extents,
tile lengths and traffic slot counts. All traffic tiles were version 3
with their last update at zero. All 309 one-degree cells with local roads
had a complete height file among the 356 cached files. The test did not
re-download elevation after the first build.

Both attempts made the same 2,063,338 shortcuts. Both warned about
three nodes with too many shortcuts and 548 edges exceeding the elevation
difference limit. The finished graph also reported 16 possible duplicates
at the local level. These are reasons to test journey results as well as
file contents.

### Can the countries route to each other?

On 20 December, the complete graph passed all **94** path checks in
`check-coverage.py --router "$url" --trace`. That is a short drive in
each country and both directions across 37 land borders. The checks
include elevation at 100 m intervals and country codes from walking the
exact route through the graph. Every route had to be shorter than 100 km
and come within 600 m of both endpoints.

Four original probes needed correction. The Flensburg drive stopped
on the German side. One point was 666 m from its road in
Slovakia. Pécs to Osijek was slightly over 100 km. One path into Monaco
could not be followed by the exact edge matcher. I changed the test
locations and kept the same acceptance criteria, including exact matching.

For the longer trips I requested every ordered pair of the 20 capitals,
once by car and once by truck. Four more pairs in both directions used
car, truck and motorcycle. These were Brest to Białystok, Bayonne to
Lublin, Vannes to Niš and Aalborg to Budva. The car departure was fixed
at 08:30 on 9 December and the traffic archive was empty. These direct
API probes used each costing's default vehicle dimensions. They requested
one route, detailed directions in German and elevation every 100 m.

| Private Valhalla 3.9.3, same graph | Current 1,500 km limit | Trial 2,500 km limit |
|---|---:|---:|
| Car trips with valid geometry and elevation | 370 / 388 | 388 / 388 |
| Truck | 338 / 388 | 350 / 388 |
| Motorcycle | 0 / 8 | 8 / 8 |
| Over distance limit (154) | 44 | 0 |
| No path found (442) | 32 | 38 |
| All successful trips | 708 / 784 | 746 / 784 |
| Valid height samples on successful trips | 7,629,989 | 8,534,416 |

Valhalla checks straight-line distances between stops. A road trip can
be longer. The longest direct distance tested was 2,001 km. The higher
limit restored 38 trips and all 708 existing successes returned identical
complete JSON responses. The other six requests over the old limit still
failed. All 38 no-path responses involved Andorra and truck costing.
All 40 car and truck answers between the five Western Balkan capitals
also matched their [smaller graph](2026-12-routing-build-capacity.md#five-more-countries-in-one-graph).

**A successful response can still be a poor route.** Fourteen of the
388 car trips were at least twice the straight-line distance. The
Ljubljana to Monaco trip was 1,632 km by road for 614 km direct. The
selected countries leave out Italy between these points. There is also
no route through Spain from Andorra. Inspect these gaps before expanding
the public region. Mountains, ferries and vehicle restrictions can also
produce large ratios. The benchmark reports them for review.

Repeat the capital checks on a private router after configuring the
desired countries. With `--countries all` this sends N × (N − 1) requests
per mode, one at a time. Use e.g. `--countries fr,mc,si` for a smaller set.
Report files are new JSON lines files. An HTTP error or a failed geometry
or elevation check is recorded and sets the process exit code to 1.

```bash
url=http://127.0.0.1:8002
python3 -I scripts/data/check-coverage.py --router "$url" --trace
node scripts/bench/valhalla.ts capitals --url "$url" --countries all --out data/bench/car.jsonl
node scripts/bench/valhalla.ts capitals --url "$url" --countries all --costing truck --out data/bench/truck.jsonl
```

### What would the countries along the way cost?

The Italy and Spain rows below are estimates only. I added the sizes of
the complete extracts to the twenty-country input. On 20 December HTTP
headers gave 2.264 GB of OSM data and 0.602 GB of Photon data for Italy,
1.514 GB and 0.515 GB for Spain. The [Geofabrik index](https://download.geofabrik.de/index-v1.json)
gave the larger rectangles. The new dry runs used the same Protomaps
build as before and Mapterhorn through z12. No map detail was removed.

| Cumulative proposal | Bounds W, S, E, N | Basemap, GB | Terrain, GB | Monthly, overlapping jobs, GB | Monthly, serial and releasing dumps, GB |
|---|---|---:|---:|---:|---:|
| Twenty | −7, 41.2, 24.2, 58.1 | 28 | 7.2 | 175.03 | 156.31 |
| With Italy | −7, 35, 24.2, 58.1 | 31 | 8.8 | 194.34 | 174.12 |
| With Italy and Spain | −9.8, 35, 24.2, 58.1 | 32 | 9.2 | 204.46 | 182.95 |

These are European extract bounds. No claim is made for other
territories, timetable coverage or resolving all truck routes. Check
the extra outlines, including San Marino and Vatican City, when selecting
administrative relations and Photon sources. Neither larger graph was
built. To repeat the disk calculation, including the [same exclusions
and margin](2026-12-country-capacity.md#how-much-disk-to-allow), run

```bash
python3 -I scripts/bench/footprint.py --reference --disk-gb 314 \
  --scenario PlusItaly 21.079324604 8.123599132 31 8.8 \
  --scenario PlusItalySpain 22.592852456 8.639077376 32 9.2
```

### Traffic on the larger graph

The [shortcut verifier](../../packages/valhalla-traffic/scripts/verify-shortcuts.ts)
walked the shortcuts and then looked up each of the 25,244,830 edges
on all 351 upper-level tiles independently. Both methods found exactly
the same shortcuts for every edge. Of 2,063,338 shortcuts, 2,063,330
could be expanded into their 19,906,707 constituent edges. Both methods
miss the same eight, so the comparison cannot establish whether traffic
updates reach those eight. The passes took 363 and 344 seconds.

I ran the old and new traffic writers in turn on a separate writable
archive, with the same simulated measuring sites, travel time and closure.
Both returned identical flow, speeds, closures, summary, three route
responses and archive contents. The route ignoring live speeds crossed
the closed edge. Both departure-time and bidirectional routing with
current speeds avoided it. Driving time rose from 1,348 to 1,682 seconds.
Stopping each writer restored the empty archive and the original route.
The writer test used the production limit of 1,088 MiB and no swap.
This tests the integration on a large graph with a small feed. See
[feed capacity](2026-12-feed-capacity.md) for the separate large-feed tests.

I also replayed the web client's traffic lookups on 50 long route
geometries. Splitting only at 1,500 points put the first part of the
Białystok to Brest trip over the service's **1,500 km** limit for all
three vehicles. This would lose the entire lookup. The web and Android
clients now split at 1,450 km or 1,500 points, whichever comes first.
The shared endpoint keeps the whole road covered. On this replay the
longest request fell from 1,588 to 1,447 km with **142 requests in both
runs**. Joining the decoded pieces recovered all 174,232 points of the
usual 20 m simplification at the same precision and in the same order.
The replay checked request payloads with a local substitute for the API.

### Routing under memory pressure

The router used four workers on three CPUs, jemalloc and no swap. At
each limit it ran the normal build, two trials with `POSIX_MADV_RANDOM`
on the graph and traffic archives, then the normal build again. All
trials used the same measurement hook. Both private archives had zero
resident pages before each start. The experiment changes the kernel's
read-ahead behaviour without changing any graph data.

Each run had four concurrent clients. It began with 400 requests around
Berlin, then 400 distributed around all twenty capitals, the same 400
again, 106 car trips with direct distances from 980 to 1,480 km, and the
same long trips again. The local and distributed mixes used
`valhalla.ts requests --total 400 --seed 76` with `--countries de` or
`--countries all`. Across eight runs all **11,296** responses were HTTP
200 and matched the reference after JSON key ordering. No traffic feeds
or timetable router ran during this test.

| Limit and read advice | First distributed p95, ms | Repeat p95, ms | First long p95, ms | Repeat long p95, ms | Archive pages resident after first long trips, MiB |
|---|---:|---:|---:|---:|---:|
| 6 GiB normal | 158 | 135 | 817 | 791 | 5,363 |
| 6 GiB random | 280 | 141 | 962 | 748 | 1,917 |
| 3 GiB normal | 174 | 179 | 1,291 | 986 | 2,325 |
| 3 GiB random | 318 | 164 | 1,146 | 896 | 1,855 |

Entries are medians of two runs. Archive residency was measured with
`mincore` and includes pages the OS can reclaim. Process RSS alone can
exceed the container limit when a file is mapped several times. Normal
read-ahead at 3 GiB forced over a million file-page refaults on the
first long batch in each run. Random advice mitigated this pressure,
but slowed the first distributed pass at both limits. Leave the normal
setting in place. These results also do not justify cutting the 9.5 GiB
production routing limit without an application workload.
