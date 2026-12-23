# The memory-mapped data files, packed on the disk (2026-12-23)

Valhalla's routing graph and MOTIS' timetable files are mapped into memory, so they lie unpacked on
the disk, although they pack to less than half. For Europe that would be ~42 GB of graph and
10–15 GB of timetables _(estimates)_. Can they lie there packed, with the same answers and at the same
speed? What was decided: [ADR 0022](../decisions/0022-packed-data-files.md).

Numbers are measured unless they say _(estimate)_. The serve host was only looked at. Measured on:

- **Runner**: a GitHub runner (4 cores, NVMe, kernel 7.0), quiet, so its times count. The graph of
  a smaller region (1.47 GB) and the full timetables (2.25 GB).
- **VM**: Debian 13 with the serve host's kernel (6.12), on a very busy PC. The full graph
  (8.40 GB) and timetables. Its sizes, bytes read and answers count, its times only side by side.

## Short answer

- **EROFS with zstd: the graph takes 43 % (8.40 → 3.62 GB), the timetables 24 % (2.25 → 0.54 GB).**
  Every file is byte-identical, every compared answer the same.
- **What is in memory costs nothing extra**: the page cache holds unpacked pages, and only those.
- **A first read from the disk** takes the kernel longer and reads half as much. The first pass of
  239 requests after a cold start took 5–6 % longer.
- **With too little memory for the pages in use it is slower**: 14–15 % for a pass, 14–18 % for p95 at
  8 clients (means of two runs, two runners), and 1.5 times as long for MOTIS with half its memory. The
  serve host isn't there (hardly a page read back in 5 hours). A host that is gets
  more from plain files, or from lz4.
- **btrfs with zstd is no alternative** for these files: with little memory it took twice as long.
- `traffic.tar` is written to, so it stays plain. With holes for its zeros it takes 222 of 765 MB.

## Sizes

A cluster is the unit in which EROFS unpacks. Share of the unpacked size, on a sample spread over the
graph:

| Cluster | 4 KiB | 8 KiB | 16 KiB | 32 KiB | 64 KiB |
|---|---|---|---|---|---|
| zstd, level 3 | 0.429 | 0.428 | 0.426 | 0.426 | 0.417 |
| lz4hc, level 9 | 0.560 | 0.539 | 0.522 | 0.508 | 0.500 |

So 4 KiB clusters cost almost nothing with zstd, and they unpack the least per page fault. The other options,
on 200 MB of the graph:

| zstd level 3 | `ztailpacking` | `fragments` | `dedupe` | all three | zstd level 9 | lzma 4 / 64 KiB | deflate |
|---|---|---|---|---|---|---|---|
| 0.444 | 0.444 | 0.444 | 0.444 | 0.444 | 0.431 | 0.355 / 0.317 | 0.488 |

`ztailpacking`, `fragments` and `dedupe` save something for many small files or repeated blocks, and here is
one large file. Level 9 takes five times as long for 3 % less. lzma saves another 20 %, but took five
times as long to pack too, and it is the slowest to unpack of these (how slow wasn't measured here).
For the timetables' `tt.bin` (200 MB): zstd level 3 0.159 with 4 KiB and 0.169 with 64 KiB, level 9 0.156,
lz4hc 0.380, lzma 0.071.

Whole files, as the scripts pack them (zstd level 3, 4 KiB):

| | Plain | On the disk now |
|---|---|---|
| Routing graph `valhalla_tiles.tar` | 8.40 GB | 3.62 GB |
| Timetables, `*.bin` | 2.25 GB | 0.54 GB |
| `traffic.tar`, with holes | 0.76 GB | 0.22 GB |

Packing: 17 MB/s with one core and 14 MB of memory (`--workers=0`). With worker threads it is
faster, but `mkfs.erofs` then collects the whole image in memory: 2.7 GB for this graph.

## Reading

4000 random page faults from a cold cache. Each reads the 128 KiB around it, the kernel's default:

| | Runner, 1 thread: p50 / p95 | Faults/s | 4 threads: faults/s | VM, whole graph, 1 thread: p50 (two runs) | Read from the disk there |
|---|---|---|---|---|---|
| ext4 | 0.22 / 0.29 ms | 5152 | 5420 | 0.46 / 0.31 ms | 483 MB |
| EROFS zstd 4K | 0.36 / 0.47 ms | 3156 | 3934 | 0.83 / 0.74 ms | 231 MB |
| EROFS zstd 16K | 0.40 / 0.57 ms | 2875 | 3782 | | |
| EROFS lz4 4K | 0.24 / 0.35 ms | 4557 | 13172 | | |
| btrfs `compress=zstd:3` | 0.003 / 3.29 ms | 2876 | 2930 | 8.79 / 6.98 ms | 4870 MB |

(btrfs reads so much per fault that many of the next ones find their page already there, on the
runner's small graph. On the whole graph they don't. Reading the file from start to end on the
runner: ext4 448, EROFS 465, lz4 937 MB/s.)

- EROFS keeps an index of its blocks in the image. A cold read waits for a piece of that first.
  Reading it once at the mount takes 0.5 s and 4.5 MB, so `owm-packed-files` does that (in the VM 1013
  and 1191 instead of 692 and 841 faults/s).
- Is the packed copy cached as well? By default yes: 172 MB of cache for 117 MB of data. With the
  mount option `directio` no.
- btrfs packs in blocks of 128 KiB, and each fault reads and unpacks a whole one.

## Valhalla

239 of the apps' requests (car, truck, bicycles, walking, isochrones, map matching), closed loop, 4
threads, on the runner. The answers had the same digest in all runs. Two values are two runs.

**The memory fits** (as on the serve host):

| | Cold, 1 client | p50 / p95 cold | Read | Warm, 1 client: p95 | 4 clients: p95 | 8 clients: p95 |
|---|---|---|---|---|---|---|
| ext4 | 20.5 / 20.9 s | 15 / 129–130 ms | 1.10 GB | 116 / 121 ms | 185 / 180 ms | 255 / 266 ms |
| EROFS zstd 4K | 22.6 / 21.8 s | 17–18 / 139–140 ms | 0.51 GB | 120 / 114 ms | 187 / 178 ms | 257 / 257 ms |
| EROFS zstd 16K | 21.8 s | 17 / 141 ms | 0.52 GB | 121 ms | 189 ms | 275 ms |
| EROFS lz4 4K | 21.3 s | 16 / 132 ms | 0.64 GB | 119 ms | 187 ms | 267 ms |
| btrfs zstd | 20.7 s | 15 / 134 ms | 0.69 GB | 120 ms | 194 ms | 275 ms |

**Too little memory** (a limit of 1.7 GB, pages in use are thrown out and read again all the time):

| | Cold, 1 client | 4 clients: time, p95 | 8 clients: time, p95 | Read at 8 clients |
|---|---|---|---|---|
| ext4 | 20.6 / 21.1 s | 8.3 / 8.3 s, 200 / 202 ms | 8.1 / 8.3 s, 281 / 308 ms | 1.28 / 1.32 GB |
| EROFS zstd 4K | 22.5 / 22.5 s | 9.7 / 9.4 s, 230 / 217 ms | 9.6 / 9.3 s, 344 / 352 ms | 0.69 / 0.65 GB |
| EROFS zstd 16K | 22.6 s | 9.8 s, 252 ms | 9.7 s, 345 ms | 0.86 GB |
| EROFS lz4 4K | 21.9 s | 9.2 s, 221 ms | 8.8 s, 308 ms | 0.82 GB |
| btrfs zstd | 24.6 s | 16.4 s, 383 ms | 17.5 s, 658 ms | 6.67 GB |

A second, slower runner said the same: the first cold pass 30.6 / 30.2 s against 28.8 / 29.1 s on ext4,
warm passes equal at 1, 4 and 8 clients (26.2, 11.6 and 11.6 s), with too little memory 14.2 s against
12.6 s at 8 clients (btrfs 25.0 s).

The serve host, 5.5 hours after its start: Valhalla uses 3.9 of the 9.5 GB it may have, 1.0 GB of that
page cache, and has read no page back (`workingset_refault_file` 0). MOTIS: 2,734 pages (11 MB)
in 7.4 hours.

## MOTIS

80 plans, departures and trips on the full timetables, on the runner (two runs of ext4 and zstd 4K). All
answers had the same digest. With a limit of 2 GB, as on the serve host:

| | Cold, 1 client | Read | Warm, 1 client: p95 | 4 clients: time, p95 | 8 clients: time, p95 |
|---|---|---|---|---|---|
| ext4 | 65.0 / 63.9 s | 137 / 122 MB | 1190 / 1174 ms | 26.5 / 26.4 s, 1877 / 1866 ms | 26.1 / 26.1 s, 2171 / 2287 ms |
| EROFS zstd 4K | 63.7 / 63.8 s | 63 / 63 MB | 1169 / 1163 ms | 26.4 / 26.7 s, 1927 / 1893 ms | 26.0 / 26.1 s, 2212 / 2181 ms |
| btrfs zstd | 64.5 s | 144 MB | 1187 ms | 26.3 s, 1905 ms | 26.1 s, 2247 ms |

MOTIS starts in 3.3–3.5 s instead of 4.0 s. With 1.1 GB, far too little (ext4 reads 28 GB again for 80
requests):

| | Cold, 1 client | 4 clients | 8 clients |
|---|---|---|---|
| ext4 | 68.4 / 68.8 s | 78.7 / 78.4 s | 73.7 / 69.4 s |
| EROFS zstd 4K | 71.8 / 72.1 s | 121.0 s | 111.5 s |
| EROFS lz4 4K | 71.6 s | 99.1 s | 92.7 s |
| btrfs zstd | 104.1 s | 252.5 s | 247.2 s |

## The same answers

| Check | Result |
|---|---|
| Each packed file against the plain one, `cmp` (every swap does this too) | identical |
| `scripts/bench/valhalla-compare.py`, plain against packed graph, Luxembourg and Lake Constance | 219 requests, 0 differ |
| `scripts/data/bench-transit.py direct`, plain against packed timetables | 166 answers, 0 different (plans p50 404 and 391 ms) |
| Offline region files from the packed store against those cut from the graph, 3 areas in Belgium and Luxembourg, `.routing.tar` and `.routing.tar.gz` | identical (up to 1.01 GB) |

## The operation, tried in the VM

As `owm`, with the serve host's layout, compose file and scripts:

| Tried | Result |
|---|---|
| `setup-packed-files.sh` as root, then everything else as `owm` | works through the `sudo` rule |
| `swap-staged.sh` with a staged timetable | packed 2149 → 519 MiB in 2.5 min, MOTIS healthy 17 s after its restart |
| The daily upload: `upload-transit.sh` with the restricted key, then `refresh-transit.sh` | 0.40 GB sent for 2.2 GB, packed, live, the upload deleted |
| An upload with an image in it, the refresh killed while it copied, then the boot service | only the two images of the host itself are mounted. The same upload in one piece is rejected |
| `swap-staged.sh` with a staged graph | packed 8015 → 3455 MiB in 9.5 min, compared in 2.5 min, Valhalla gone for 25 s, the old graph deleted. `data/valhalla` 9.1 → 3.6 GB |
| A graph that fails the health check | rolled back by itself to the packed graph before it |
| `build-routing.sh swap`, then `rollback` | both packed graphs moved with their folders, still mounted |
| Offline region recipes over a packed graph | the same `.routing.tar` as from the plain file |
| No helper installed | the graph stays a plain file, exit status 0 |
| `unpack`, then `pack` on the live timetables | MOTIS healthy after each |
| Hard reset (no shutdown) | both images mounted before Docker started, both services answered 88 s after boot |

## Packing while it downloads

The monthly graph comes from a GitHub release. Unpacked first and then packed, it lies on the disk
twice, which for Europe was the peak of the whole update. What was looked at to pack it on arrival:

- `mkfs.erofs --tar=f <image> -` reads a tar from its input and packs with zstd, but it writes the
  contents to the disk unpacked first. That saves nothing.
- From a folder, `mkfs.erofs` opens each file once, in the order of the names, and reads it from start to
  end. So `scripts/data/pack-stream.py` mounts a FUSE folder that shows the files of the release, and
  each read waits for the next bytes of the download. No root needed, 24 MB of memory for `mkfs.erofs`.
- After a read error `mkfs.erofs` 1.8.6 ends with status 0, or never. So `pack-stream.py` decides itself
  whether everything arrived, and stops it.

The graph of the seven countries with the lower bounds for long routes (ADR 0023), 15.11 GB of files and
7.02 GB to download, with `region-update.sh map` in the VM:

| | Plain first, then the graph packed (bounds stay plain) | Packed on arrival, bounds too |
|---|---|---|
| Most used on the disk above the start, chunks of the download and `traffic.tar` included | 17.99 GB | 9.86 GB |
| In the end | graph 3.62, bounds 5.78 GB | one image of 7.05 GB: graph 3.62 (43 %), bounds 3.43 (59 %) |
| Download and packing | 1.5 + 6 min | 12.6 min |
| Reading every file back from the image, against the release's SHA-256 | (compared with the plain file, in the 6 min) | 32 s |
| Valhalla gone | 17 s | 16 s |

It takes longer because one core packs the bounds as well. For Europe's ~55 GB that is about 50 min
_(estimate)_, while the old graph still answers.

Long routes read the bounds. The same packed graph with plain and with packed bounds, on the busy PC,
two runs each, all costs, times and lengths the same:

| | Bounds | Cold | Warm (best) | Read from the disk |
|---|---|---|---|---|
| Car, 12 routes from 300 km | plain | 10.0 / 7.9 s | 1.16 / 0.89 s | 625 MiB |
| | packed | 10.0 / 7.9 s | 1.19 / 0.93 s | 607 MiB |
| Bicycle, 3 routes of 100–320 km | plain | 14.1 / 14.4 s | 5.2 / 4.9 s | 499 MiB |
| | packed | 12.9 / 13.5 s | 4.5 / 5.3 s | 457 MiB |

What happens when it goes wrong, with Luxembourg's graph (73.5 MB, packed 37.0) in the VM:

| Tried | Result |
|---|---|
| Killed (`SIGKILL`) while it packs, then run again | starts the graph over, live, healthy |
| Hard reset while it packs, then run again | the same |
| The new graph fails the health check | rolled back to the packed graph before it. The next run goes live |
| The helper can't mount the image | the live graph stays. The next run takes the graph plain, and says so |
| `python3-fusepy` isn't there | the graph arrives plain, and is packed before the swap as before |
| A download that is cut, too long, or has another hash (in a container) | no image, no `.part` left, exit status 1 |

## What it doesn't solve

- **The peak during a swap of something that arrives plain**: the graph from `monthly-update.sh`, and the
  daily timetables. The serve host packs right before the swap, so for that time the staged files lie
  there plain and packed. The graph from `region-update.sh` no longer does
  ([below](#packing-while-it-downloads)).
- **The timetables could be packed from the upload the same way**, without the checked copy: 21 GB less for
  Europe for some minutes a day. Not done, because the peak is elsewhere (the monthly basemap).
- **The packed tiles of the offline regions** (`.sources/<graph>.tar.packed`, 41 % of the graph) are
  still a second packed copy. Making them on request needs their sizes and hashes beforehand.
