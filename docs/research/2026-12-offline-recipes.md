# Offline regions as recipes: measurements (2026-12-10)

What [ADR 0018](../decisions/0018-offline-regions-as-recipes.md) changes, measured on the
development machine (12 cores, 31 GB, shared with ~20 other agent threads: load 20–70 during
these runs, RAM in swap; timings are noisy, A and B were run back to back). The data is the
same build as openwebmap.org's (graph of 2026-11-20, basemap 20261118). Scripts and logs:
`data/research/scale-2026-12/offline/` of the main checkout (`bin/`, `*.log`).

## Disk

`python3 -I scripts/bench/footprint.py` before (`baseline-dev.json`) and after, with
`--data` pointing at the same data except `tiles/offline`, which held recipes for all 17
regions (their own boxes, from each build's `.json`), the packed graph and the three search
indexes of the dev machine:

| component, GB | before (dev) | after (dev) | box before | box after (estimate) |
| --- | --- | --- | --- | --- |
| offline: maps | 6.61 | 0.001 (recipes) | 6.61 | 0.001 |
| offline: routing | 15.50 | 0.004 (recipes) | 15.50 | 0.004 |
| offline: routing, packed | (none on dev) | 0.00001 (recipes) | 6.43 | 0.00001 |
| offline: packed store | – | 2.85 | – | 2.85 |
| offline: search | 0.16 (3 regions) | 0.16 | 1.97 | 1.97 |
| all served data | 52.64 | 33.39 (−37 %) | 60.85 | 35.2 (−42 %) |

The box column is the box baseline (`baseline-box.txt`) with the measured offline rows
replaced; the box has the same graph and map, so the store and the recipes are the same size
there. Not measured on the box.

What the recipes serve is unchanged: 6.61 GB of maps, 15.50 GB of tars, 6.43 GB packed (the
box's 17 packed files: 6.43 GB too). Recipes: maps 1.2 MB, tars 4.2 MB, packed 8 kB in all.

Projected to Europe (footprint's projection, box baseline): 308 → ~178 GB; the offline
regions 152 → ~22 GB (the packed graph 14.4, the search indexes 7.8). The recipes grow with
the number of regions (~0.3 MB each), not with the data.

**The update window.** Between the swap of a new map and graph and the next
`build-offline.sh`, the links keep the previous map and graph for the builds still listed:
16.3 GB today, ~78 GB for Europe, shown as "offline: old archives". Before, the region
copies (30.5 GB, 152 for Europe) were there all the time, and a run built the new ones next
to them.

## Byte identity

Against the files `build-offline.sh` at 18d97c8a writes on the serve host (routing tiles out
of `valhalla_tiles.tar`, `bin/old-steps.sh`):

| | Luxembourg | Nederland |
| --- | --- | --- |
| `.routing.tar` from the recipe, SHA-256 | b402350a… = | f975c051… = |
| `.routing.tar.gz` from the recipe, unpacked | = the tar (58 members) | = the tar (594 members) |
| `.routing.tar.gz` size, recipe / pack-routing.py | 80,678,757 / 80,697,735 | 790,632,940 / 790,717,678 |
| `.pmtiles` from the recipe vs `pmtiles extract` | header fields, metadata, 3,286 entries, tile data: equal; root directory 7,675 / 7,661 B | header, metadata, 43,631 entries, tile data: equal; directories 102,653 / 102,503 B |

The map is not byte-identical: its directories are gzipped by zlib, not Go (both level 9),
a few bytes more or less; every tile, entry and offset is the same. All 17 regions' maps were
compared the same way against their existing files (entries, header, metadata: equal; sizes
within ±168 bytes, `bin/check-maps.py`). The local region tars on this machine were cut from
loose tiles in December (another owner and mode in the tar headers), so the comparison is
against fresh cuts out of the archive, as the box makes them.

The packed file is a little smaller than before (members per tile instead of 4 MiB slices of
the region's tar; −0.01 to −0.02 %): the app downloads slightly less.

## Build time

One core (`PACK_JOBS=1`, `nice`), the loaded dev machine:

| step | Luxembourg | Nederland |
| --- | --- | --- |
| routing tar (old: copy out of the archive) | 1.9 s | 13.7 s |
| pack (old: pack-routing.py, 1 process) | 26.5 s | 242.6 s |
| map (old: pmtiles extract) | 0.7 s | 4.4 s |
| **old, map + routing** | **29 s** | **261 s** |
| **recipes: tar, packed, map** | **1.5 s** | **1.4 s** |
| search cut (unchanged; `geocoder offline`) | 37–72 s | not measured |

All 17 regions' recipes: 0.6–2.5 s each. Once per graph, the store: 931 s for the whole 6.9 GB
graph on one core, niced, under load 50–60 (6.885 → 2.846 GB, 41 %); with `PACK_JOBS` processes
about that divided by them. Before, every run packed 15.5 GB (2.3 graphs). A whole
`build-offline.sh luxembourg` with recipes (`OFFLINE_WIKI=0`): 44–50 s, almost all of it the
search cut. For a build of all regions, the search cut and the Wikipedia texts are what is
left.

## Serving

Caddy 2.11 in a container (256 MB limit) with the Caddyfile's `/tiles/*` block, serving
Nederland's 1.97 GB tar as a static file, or proxying to `OfflineFiles` (node 24, the places
code without Hono) for its recipe. `curl` on the same machine, CPU from Caddy's cgroup and
node's `process.cpuUsage()`. Hot page cache:

| | one download | 4 at once (total) | CPU per GB (Caddy + node) |
| --- | --- | --- | --- |
| static file (Caddy) | 556–951 MB/s | 1,386–3,051 MB/s | 1.0–1.8 s |
| recipe (Caddy → node) | 279–1,740 MB/s | 693–1,956 MB/s | 1.0–1.4 s |
| recipe (node alone) | 330–2,188 MB/s | | 0.6–0.9 s |

(Ranges over runs at load ~60 and ~20.) With a cold page cache the recipe's first downloads
ran at 45–55 MB/s, reading the graph from disk under load; the static file had just been
written and was cached. A phone downloads at 2–50 MB/s: either is far ahead of it. CPU per GB
is the same order: proxying adds Caddy's copy, node's reads replace Caddy's sendfile.

**Memory.** Node's RSS grew by ~35 MB for 32 downloads at 2 MB/s each (256 KiB reads, back
pressure). Caddy: the proxied downloads first got the container killed (OOM at 256 MB with
32 slow clients): the receive buffer of each upstream connection grew to 10–30 MB (Linux
autotunes it up to `tcp_rmem`'s maximum, 32 MB here) while the phone side held ~3.5 MB.
Measured socket memory in Caddy's cgroup, 8–16 clients at 2 MB/s:

| | per download |
| --- | --- |
| static file | 3.5 MB |
| recipe, default `tcp_rmem` | 14 MB |
| recipe, gateway `tcp_rmem` max 1 MB (compose `sysctls`) | 4.2 MB |

Throughput with the 1 MB cap: the numbers in the table above (the second set of runs had it).
`tcp_rmem` is per network namespace: the cap applies to the gateway container only.

## Range and resume

`bin/resume-sim.py` does what `OkHttpApi.download` and `downloadPacked` (with `Unpack.kt`'s
member notes) do, against the gateway: each download cut off 4–5 times at random points and
resumed with `Range: bytes=<n>-`, each response checked as the app checks it (206 with
`Content-Range` from n to the end and the total, the length; 416 with `*/<size>` once
complete). Luxembourg and Nederland, both files: the result is the tar's SHA-256; the packed
download got 2.7 / 4.7 MB again after its cuts (the partial members).

### With the app, on an emulator

The whole path as in production, on the development machine: the gateway (this branch's
Caddyfile, 128 MB limit, the receive buffer capped as in compose) and the places service
(this branch's image, 768 MB limit) as containers beside the shared stack, recipes for
Lëtzebuerg and België built by `build-offline.sh` into a folder of their own (packing the
graph once: 3 min with 3 processes), and the 0.3 debug app on `OWM_Phone_API_30` reaching
that gateway through `adb reverse`.

- **A plain download** of Lëtzebuerg (261 MB on the phone: map 64.7 MB, routing tiles
  80.7 MB packed → 185.2 MB, search 11.2 MB): done in about 5 s. The three files on the
  phone have the SHA-256 of the server's (the map and the search index as `curl` gets them,
  the routing tar that of the recipe's `.routing.tar`, which is also what `gzip -dc` of the
  packed file gives).
- **Used offline, with the server unreachable** (the port forward removed, offline mode on):
  the map draws at street level with its POIs, a tap is answered with its address from the
  region's index, a search lists places "from downloaded regions", and a route by car
  (20 km, 23 min), bike and on foot comes from the phone's Valhalla.
- **A slow connection that is cut four times** (a proxy that lets 3 MB/s through and is
  killed; the app says "The download stopped. Tap Download to go on."): twice in the map,
  once in the packed routing tiles, once in the search index. Every continuation asked
  `Range: bytes=<n>-` (1,920,314 and 33,098,295 of the map, 35,932,250 of the packed tiles: a
  member's end, 2,456,882 of the index) and got a 206 from there to the end. The files have
  the same three SHA-256.
- Again with main's caps on the gateway's send buffers beside the receive buffer's
  (`tcp_wmem`, `tcp_notsent_lowat`, `tcp_rmem`): a plain download, and a slow one cut in the
  packed routing tiles and in the search index (continued from 32,143,619 and 9,944,370):
  the same SHA-256.
- Memory: no OOM kill. The gateway's own memory was 23 MB; the rest up to its 128 MB is page
  cache of the files it serves itself, as on the box. The places service reads the archives,
  so their page cache is charged to it: 98 MB of its own, cache up to its 768 MB limit,
  reclaimed there (the kernel counted 5,514 times at the limit during these tests).

Two defects showed, both fixed here with a test each: a HEAD of a recipe was answered
correctly but its headers were written a second time (the server library logged
`ERR_HTTP_HEADERS_SENT` and destroyed the connection), and a recipe whose source had changed
left the source it had opened to look unclosed.

Not covered: a real phone on a mobile network, an update of a region already on the phone,
and a build that is removed while its download runs (simulated above, not with the app).

`apps/places/test/offline-files.test.ts`: ranges across part boundaries, open and suffix
ranges, 416, If-Range, If-None-Match, HEAD, client abort, recipes whose source changed or lies
outside the folder (404).

## The monthly swap

`build-offline.sh luxembourg` into a test folder with stand-in archives, a slow download of the
build running (1 MB/s), then the update's renames of a new map and graph into place, then
`build-offline.sh` again (`e2e/`):

- right after the swap the old build is still served (206): its links keep the old archives;
- the second run lists a new build, removes the old build's 4 files and its 4 links (old graph,
  its packed store and index, old map) and packs the new graph once;
- the running download finished 27 s after that, with the right bytes (its files were open);
- a new request of the old build: 404 (as when old builds were deleted before; the app's
  download fails and starts over with the new build).
