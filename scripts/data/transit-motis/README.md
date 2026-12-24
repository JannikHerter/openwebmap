# MOTIS patches

The daily timetable import needs `nigiri.ticketing.patch`, a backport of
[nigiri#465](https://github.com/motis-project/nigiri/commit/6d53260ba1998a542df64ef47d1120cd296c89bb).
MOTIS 2.11.4 writes into two empty bitmaps on `ticketing_type=1`. Grow them to the
timetable's trip and location counts as each feed loads, preserving earlier feeds' bits.
This only changes the importer. Rebuild older `-mmap` images used for imports. Once
MOTIS pins a nigiri with that fix, drop this patch from the build and keep the
[offline regression check](../../../docs/data-sources/transit.md#import).

## The same train in two feeds

`nigiri-merge.patch` (import only) changes which copy stays when two feeds have the same train
(`merge_dupes_inter_src`). nigiri keeps the copy whose days include all of the other's. On equal days,
and for the common days when each has days of its own, it is usually the one whose feed id comes later in
the alphabet (MOTIS sorts them). It doesn't look at the copies' boarding rules, so a
ride that one feed allows can disappear: a TGV that the Swiss feed lets people board in Mulhouse for Basel
was replaced by SNCF's copy, which forbids it that day.

With the patch a copy can stand for the other one only if passengers can board and alight wherever the
other one lets them. When each allows something the other doesn't, both stay. Copies with the same
rules are merged as before, and so are copies within one feed. One more rule, for a file added later next to
the countries' main ones: of two copies that are equally good, the one from a feed named in
`NIGIRI_MERGE_KEEP` stays (blanks between the ids; `import-transit.sh` names the `required` feeds), on all
days it has. The times to change at a station come from the file its stop is from, so a Swiss train that moves to the French
file's stop loses the Swiss ones: 1.4 % of the connections near the French border were over 2 min worse or gone (2026-12-24). nigiri's `master` still has the
old rule (2026-12-23). An image built before this patch has the same name, so rebuild older `-mmap`
images used for imports. The patch has a test (`loader.merge_inter_src_keeps_boarding`); the image
build doesn't run it.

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

**Data files must not be rewritten in place while a server maps them** (with `MAP_PRIVATE`,
pages that were never touched show the new file contents). That rule already applies to
every other MOTIS file (they're all `mmap`ed). `import-transit.sh` writes into
`data/transit/build` and swaps in a copy, so the files the server maps are never touched.

When an upstream release includes the memory and ticketing fixes, switch the import
workflow and server back to the upstream image and remove the image cache, this directory and
`build-transit-motis.sh`.

## Optional builds for comparison

The daily import and server keep the regular `-mmap` image. Both options below default
to off. All four combinations include the ticketing fix and use the same timetable
format. The suffix is appended to both the image tag and `data/transit/motis-src`.
When overriding `MOTIS_SRC`, use a separate directory per combination.

| Build setting | Suffix | Effect |
|---|---|---|
| `MOTIS_RAPTOR_BY_VIA=1` | `-raptor` | Size CPU labels for 0, 1 or 2 via stops. Allocate bounds only for the rounds PONG needs. |
| `MOTIS_COMPACT_IMPORT=1` | `-compact` | Allocate GTFS Flex, frequency, stay-seated and ticketing fields on demand. Release intermediate times and trip lookups after their last use. |
| Both | `-raptor-compact` | Apply both patches. |

### Germany and Luxembourg trial, 16 December 2026

The trial used MOTIS 2.11.4, DELFI and ATP, 60 days, shapes and transfers, with
realtime off. It predates the ticketing backport. The two comparisons were separate.

- **Import.** With three CPUs, 6,400 MiB and no swap, peak anonymous memory sampled
  every 200 ms fell from 4,520–4,561 to 3,660–3,679 MiB in two runs each. All runs
  filled the cgroup including page cache. At 4 GiB the compact import finished and the
  kernel killed the control. Both loaders used the same experimental routing code,
  which does no searches during import. The imports matched on 104 logical fields,
  feed metrics and ten shape files. Even control imports can differ in binary layout.
- **Queries.** With the same timetable, a 2 GiB limit and four clients making 32 PONG
  requests without vias, peak process RSS fell from 1,569–1,571 to 1,227–1,235 MiB
  in two runs each. The 440 serial answers matched both when changing the query
  buffers and when serving the compact import with the regular server. This covered
  788 itineraries and excluded `debugOutput` after checking the chosen algorithm.
  Another 16 three-hour one-to-all queries matched on all 859,605 results. Median
  serial plan time went from 788 to 991 ms in one run each on a shared host.

**Mixed traffic remains unproven.** With four clients and the usual 20-second limit,
the original differed from its serial reference on 4, 1 and 2 of 56 answers across
three runs. The via-count build differed on 3, 1 and 1. A search can time out between
interval extensions and still return HTTP 200 with fewer journeys. At a diagnostic
180 seconds both matched all 56. Keep the options off until the actual feed mix,
including optional fields and realtime, passes at the normal limits.

### Repeating the checks

On a build host, run `scripts/data/build-transit-motis.sh` with the chosen settings.
Use isolated imports with identical feed paths, first day and options. For query tests
serve the same import. For loader tests serve both imports with the regular server.
Use one private server at a time, with realtime off and a fresh output directory per run.
Set `API` to its URL ending in `/api`, `DATA` to the directory containing
`timetable_metrics.json` and `DE` and `LU` to the GTFS zips or unpacked feeds.

```bash
bench=scripts/data/bench-transit.py
"$bench" direct --raptor "$API" "$OUT/serial" "$DATA" "de=$DE" "lu=$LU"
for clients in 1 4; do
  "$bench" load --clients "$clients" --profile mixed --details "$OUT/details-$clients.json" \
    "$API" "$OUT/mixed-$clients.json" "$DATA" "de=$DE"
done
cmp "$OUT/mixed-1.json" "$OUT/mixed-4.json"
```

Check each build against its own single-client reference as above. Then run
`"$bench" compare "$A/serial" "$B/serial"` and `cmp "$A/mixed-4.json" "$B/mixed-4.json"`
on the two output directories. Check interval extensions, cursors and itinerary hashes
in the details files for differences. Repeat with `--profile pong` on fresh servers
for the no-via comparison. The patches add `raptor_state.requested_vias` and
`gtfs.optional_ticketing_keeps_stop_positions` to Nigiri's `nigiri-test` target.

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
