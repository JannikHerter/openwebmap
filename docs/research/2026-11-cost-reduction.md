# Hosting cost reduction (2026-11-26)

Follow-up to `2026-11-hosting-costs.md`, whose plan was a €59/month 64 GB dedicated server.
Question: what makes the stack big, what can shrink it, and is a rewrite (e.g. Rust) worth it?
Everything below was measured on the local DE + NL + BE + LU stack unless marked _(estimate)_.
The host was under heavy load during the runs (load 18–26 on 12 cores, swapping), so
absolute latencies are pessimistic; comparisons between configurations hold. Experiment
scripts and raw results: `data/experiments/` (git-ignored).

## Outcome, step 1 (implemented 2026-11-26; step 2 below changes the limits)

The 64 GB were never needed for serving: they were headroom for **monthly rebuilds on the
same box**. With the builds moved to a temporary hourly server and four changes below, the
whole stack serves from a **16 GB VPS (~€14/month excl. VAT, netcup VPS Lite 3)** and is
**at least as fast and at least as good** as before (measured below). Transitous (stage 2 of
the analysis) was not pursued; we keep our own MOTIS.

| Change | Before | After |
|---|---|---|
| Builds | on the serving box (needs 64 GB) | `scripts/data/remote-build.sh` on an hourly server (< €1/month) |
| Search | Photon (Java/OpenSearch): ~2 GB heap + 5–6 GB page cache, 14.7 GB index | `apps/geocoder` (Rust, ADR 0011): ~0.1 GB process, 1.25 GB limit incl. cache, 5.8 GB index; better recall in every category on hidden query sets |
| Public transport | MOTIS 2.11.4, 3.2–3.9 GB anonymous | same MOTIS with a private-mmap patch (`scripts/data/transit-motis/`): 0.5–0.9 GB anonymous, identical answers, 7 GB limit |
| Routing | Valhalla keeps 1–2.7 GB of search memory | `thor.clear_reserved_memory`: 0.5–1 GB process |
| traffic / places | ~1 GB / peaks 0.9 GB | 0.4–0.5 GB / peaks ~0.5 GB, identical API output |

The 16 GB box runs with hard per-service limits (`infra/compose.16gb.yml`): MOTIS 7 GB,
Valhalla 5.25 GB, geocoder 1.25 GB, traffic 0.75 GB, places 0.6 GB, gateway 0.125 GB. Hard
limits, because the page caches of Valhalla, MOTIS and the geocoder would otherwise evict
each other (Docker's `mem_reservation` doesn't protect them under `system.slice`).

**Whole stack, before vs after** (`data/verify/run-ab.sh`, git-ignored like the other experiment scripts: routing, search and transit load
at the same time through the gateway; both stacks started with cleared page caches, 3 min
warm-up, 4 min measured; median over passes of p50 / p95). Before = main (Photon 4g, official
MOTIS, Valhalla defaults, old traffic/places, no limits); after = this setup with
`infra/compose.16gb.yml`:

| | Before (no memory limits) | After (16 GB limits) |
|---|---|---|
| Routing, all 367 requests | 13 / 164 ms | 10 / 139 ms |
| Routing, car long-distance | 385 / 965 ms | 337 / 851 ms |
| Routing, elevation (`/height`) | 3 / 6 ms | 3 / 28 ms (other run: 2 / 4) |
| Search, typing round (4 requests) | 43 / 92 ms | 8 / 29 ms, at 4× the request rate |
| Search, reverse | 12.5 / 29 ms | 5.9 / 9.9 ms |
| Transit, plan | 220 / 673 ms | 226 / 670 ms (other run: 198 / 666) |
| Transit, departures | 6.3 / 11.2 ms | 5.0 / 9.8 ms |
| Errors, OOM kills, restarts | 0 | 0 |

The one tail that got slower is `/height`: under its 5.25 GB limit Valhalla keeps less of
the 2.3 GB elevation data in the page cache (p95 of 15 requests per pass, i.e. one slow
request). `VALHALLA_MEMORY=5.75g` on a box with a little more RAM avoids it.

**Search quality** (share of queries with the expected result first / in the top 5; 3,177
queries per set over DE, NL, BE, LU from `apps/geocoder/eval/gen.ts`; per category in
`docs/architecture.md`). On two sets generated after all tuning and never used for it:

| | Photon | New geocoder |
|---|---|---|
| Holdout 3 (seed 4242) | 73.7 / 86.6 % | 77.6 / 90.4 % |
| Holdout 4 (seed 777, incl. 300 frequent names near the map) | 75.3 / 86.9 % | 79.5 / 90.8 % |

Every category is at least as good, apart from a few single queries per set (ties between
same-name objects, one bilingual street). Typing rounds as the app sends them are 2–4×
faster (1 client p50 / p95 ~4 / 15 ms vs ~13 / 32 ms); a single full query has a similar p95
(25 vs 22 ms) and a better p99. The web e2e suite (desktop + mobile) passes against it.

## Step 2: MOTIS without its street graph (implemented 2026-11-27)

MOTIS' own street graph (osr) duplicated Valhalla's road network and was most of MOTIS'
working set. `apps/transit` (ADR 0012) now computes the walks and the bike/scooter/car
sharing to and from the stops with Valhalla and gives MOTIS the times to the stops; sharing
was rebuilt (GBFS v1–v3, geofencing, the same return rules), not dropped. MOTIS: **1.5 GB
for full speed instead of 7 GB**, 2.1 GB of data instead of 8.4 GB, import ~1 min instead
of ~10. Same or better trips on random samples (docs/data-sources/transit.md#streets),
sharing plans ~2.5× faster at p95.

That frees ~5 GB. Whole stack, same benchmark as above (`run-ab.sh C`, p50 / p95):

| | Before (no limits) | 16 GB | 12 GB | 8 GB |
|---|---|---|---|---|
| Valhalla / MOTIS limit | – | 9.5 / 2 GB | 6 / 1.5 GB | 3.5 / 1.5 GB |
| Routing, all 367 requests | 13 / 164 ms | 10 / 143 ms | 10 / 142 ms | 16 / 202 ms |
| Routing, car long-distance | 385 / 965 ms | 358 / 910 ms | 352 / 916 ms | 495 / 1,310 ms |
| Routing, elevation (`/height`) | 3 / 6 ms | 2 / 4 ms | 2 / 4 ms | 30 / 41 ms |
| Search, typing round | 43 / 92 ms | 9 / 30 ms | 9 / 31 ms | 9 / 33 ms |
| Transit, plan | 220 / 673 ms | 198 / 471 ms | 196–209 / 463–598 ms (¹) | 200 / 465 ms |
| Transit, departures | 6.3 / 11.2 ms | 5.0 / 8.9 ms | 5.8 / 9.6 ms | 5.5 / 8.9 ms |
| Errors, OOM kills, restarts | 0 | 0 | 0 | 0 |

- (¹) After the review fixes (2026-11-27) the 12 GB p95 is 588–598 ms in two runs: the
  30 min walking tree of the long-walk query is no longer cached. p50 196 ms.
- **12 GB is enough** (`infra/compose.12gb.yml`): every row at least as good as before,
  including the `/height` tail that was the one regression of step 1. 16 GB measures the
  same (Valhalla used ~5.3 GB); the rest is headroom.
- **8 GB works** (`infra/compose.8gb.yml`) but routing is ~25 % slower at p95 and elevation
  profiles ~10×: Valhalla's 6.9 GB of tiles and 2.3 GB of elevation don't stay cached in
  3.5 GB, and there is nothing left to take from the other services without slowing them.
- 12 GB offers start around €6–8 / month _(verify; disk ≥ 100 GB)_; the 16 GB netcup box
  (€14) stays the safe choice with headroom.
- For the world map this removes osr's planet graph (~60–80 GB disk, tens of GB of cache).

## Step 3: CPU per viewer and delivery (2026-11-27)

RAM for the four countries is settled above; a look at what the stack costs per user found
these (measured on the local stack, warm):

| | Before | After |
|---|---|---|
| Traffic flow shapes, one view over the Randstad (`/v1/flow/shapes`) | 90–120 ms of the service's one thread per request, 55–70 ms for a 304 | under 1 ms from the second request for a view until a poll changes it |
| Traffic flow speeds, same view, every 60 s per viewer | 18 ms, 10 ms for a 304 | under 1 ms likewise |
| Web app text files (3.2 MB) | 825 kB gzipped by the gateway per request | 690 kB, Brotli copies written by the build |
| TLS without a CDN | not set up (HTTP/1.1 on :8080) | `infra/compose.tls.yml`: a Let's Encrypt certificate Caddy gets itself, HTTP/2 and HTTP/3 |
| Geocoder unit tests (`test:rust`) | 38 s every run | 38 s once, 12 s after a change, 0.4 s unchanged |

- The flow answers are kept per view (`apps/traffic/src/response-cache.ts`); the web app
  already asked for views on a grid. NDW's set of measured roads changes a little with
  most polls, so the shapes of a view are built about once a minute while someone looks at
  it, not once per viewer and request.
- Brotli copies need Caddy 2.11: 2.10 answers a precompressed file with 206, which the
  service worker's cache refuses.

**Looked at and left: the second route search for cars.** "X min slower due to traffic"
asks Valhalla for the same trip without live speeds: over 40 random city pairs that added
78 % to the routing time (4.2 s on top of 5.3 s). Cheaper ways don't hold up:

- Re-timing the live route's own shape without live speeds (`trace_route`,
  `shape_match: edge_walk`) takes 7–18 ms, but matched only 13 of the 40 shapes, and the
  fallback (`walk_or_snap`) is limited to 200 km.
- It would also change the number: where a closure makes the route take another road, the
  delay is against the road one would have taken, not the same road without traffic
  (one pair: 18 min against 3 min).
- `directions_type: none` for the comparison saves 2 % of its time (42 % of its bytes).

The images no longer have to be built on the serve host: CI builds and pushes them per
commit, the box pulls (`docs/hosting.md#deploying`). Still open from this look: e2e tests
and the geocoder eval in CI need a small fixture region (roadmap).

Below: the analysis that led here (before implementation).

## Where the memory goes (measured)

| Service | Footprint today | What it really is | After fixes |
|---|---|---|---|
| Valhalla (C++) | 1.2–5 GB | 0.5–2.7 GB anonymous (per-thread reserved memory never released) + tile page cache | **~3 GB** (0.5–0.8 anon + cache) |
| Photon (Java) | heap 4 GB, page cache 7–8 GB | needs only ~1 GB heap; latency depends on **5–6 GB page cache** | ~6 GB (stage 3: < 1 GB) |
| MOTIS (C++) | 3.8–4.5 GB | 3.2–3.9 GB anonymous: `tt.bin` (1.4 GB) and `osr/routing.bin` (1.7 GB) are read fully into RAM; + mmap'd street graph cache | patched image: 0.5–0.9 GB anonymous, **7 GB limit** for full speed with RT + GBFS (working set 6–7 GB, mostly reclaimable cache) (stage 2: 0) |
| traffic (Node) | ~1 GB | **leak**: 350 MB of decompressed XML kept alive by sliced strings | 0.4–0.5 GB (heap cap 512 MB; tighter caps cost CPU) |
| places (Node) | 0.3 GB, peaks 0.9 GB | charging feeds parsed whole every 5 min (37 MB GeoJSON, 58 MB CSV) | ~0.2 GB |

### Valhalla

Benchmark: 367 requests modelled on the app and the traffic service (car with live speeds
and alternates, bike/walk with elevation, trace_attributes, isochrones, height), random
trips across all four countries. Second pass, one client:

| Memory limit | p50 / p95 | Car long-distance p50 |
|---|---|---|
| none | 6 / 100 ms | 222 ms |
| 3 GB | 15 / 153 ms | 375 ms |
| 2 GB | 22 / 160 ms | 480 ms |
| 1.5 GB | 40 / 250 ms | 732 ms |
| 1.5 GB, **current config** | thrashes (single routes 59–101 s) | — |
| 1 GB | 79 / 369 ms, unusable with 4 clients | 1,328 ms |

- Set `thor.clear_reserved_memory: true` (in `scripts/data/valhalla-limits.sh`). That removes
  the thrashing and caps anonymous memory at ~0.5–1 GB. (`MALLOC_ARENA_MAX=2` was tested
  too and left out: it cost throughput with 4 parallel clients.) `mjolnir.max_cache_size` makes no difference (tiles come from the mmap'd tar).
- Plan ~3 GB including page cache. Uniformly random trips are a worst case; real traffic
  clusters around cities.

### Photon

Benchmark: the app's search pattern (up to 4 parallel requests per keystroke round, location
bias), reverse geocoding, `osm_tag` category lookups. Times are per keystroke round.

| Heap / container limit | Round p50 / p95 | Reverse p50 / p95 |
|---|---|---|
| 4g / none (today) | 19–32 / 47–72 ms | 4–8 / 11–18 ms |
| **1g / 6 GB** | 19–21 / 80 ms | 5 / 12 ms |
| 1g / 4 GB | 33 / 216–238 ms | 11 / 25 ms |
| 1g / 2 GB | 187–200 / 1,100+ ms | 53–70 / 89–140 ms |
| 512m / 1 GB | 818–1,327 / 2,400–4,200 ms | unusable |

- `-Xmx1g` is enough (no OOM in any run); the 4 GB default only wastes memory.
- The index can't be shrunk by import options: 80 % of its 44.8 M documents are house
  numbers, and dropping extra tags (−1 %) or languages (−5 %) barely changes the size.

### MOTIS

Plan p50 / p95 under a container limit, no swap, page cache evicted before each run
(docs/data-sources/transit.md#memory has the method and more rows):

| Memory limit | 2.11.4 | patched (private mmap) |
|---|---|---|
| none, no RT/GBFS | 142 / 370 ms | 147 / 404 ms |
| 7 GB, no RT/GBFS | 154 / 361 ms | 174 / 416 ms |
| 6 GB, no RT/GBFS | 370 / 893 ms | 144 / 388 ms |
| 4 GB, no RT/GBFS | 3.6 / 5.0 s | 1.2 / 2.0 s |
| 3 GB, no RT/GBFS | out of memory | 2.2 / 4.4 s |
| 7 GB, live config (RT + GBFS) | 202 / 491 ms | 162 / 396 ms |
| 6 GB, live config (RT + GBFS) | – | 185 / 577 ms |

Departures stay at 2–3 ms p50 in all of these. An earlier measurement here, with swap
(3 GB + 3 GB swap: 647 ms / 3.9 s), was too optimistic: page cache filled by earlier
containers wasn't counted against the limit.

- Config knobs don't help much: `street_routing: false` saves ~3.5 GB but breaks plans from
  coordinates (walking legs, sharing); shapes off saves ~0.7 GB disk only; a 14-day window
  instead of 60 saves nothing (each trip stores a fixed 512-day bitfield).
- **Private mmap (done, tested):** `nigiri::timetable::read` and `osr::ways::routing::read`
  now map their files copy-on-write instead of using `cista::read`
  (`scripts/data/build-transit-motis.sh`, image `localhost/openwebmap-motis:2.11.4-mmap`;
  upstream PR draft in `scripts/data/transit-motis/README.md`). Results:
  - anonymous memory: 3.2 GB → 0.2 GB after start, 3.5 GB → 0.5 GB after the benchmark
    (0.5–0.9 GB with RT + GBFS)
  - 50/50 responses identical
  - same speed
  - full speed without RT/GBFS at 6 GB instead of 7 GB; with the live config 7 GB is needed
    (6 GB: p95 +45 %)
  - The working set itself doesn't shrink: the timetable plus the street graph for walking
    legs is touched by every broad query mix. What changes is that it is reclaimable cache,
    so MOTIS no longer gets OOM-killed.
- Bigger lever: drop MOTIS' street graph and compute first/last-mile times with Valhalla
  (`POST /api/v6/plan` with `fromOffsets`/`toOffsets`). Built on 2026-11-27 as
  `apps/transit`, sharing included (see "Step 2" above, docs/data-sources/transit.md#streets).

### traffic and places (our Node services)

- **traffic leak:** V8 keeps a whole parent string alive for every substring of 13+
  characters. The XML parser's attribute and text values (`apps/traffic/src/xml.ts`, lines
  42, 51, 133) are such slices; the NDW site table (69.6k sites) and flow segments keep
  them, so ~21k decompressed XML chunks (~16 KB each, 350 MB) stay in memory. Copying the
  strings (`(" " + s).slice(1)`) cut the live heap 515 → 193 MB and the footprint
  938 → 439 MB (prototype in `data/experiments/traffic/src-fix/xml.ts`).
- Further: coordinates as typed arrays/polylines instead of 1.5 M small arrays (~−90 MB);
  keep compact match results in memory instead of re-reading ~58k rows from SQLite every
  poll; then `--max-old-space-size=256` is safe. A 320 MB limit *without* these changes
  crashed during an NDW poll.
- **places:** parse the charging feeds incrementally or less often (the NDW GeoJSON is
  refetched in full every 5 min despite ETags) and cap the heap at 256 MB.
- **Rust rewrite of traffic:** ~30–60 MB instead of ~200 MB, same CPU (≈5 % of a core;
  the cost is in Valhalla's map matching), but 3–6 weeks to port ~4.6k lines including five
  DATEX II dialects and the shared API types. Not worth it for ~150 MB.

## Disk

| | Today | After |
|---|---|---|
| Basemap | 9.4 GB (bbox) | **7.6 GB** (four-country polygon + 10 km) |
| Terrain | 1.5 GB (bbox, z12) | 1.1 GB (polygon), 0.28 GB at z11 |
| Overlays + world-low | 0.85 GB | same |
| Valhalla | 6.9 + 0.6 + 2.3 GB | same |
| Photon | 14.7 GB (+ 3.3 GB dumps) | same (stage 3: ~2 GB) |
| MOTIS | 8.4 GB | same (since step 2: 2.1 GB) |
| OSM PBFs, dumps, build copies | ~30 GB | 0 (built elsewhere) |

- Polygon extracts work with `pmtiles extract --region=<geojson>`, also on the remote
  planet build. Polygons: `data/experiments/tiles/region-*km.geojson`. Beyond 10 km past
  the border only the z8 world overview remains.
- **Don't cut the basemap to z14** (would be 3.5 GB): in Protomaps nearly all POIs and
  individual buildings exist only at z15 (one Berlin z14 tile: 98 POIs; its four z15
  children: 8,817).
- Serve-only total: ~50 GB (stage 1), ~25 GB (stage 3).

## Public transport via Transitous (not pursued)

Transitous' policy excludes "vibecoded" apps from its showcase, so we don't expect its OK for public volume and keep our own MOTIS. Kept for reference:


- Our `v6/plan` and `v6/stoptimes` calls work unchanged against `api.transitous.org`.
- Better coverage than ours: Belgium (SNCB, STIB), German realtime (needs a DELFI key we
  don't have), FlixBus. 99.97 % uptime over 30 days.
- Terms (transitous.org/api): non-commercial, open-source apps, best effort, can be cut off
  any time, `User-Agent` with name/version/contact, visible link to
  https://transitous.org/sources/. More than 720 plan requests/day or "many users" →
  **coordinate with them first** (Matrix). A donation would be fair.
- Privacy: our gateway would proxy, so users' IPs don't reach them, but trip origins and
  destinations do (logged up to 2 days). Weaker than ADR 0004/0005; the privacy policy
  must say so. Keep the self-hosted MOTIS setup as the fallback.

## Own geocoder (the one rewrite worth doing)

Prototype (SQLite FTS5, built from the Photon dumps; `data/experiments/search/proto/`):
house numbers hang off their street instead of being 36 M text documents, ways of a
street are merged, documents are numbered by importance, location bias via cell tokens,
reverse via a point grid.

| | Photon | Prototype |
|---|---|---|
| Index, NL | ≈ 3.9 GB (pro rata) | 1.0 GB |
| Index, all four countries | 14.7 GB | ~3.7 GB as built, ~1.5–2 GB compact _(estimate)_ |
| Keystroke round, NL | — | p50 10.5 / p95 84–91 ms **with a 256 MB memory cap** |
| Recall, Luxembourg, addresses | 100 % top-1 | 98.9 % top-1 |
| Recall, named places (prefix) | 67 / 87 % top-1 / top-5 | 58 / 77 % |

- A production version in Rust on tantivy (mmap'd index, multi-threaded): ~2 GB disk,
  0.3–1 GB RAM including cache _(estimate)_, 2–4 weeks to reach Photon parity on the app's
  queries. Missing today: typo tolerance, postcode documents, address interpolation,
  Photon's ranking. The pure-Python prototype server collapsed with 8 concurrent users; that
  is Python, not the design.
- Existing alternatives: Nominatim, Pelias and addok are all heavier. Cairn (Rust/tantivy,
  v0.1, claims 359 MB RAM for Germany without house numbers) and Airmail are too early to
  adopt but worth watching or borrowing from.
- Later, the same build output could become static prefix shards (< 1 GB of files, almost
  no server RAM, ranking in the browser). Feasible, but the most work.

## Prices (checked 2026-11-26, excl. VAT)

| Plan | vCPU | RAM | Disk | Traffic | €/month | Term |
|---|---|---|---|---|---|---|
| netcup VPS Lite 2 G12.5s | 4 shared | 8 GB | 160 GB | flat | 7.98 | 3 months |
| netcup VPS Lite 3 G12.5s | 8 shared | 16 GB | 320 GB | flat (100 Mbit/s above a 100 Mbit/s 24 h average, ≈ 32 TB) | 14.00 | 2 months |
| OVH VPS-2 | 4 | 8 GB | 75 GB | unlimited, 1 Gbit/s | 8.49 | none |
| Hetzner CX33 / CX43 | 4 / 8 shared | 8 / 16 GB | 80 / 160 GB | 20 TB | 8.99 / 16.49 | hourly, **shown unavailable** |
| Contabo Cloud VPS 6 (Black Friday) | 6 | 12 GB | 100 GB | fair use, 300 Mbit/s | 6.00 for 24 months, then 7.50 (VAT unclear, verify) | 24 months |
| Oracle Always Free A1 | 2 OCPU ARM | 12 GB | 200 GB | 10 TB | 0 | cut from 24 GB in June 2026; idle reclamation; Frankfurt capacity issues |
| Hetzner CPX62 (builds) | 16 | 32 GB | 640 GB | | €0.18/hour | hourly |

Correction to `2026-11-hosting-costs.md`: its netcup prices include 19 % VAT (VPS 4000:
€38.12 net, not €45.36). Black Friday (2026-11-27): netcup releases daily deals at 08:00 CET.

Sources: provider pages as listed in `2026-11-hosting-costs.md`, plus
https://www.netcup.com/de/server/vps-lite , https://www.ovhcloud.com/de/vps/ ,
https://contabo.com/en/vps/ ,
https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm ,
https://transitous.org/api/ , https://transitous.org/privacy ,
https://cairn-geocoder.github.io/cairn/comparison/ , https://github.com/ellenhp/airmail ,
https://docs.github.com/en/actions/reference/runners/github-hosted-runners .

## Open points

1. Load-test once on the real 16 GB VPS (the measurements above ran on a 12-core desktop
   with per-service limits).
2. Run `remote-build.sh` once against a real hourly server (tested only with stand-in hosts).
3. Offer the MOTIS mmap patch upstream (`scripts/data/transit-motis/README.md`), so we can
   go back to the official image.
4. ~~For 8 GB: MOTIS street legs via Valhalla~~ done (step 2); 8 GB stays slower for routing,
   12 GB is the smallest box without regressions.
