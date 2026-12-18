# MOTIS patches

The daily timetable import needs `nigiri.ticketing.patch`, a backport of
[nigiri#465](https://github.com/motis-project/nigiri/commit/6d53260ba1998a542df64ef47d1120cd296c89bb).
MOTIS 2.11.4 writes into two empty bitmaps on `ticketing_type=1`. Grow them to the
timetable's trip and location counts as each feed loads, preserving earlier feeds' bits.
This only changes the importer. Rebuild older `-mmap` images used for imports. Once
MOTIS pins a nigiri with that fix, drop this patch from the build and keep the
[offline regression check](../../../docs/data-sources/transit.md#import).

## Memory patches

MOTIS 2.11.4 (the latest release, and `master` as of 2026-11-18) reads its two biggest files
into the heap with `cista::read`: the timetable `tt.bin` (1.4 GB for DE + NL + LU) and the
street graph's `osr/routing.bin` (1.7 GB). Together that's ~3.1 GB of anonymous memory, which
the kernel can only swap out, never drop. These patches map both files **copy-on-write**
(`MAP_PRIVATE`) instead. Deserialization still rewrites the stored offsets into pointers, but
that only touches the pages that hold pointers (15 MB of `tt.bin`, < 1 MB of
`routing.bin`). The rest stays page cache: the kernel drops it under memory pressure and
reads it back from disk when it's needed again.

| Patch | Change |
|---|---|
| `cista.patch` | `mmap::protection::PRIVATE` (Linux/macOS `MAP_PRIVATE`, Windows `PAGE_WRITECOPY` + `FILE_MAP_COPY`; never resizes or writes the file) and a `prot` parameter for `read_mmap()` |
| `nigiri.patch` | `timetable::read()` uses `read_mmap(…, PRIVATE)` |
| `osr.patch` | `ways::routing::read()` uses `read_mmap(…, PRIVATE)` |

Effect (`docs/data-sources/transit.md#memory`): 0.2 GB heap instead of 3.2 GB, identical
responses, same speed; full speed needs 6 GB instead of 7 GB for DE + NL + LU, and below that
it slows down instead of running out of memory.

The patches are against the dependency commits pinned by MOTIS v2.11.4 (cista `f89fd09`,
nigiri `18bf63c`, osr `248b798`). `scripts/data/build-transit-motis.sh` builds
`localhost/openwebmap-motis:2.11.4-mmap` from them. It uses the build image and upstream
image pinned by digest, and checks afterwards that the patches are still applied.
`MOTIS_IMAGE` selects it for the `motis` service and for `import-transit.sh`; how it gets to
the server: `docs/data-sources/transit.md#memory`.

## Optional CPU query patch

`MOTIS_RAPTOR_BY_VIA=1 scripts/data/build-transit-motis.sh` builds a separate
`localhost/openwebmap-motis:2.11.4-mmap-raptor` image. It uses
`data/transit/motis-src-raptor` by default. Give it a separate `MOTIS_SRC` when overriding
the source directory to keep the original build available for comparison.

The additional `nigiri-raptor.patch` sizes query buffers for the number of via stops
the CPU search actually handles and allocates the bounds matrix only when PONG needs it.
Without vias, a fresh RAPTOR or one-to-all query saves 168 bytes per timetable location,
and PONG saves at least 136. A query with two vias still has all three sets of labels.
The timetable format stays the same. The [capacity check](../../../docs/research/2026-12-transit-capacity.md)
describes the measurements and the comparison using `bench-transit.py direct --raptor`.
The patch adds `raptor_state.requested_vias` to Nigiri's `nigiri-test` target. It checks
the last round and location at all three dimensions, including shared buffers in PONG.

## Optional GTFS import patch

`MOTIS_COMPACT_IMPORT=1 scripts/data/build-transit-motis.sh` builds
`localhost/openwebmap-motis:2.11.4-mmap-compact` in
`data/transit/motis-src-compact`. Setting both options adds
`-raptor-compact` to the normal tag and source directory. Use a separate
`MOTIS_SRC` for each combination if overriding the directory. For a build
on the shared development machine, run the script through
`scripts/dev/heavy-lock.sh --` in the main checkout.

`nigiri-compact.patch` allocates the GTFS trip's Flex, frequency, stay-seated
and ticketing containers together on first use. It frees temporary times
and lookup tables after their last use. The resulting timetable can be
read by the regular server. Use this build for **isolated comparison
imports**. The nightly job keeps its existing upstream image.

The [import measurements](../../../docs/research/2026-12-transit-capacity.md#import-memory)
include a successful 4 GiB Germany and Luxembourg import and the checks
against the original data. The additional test
`gtfs.optional_ticketing_keeps_stop_positions` checks ticket flags and
identifiers, including an unavailable intermediate stop. The separate
`nigiri.ticketing.patch` above supplies the bitmaps in all image variants.

## Mapped files

**Data files must not be rewritten in place while a server maps them** (with `MAP_PRIVATE`,
pages that were never touched show the new file contents). That rule already applies to
every other MOTIS file (they're all `mmap`ed). `import-transit.sh` writes into
`data/transit/build` and swaps in a copy, so the files the server maps are never touched.

Drop each patch when an upstream release includes the change. When all are upstream,
switch the import workflow and server back to the upstream image. Remove the image
cache, this directory and `build-transit-motis.sh`.

## Upstream PR draft

For the owner to open. Three small PRs (cista first, then nigiri and osr, then a MOTIS dependency
bump), or one MOTIS PR that bumps all three. Not opened yet.

> **Map tt.bin and routing.bin copy-on-write instead of reading them into the heap**
>
> `motis server` reads `tt.bin` (nigiri) and `osr/routing.bin` with `cista::read`, so both
> live in anonymous memory. For Germany + Netherlands + Luxembourg that's 1.4 + 1.7 GB of
> heap. It can't be reclaimed without swap, and a host with less RAM than "all of MOTIS'
> data" thrashes. All other big MOTIS files are already `mmap`ed.
>
> Both structures use `cista::raw` containers, so deserialization writes pointer fixups
> into the buffer, and a read-only `MAP_SHARED` mapping (`cista::read_mmap`) doesn't work.
> This adds `cista::mmap::protection::PRIVATE` (`MAP_PRIVATE`, `PROT_READ | PROT_WRITE`;
> `PAGE_WRITECOPY` / `FILE_MAP_COPY` on Windows) and lets `read_mmap()` take the
> protection. `nigiri::timetable::read()` and `osr::ways::routing::read()` use it. Only
> the pages with pointers become anonymous; everything else stays file-backed page cache.
>
> Measured with v2.11.4 on DE + NL + LU (4.35M trips, 60 days), Linux 6.18, 12 cores:
>
> | | v2.11.4 | patched |
> |---|---|---|
> | anonymous memory after start | 3.09–3.24 GB | 0.18–0.20 GB |
> | anonymous memory after 150 plan/stoptimes requests | 3.4–3.6 GB | 0.39–0.53 GB |
> | `tt.bin` / `routing.bin` written pages | – | 15 MB / < 1 MB |
> | startup until first answer | 6–12 s | 6–8 s |
> | plan p50 / p95 (21 city pairs, 6 runs each, alternating) | 127.5 / 346.8 ms | 122.8 / 343.7 ms |
> | stoptimes p50 / p95 | 1.9 / 3.9 ms | 1.9 / 3.9 ms |
> | responses (50 queries: plan, stoptimes, trip, map/stops) | | identical (apart from `debugOutput` timings) |
>
> Under a container memory limit (no swap, page cache evicted before each run), plan p50 / p95:
>
> | limit | v2.11.4 | patched |
> |---|---|---|
> | none | 142 / 370 ms | 147 / 404 ms |
> | 7 GB | 154 / 361 ms | 174 / 416 ms |
> | 6 GB | 370 / 893 ms | 144 / 388 ms |
> | 5 GB | 851 / 1157 ms | 516 / 1237 ms |
> | 4 GB | 3.6 / 5.0 s | 1.2 / 2.0 s |
> | 3 GB | out of memory at start | 2.2 / 4.4 s |
>
> The data a broad query mix touches stays the same size, but the kernel can now evict
> its cold parts, so full speed needs 1 GB less. Below that MOTIS slows down gradually
> instead of being killed. Routing speed with enough RAM doesn't change measurably. The patch loses the transparent huge pages the heap
> copy got: Linux refuses huge pages for a `MAP_PRIVATE` file mapping once it has
> copy-on-write pages. We also tried getting them back: re-map the clean 2 MB chunks
> without an `anon_vma`, then `MADV_HUGEPAGE` + `MADV_COLLAPSE`. That worked (1.32 of 1.34
> GB of `tt.bin` PMD-mapped) but made no measurable difference either, so it's not part of
> this PR.
>
> Caveat: like every other mmapped MOTIS file, `tt.bin` and `routing.bin` must not be
> rewritten in place while a server uses them (import into another directory and swap it in).
