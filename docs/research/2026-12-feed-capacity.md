# Keeping live traffic in memory as coverage grows (2026-12-16)

The [previous replay](2026-12-traffic-scaling.md) found that after the shortcut index
changed, the number of measurements and matched roads drove traffic memory. In particular,
the Dutch site table held 41.6 MB, the matcher's memoized keys 4.2 MB and the flow lines of
the travel-time feed 49.8 MB. Those were measurements of real feeds on 2026-12-10.

## What changed

- Each flow snapshot and each load of the NDW site table has its own coordinate pool.
  Lines share 64 KiB buffers, so tens of thousands of small lines no longer each need an
  allocator call and an ArrayBuffer. Oversized lines get as much room as they need. The last
  view keeps its block alive, so keep the pool local to one batch that expires together.
- The representation for a matched line is two signed 32-bit integers per point when
  dividing them by a million gives back **both original doubles exactly**. This is the
  precision of Valhalla's polyline6. If even one coordinate fails that check, keep the
  entire line as doubles. This matters for interpolated detector endpoints, the NDW input
  coordinates and the exact boundary of a map view. The shape cache, drawing and thinning
  all use the same coordinates as before. Each poll also shares equal timestamp strings.
- NDW builds a `PreparedMatch` once per location when it loads the site table. It holds the
  usual match key and the compact input line. A hit in the memory cache needs only the key.
  Checking a match from SQLite or matching a new location still gets the original points,
  search radius, breakage distance and expected length. A new graph still invalidates the
  cached result. A new feed with stable sites can use the same mechanism.
- For a travel-time measurement, consecutive edges with exactly the same free-flow
  speed use one read-only speed record. Each edge still has its own entry in the
  map. The record changes with the speed or the next measurement, which has its
  own origin and slowdown.
- The writer used to copy the whole speed map to add shortcuts, create a record
  for every shortcut and keep two lists of changed edges to update tile headers.
  Now it sorts just the IDs, looks up the original measurements first and keeps
  only one ID per affected tile for each header update. Two ordered passes over
  the old and new speeds find changes and deletions. The archive still marks
  tiles dirty before writing any speeds so crash recovery can find them.
- The map service keeps a bounding box around all the events from each feed
  and another for its flow lines. A request skips a whole set of measurements
  when its box misses the view. A feed with a distant outlier still works, but
  the box lets more requests through to the original per-item checks.

No measurement, geometry point or speed is omitted. Poll intervals, freshness checks,
matching budgets, SQLite schema, traffic archive and service memory limits are unchanged.

## Replaying a larger feed

[feed-capacity.ts](../../apps/traffic/scripts/feed-capacity.ts) generates a **synthetic**
NDW travel-time feed, its site table and a private SQLite cache. It uses the service's
real XML parser, match cache, snapshot, speed merge and map response code. The earlier
all-feed recording was unavailable on this machine. A synthetic feed makes it possible
to scale the same input up and to repeat the measurement without asking a publisher for
data. Each site has 2–5 input points, a matched line with 13–25 points and 3–6 directed
edges. The first poll reads the matches from SQLite. Two more polls change the speeds
and then change them back.

For each poll the script hashes the complete merged edge-speed map, source status,
shape and speed responses in 25 views at three levels of detail, one summary per view
and both cache versions. It normalizes the random process epoch. Memory is measured after
the responses and forced garbage collection. Peak RSS includes the generator and transient
work. CPU time for checking the output includes JSON serialization and hashing.

The default test stresses **one component**. Other live feeds, the writer and shortcut index, HTTP
cache, simultaneous clients and the daily site table refresh all need additional memory.
The benchmark runs the polls in sequence and forces collection for measurement. Its
absolute numbers cannot be treated as a production capacity guarantee.

## Results on Linux with Node 24.18.0

One run per revision and size, each in a fresh cgroup with **1,088 MiB of memory, no
swap and a 768 MiB V8 old-space cap**, the settings of the 12 and 16 GB compose files.
Retained memory is JS heap plus ArrayBuffers after collection. RSS counts all resident
process memory. The cgroup also counts the file cache, including the generated feed and
the temporary match database. Values below are in MiB.

| Sites | Version | Polls completed | Retained after first | Retained after third | Peak RSS | Cgroup peak |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 60,000 | Before | 3 | 168.1 | 173.3 | 521.6 | 564.1 |
| 60,000 | With compact sites and flow | 3 | 122.0 | 127.1 | 407.2 | 451.1 |
| 60,000 | Also sharing speed records | 3 | 111.7 | 116.8 | 400.1 | 438.3 |
| 180,000 | Before | 1 | 489.5 | — | ≥909.4 | Killed at the limit |
| 180,000 | With compact sites and flow | 3 | 348.6 | 364.3 | 978.7 | 1,088 |
| 180,000 | Also sharing speed records | 3 | 317.7 | 333.4 | 817.1 | 1,022.6 |

At 60,000 sites the combined changes saved **33% of retained memory** and **23% of
peak RSS**. The two warm polls took 2.8 and 3.5 CPU seconds before, 4.9 and 4.6 after.
Checking the output took a total of 4.5 CPU seconds before and 7.0 after. The machine
was shared and the run is too short for a speed claim. Compact coordinates add a
division when reading points,
and a site table refresh now hashes every location, including ones with no recent value.

At 180,000 sites the kernel killed the previous version after its first poll. The new
version completed all three polls, merging 495,000, 405,000 and 495,000 directed edge
speeds respectively. Compact sites and flow alone had 655 cgroup limit events.
With shared speed records there were no limit or out-of-memory events and the first
poll's retained memory fell by **172 MiB** at the same cap. The 65 MiB left at the
peak offers little room for the other components listed above.

For the comparison at 180,000 sites we gave **only the old version in a separate
diagnostic run** a 1,536 MiB cgroup, keeping the 768 MiB V8 cap and no swap. It
finished with 505.3 MiB retained, 1,047.6 MiB peak RSS and a 1,272.8 MiB cgroup peak.
The service configuration is unchanged.

At both sizes the SHA-256 across three completed polls matched, including 525 map
response bodies and all merged edge speeds per size.

| Sites | Shared SHA-256 |
| ---: | --- |
| 60,000 | `ed922735426e90f5af805e7bc4e48d27bb2bf6b2351bceb9c3982b5af7a6bda1` |
| 60,000 with mixed speeds | `b86ffe1609b7c30a0c47eee9c9d5d4faeca7a90ec77a029beae98358d7ae71e2` |
| 180,000 | `19a24d7a8aa83cba10f0200879d15d5249b4aa04533f7f4c2ab2a3e0a23445e2` |

A follow-up with 3,000 sites alternated the same two input files over 17 polls. Both
versions produced the same digest again. Over the last six polls retained memory
stayed between 21.2 and 21.5 MiB before and 18.5 and 18.8 MiB after.

### Varying the speeds

The default synthetic input favors sharing because each site has one free-flow speed.
Add `--mixed-speeds` after the site count to change it every second edge in four of
five sites. At 60,000 sites the answers again matched. Retained memory went from
173.3 to 120.5 MiB, peak RSS from 500.8 to 386.8 MiB and the cgroup peak from
542.2 to 425.2 MiB. Neither version hit the limit.

### Including archive updates

`--mixed-speeds --writer` passes every merged speed map through the actual archive
writer and shortcut index. These are private synthetic tiles. Each group has a
motorway with a shortcut over two edges in each direction and nine unrelated local
edges. The digest now also covers changed counts, closure and shortcut totals, the
tile headers and **every** eight-byte slot after each poll. Nonzero update times
are normalized to one so that a clean tile still differs from a dirty one.

All three updates agreed at each size, including 525 map responses per size.
The table gives MiB for one run per version. The last column counts
[`memory.events` max events](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory).
These count attempts to exceed the limit. The kernel can reclaim memory
to satisfy them. A completed run can still leave no room for other feeds.

| Sites | Version | Retained after third | Peak RSS | Cgroup peak | Limit events |
|---:|---|---:|---:|---:|---:|
| 60,000 | Before | 192.2 | 641.4 | 704.3 | 0 |
| 60,000 | After | 139.4 | 508.8 | 566.0 | 0 |
| 120,000 | Before | 368.4 | 992.8 | 1,088 | 401 |
| 120,000 | After | 262.6 | 825.9 | 992.3 | 0 |
| 180,000 | Before, diagnostic 1,536 MiB limit | 540.2 | 1,206.6 | 1,485.1 | 0 |
| 180,000 | After | 379.4 | 1,087.8 | 1,088 | 664 |

At 120,000 sites this saved 106 MiB of retained memory and avoided the limit
in the run with forced garbage collection between polls.
At 180,000 the new version reached it repeatedly, even with one feed.
We used the higher limit for the old version at 180,000 from the start because
the previous experiment had already exhausted 1,088 MiB without the writer.
The combined digests for 60,000, 120,000 and 180,000 sites respectively were
`f2c915e51b2ce242e9a2a5585de7f31eba4d87713f673523e517d64d69f2e7d7`,
`462bb46bd9e5c1606a89fb6b7e75688fc48d24c457cbc9c5b75a067be8037b44`
and `05bcc7e288fdd9f39014fb51aeff35675e57d2ecf36b59836b3d12a95bad4dc2`.

#### Normal garbage collection

The running service doesn't request garbage collection after every poll.
I repeated the new version without `--expose-gc`, under the same 1,088 MiB
cgroup cap without swap. I also tried two glibc arenas and a smaller V8
old-generation limit. All five runs completed all three polls and matched
the corresponding digest above. **All five also reached the memory cap.**
Use these measurements for sizing. Heap readings in these runs include
objects waiting to be collected, so they cannot measure retained memory.

| Sites | V8 limit, MiB | `MALLOC_ARENA_MAX` | Peak RSS, MiB | Limit events |
|---:|---:|---:|---:|---:|
| 120,000 | 768 | unset | 965 | 140 |
| 180,000 | 768 | unset | 1,097 | 1,527 |
| 180,000 | 768 | 2 | 1,103 | 1,678 |
| 180,000 | 576 | 2 | 913 | 457 |
| 180,000 | 576 | unset | 916 | 563 |

Process RSS can include shared pages charged outside the cgroup. The
cgroup also accounts for file cache and includes the fixture setup.
An event counts an allocation that required reclaim. No process was
killed in these runs. Lowering the V8 limit reduced the peak RSS in
this replay, but leaves less space for other concurrent feeds and can
increase collection time. Keep the existing heap setting until a
combined replay including the proposed sources confirms the margin.

#### Sharing the matcher's coordinate buffer

I also tried letting travel-time snapshots use the exact buffer from
the matcher's cache. The test only reused a polyline when the ordered
edge ranges covered the entire shape, sharing exactly the endpoint of
each consecutive pair. The existing split logic handled every other
case. All eight replays produced the same answers as the controls.

At 60,000 sites in two runs each, retained memory went from 139 to
131 MiB. At 180,000 it fell from 379 to 353 MiB. That's almost exactly
the space for a second copy of 19 points per site at eight bytes per
point. With normal garbage collection and the 768 MiB V8 setting the
180,000-site process peaked at 1,042 MiB and the cgroup still reached
its limit 1,363 times. With 576 MiB the figures were 878 MiB and 381.
These synthetic inputs always qualify for reuse. A real feed can save
less. The shared typed array would also give one snapshot a way to
change the cached results of future polls. I kept independent buffers.

#### Isolating the writer

[writer-capacity.ts](../../apps/traffic/scripts/writer-capacity.ts) isolates those
writes. At 90 pairs of tiles it supplies 495,000 speeds and derives 90,000 shortcuts.
It writes them all, repeats unchanged, deletes every fourth measurement and changes
some closures, then clears everything. Peak RSS includes constructing the test graph
and reading the archive for verification. CPU times cover the writer alone.

The four writes changed 585,000, zero, 234,000 and 438,750 slots in every run.
In two runs per version the old writer peaked at 361–363 MiB and the new one
at 293–303 MiB. Keeping binary searches in the new writer instead of the two
ordered passes gave 303–304 MiB. The six digests matched,
`c9b588ff1d23382d94e357d68ef13354674728d8050a7481e58a84764cc6cb28`.
CPU time for the four writes combined varied from 4.1 to 4.8 s before,
4.8 to 5.4 s with ordered passes and 3.8 to 4.2 s with binary searches.

We repeated each version four more times, interleaved on one logical CPU.
Median peak RSS was 375 MiB before, 302 MiB with ordered passes and 296 MiB
with binary searches. The corresponding median CPU times were 11.2, 10.5
and 13.5 seconds. All twelve digests matched. The ordered passes give
linear work after sorting the new IDs. The timings depend on CPU contention
and how many threads Node can use. The memory saving held in both tests.

## Looking at one country when twenty feeds are loaded

[view-capacity.ts](../../apps/traffic/scripts/view-capacity.ts) loads 20 synthetic
feeds in separate rectangles with 6,000 lines and 600 events each. It refreshes
all feeds four times, warms up on 45 views, then queries shapes, speeds, events,
events along a route and summaries. This measures the in-process work, including
serialization and hashing, with no network or response cache. Both generations
used one CPU each in four separate runs, in the order old, new, new, old.

| Work | Original CPU ms | With feed bounds, CPU ms |
|---|---:|---:|
| Four refreshes of all 20 snapshots | 383–442 | 408–449 |
| 400 local views, 0.1° per side | 3,536–3,615 | 354–404 |
| 100 views outside all feeds | 876–882 | 57–73 |
| Five wide views | 939–1,075 | 973–1,027 |

All 2,525 measured responses had the same combined digest in all four runs,
`71bdf3906b86fb329c90d062cf815cf4e9f22e6ea739639abc452eee34e2f4b3`.
The 400 local views returned 9,208 speeds, 708 events and 61 events along
routes. The five wide views included 30,315 speeds and 3,055 events. The
advantage depends on geographic separation. No improvement is expected for
requests spanning most of the data or feeds covering the same area.

### When measuring sites change

The flow API sends short numbers so a phone can join a new speed to
a saved road shape. Some sources use a new segment name for each
warning. The server used to remember every name a client had seen since
startup, including names absent from every active feed.

The new budget is twice the highest simultaneous count of segments across
the feeds, with a minimum of 65,536. The server checks on a shape change.
Once over budget it clears the names and starts a fresh epoch when it is
already invalidating both response caches. IDs remain stable within an
epoch. Both clients already check the epoch to handle service restarts.
A change means clients need to download the shapes again. A poll that
only changes speeds never rotates IDs. Between checks, the table can
grow by up to one more set of active segments.

In a synthetic replay, each of 1,024 polls kept one line and replaced
512 others. I requested both shapes and speeds after every poll, then
expired the feed. Under a 384 MiB limit with a 280 MiB Node heap, the
original code kept 524,289 IDs. The new code kept 65,537 after seven
epoch changes. Heap and ArrayBuffers after garbage collection fell
from **62.5 to 12.5 MiB** including a 9.1 MiB starting footprint.
Rejoining by ID and hashing the lines, speeds, free-flow speeds and
traffic levels gave the same result for all 525,312 segments. A feed
of permanent detector sites will see much less churn.

## Live routing check

Separately, both revisions ran as the full traffic service against Valhalla 3.9.3
and a private copy of the [Luxembourg graph](2026-12-routing-build-capacity.md). We
intercepted publisher requests with simulated DATEX II responses. Each revision started
with an empty match database. On the route from Luxembourg City (6.1288, 49.6116) to
Esch-sur-Alzette (5.98175, 49.4977), we simulated a travel-time reading at 26–34% of the
distance, a mandatory closure at 52–55% and a loop detector reading at 71–73%.

Both services reported one item and one match on each of `ndw-speed`, `ndw-traveltime`
and `ndw-closures` at `/v1/sources`, with zero matching errors. Both wrote 8 regular edges
and 4 shortcuts, including one closure on each. All archive speed slots matched byte for
byte, excluding tile header timestamps. GeoJSON and polyline flow shapes, speeds, events,
summaries and the following route shapes agreed after removing the per-process flow epoch.

- Without `current` the 19.285 km route crossed the closed edge and all nine vertices of
  the simulated closure.
- With `current` both the default and `prioritize_bidirectional` routes were 19.300 km and
  avoided the closed edge and all nine vertices. We checked route vertices directly and
  also matched the route back to edges with `/trace_attributes` in `walk_or_snap` mode.
- Shutting each service down restored the original speed slots and route.

This checks the writer and routing separately from the memory experiment. No live
publisher requests or production traffic archives were involved.

## Reproduce the memory experiment

From the repository root with Node 24 and dependencies installed, compare to `fa1a944c`
using the same dependencies and benchmark. This creates a private scratch tree below
`data/research`, runs each version separately and removes the tree even if a process
hits the cgroup limit. No run opens the live archive or the service's match cache.

```bash
(
  set -euo pipefail
  mkdir -p data/research
  old=$(mktemp -d "$PWD/data/research/traffic-before-XXXXXX")
  trap 'rm -rf -- "$old"' EXIT
  git archive fa1a944c apps/traffic/{src,package.json} | tar -xf - -C "$old"
  ln -s "$PWD/apps/traffic/node_modules" "$old/apps/traffic/node_modules"
  mkdir "$old/apps/traffic/scripts"
  cp apps/traffic/scripts/{feed,writer,view}-capacity.ts "$old/apps/traffic/scripts/"
  cat >"$old/run" <<'SH'
cd "$1" || exit 1
for app in "$1/apps/traffic" "$2/apps/traffic"; do
  for sites in 60000 120000 180000; do
    echo "$app $sites"
    systemd-run --user --scope --quiet -p MemoryMax=1088M -p MemorySwapMax=0 -- bash -c '
      cg=/sys/fs/cgroup$(cut -d : -f3 /proc/self/cgroup)
      node --max-old-space-size=768 --expose-gc "$@"
      status=$?
      echo "Cgroup peak in bytes $(cat "$cg/memory.peak")"
      cat "$cg/memory.events"
      exit "$status"
    ' bash "$app/scripts/feed-capacity.ts" "$sites" "${@:3}" || echo "Replay failed with status $?"
  done
done
SH
  scripts/dev/heavy-lock.sh -- bash "$old/run" "$old" "$PWD"
)
```

For the combined run, append `--mixed-speeds --writer` after `"$PWD"` in the
`heavy-lock.sh` command. For the writer alone, replace `feed-capacity.ts` with
`writer-capacity.ts` and use `for sites in 90; do`. For views, use
`taskset -c 6 node --max-old-space-size=256 --expose-gc "$app/scripts/view-capacity.ts"`
once per version in the outer loop, selecting an available CPU.
To reproduce the separate
diagnostic run, set `MemoryMax=1536M` and select only the
old version and 180,000 sites in the loops. On a system without user cgroups, the Node
command alone reproduces the answers and retained memory measurements without imposing
a hard limit on the process.
