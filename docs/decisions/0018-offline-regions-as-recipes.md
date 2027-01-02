# 0018 — Offline regions as recipes: assembled from the main archives on request

Status: accepted (2026-12-10). Changed on 2026-12-23: the routing files read the packed store only,
the routing graph itself is no longer linked (points 2 and 3).
Changed on 2027-01-01. Android support starts at 0.8.0, so only packed routing downloads remain.

## Context
The Android app downloads a region as three files (docs/android.md#offline): its map
(`.pmtiles`), Valhalla's routing tiles (`.routing.tar`, or packed as `.routing.tar.gz`) and its
search index (`.search.sqlite`). `build-offline.sh` used to write each as a copy cut out of the
main archives. On openwebmap.org (2026-12-10, `scripts/bench/footprint.py`) that was half of
all served data, 30.5 of 61 GB, for 17 regions:

| | GB |
| --- | --- |
| maps (`pmtiles extract` of the 9.4 GB basemap) | 6.6 |
| routing tars (the regions overlap, each carries all levels: 2.3x the 6.9 GB graph) | 15.5 |
| the same packed (for apps after 0.3) | 6.4 |
| search indexes | 2.0 |

Projected to all of Europe (5x the OSM data) that is 152 of the 308 GB a 320 GB disk would
hold, before an update stages anything, and a monthly build of 1–3 h for 17 regions, ~100 for
Europe. Yet a region's map and routing files hold no byte of their own: every tile is a byte
range of the basemap or of `valhalla_tiles.tar`, and the rest (tar headers, PMTiles header and
directories) is a few hundred kB that follows from the list of tiles.

## Decision
The map and routing files of a region are **recipes**: `<file>.virtual` beside where the file
was, written by `scripts/data/offline-virtual.py`, and the gateway has the places service
assemble the file when it is asked for.

1. **A recipe** is one JSON line (size, sources with their size and time, parts as
   source/offset/length triples) and the bytes of its own (tar headers, PMTiles header and
   directories). The file it describes is byte for byte what `build-offline.sh` wrote: the
   routing tar is built with the same `tarfile` header code; the map is a port of go-pmtiles
   1.31.2's `extract --bbox` (the same tiles, entries, header and metadata; only the gzip of
   its directories is zlib's instead of Go's, a few bytes more or less).
2. **The packed routing tiles are packed once per graph**, not once per region: every tile
   (its tar header, its bytes, its padding) as gzip members of at most 4 MiB, in
   `.sources/<graph>.tar.packed` with an index. A region's `.routing.tar.gz` is its tiles'
   members one after the other and its tar's end: gzip members as before (`Unpack.kt` and
   resuming at a member's end are unchanged), unpacking into exactly its `.routing.tar`.
   The build records the unpacked size in its metadata. The server serves the gzip members
   directly and the phone unpacks them. This retires the format 2 recipe for apps through 0.3.
3. **The sources** are in `data/tiles/offline/.sources`, named after the archive's size and time:
   the maps as hard links, the routing graph only as its packed store (until 2026-12-23 also as a
   hard link, which kept the whole previous graph on the disk until the regions were built again,
   and can't be made to a graph that is packed itself, [ADR 0022](0022-packed-data-files.md)). The monthly update renames new archives into place (`swap-staged.sh`,
   `download.sh`); the links keep the old ones for the builds that are still listed, and the
   next `build-offline.sh` lists each region's new build when it is ready and removes the older one, and at the
   end the links nothing names any more. A
   build's file never changes under its name: a recipe whose source has another size or time
   is answered 404 (an archive overwritten in place), never with other bytes.
4. **Served by the places service** (`apps/places/src/offline-files.ts`, `/v1/offline/<file>`):
   the gateway sends `/tiles/offline/<file>` there when the file is missing and its recipe is
   there (`@virtual` in the Caddyfile); a real file still wins (builds from before, or
   `OFFLINE_FILES=1`). It answers as Caddy's file server does: one Range (several: the whole
   file), If-Range, ETag/Last-Modified (of the recipe), HEAD, 416 past the end. A response
   opens its sources when it starts, so one that runs while a build is removed finishes from
   the old bytes; the next request of that build is a 404, as when old builds were deleted
   before.
5. **The search index stays a file.** It is a SQLite database of its own, not byte ranges of
   the geocoder's index.

Why places and not a service of its own: it is a Node service that already serves files of
ours to the app (imagery, photos), is in every deployment, and the code is one module without
dependencies (it can move if downloads ever need their own limits). Why not Caddy alone: a
file server can't put byte ranges of two files together; a Caddy module would mean our own
Caddy build. Why not reflinks: tar headers are 512-byte blocks, file systems share 4 KiB ones,
and the box's ext4 has none.

## Consequences
- Disk (docs/research/2026-12-offline-recipes.md): the 17 regions' maps and routing files,
  28.5 GB on the box, are 5.4 MB of recipes and one packed graph (2.85 GB, 41 % of it); the
  served data 60.9 → ~35 GB, Europe projected 308 → ~178 GB. What phones download is the
  same (the packed files 0.01–0.02 % smaller).
- Build time: ~1.5 s per region for its map and routing files instead of a cut, a pack and an
  extract (Nederland: 261 s on one core before); the graph is packed once per graph (15 min on
  one busy core). The search index (its cut and the Wikipedia texts) is now most of a build.
- Serving: places reads and sends the bytes (no sendfile): one download 0.3–1.7 GB/s through
  the gateway against 0.6–1 GB/s for a static file, the same CPU per GB. A proxied download
  made the gateway's receive buffer from places grow to 10–30 MB per slow phone (Linux's
  autotuning, up to `tcp_rmem`'s maximum): the gateway container caps it at 1 MB (compose
  `sysctls`, its own network namespace), 4.2 MB a download against 3.5 MB static.
- Existing plain tar recipes still supply the unpacked size when restoring a lost catalogue.
  They leave the disk with the next build of each region.
- The update window: between the swap and the next `build-offline.sh` the previous map and
  packed graph stay on disk (9.4 + 2.9 GB, before 2026-12-23 also the graph, 6.9 GB), where the
  region copies (30 GB) were before.
- Needs the map and `data/tiles/offline` on one file system (hard links); otherwise
  `OFFLINE_FILES=1` writes the files as before: the map from its recipe and the packed file
  from a temporary tar per region (no store of the whole graph for it).
- Going back to a version from before this change, once regions were built as recipes: its
  gateway serves files only, so every listed map and routing download answers 404 (the list
  still names them, and the build removed the older files). Before going back, build the
  regions as files with this version's script, `OFFLINE_FILES=1 scripts/data/build-offline.sh`
  (it lists the new builds and removes the recipes and the links in `.sources`; a region
  added with `REGION=…` is only built again when the run names it that way, so once more for
  each of those); the older version serves those. The copies need their space again (28.5 GB
  for today's 17 regions): with many more countries, drop regions first (out of
  `offline-regions.tsv`, and their `<id>.*.pmtiles*` deleted: a region whose map or recipe
  is still there stays listed). Without that step the downloads fail until the older version's own
  `build-offline.sh` has run, and the recipes (`*.virtual`) and `data/tiles/offline/.sources`
  (the hard links: the disk space of the previous archives) have to be deleted by hand.

## Alternatives
- **The app cuts its region itself**, with Range requests against the main archives: the
  recipe is already the plan (parts of named sources). If `.sources` were served (versioned
  names, so immutable), an app could fetch the recipe and the parts from Caddy's static files
  directly, and the server would do no assembling at all. Needs an app release (a recipe
  downloader with its own resume), and the virtual files stay for the released apps. Worth it
  if the places service's CPU becomes a limit.
- **Packing on the fly with a cache**: CPU per download (zlib at ~20–40 MB/s a core) or a
  cache as large as the files; the shared store gives the same bytes at no CPU.
