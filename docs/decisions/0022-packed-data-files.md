# 0022 — The largest data files lie packed on the serve host, in EROFS images

Status: accepted (2026-12-23)

## Context
Valhalla and MOTIS map their data into memory: the routing graph (`valhalla_tiles.tar`, 8.4 GB
for seven countries, ~42 GB for Europe _(estimate)_) and the timetables (`*.bin`, 2.25 GB, 10–15 GB
_(estimate)_). An update needs the new version next to the old one. Both pack well, to 43 % and
24 %, but ext4 can't compress, and neither service reads packed files. The aim is all of Europe on
the 320 GB disk there is.

Looked at (measurements: [research](../research/2026-12-packed-data-files.md)):

1. **EROFS** (chosen): a read-only file system in one file, in Debian 13's kernel with zstd and with
   mounts straight from a file. The page cache holds unpacked pages, so what is in use costs the same
   as before. Only a read from the disk unpacks something.
2. **btrfs with `compress=zstd` for `data/`**: needs no change in the scripts, only a one-time move of
   the data. It packs in blocks of 128 KiB and has to read and unpack a whole one for each page: random
   reads of the graph read ten times as much as ext4 and were 12 to 20 times slower, and the same
   routes needed more page cache. Memory is what Valhalla has least of.
3. **Patches in Valhalla and MOTIS** that read packed tiles: a cache of unpacked tiles in each
   process's own memory instead of the shared page cache, and patches to keep up.

## Decision
- **The serve host packs, right before a swap** (`scripts/data/packed-files.sh`, called by
  `build-routing.sh swap` and `swap-staged.sh`), not the build machine. The transfer is no smaller with
  a packed file (rsync compresses it to the same size), one script does it for every way the data can
  arrive, and root never mounts an image that came from outside: the key of the daily timetable upload
  must not reach the kernel's file system code.
- **The monthly graph is packed while it downloads** (`region-update.sh`, `scripts/data/pack-stream.py`), so the
  plain one never lies on the disk. The server still makes the image itself. mkfs.erofs can't read a
  stream: a tar on its input it writes to the disk unpacked first. But it opens each file once and reads it from
  start to end. So a small FUSE folder looks as if the files were there, and a read in it waits for the next bytes of
  the download. There is no plain file left to compare with, so the image is mounted and every file in it read back
  and compared with the SHA-256 of the release's `generation.json` before its link appears. Not chosen:
  - *An image from the build side, with its hash checked.* The hash says that the release has arrived whole, not that
    it is harmless. Root would mount a file system that a workflow made, and whoever can change that workflow or the
    release would reach the kernel's code. Now they can only change the files in it, as before. (A release that
    brings a `packed.erofs` of its own is refused.)
  - *Packing part by part, or a plain file whose read parts are punched out while it is packed*: works without FUSE, but
    the plain file has to arrive in step with the packing, which is the same machinery with more disk.
- **The lower bounds for long routes (ADR 0023) are packed with the graph**, to 58 %.
- **The image lies in the data folder and is mounted in it** (`<dir>/packed.erofs` on
  `<dir>/packed`), with links under the files' own names. A mounted folder can be renamed, so the
  swaps, the rollbacks and the containers' bind mounts work as before. What deletes such a folder
  unmounts it first (`packed-files.sh drop`).
- **4 KiB clusters, zstd level 3.** A page fault unpacks no more than what is read. Clusters of 16 and
  64 KiB save 1 and 3 % more of the graph and bring more into memory than was asked for.
- **`directio`**: otherwise the page cache holds the packed file as well.
- **Root's part is one small helper**, installed once by `scripts/setup-packed-files.sh`: it mounts and
  unmounts these images in the graph's and the timetables' folders, nothing else, and `owm` may run it
  through `sudo`. A systemd service runs it at boot, before Docker.
- **Plain files are the fallback everywhere.** They go only after the mounted copy was compared with
  them. A host without the helper, a failed packing or a failed mount leaves them as they are. A host that
  can't pack a stream (no FUSE; it tries a few bytes first) downloads the graph plain and packs it before the swap.
  If a stream's packing or mount fails later on, there is no plain file to go on with: the update stops with the live graph in
  place, and its next run downloads the graph plain.
- **`traffic.tar` stays plain** (live speeds are written into it), with holes where it is zero.
- **The offline regions no longer need the graph** ([ADR 0018](0018-offline-regions-as-recipes.md)):
  their hard link to it can't cross into the image, and kept the previous graph on the disk.

## Consequences
- Disk on the serve host: the graph 8.4 → 3.6 GB, the timetables 2.25 → 0.54 GB, the kept upload 2.2 GB
  → none, `traffic.tar` 0.76 → 0.22 GB. After a graph update the previous graph (8.4 GB) no longer stays
  until the offline regions are built again. For Europe the graph is ~18 instead of ~42 GB _(estimate)_.
- With `region-update.sh` a new graph needs the disk for its image and two chunks of the download (3.8 GB). With
  `monthly-update.sh`, which copies the plain graph over, the live one, the staged plain one and its image lie there for
  ~12 min. So does a daily timetable: its upload, the checked copy and the image.
- The first read of a part after a restart takes the kernel longer: it unpacks 128 KiB around the page
  for ~0.15 ms, and reads half as much from the disk. The first pass of test requests took 5–6 % longer, later ones
  the same as before.
- **The pages in use have to fit in memory**, more than before. With too little of it, so that they are read
  again and again, Valhalla takes ~15 % longer than with plain files, MOTIS up to 1.5 times as long. On the serve
  host they fit: in 5.5 hours Valhalla read no page back, and MOTIS 11 MB in 7.4 hours. But MOTIS is at its limit of 2 GB, so
  give it more memory as countries are added. Watch `workingset_refault_file` in both cgroups. If it keeps
  growing, `PACK_GRAPH=0` or `PACK_TIMETABLES=0` in `infra/.env` turns packing off for that data set.
- A swap takes longer before it stops anything: ~12 min for the graph, 2.5 min for the timetables, one
  core at low priority. The unpacked files and the image lie next to each other for that time.
- Setting it up needs root once. `owm` is in the `docker` group, which is as good as root, so the
  `sudo` rule gives it nothing new.
- `rm -rf` on a folder with a mount in it fails halfway. Every script that deletes one calls `drop`, and
  so does whoever cleans up by hand. Going back to an older version needs `unpack` first.
