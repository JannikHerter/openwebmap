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
| **All** | **60.9** | **73.1** | **152.0** | **308.0** |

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

One per part, each in its own worktree, measured against this baseline. Results are added
below as they are reviewed.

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
