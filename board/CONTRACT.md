# The engine contract

**Version 0.19 (2026-12-28).** Owner: Moonshot 1. Others propose changes by message, and don't edit this file.
Good enough to build on; what is still open is listed at the end. Code: `engine/` on branch `t3/engine-foundation` (its PR goes to main first; everything else is stacked on it).
Every number here is a target unless it says "measured".

## 1. The idea in five sentences

The server stores files and imports feeds. The user's device asks for small byte ranges of those files, works out searches,
routes and connections itself, and keeps what it loaded. The files never change; an update is a new file and a new
list of files. What changes by the minute (speeds, closures, delays) is a small file, the same for everybody. One Rust core
does the work in the browser, on Android, on iOS and on a server that wants to answer for old apps.

## 2. Crates

`engine/` is one Cargo workspace (edition 2024).

| crate | what | owner |
|---|---|---|
| `crates/owm-store` | packs, blocks, layers, the list of missing ranges, `Job` | M1, exists |
| `crates/owm-graph` | encodings of the road graph, shapes, names: reader, writer behind `write` | M9 |
| `crates/owm-route` | hierarchy, queries, live weights, costs, one-to-all, instructions | M5 |
| `crates/owm-transit` | timetable, precomputed answers, repairs | M4 |
| `crates/owm-search` | text index, ranking, reverse | M1 |
| `crates/owm-text` | folding, transliteration, languages, times, distances | M10 |
| `crates/owm-core` | what Android ports by hand today: navigation, saved places, opening hours … | M10 |
| `crates/owm-living` | OSM object store, "which cells did this touch"; **server only** (files, C code), no client crate depends on it | M2 |
| `crates/owm-ffi` | the one C interface for WASM, JNI and Swift (section 7) | M10 |
| `tools/*` | programs that write packs; may use files, threads, C code | each |

Rules for library crates: std yes, but they build for `wasm32-unknown-unknown`: **no files, sockets, threads, clocks, random
numbers, environment variables, C code**. **Every request carries `now`** (UTC ms) next to a departure time (live speeds fade out from now, not from the departure) and a seed if it draws anything, network is the host's (hooks for Moonshot 17's simulated clock).
Moonshot 11 judges "as good as today": every area offers a native program that answers requests from a pack, one JSON line each. New dependencies need a reason (size in kB of WASM).
**Same question + same data = same bytes:** no `HashMap` order in an answer, ties broken by a stable id, nothing that
depends on threads, on what is in the cache or on how fast the machine is (a work limit counts steps, not milliseconds). No panics on data: a damaged file is `Stop::Damaged`. No `unsafe` outside `owm-ffi`
without a measured reason. Costs and geometry in integers, so that x86, ARM and WASM agree.

Toolchain without touching the system: `source …/moonshots-2026-12/work/engine/env.sh` (rustup with wasm32; set a
`CARGO_TARGET_DIR` of your own if you build at the same time as others).

## 3. Packs: how a file is read by byte ranges

A **pack** is one immutable file of blocks (`owm-store`, layout in `src/pack.rs`):

- **Section** = named list of blocks with a version, a codec (raw or deflate) and a free `meta` for its reader. *Dense*: blocks
  0..n. *Keyed*: ascending u64 keys, e.g. map cells.
- **Block** = the unit that is loaded, checked and cached. Aim at **4–64 KB stored**, by what is used together.
- **Directory** = pages of 128 entries (stored length, CRC-32, keyed: the step from the key before; about 7 bytes together); the root has each page's place and CRC. Large directories
  cost one extra round trip the first time, small ones (≤ 16 KB) come with the root. Branch `t3/engine-directories` (magic `OWMPACK2`: packs written before have to be built again).
- **Root** at the end of the file: section table and small directories. The manifest says where it starts, so opening a pack is one
  request.
- Checked while reading: root → directory page → block, each by CRC.
- Codec: deflate, because its decoder is 11 kB of WASM (zstd: 26 kB) and zstd-19 saves only 0–13 % on our data (measured, 16 KB blocks).
  Data that is packed well already (bits, deltas) uses `raw`. In an update file also `patch` (PR #841): copies from the base pack's block + new bytes, then deflate, or the whole block, whichever is
  smaller. Always against the base pack (never patch on patch), both blocks in one round trip. Two days of the Dutch timetable: 3.3 MB → 458 KB. The directory's CRC is then the patch's: compare versions of a
  block by it only within one pack.

**Reading never does IO.** `store.block(&dataset, "section", key)` answers the block, `None`, or `Stop::Miss` after noting the range.
The host loads all noted ranges **in parallel**, calls `provide`, and calls the job again. The same code runs over HTTP, a saved
file and a memory map, and `drive()` counts round trips, requests and bytes in a test.

**Write code for few round trips:** ask for everything you know you need (`prefetch`) before the first `?`. Never follow a chain of
references through blocks if the parent can name all of them. On a phone network a round trip costs 50–150 ms, 100 KB cost 10–80 ms: **a
round trip is worth about 100 KB** _(estimate)_.

**A link from the file is input, not truth:** an offset a reader takes out of a block is checked against the pack's length (`Store::want` does it for its own). Sums wrap
instead of overflowing. **The same for counts and lengths inside a block:** a block of a few KB must never make a reader ask for gigabytes; allocate for what is really there, or up to a fixed limit, and test it for every kind of block (found three times in the search's reader). A checksum says that the bytes are what the writer wrote, not that they make sense.

**Map tiles are not packs.** They stay in PMTiles: the map is drawn before the engine loads and must not depend on it. Moonshot 9's own tile type (62.2 GB for the planet
instead of 117.3, lossless, measured) has its tables of 170 KB per zoom as hashed files beside the archive, and MVT stays for the first view and for old clients.

HTTP: `GET /data/<file>?r=<from>-<to>` with a `Range` header (the range in the URL, because Chrome serialises requests to one URL through its cache), HTTP/2 or 3,
`Cache-Control: immutable`. Ranges at most 2 KB apart are joined (Belgium: 8 KB cost 150 KB a route, for 35 requests less; a request costs far less than that on HTTP/2, to be checked on a phone's network). No content encoding on packs.

**What a loader checks before it hands bytes to the engine:** status 206, and a `Content-Range` with the asked range and the pack's `len` from the manifest. A 200 is refused *before*
its body is read (cancel the request: the body can be 13 GB), and so is a wrong length. A proxy or a service worker that drops `Range` must not cost anybody a gigabyte.

## 4. Versions, updates, layers

- **Release** = one manifest, `/data/<region>/<release>.json`: format version, and per dataset (`graph`, `hierarchy.car`, `search`, `transit` …)
  a **stack of packs**, newest first: `{file, id, len, root}`. File names contain the pack's id, so a URL never changes its content. The id is `Built::id`: a hash of the root's table and of the CRCs that only stand in blocks
  (sheets, linked blocks from search format 7 on; such a CRC is mixed with the block's place in the file). It is **not** a hash of the root alone: a sheet can change while `len` and `root` stay the same.
  **Order of publishing:** write under a temporary name, open and check it, give it its name with the id, upload it, and only then switch `current.json`. Files of the release
  before stay until no reader can still have it open. **A reader stays with its release:** a running search, route or saved question goes on with the packs it began with.
  `/data/current.json` names the current release (the only file that is not immutable, `no-cache`).
- **Publishing (0.19; M5 builds it, one way for all datasets):** datasets change at different times (timetables daily, the others monthly). So a publisher takes the current manifest, replaces its own datasets,
  writes the result as a new release and switches `current.json` last, by a rename and under a lock. A release's name is never used twice. `file` is relative to `/data/`, `packs/<dataset>-<id>.pack`: releases share the
  packs that didn't change. A pack is deleted when no kept manifest names it. A manifest whose datasets name each other's ids (`hierarchy.car` → `graph`) and don't fit is refused. A dataset may be missing: the app then asks the server.
  The gateway serves packs by range, uncompressed, with a limit per client of their own; also as slices with their bytes in the address (`?s=first-last`, as for the map's archives), because browsers don't cache a 206 well.
- **Update** = a small *delta pack* with only the changed blocks on top of the stack. The newest pack that has a key wins; stored length 0 = the block
  is gone. At most **4 packs** in a stack; then the writer folds them. Rollback = the old manifest.
- **Installing an update of saved data** (proposed by M4 after Astra's review of #841): the manifest's stack is the complete, ordered list. A device loads every pack in it that it doesn't have, also
  those of days it missed, never just the newest one: an update pack only has what changed since the release before it. It checks each before it uses any: the length, the CRC of every block, and that
  those CRCs give the pack's id (the root alone isn't enough, see above). Then it switches the whole stack in one step and keeps the release before until the new one has answered. If the base pack is
  another one (after folding), the whole stack is new: a patch only fits the base it was made against. There is no installer yet; whoever writes it starts here.
- A phone finds what it lacks by comparing directories (CRC per block), without loading blocks.
- **Canonical:** for sections keyed by cell, the merged view (key → bytes) depends only on the data: sorted by stable key, no time stamps, no hash
  order. "Base + n deltas = clean rebuild", byte by byte, is Moonshot 2's permanent test.
- **Not cut by cell:** the text index (its lists go over the whole dataset; an update is a second small index plus the replaced documents, merged at query
  time) and hierarchies (6).
- **Shared tables** (dictionaries, frequency tables) that every reader needs are a section of their own if they are over 4 KB, not `meta`: the root stays small, and they are
  asked for in the same round trip as the first directory. Aim: ≤ 50 KB stored per dataset. They change only with a new base pack.
- A dataset names the ids of the packs it was made from (`hierarchy.car` → `graph`). A reader never mixes others.
- Format changes: every section has a version. (The road graph's `shared`, `roads`, `shapes`, `guide`: `owm_graph::VERSION`, now 3: the limits for width, height, length and weight stand in the block that a search reads, so no car is led onto a road it does not fit on. Packs in version 2 are refused.) Readers know the current and the previous one. A server keeps writing the previous one until the apps
  that need it are gone.

## 5. Ids

| | id inside a release | stable id between releases |
|---|---|---|
| cell | – | u64: Morton code cut off at the cell's level, then a 1 bit, then zeros. Keys sort by place whatever the sizes, and **all cells inside a cell are one range of keys** (`inside(key)`) |
| road segment | (cell or block, index) + direction bit | (OSM way, start node, end node, direction, ordinal for loops) |
| place | document number in the search index | OSM type and id, or register + its id |
| stop, line, trip | dense per timetable release | hash of (feed, GTFS id); trips also (line, stop pattern, first departure), because Dutch trip ids change daily |

An update, a saved region or a delta for an area is therefore a range of keys. 0 is no cell. One implementation for everybody: module `cell` in `owm-store` (from M9's `owm_graph::cell`).
The projection (`cell::mercator`) uses only + - * / and sqrt, which every processor and WASM round alike: a device finds the same cell as the writer. The same goes for any other
number that decides which block is read or which answer wins: no `sin`, `ln`, `powf` there. (Not true yet for the search's scores, which use `ln` and `tan`: two places with
nearly the same score could swap between a phone and the server. Open, M1.)

Dense ids are small and fast and **never leave a release** without its name: a report from a device says (release, cell, index), and the server translates it.
The stable key of segments is therefore **server only**, a file beside the pack; devices don't load it. What a device keeps for long (a saved route) it keeps
as a line. While the graph comes from Valhalla's tiles (no node ids), positions of the two ends stand in for the nodes. The server also keeps for each release a list *old segment → new segments* for splits and
joins. Cells are cut by a quadtree by data size (M2 and M9 decide the rule together).

## 6. Hierarchies are overlays

Base blocks (graph, shapes) follow cells and can change every minute. A routing or transit hierarchy is a dataset of its own on top:
its partition/order is an **input** with its own version that changes rarely, it refers to base segments by (cell, index) plus the CRC
of the cell it was made from, and it may be older than the base for a while. 

**Settled by measurement** (`board/engine-route-bytes.md`: seven countries, 19.0 M nodes, no turn costs, 1,200 routes, every time equal to Dijkstra's):
- Contraction on a nested dissection order, blocks along the separator tree, about 16 KB each. Partitions (MLD/CRP) need 551 KB where this needs 138.
- Everything the search needs is known from the two end cells: one parallel round trip. Ways of shortcuts are not unpacked block by block (megabytes), they are stored.
- Live traffic: customize everything anew each minute (3–5 s on one core without turn costs), publish what changed. Not incrementally.
- Searching with other costs only near the usual best ways is good for live speeds and top speeds, not for "no motorways" or trucks (Moonshot 5): those get weights of their own.

## 7. The boundary to the apps

One C interface (`owm-ffi`), the same for WASM, JNI and Swift, few and large calls:

```
open(manifest) → engine                 start(engine, kind, request bytes) → job
step(job) → done | load | failed        wants(engine) → list of (pack, offset, len), joined
provide(engine, pack, offset, bytes)    output(job) → bytes       close(job)
```

- **Pure functions** without data files (opening hours, snapping, texts) don't need the loop: `owm_call(kind, request) → answer`. They are a WASM module of their own (`core`).
- Time zones, languages and Unicode tables stay with the platform (`Intl`, `java.time`): the host passes the local clock and formats numbers. That kept opening hours with 42
  countries' holidays at 19.9 kB Brotli (M10, measured).
- No binaries in git: `engine/build.sh` is called by the apps' own builds and keeps results by a hash of the sources (ADR 0025, PR #793).
- Requests and answers are JSON where a call happens per key press or per route; flat binary where it happens per frame or GPS fix.
- **Bytes on disk belong to the host** (browser: Cache API / OPFS; Android, iOS: files), **unpacked blocks to the store**, within its budget.
- Browser: everything in one worker, compiled there (`WebAssembly.compileStreaming`). The worker, module and data load after the map is drawn (`idle`) or on
  first use, never before: at 1.6 Mbit/s every 20 kB before the map cost 0.1 s (measured by the "instant map" thread). No task over 50 ms on the page's
  own thread while it starts. Until the engine is there, `/api/search` answers. The CSP has `'wasm-unsafe-eval'` for the app, not for the embed (#793, checked in Chrome). No SharedArrayBuffer (it needs
  COOP/COEP headers, which break the embed).
- One WASM file per area (search, route, transit), so that nobody loads what they don't use.
- **On other people's sites** ("open platform", `packages/compat/src/services/api.ts`): the engine answers there in today's public forms: search and reverse as Photon, route and
  matrix as Valhalla, transit as MOTIS v6. An area may have a denser form of its own for our apps, but needs a translation into these; tell that thread before one of them changes. The
  worker starts from a blob that imports the script, storage is separate per site, `/data` and `/live` need CORS (with `Range` allowed) and a line in `infra/caddy/platform/site.caddy`.
  It loads at the site's first question, not with the map.
- The old HTTP services stay until the engine's answers are proven at least as good, request by request. The host decides per request
  which one answers.

**The search (M1, after GPT-6.3 Astra's review of 26 December).** `/api/search` on the server stays until a real phone is within the budgets of section 9 and the pack loses no kind of
question to today's server. What a client of the pack has to do:

- **Not everything at every letter:** one question for the last text, not one per letter that has passed; drop a search that a newer letter has made needless (its loaded blocks stay). `details=0` while
  typing. Such an answer lacks websites, phone numbers and Overture's id; a place without an OSM id has a `pack_id` instead, which tells it apart in this release. **Never save or share a place by
  its `pack_id`**: ask the same question once more without `details=0` first.
- **`/brand` and `/along` aren't in the pack.** Today's app asks `/brand` from the second letter on, with the text and the position. A client either answers it itself or says that it goes online for it.
  It must not quietly send the text to the server while it says that the search runs on the device.
- **`/reverse` with an `osm_tag` that the pack has no list for** is an error (400), not an empty list. The keys: `owm_search::pack::area::LISTED`, those of `packages/shared/src/place-kinds.json`.
- **Memory:** the shelf of unpacked blocks counts the bytes of the blocks (6 MiB), not what they take in memory, which can be several times that. Measure the module's whole memory
  (28 / 63 MB after two searches in #915's simulation), not the shelf.

## 8. The live layer

Speeds, closures and delays: **the same bytes for everybody**, so a request says nothing about a trip.

- `/live/<kind>/current.json` (`no-cache`, < 1 KB) names a **key frame** (about every 15 min, everything) and at most one **delta since that key
  frame** (every minute). Never a chain: a client needs at most two files.
- A frame is a pack, loaded whole: keyed by cell, each entry = the CRC of the base block it was made for + the values by dense index.
  **If the CRC differs, the reader skips that cell**: no speed ever lands on a wrong road.
- **Speed = one byte:** 6 bits share of the segment's *free-flow speed in the base block* (log scale, one code = closed; not a share of the
  usual speed, which is learned anew every week) + 2 bits origin: measured / reported / derived from neighbours. The app never shows a derived value as measured.
  "Measured, and as usual" is a bit of its own: it isn't the same as "nobody measures here".
- **Closures** are a section of their own with start and end, so a trip at 18:00 knows of one from 17:00.
- **Hours ahead:** no forecast files. The dataset `speeds` (M3) = a codebook loaded whole (256–1024 week shapes, fade table, seconds per junction class and
  hour; 40–170 KB _(estimate)_) + a section by cell (free-flow correction, shape, origin). Speed at t+h = usual(t+h), pulled to the live value by a
  factor that fades with h.
- Traffic (M3) writes "segment → speed"; what a hierarchy needs on top
  (changed shortcuts) is a second kind of frame, written by the same server job.
- Too old (speeds 10 min, delays 5 min) = not used, and the app says so.
- **An answer names what it was made from:** the release and each live frame it used, so that "computed on state N" can be checked.
- Splitting by country is allowed when a frame is over 1 MB, by smaller areas not (it would say where someone drives).

**Free-flow speed** is an input of the graph's writer, not Valhalla's value: that one ignores tagged limits (Moonshot 11: Dutch 80 km/h roads planned at 49,
driven at 70). Learned speeds are stored in km/h and become shares only when a file is written.

**Judging:** "is the search right" is asked on the same graph and speeds, against an exact search; "are the speeds right" against measurements, never against
Valhalla. No country and no kind of question may get worse beyond the noise; worst cases are reported, not only averages (Moonshot 11).

The graph's search part carries for this: the free-flow speed per segment and direction, and a **4-bit delay class per approach to a junction** (waiting
at lights and crossings). A hierarchy has one weight per edge, not one per hour: how the departure time gets into it is open (11.1).

## 9. Budgets

| | target |
|---|---|
| first load of the web app | +0 kB |
| `search.wasm` / `route.wasm` / `transit.wasm`, Brotli | 220 (until 26 December 200: main got new search rules, 216.8 measured) / 250 / 200 kB |
| first search in a city, cold | first letter ≤ 4 round trips, ≤ 325 KB; each further key ≤ 1 / 50 KB in the middle, ≤ 3 / 200 KB at 95 %; whole query pasted ≤ 4 / 550 KB in the middle, with a typing error ≤ 7 / 800. Measured on seven countries: 3 / 293, 1 / 29, 3 / 235, 4 / 536 (95 %: 7 / 1,311, open), 7 / 778. Fifth search in the same town: 273 KB. CPU 33 ms in the middle, 147 at 95 % on a PC: **over the 100 ms on a phone**, being worked on. Block store of the search ≤ 24 MB |
| route in a city, cold | ≤ 5 round trips, ≤ 0.5 MB in the middle, ≤ 0.6 MB for 95 %. Measured: 3–4 + directory, 201 KB |
| route across Europe, cold | ≤ 6 round trips, ≤ 1 MB: **a goal**, not reached. Measured (M5, box Paris to Berlin, 60 routes a distance): 500 km 2.6 MB, 800 km 3.5 MB, 7 round trips; three quarters are road cells and shapes along the way: M5 builds "express blocks" with only the roads of long ways. The search part (~330 KB) grows with the size of the map, also for 5 km (584 KB there). The experiment without turn costs and rules: Measured over 1,000 km in seven countries: 4 + directory, 226 KB (173 with 16 KB blocks); all of Europe 0.3–0.6 MB _(estimate)_ |
| connection across Europe, cold | ≤ 6 round trips, ≤ 5 MB. Measured (M4): DE NL LU CH + three Czech feeds in one file of 122 MB: 5 round trips, 1.5–2 MB; Netherlands 4, 0.3–0.4 MB. WASM 51 kB Brotli |
| live frames, all of Europe | key frame ≤ 1 MB, delta ≤ 150 KB per kind (M3's guess for speeds: 0.7–1.5 MB) |
| graph, bytes per directed edge (M9, measured on Luxembourg, cells of ≤ 1,024 junctions) | roads with borders 2.86, shapes 4.37, guide (names, signs, lanes, limits, way ids) 2.03, the whole pack 9.36; Valhalla: 90. 5.4–12.2 on other continents. **All of Europe, measured: 3.43 GB**, 393 M directed edges, 8.73 bytes each. Planet 9.9 GB, of it 3.0 GB for searching _(estimate)_ |
| graph cell (same) | roads 2.7 KB in the middle, 8.0 KB at most. An edit changes 1 cell, 2 if the road crosses a border (measured) |
| timetable of 60 days without names and coordinates (M4, measured) | Netherlands 0.55 MB, Switzerland 1.3 MB, Germany 5.2 MB; Europe ~50 MB _(estimate)_: a country can be loaded whole |
| weekly speeds, all of Europe | 0.3–0.5 GB _(M3's estimate)_ |
| unpacked blocks in memory | 64 MB on phones and in the browser |
| CPU of one answer on a mid-range phone | ≤ 100 ms |
| all static data, Europe / planet | Moonshot 9 sets it; today's services need 67 GB for search, graph and bounds in Europe's estimate |

## 10. Privacy, honestly

Computing on the device removes the query text, exact points and the trip from the server. But **byte ranges still say which area someone looks at**: the
blocks around the start and destination of a cold route, and in the text index roughly which words (its blocks are ordered by letters). That is about what map tiles tell today, not nothing. So:
blocks hold at least a town's worth of people where possible; live files are whole; ranges are never logged with an address (that is a rule for the
operator, not a proof); saved regions and cached blocks ask nothing. Stronger ways (padding with decoy blocks, a relay that hides the address) are open. Nobody
writes "the operator learns nothing" in the app before that is true. For the search: the part of the word tree that is loaded gives away the first letters of a word, and the area the town.
So it is "searched on your device", never "private" without more words.

## 11. Open

1. Routing: turn costs in full (files 2–3 times, customization 11 times, measured once on Benelux); ways that change with traffic; gigabytes per vehicle and option; the departure time. → M5
2. Block sizes of each section: measured by its owner.
3. Cell cut (M2 + M9). Relation between cell cut and round trips for a search around a point.
4. Shortcut frames: size with real traffic. → route-bytes, M3
5. Transit: solved for DE NL LU CH + three Czech feeds with precomputed blocks (1,731 of 1,750 questions as MOTIS answers them). Open: all of Europe in one file. → M4
6. Text index: format and update. → M1, first slice
7. Root of a very large pack: Europe's road graph (3.47 GB, 3 × 374,326 cells) has 80 KB (measured by M9), once per release. Stays: a second level would save less than the round trip it costs
   (≈ 100 KB). From about 150 KB on (the planet) it pays. The search's root for the 48 countries would have ~200 KB _(estimate)_, mostly its list of areas: search format 5 splits that list in two steps before Europe is built. → M1
8. Building all of Europe: the routing hierarchy of Paris to Berlin took 46 min and 15.9 GB of memory, a runner has 16. Needs building in parts. → M5
9. ~~Updates of saved data~~ settled: codec `patch` (section 3). Open: how much it saves for the graph and the search. → M2, M1

## Transit's part of the contract (M4)

- Sections `info`, `stops` (256 a block), `around` (`owm_store::cell` at level 6: which stop blocks, and which cells of the partition those need; until M4's second branch is out: `squares`, 1×1 degree), `cells` + `soon` (level << 32 | cell), `lines` (16 a block). Upper blocks up to ~360 kB: a question needs all of one.
- Stops and lines keep their numbers from build to build (a `.basis` file from the last one). A trip = (line, place in line, service day), valid in one release only; `info` has the release as a
  u64, and a live file that names another one isn't used.
- Live: one file per dataset, key frame + at most one delta; the Netherlands ~54 kB gzipped on a real day. Older than 5 minutes = not used.
  It comes in as a job (`transit.live`) that the engine keeps until the next one; each answer says which live file it used.

## Changes

- 0.19: how a release is put together and published (M5 asked).
- 0.18: a pack's id covers sheets and linked blocks too; publishing order; what a loader checks (206, `Content-Range`); what a client of the search has to do; how an update of saved data is installed (M4) (Astra's reviews).
- 0.17: counts inside blocks are input too; the search's root for all of Europe; the search's budgets as measured.
- 0.16: the codec `patch` for update files (M4, #841); transit's section `around`, the live file as a job.
- 0.15: long routes and Europe's road graph measured; the root stays one table; building in parts as an open point.
- 0.14: transit as Moonshot 4 built it; patches per block as an open point.
- 0.13: smaller directories, joined ranges at most 2 KB apart, budgets of a route as M5 measured them.
- 0.12: the hierarchy is settled, budgets of a route lowered to what was measured.
- 0.11: the projection is exact on every machine; Europe's graph measured (M9).
- 0.10: cell keys end in a 1 bit instead of starting with one, so an area is a range of keys; new graph sizes, no section `borders` (M9).
- 0.9: the engine on other people's sites (open platform), links in blocks are checked, tiles stay in PMTiles, smaller graph cells (M9), what the text index gives away.
- 0.8: `now` and seed per request, same question = same bytes, answers name their data (M17).
- 0.7: `owm_call`, how modules are built, what stays with the platform (M10).
- 0.6: sizes of the graph's sections and cells (M9); stable segment keys are server only; `owm-living` is server only (M2).
- 0.5: free-flow speed is an input; how answers are judged (M11).
- 0.4: when the browser may load the engine (instant map).
- 0.3: shared tables, graph size (M9), seeds as arguments (M17), a request program per area for the judge (M11).
- 0.2: live values and `speeds` as Moonshot 3 asked: share of free flow, origin, closures with times, codebook, junction delay class.
- 0.1: first version, with the requirements of Moonshot 2 (immutable, cells, canonical bytes, stable keys, partition as input) and 9 (separate sections, order as
  input, way → segments).
