# Adding many countries: where the limits are (2026-12-10)

Follow-up to `2026-12-server-limits.md` (which found that the serving stack's memory is not
the limit for the four countries, and started the fixes for the daily import, the monthly
upload and Valhalla's allocator). Question here: what is hit first when the region grows to
ten countries or to all of Europe, and what brings each part far below its limit without
losing quality or speed.

Everything is measured unless marked _(estimate)_. The yardstick is
`scripts/bench/footprint.py`: run it before and after a change, on a dev machine or on the
serve host. The baseline runs are kept outside the repository, in
`data/research/scale-2026-12/baseline-{dev,box}.{txt,json}` of the main checkout.

## The limits

| Limit | Where | Today |
|---|---|---|
| Disk of the serve host | openwebmap.org, 320 GB | 83 GB used, 61 GB of it served data |
| Memory of the serve host | 16 GB, hard limit per service | 7.6 GB used; traffic at its 832 MB limit |
| Memory of the build machine | home PC, 31 GB (shared with other work) | routing graph build ~12 GB |
| Upload from the build machine | 40 Mbit/s | routing graph 7.5 GB, ~30 min |
| Daily timetable import | GitHub runner, 16 GB | 8.2–8.7 GB peak |
| Monthly jobs on the serve host | next to the live services | search import 69 min, offline regions 1–3 h |

## Baseline: what the data costs

On the serve host, 2026-12-10 (`ssh owm@<box> 'cd openwebmap && python3 -I - --stack' <
scripts/bench/footprint.py`). "Per GB of OSM" divides by the four countries' extracts
(7.07 GB).

| Component | GB | Per GB of OSM | Scales with |
|---|---|---|---|
| Basemap | 9.41 | 1.33 | area (the box around the region) |
| World overview | 0.56 | | constant |
| Terrain | 1.53 | 0.22 | area |
| Overlays | 0.49 | 0.07 | OSM data |
| Routing tiles | 6.89 | 0.97 | OSM data |
| Live traffic archive | 0.63 | 0.09 | routing tiles |
| Elevation | 2.44 | 0.34 | area (94 raw 25 MB files) |
| Search index | 6.17 | 0.87 | Photon dumps |
| Timetable | 2.21 | | feeds |
| Offline regions: maps | 6.61 | 0.93 | OSM data and number of regions |
| Offline regions: routing | 15.50 | 2.19 | same |
| Offline regions: routing, packed | 6.43 | 0.91 | same |
| Offline regions: search | 1.97 | 0.28 | same |
| **All served data** | **60.85** | **8.61** | |

Half of the served data (30.5 GB) is the Android app's offline regions. Their routing tiles
are 2.3 times the graph they are cut from: the 17 regions overlap, and each carries all
three hierarchy levels.

Memory of the containers (process / page cache charged to it / peak / limit, MB): Valhalla
3,524 / 1,678 / 6,204 / 9,728; MOTIS 355 / 1,374 / 1,807 / 2,048; traffic 551 / 63 / 832 /
832; places 232 / 75 / 557 / 640; transit 130 / 1 / 174 / 512; geocoder 20 / 33 / 67 /
1,280; gateway 21 / 63 / 128 / 128. The box still runs the limits from before
`compose.16gb.yml` raised traffic to 1,088 MB and places to 768 MB.

## Projection

Inputs measured on 2026-12-10: Geofabrik's extracts and GraphHopper's Photon dumps
(`Content-Length`), and `pmtiles extract --dry-run` of each scenario's box against Protomaps
build 20261210 and Mapterhorn (zoom 0–12).

| | DE NL BE LU | + AT CH | + FR DK CZ PL | Europe |
|---|---|---|---|---|
| OSM extracts, GB | 7.07 | 8.44 | 17.16 | 35.72 |
| Photon dumps, GB | 3.42 | 4.02 | 6.88 | 13.46 |
| Basemap, GB | 9.4 | 13 | 28 | 43 |
| Terrain, GB | 1.5 | 2.4 | 6.9 | 18 |
| Box (west, south, east, north) | 2.5, 47.2, 15.1, 55.1 | 2.5, 45.8, 17.2, 55.1 | −5.2, 41.3, 24.2, 57.8 | −11, 34.5, 32, 71.5 |

Served data, GB, each component scaled by what it is built from (timetables left out:
they grow per feed):

| | DE NL BE LU | + AT CH | + FR DK CZ PL | Europe |
|---|---|---|---|---|
| Basemap, overview, terrain, overlays | 12.0 | 16.6 | 36.8 | 64.5 |
| Routing tiles, traffic archive, elevation | 10.0 | 12.9 | 29.5 | 67.2 |
| Search index | 6.2 | 7.3 | 12.4 | 24.3 |
| Offline regions | 30.5 | 36.4 | 73.3 | 152.0 |
| **All** | **58.6** | **73.1** | **152.0** | **308.0** |

So on the 320 GB disk Europe doesn't fit even before an update stages its new versions
next to the live ones, and ten countries leave no room for a staged update of everything
at once. The offline regions are half of it at every size.

Single country extracts, GB of OSM / Photon dump: Germany 4.90 / 2.37, France 5.13 / 1.62,
Italy 2.26 / 0.60, Great Britain 2.21 / –, Poland 2.13 / 0.85, Spain 1.51 / 0.51,
Netherlands 1.42 / 0.57, Norway 1.38 / 0.31, Sweden 1.11 / 0.23, Czechia 0.96 / 0.23,
Austria 0.82 / 0.34, Finland 0.78 / 0.25, Belgium 0.70 / 0.46, Switzerland 0.55 / 0.26,
Denmark 0.50 / 0.16, Portugal 0.43 / 0.12. The planet: 96 / 27.

## Where the bytes are

How well the big files pack (16 sampled chunks of 4 MiB, `footprint.py --sample`; 1.00 =
not at all):

| File | `zstd -3` | lz4 | Note |
|---|---|---|---|
| Search index, `info.bin` (2.78 GB) | 0.14 | 0.22 | the largest file of the index |
| Search index, `hn.bin` (1.17 GB) | 0.38 | 0.56 | |
| Search index, tantivy (1.09 GB) | 0.32 | 0.43 | |
| Search index, `rev.bin` (0.74 GB) | 0.55 | 0.76 | |
| Routing tiles (6.89 GB) | 0.44 | 0.62 | Valhalla maps them unpacked |
| Timetable, `tt.bin` (1.43 GB) | 0.18 | 0.31 | MOTIS maps it unpacked |
| Live traffic archive (0.63 GB) | 0.00 | 0.01 | almost all zeros |
| Elevation, one `.hgt` file | 0.35 | 0.61 | raw 16-bit samples |
| Basemap | 1.00 | 1.00 | tiles are gzipped already |

**The basemap has no cheap win.** By zoom: 15 is 53 % of the file, 14 is 23 %, 13 is 12 %.
In zoom 15, buildings are 48 % of the unpacked bytes and land use 22 %; at 12–14 land use is
41–65 %. Names in other languages, which could be dropped, are under 1 %. Packing the tiles
again at gzip's highest level changes nothing (99.9–100.4 %). What is left is geometry.
Cutting zoom 15 would lose most POIs and single buildings (`2026-11-cost-reduction.md`).
The basemap grows with the area of the box and is a static file the box downloads itself,
so it costs disk and nothing else.

## Experiments

One per part, each in its own worktree, measured against this baseline. The results are in
the next section.

| Part | Limit it pushes against | Question |
|---|---|---|
| Offline regions | disk (half of it), 1–3 h monthly job | serve region files from the main archives instead of keeping a copy per region |
| Search index | disk, the import's temporary files and time | a compact index with the same answers |
| Elevation | disk (29 GB for Europe, stored a second time as terrain) | packed tiles, or profiles from the terrain file |
| Routing graph | build memory and time, upload | where the build's peak is, what lowers it, what the tiles are made of |
| Timetables | the runner's 16 GB, MOTIS' memory | how the import's peak grows per feed, what lowers it |
| Traffic service | its memory limit, start-up time | what grows with the graph instead of the feeds |
| Everything else | surprises | where the code assumes the four countries or one box |

Valhalla's serving memory (malloc arenas, huge pages, jemalloc) is measured in its own
thread and not repeated here.

## Results

Each experiment has its own note with the method, the numbers and what was rejected. "Same
answers" means compared request by request against the code before, on the same data.
Each change is a pull request of its own and brings its note (and its decision record) with
it, so a note named here is in the repository once that change is merged.

| Part | Change | Measured | Same answers? | Note |
|---|---|---|---|---|
| Offline regions | a region's map and routing files are recipes: byte ranges of the basemap and the routing tar, put together by the places service when the app downloads (ADR 0018) | maps and routing of 17 regions 22.1 GB → 5.4 MB of recipes and one packed graph of 2.85 GB; a region builds in ~1.5 s instead of 261 s | routing tars SHA-256 identical, maps the same tiles, entries and metadata; with the app on an emulator: downloaded (also over a slow connection cut six times), the files' SHA-256 the server's, map, search and routes working offline | `2026-12-offline-recipes.md` |
| Search index | index format 3: every record zstd-packed with a trained dictionary, house numbers delta-coded, reverse grid in 8 bytes a point | the four countries 6.11 → 2.77 GB (45 %), Belgium + Luxembourg 43 %; the build's files on disk peak at 4.2 GB for the four countries, index included | 61,495 requests on Belgium + Luxembourg, 0 differences; the offline `search.sqlite` identical. The four countries against the live index: 10 of 37,255 differ, one street, from the build's run-to-run difference with several threads (it is in the old format too) | `2026-12-search-index-size.md` |
| Elevation | no elevation tiles on the serve host: Valhalla's graph already holds what routes need, the weather card reads the terrain archive (ADR 0017) | 2.44 GB → 0 | route profiles byte-identical (93 routes, 76,264 samples); the weather station the same at 1,516 of 1,529 points | `2026-12-elevation.md` |
| Routing graph | 200 MB tile cache per build thread instead of Valhalla's 1 GB; `rsync -z` for the upload | Belgium, 8 threads: build peak 3.5 → 2.4 GB at the same CPU time; the graph travels at 41 % | 0 of 1,200 routes differ | `2026-12-routing-build-scale.md` |
| Timetables | MOTIS imports unpacked feeds, without the trips outside the import window | DE + NL + LU: import heap 7.79 → 4.56 GB; runs in a 5.06 GB limit where the old import is killed; on a GitHub runner: peak 5.3 GB instead of 8.2–8.7 | 403 answers (zip against folder) and 1,367 (with against without the window) identical | `2026-12-transit-import-scaling.md` |
| Traffic service | shortcuts looked up when an edge gets live data instead of an index of all of them; the archive reset reads only tiles that may hold speeds | start 10–22 s → 13–64 ms (the first write after it then looks its edges up once, 1.9–6.9 s, blocking); 56 → ~16 MB; a reset after a clean stop reads 0 tiles; in an 832 MB limit 3,401 reclaims → 0 | all 15 `/v1` answers and the archive byte-identical; the lookup checked for all 8.7 million edges (`packages/valhalla-traffic/scripts/verify-shortcuts.ts`) | `2026-12-traffic-scaling.md` |
| Everything else | audit of what assumes four countries | 28 steps to add a country; the Android app refuses routes outside its compiled-in box, so that has to ship a release before the first new country | | `2026-12-expansion-audit.md` |

Tried and rejected, because they cost quality or speed: packed elevation tiles (Valhalla's
memory 0.23 → 1.8 GB, a cold height lookup 8 → 30–100 ms), an osmium filter in front of the
routing build (two ways lost in Luxembourg), dropping the graph's bounding circles (`/locate`
~35 % slower), a slimmer basemap (see above).

### The comparison

Served data on the serve host, GB. Today's column is measured on the box after the changes
were deployed (2026-12-11, `footprint.py --stack`); the other columns are that measurement
projected the same way as the baseline _(estimates)_:

| | DE NL BE LU | + AT CH | + FR DK CZ PL | Europe |
|---|---|---|---|---|
| Basemap, overview, terrain, overlays | 12.0 | 16.6 | 36.8 | 64.5 |
| Routing tiles, traffic archive | 7.5 | 9.0 | 18.2 | 38.0 |
| Elevation | 0 | 0 | 0 | 0 |
| Search index | 2.8 | 3.3 | 5.6 | 11.0 |
| Offline regions: one packed graph | 2.9 | 3.4 | 6.9 | 14.4 |
| Offline regions: search | 2.0 | 2.3 | 4.0 | 7.8 |
| Offline regions: recipes, and two older regions still as files | 0.5 | 0.6 | 1.3 | 2.6 |
| **All, after** | **27.7** | **35.2** | **72.9** | **138.3** |
| All, before | 58.6 | 73.1 | 152.0 | 308.0 |
| Share of the 320 GB disk, before → after | 18 → 9 % | 23 → 11 % | 47 → 23 % | 96 → 43 % |

(Timetables left out on both sides, 2.2 GB today.) The last offline row is two extra regions
(Köln, Tübingen) added by hand with `REGION=…` in November: a run builds such a region again
only when it names it, so these are still the files of their old builds. They don't grow
with the countries (the projection only scales them like everything else), and built again
that way they become recipes too. After a monthly update the recipes keep the previous
basemap, graph and packed graph until the offline regions are listed again: 19 GB today,
~92 GB for Europe, for the length of that run. Even then Europe stays near 230 GB.

The other limits:

| Limit | Before | After |
|---|---|---|
| Daily timetable import (16 GB runner) | 7.8 GB heap for DE + NL + LU | 4.6 GB; ten countries ~6–9 GB _(estimate)_ |
| Routing graph build (31 GB build machine) | ~12 GB for the four countries | ~3–4 GB _(estimate from Belgium: the cache is per thread, not per GB of data)_ |
| Upload of the graph (40 Mbit/s) | 7.5 GB, ~30 min | ~3 GB, ~12 min _(estimate from the measured ratio)_ |
| Search import: its files on disk while it runs | Belgium + Luxembourg 1.65 GB | 0.34 GB; the four countries 4.2 GB, index included (25 min with 5 threads, 4.3 GB of memory, on the build machine; 68 min and the same 4.3 GB on the serve host) |
| Offline regions, monthly | 1–3 h for 17 regions | 42 min on the serve host: the graph packed once, a region's map and routing ~1.5 s; the rest is each region's search file and place texts, which the recipes don't change |
| Traffic service memory | at its 832 MB limit while starting | what grew with the graph is gone; the ~530 MB process is the feeds (see "Deployed" for the serve host) |

### Deployed

2026-12-11, on the serve host (16 GB, 8 cores), at the commit that merged the last of the
changes. Raw numbers: `data/research/scale-2026-12/baseline-box.*` and `after-box.*`.

| | Before | After |
|---|---|---|
| All served data, with timetables | 60.9 GB | 29.9 GB |
| Search index (rebuilt on the box in format 3) | 6.17 GB | 2.80 GB |
| Offline regions: maps and routing of 17 regions | 28.5 GB | 3.4 GB (15 regions are recipes: 45 files, 5.4 MB, and the packed graph of 2.85 GB) |
| Elevation tiles | 2.44 GB | 0 |
| Disk in use | 88.9 GB | 59.0 GB (6.2 GB of it the old index, kept as `index.v2` to go back) |
| Valhalla, its process | 3.5 GB | 1.1 GB (the image with jemalloc, from its own thread) |

- **Same answers on the box**: Luxembourg's map and routing files through the gateway have the
  SHA-256 of the files the recipe writes to disk; a ranged request answers 206 with the right
  range; the Android app (release 0.4.0) downloaded the region from the box and its three
  files have the server's SHA-256. Route profiles still carry their heights without the elevation
  tiles (609 samples on a bike route in the Alps).
- **The search index was built on the box**, by the search phase: 68 min of import at its
  low CPU weight, 4.3 GB of its own memory (RSS 5.3 GB), 6,995,887 documents and
  36,608,090 house numbers. Berlin's address register is not in it: its download changed
  its layout two days before and the conversion failed with only a warning. That is not
  from these changes (any build since then loses it), and is being fixed on its own.
- **The traffic service's first start read the whole archive** (1,424 tiles, 8.2 s): the old
  writer left no mark of which tiles may hold speeds. In that start the container reached its
  1,088 MB limit 853 times (page cache given back, nothing killed), and not once in the two
  hours after. The shortcut lookup opened in 0.8 s. _Not measured on the box:_ a start after a
  clean stop, which reads 0 tiles on the development machine.
- **The traffic process is not smaller on the box**: 667–834 MB in a 1,088 MB limit, against
  551 MB in the 832 MB limit of the baseline (224 MB of it is JavaScript heap, the same two
  hours later). The limit was raised in between, and Node sizes its heap by the limit, so
  the two are not the same measurement; _which part is the limit and which the feeds is not
  looked into_. It is the container closest to its limit.
- **Places** peaked at 733 MB of its 768 MB while regions were downloaded (the archives' page
  cache counts as its memory) and was never held at the limit.

### What is left

- **MOTIS' serving memory becomes the next limit.** `tt.bin` grows with the sum of the feeds
  (~5 GB for ten countries, 10–14 GB for Europe, _estimate_), and the import's peak with the
  largest feed. On the 16 GB box Europe's timetables don't fit next to Valhalla.
- **Valhalla's serving memory** grows with the graph that requests touch; measured in its own
  thread (`2026-12-server-limits.md`).
- **A Europe graph build needs ~240 GB of disk** for its temporary files _(estimate)_: more
  than the build machine has. A rented machine by the hour is the way (`docs/hosting.md`).
- **The basemap** is what remains biggest: 43 GB for Europe as one box, less with a box per
  country group (`2026-12-expansion-audit.md`).
- **Verified on the serve host only for the four countries.** The sizes and memory in
  "Deployed" are measured; every column for more countries is a projection, and the routing
  build, the upload and the timetable import are measured on the development machine and a
  GitHub runner.
