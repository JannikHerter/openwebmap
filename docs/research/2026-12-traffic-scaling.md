# The traffic service with more countries (2026-12-10)

Part of the scaling experiments that follow `2026-12-server-limits.md`. The question: what in
the traffic service's memory, startup and CPU per poll grows with the **routing graph**,
what grows with the **feeds**, how would it behave with a 5× graph (Europe: 36 GB of OSM
against 7 GB) and 3× the feeds, and what removes that growth without changing its output?

Measured on the dev machine (shared and overloaded: load ~60 on 12 cores, so times are
noisy; every A/B pair ran back to back). The box (openwebmap.org) was not touched. Numbers
marked _(estimate)_ are extrapolated, not measured.

## Short answer

- Three things grew with the graph: the **shortcut index** (56 MB, 10–22 s at every start,
  and a scan of all 724 k shortcuts at every write), the **archive reset** (all 0.63 GB of
  `traffic.tar` read at every start) and, through those two, **~1.4 GB of page cache charged
  to the container** at every start. For Europe that would be ~280 MB, ~1–2 min, a ~1 s scan
  every 30 s and ~4 GB read per start _(estimate)_. Both are fixed now, with identical
  output (`/v1` answers and archive bytes), see below. Nothing left in the service grows
  with the graph.
- **The box's "peak = limit" was page cache from those startup reads**, not process memory.
  Reproduced in an 832 MB cgroup: the old code hit the limit with 3,401 `memory.max` events
  in one start (the box had 3,491 in four days), the new one 0 after a clean restart.
- **Everything else grows with the feeds**: ~200 MB of JS heap and ~75 MB of match buffers
  for today's feeds. With 3× the feeds that is ~600 MB heap and ~225 MB buffers
  _(estimate)_: by the "cap ≈ 3.5 × live heap" rule (hosting.md) a ~2 GB heap cap. **That is
  the traffic service's limit for Europe**, and the candidates to shrink it are listed at the
  end (not done here).
- glibc allocator settings change little (−20 to −40 MB RSS, within the noise).

## How it was measured

Experiment files: `data/research/scale-2026-12/traffic/` (main checkout; not in git).

- `harness/rr.mjs` (a `--import` preload): records every `fetch` once (one poll of all 14
  feeds and the Valhalla requests, 132 MB, 2026-12-10 09:33), then replays it. On replay the
  clock stands still at the recording's time and each source polls exactly once, so two runs
  see the same inputs. A control server gives forced-GC memory numbers and heap snapshots.
- `harness/measure.ts <label> <source tree> replay [--cgroup=832M] [--archive=…]`: runs the
  service from a source tree on a sparse copy of `traffic.tar` and a copy of the match cache
  (never the Docker stack's), waits until every source polled and the archive was written,
  saves memory numbers, 15 `/v1` answers (sources, events in several views, summaries, flow
  shapes and speeds in the Randstad, Hamburg and Belgium, along a line) and every non-zero
  word of the archive. `--cgroup` runs it in a systemd scope with `MemoryMax` like the
  container's limit (with the archive copy evicted from the page cache first).
- `harness/diff-runs.mjs A B`: compares answers and archive words.
- The old code is `base-src/` (`git archive` of 18d97c8a).

Hamburg's flow was only partly matched (4 k of 24 k segments: the local match cache came from
the Docker stack, which runs an image without that source), so its share is low here.

## Where the memory goes (old code, all feeds polled once)

Heap snapshot after a forced GC, retained sizes (dominator tree, `harness/heap-summary.mjs`),
334 MB in all (JS heap 187 MB plus 132 MB of ArrayBuffers):

| What | MB | Grows with |
|---|---|---|
| `TrafficState`, of which NDW travel time's flow segments 49.8 and its edge speeds 14.9 | 84.5 | feeds (flow segments, matched edges) |
| `Matcher.memory`: packed match results of ~60 k locations | 63.8 | matched locations |
| `ShortcutIndex` (typed arrays) | 56.2 | **graph** (level 0/1 edges) |
| NDW site table (69.7 k sites) | 41.6 | feeds (sites) |
| Hamburg flow's last full download (24 k segments) | 21.4 | feeds |
| another source's poll closure (MIV configuration) | 10.6 | feeds |
| `Matcher.keys` (WeakMap of site-table keys) | 4.2 | feeds |

Per item, roughly: a flow segment ~750 B, a matched location ~1 kB (packed result,
key, entry), a site-table site ~600 B, an edge speed ~130 B. RSS after GC was 535–612 MB:
~170 MB on top of heap and buffers is Node/V8 itself, code and allocator slack.

## What grew with the graph, and the fix

### Shortcut index

Bidirectional A* reads live traffic from shortcut edges, so the writer gives every shortcut
over an edge with live data a speed. The old `ShortcutIndex` recovered **every** shortcut of
the graph at every start. It grows linearly with the level 0/1 edges (`harness/index-growth.ts`):

| Tiles | Edges | Shortcuts | MB | Build |
|---|---|---|---|---|
| level 0 | 1.78 M | 153 k | 10.5 | 2.0 s |
| level 1 | 6.92 M | 571 k | 45.7 | 7.6 s |
| 0 + 1 | 8.70 M | 724 k | 56.2 | 7.2–22.5 s (machine load) |

~6.5 bytes per level 0/1 edge: Europe ~280 MB and ~40–110 s _(estimate)_, plus 0.8 GB of
tiles read per start (Europe ~4 GB). And at every write (every 30 s and after each poll)
`shortcutSpeeds` scanned all 724 k shortcuts: 166–231 ms, ~1 s for Europe _(estimate)_.

**Now:** the shortcuts over an edge are looked up the first time the edge has live data. A
walk back along its road through the nodes Valhalla contracts (exactly two edges that can
form a shortcut, `CanContract` in `shortcutbuilder.cc`) to the node where shortcuts begin,
as Valhalla's `GraphReader::GetShortcut` does; there each shortcut is recovered with the
same `recoverShortcut` as before and kept if it contains the edge. Results are kept in
shared typed arrays for the life of the graph.

- **Same result.** For all 8,700,644 edges of levels 0 and 1 the lookup finds exactly the
  shortcuts the full index has the edge under, with the same edges in the same order
  (`harness/verify-shortcuts.ts`, 0 mismatches; no edge lies under two shortcuts; the check
  that stays in the repository, without the old index:
  `node packages/valhalla-traffic/scripts/verify-shortcuts.ts data/valhalla/valhalla_tiles.tar`,
  to run after a Valhalla upgrade and on the first graph of a much larger region). On the
  live edges of a run both give the same 24,304 shortcut speeds.
- Opening: 18–64 ms (1–1.5 s with a cold page cache), against 10–22 s.
- Memory: 15.5–16.7 MB for 123–147 k looked-up edges and 50 k recovered shortcuts (in the
  JS heap: heap +11 MB, ArrayBuffers −41 MB).
- Per write: 86 ms warm against 166–231 ms; the first write after a start looks up all
  edges once: 1.9 s (bench) to 6.9 s (under load), blocking. The old index blocked longer,
  before the service listened.

All of it now follows the edges the feeds cover, not the graph.

### Archive reset

On every start the writer cleared whatever a crashed predecessor left by reading the whole
archive: 0.63 GB, 3.2 GB for Europe. Valhalla 3.9.3 maps `traffic.tar` with `MAP_SHARED` and
reads only `traffic_tile_version` and the speed slots (`baldr/traffictile.h`;
`last_update` and the spares are unused), and `valhalla_build_extract` writes
`last_update = 0`. So the tile header can say whether a tile may hold speeds: `last_update`
is set (durably: one `fdatasync` per write that marks new tiles) before the first speed goes
into a tile, and cleared, with a mark in the unused `spare2`, once all its slots are 0 again,
at the reset and at a clean shutdown. A tile without the mark (a fresh archive, or one an
older writer touched) is read, as before.

One gap, only after going back to a traffic service from before this change: that writer
stamps a tile after its batch, not before. If it is killed between the two, on an archive
this writer had marked clean, the speeds of that batch sit in tiles the next reset skips,
and stay until the next graph build's new `traffic.tar`. After such a kill, don't start the
new service on that archive: swap in a graph build first.

| Start | Read | Time |
|---|---|---|
| old, any start | all 1,424 tiles, 0.63 GB | part of the 10–22 s startup |
| new, fresh or unmarked archive | all 1,424 tiles, once | 2.9–3.6 s |
| new, after a clean shutdown | 0 tiles | 161 ms |
| new, after a crash (copy taken while running) | the 180 tiles that had speeds | 913 ms |

A sparse `traffic.tar` (holes for the zeros) would work with Valhalla's mapping and save
disk (0.63 GB here, 22 MB of real data; Europe 3.2 GB), but no memory: holes still come
into the page cache as zero pages when read. Not done; `cp --sparse=always` or
`fallocate --dig-holes` would do it.

### The container limit

Same inputs, new code vs old, each in an 832 MB cgroup (`MemorySwapMax=0`):

| | Old | New, clean restart | New, after a crash |
|---|---|---|---|
| cgroup peak | **872 MB (= limit)** | 819 MB | 872 MB |
| `memory.max` events | **3,401** | **0** | 1,105 |
| anon at the end | 530 MB | 532 MB | 533 MB |
| page cache at the end | 175 MB | 16 MB | 285 MB |
| read at startup (`rchar`) | 1.96 GB | 0.26 GB | 0.44 GB |

The process memory (anon) is the same; what reached the limit was the page cache of the
startup reads, charged to the container and reclaimed at the limit. The replay itself adds
page cache (the recorded responses are files, ~130 MB), so the new code's peak is lower in
production than here. After a crash the reset rewrites what the crashed run left, which is
dirty page cache until written back.

## What grows with the feeds (not changed here)

For Europe with ~3× the feeds, linear in feed items: ~600 MB JS heap and ~225 MB of match
buffers _(estimate)_, against ~200 + 75 MB now. Candidates, biggest first, all to be
measured the same way (heap and A/B answers):

1. **Flow segments are copies of the match shapes.** Each poll unpacks every cached match
   into objects and copies its shape into a new `Float64Array` per segment (`compactFlow`);
   the packed match already holds the same shape. Keeping segments as a reference into the
   matcher's packed buffer (plus speed and time per poll) would drop most of the 50 MB of
   NDW flow and the per-poll garbage.
2. **Matcher entries** (gone since, see [Matches on disk](#matches-on-disk-2026-12-23)): ~270 B of overhead each (hex key string, two objects, an ArrayBuffer
   with its own allocation) around ~650 B of data. One arena buffer for all packed matches
   and a numeric key would save ~15–20 MB of today's 64 _(estimate)_.
3. **Site tables and full downloads kept as `Position[]`** (NDW 42 MB, Hamburg 21 MB):
   `Float64Array` coordinates with a precomputed match key per site would keep a third of
   it _(estimate)_; the matcher's WeakMap of keys goes away with it.
4. **Edge speeds as Maps of objects** (~130 B per edge, and a merged copy at every write):
   typed arrays sorted by edge id, like `EdgeValues`, ~24 B per edge.

## The writer in a thread of its own (2026-12-23)

Recorded feeds of 23 December (113,464 items, 89,095 matched), every source polled and the
archive written after each round, old and new code side by side on one overloaded machine:
the times are high, compare them with each other. "3×" is the same feeds two more times,
moved to other places and to other tiles' edges.

| Longest time the event loop was held up (ms) | Old | New |
|---|---|---|
| first write after a start | 2,994 | under 50 |
| later writes | 380–1,067 | under 50 |
| polls, all matches cached | 841 | 124 |
| 3×: first write | 15,874 | 227 |
| 3×: later writes | 1,814–3,631 | under 50 |
| 3×: polls | 781 | 490 |

`traffic.tar` was the same byte for byte after every write (151,085 slots with a speed, 333,448
at 3×; only the tile headers' times differ) and so were the answers of eight `/v1` requests.
Longer than 100 ms at a time remain: parsing Hamburg's 22 MB JSON and building answers
for a view of a whole country (kept after the first request). `verify-shortcuts.ts` on the
whole graph with the index on typed arrays: 835,036 shortcuts, the same ones over each of the
10.4 M edges of levels 0 and 1.

A thread has a heap and malloc arenas of its own: at first the process held 70 MB more. Two
arenas for the whole process, a small young generation, and giving back the pages of the graph
after each lookup took that away. In a container with production's limits, three pairs of runs
side by side: 587 MB anonymous memory after GC before, 599 after; at most 645 and 671 MB. Two runs
of the same code differ by up to 100 MB.

## Matches on disk (2026-12-23)

What the main thread kept between polls after that, with today's feeds (heap + buffers, freed
one after the other):

| What | MB |
|---|---|
| 93,379 matches in the matcher's memory | 29.6 + 50.8 |
| 89,551 flow segments and their boxes | 20.8 + 17.2 |
| what the sources keep (Hamburg's last download, configurations) | 30.5 |
| events | 2.9 + 2.1 |

The matches were in memory because parsing their JSON from SQLite was most of a poll. SQLite now
holds the packed form (54.9 MB instead of 144.7; all 89,414 matches equal after unpacking), and the
service reads it on every poll: 8 µs of CPU per match instead of 1.5 from memory, 0.6 s per round
of all sources. The first start packs an old cache: 1.6 s of CPU, 150 MB written.

In the container, on average of two runs: 440 MB of anonymous memory after GC (587 before both
changes, 599 with the thread alone), at most 521 (645, 671). With the feeds three times over the
main thread keeps 342 MB of heap and buffers instead of 637. `traffic.tar` and eight `/v1` answers
are the same, also at 3×. What is left grows with the feeds' flow segments and speeds, no longer
with the matches.

The map itself costs next to nothing: opening and resetting an empty `traffic.tar` with five times
the tiles (7,420, 3.8 GB, made up from today's) took 79 ms of CPU instead of 20 and 2 MB more.

After a new graph every place is matched again. All recorded feeds against a Valhalla of their own
(2 cores) with an empty cache: every closure and roadworks source was done after 16 s, the detectors
after a poll or two. Only NDW's 65,657 travel times take ~35 min _(estimate: 4,000 per poll, one
every 2 min)_. So matches aren't carried over to the new graph.

Looked at and left:

- glibc `MALLOC_ARENA_MAX=2` without the thread: RSS after GC 566 MB against 503–521 MB without (worse).
  With `MALLOC_MMAP_THRESHOLD_=131072 MALLOC_TRIM_THRESHOLD_=131072` added: 482 MB, peak
  RSS 538 against 547–570 MB: −20 to −40 MB, about the spread between the two control runs.
- The `/v1` response caches (not measured here; ~24 MB of finished answers per
  architecture.md) grow with the views people ask for, not with the graph or the feeds.
