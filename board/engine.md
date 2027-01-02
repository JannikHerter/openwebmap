# Engine · OpenWebMap without a server (Moonshot 1, lead)

Updated 2026-12-28 on the laptop. The search: see the last section of [engine-search.md](engine-search.md) (#884 merged; stack #901 … #1139 and #1282, format 8, all on main 3918c3cdf). Older lines below that name format 7 or an open #884 are history. Branch `t3/moonshot-engine`, first PR on `t3/engine-foundation` (#803). Contract: [CONTRACT.md](CONTRACT.md) 0.19.

## What works

- `engine/crates/owm-store`: packs (immutable files of blocks), read by byte range without IO in the reader; delta packs on top; CRC per block;
  memory budget; `drive()` counts round trips and bytes. 9 tests, damaged bytes at every position included.
- `engine/crates/owm-ffi`: the one C interface (WASM now; JNI and Swift are Moonshot 10's). Has only the job `block` so far.
- `apps/web/src/engine/host.ts`: the browser side. Tried in Node with the real WASM module, not in a browser yet, and nothing in the app uses it.

- `engine/crates/owm-search`: the server's ranking, asking any index through a trait (stage A). New server against old binary, 7 countries (DE NL BE LU AT CH LI, all this PC's index has):
  8,545 requests of all kinds, 0 answers differ, p50 9.1 → 8.8 ms. On the 48 countries' live index (24 December, on a runner): 35,611 requests, 0 differ; #840 changes 3 answers without a typo, one of them better.
  **PR #803** (4e84d9e96, with main merged in), waits for the owner; #840 and #886 (names on the sign, Europe thread) wait for it. Script and workflow: `work/engine/search/compare48.{mjs,yml}`.

## Numbers (measured)

| | |
|---|---|
| WASM of store + interface, without any area | 108 kB raw, 38 kB Brotli (no wasm-opt; most is allocator, HashMap, text of panics: can shrink) |
| decoder: deflate (miniz_oxide) / zstd (ruzstd) | 11 / 26 kB Brotli |
| zstd-19 against deflate-9, blocks of 16 KB of the search index | hn 0.846 / 0.849, docs 0.345 / 0.397, terms 0.112 / 0.116, rev 0.736 / 0.790 |
| graph, search part (Moonshot 9, `owm-graph` on t3/moonshot-planet), Luxembourg | 2.96 bytes per directed edge, Valhalla about 61, compared field by field |
| **search from a static pack, 7 countries** (DE NL BE LU AT CH LI; questions from DE BE NL LU; first version, native tool) | 3.48 GB (today's index 4.02), 10.3 M places, 40.5 M houses. Right place first / first five on 6,354 queries: 76.3 / 88.4 %, server 77.3 / 90.0 % |
| **the same, second version** (14:05, same ranking on both sides, #840's) | 3.82 GB. First / first five on 6,354 queries: 77.3 / 90.1 %, server 77.3 / 90.0 %. First letter 3 round trips / 293 kB, further letter 1 / 24 (95 %: 3 / 211), pasted 4 / 501 (95 %: 6 / 1,245), whole typed search 884 kB. **Moonshot 11, on questions nobody tuned on: correctly typed as good as the server in all seven countries; misspelt not yet** (1,189 new slips: first five 55.2 %, server 58.6; two-word places with a slip 0 won, 24 lost). #840: makes no correctly typed question worse |
| **third version** (16:54, 3.91 GB): every word also under its forms with one letter left out (90 MB) | author's 5,194 slips: first five 83.5 %, server 81.6 (130 won, 31 lost); correct ones 90.1 / 90.0. Pasted 4 / 536 kB, misspelt 7 / 778; 189 kB WASM, same bytes as native on 1,788 questions. CPU 33 / 147 ms on the PC: too much for a phone. **Moonshot 11: gate passed**, may answer in place of the server in DE NL BE AT CH LI, and for finished questions in LU (new places: misspelt 61.5 → 62.4 %, right 69.8 → 69.7 %). Left: typing an address with the number first (`17, Rue`: 2 won, 16 lost), needed before France: the nearest streets with houses are in no list; the house sheets get their streets' names (format 4, being tried on LU and BE). CPU after the first round: 26 / 118 ms. Four PRs, the first is **#884** (owm-search ready for two indexes, on #840; server's answers: 0 of 10,878 differ): store + search ready for two indexes, reader, writer, measuring |
| **fourth version** (`all4.pack`, 4.02 GB): streets' names in the house sheets, a small list of each area's streets | number first, new addresses in LU and BE: first five 83.7 %, server 82.6; in five cities 72.8 / 71.8. Correct 90.1 / 90.0, misspelt 83.5 / 81.6. First letter 301 kB, pasted 4 / 545, misspelt 7 / 790; number first one more trip and 72 kB once. Reverse 3.1 trips / 176 kB. **Moonshot 11: yes, may answer in place of the server in all seven countries, while typing too** (number first 61.5 → 65.1 % of 4,989; quality of answers only, not speed or memory; the verdict is for this pack with `all-ask-7`). To watch: misspelt addresses come first a little less often (5 won, 15 lost). **Next:** browser measurement, then an estimate for the 48 countries |
| traffic of the first version | first letter cold 3 round trips, 270 kB. Each further letter p50 1 / 14 kB, p95 3 / 134 kB (budget 1 / 50: missed). Whole query pasted p50 4 / 408 kB (300: missed). WASM 188–202 kB Brotli |
| **car routes in Chromium from static files** (Moonshot 5, #820, development page, with turn costs) | Belgium: same times as Valhalla within 1 % for 90 of 95. Cold, any two places: 686 KB in the middle, 964 KB at 95 %, 6 round trips, 112 requests; up to 10 km: 290 / 446 KB. 0.2 s of computing on the PC, 0.7 s slowed four times (budget 0.1); module 123 kB Brotli |
| cold exact car route over 1,000 km, seven countries, **no turn costs** (1,200 routes, all = Dijkstra) | 226 KB (16 KB blocks: 173), 4 round trips + directory ~180 KB; changed weights for everybody 0.5 MB (today's feed) to 1.3 MB (simulated jams) |
| cold exact car route in Benelux, **no turn costs, no live traffic** (800 routes, all = Dijkstra) | 150 KB, 3 round trips, whatever the length; + ~40 KB directory once. Partitions: 273 instead of 102 KB for the search part |
| public transport from static files (Moonshot 4), DE NL LU CH + three Czech feeds, one file of 122 MB | 1,731 of 1,750 questions as MOTIS; cold 1.5–2 MB, 5 round trips (Netherlands 0.3–0.4 MB, 4); real Dutch delays 398 of 400 as MOTIS; 51 kB of WASM |
| exact car search on Moonshot 9's graph, no hierarchy | 310 routes: 297 = Valhalla, 13 cheaper, 0 dearer; 1.0 MB touched, Valhalla 17 MB |
| opening hours in Rust (Moonshot 10, #793), web and Android | 19.9 kB Brotli (npm library alone 121), 6–10 µs a place on a Galaxy A52s; same answers as the library 98.7–99.6 % by country |

## Moved to the laptop (2026-12-24, 22:00: the PC was shut down)

The lead goes on from the laptop. Notes and scripts are on the branch `t3/engine-notes` (`work/engine/push-notes.sh` renews it; on the laptop edit them on that branch).
**Only on the PC**, in `work/engine/`: `search/all4.pack` (4.0 GB, the file Moonshot 11 judged), `search/bin/` (`all-ask-7`, `geocoder-base`, `geocoder-typos2`, `all-build`), the reports and question sets
(`search/*.jsonl`, `*-report.json`), `route-bytes/`, the toolchain. All can be built again from branches, except that the judged pack must stay as it is: its verdict holds only for that file.

**On the laptop since 21:57** (the shutdown state is below):
- **#803 and #840 are merged** (by the coordinating thread, which says the owner agreed at 21:59). #884 has `main` as its base; before its merge its branch has to be brought up to `main` and checked again.
- **Reader and writer are open: #905 and #906** (on #901, on #884), green and approved (the delegate is done; engine-search.md, "Reader and writer are pull requests").
- #884 has main (with #886) since 23:35, head b84df9898; **0 of 35,611 answers differ from main's** on the 48 countries (run 51678331361), checks green. The owner is asked for #884 (asked at midnight), after it #901, #905, #906, #915.
- `t3/trial-search-time` (run 51666175489): builds a pack of Benelux and western Germany (bbox 2.5,49.4,9.5,53.6) from the release `data-europe48-20261224`, and replays typing with the real module against
  a modelled network and a slow CPU, then takes away one cause at a time (`trial/sim.mjs`). The pack is kept as the run's artifact `pack` for 14 days; `trial/pack-run` with the run's id uses it again.
- `t3/search-shared-blocks`: blocks taken apart once for all questions (each letter asks up to four, which unpack the same places again). `t3/trial-search-variants` tests it on a runner: **computing a letter less than half, the last letter 384 -> 151 ms on a fast network, same answers** (engine-search.md, "Less computing"). 198,275 B with Brotli (limit 200,000). **#915**, on #906: with addresses' words found once the last letter is 107 ms (140 with the blocks alone, in one run). First review: a damaged file could fill the memory through the shelf; fixed in 3cb4dc5cf. Against #906 in one run: last letter 225 -> 109 ms, second search 251 -> 85, memory 101 -> 63 MB at most. On slow networks the bytes of the question near the map are left: areas and tree, for format 5.
- **Where the time goes (22:57): on a fast network computing, on a slow one bytes and then computing; round trips hardly matter** (engine-search.md, "Taken apart"). So first less computing, then fewer bytes at the second letter; format 5 only for Europe's size.
- **#905, #906, #915 are compared on a large pack** (run 51684952638): 0 of 4,396 searches changed, #915 0 of 7,196, `/reverse` as the server's but for rounding and very long streets. All three only wait for #884, #901 and the owner.
- **Fewer bytes:** the extra tags are 37 % of the areas' lists and 24 % of the tree, five times for each place. `t3/trial-pack-details` measures what typing gains without them (format 5).
- **Format 5 is #934**, on #915: these tags once and apart, own tables of codes for each kind of column, long streets found at all their ways. File 2,011 -> 1,674 MB, a whole search 774 -> 638 kB, slow network last letter
  814 -> 683 ms, each letter 1,346 -> 1,168 (engine-search.md, "Format 5"). Asked again for the owner's yes to #884 in every reply; no answer yet.
- **Europe:** one pack of the 48 countries is being built on a runner (run 51708025098, `t3/trial-pack-europe`, since 03:33 Berlin), then typing and quality by country.
- To do when the PC is on again: tell Moonshot 11 about `/reverse` (their thread is there), copy these notes back.

**State at the shutdown:** everything pushed, no process and no GitHub run of this thread going.
#901 `t3/search-pack-formats` 3226bb1c1 green and approved (4 rounds). First browser numbers (8 pairs, one run): **the search on the device is slower than the server**, each letter 226 ms against 82 on a fast
network, 1.1 s against 0.8 on a slow one, second search there 1.2 s against 0.2 (engine-search.md).
**Next step:** (1) recut `t3/search-pack-reader` from `t3/moonshot-engine` (6805dc516) with the review's fixes, round 2, PR; then the writer. (2) Find where the time of the second search goes, before format 5.
(3) Tell Moonshot 11: `/reverse` gave up after ~2 km, fixed; 4 answers with `radius=5` differ from `all-ask-7`. (4) The full browser measurement (40 pairs, two runs, first load of the web app).

## Pull requests, state of 2 January 2027 (older lists below are history)

- **Merged:** #803, #793, #842, #845, #901 and others. Main's `engine/build.sh` has the areas core, plan, nav; `route` comes with #1301.
- **Routing (Moonshot 5):** #820 to #1286 are one pull request now, **#1759** (`t3/routing-joined`, base main; the 16 old ones are closed, branches kept). Merge: pending, Moonshot 5 asks the owner when it is green.
  #1289 (ba06738577): merge granted by the owner, on the merge train. #1301's head is eeb4e60384 (main is in it).
- **Search (Moonshot 1):** #905 ← #906 ← #915 ← #934 ← #1070 ← #1092 ← #1139 ← #1282 ← #1424 ← #1750 ← #1752, all green on 1 January. Merge: pending, asked in Moonshot 1's thread.
  #1486 (search in the browser) still has to take the new #1301, #1750 and #1752.

## Running now

| who | what | notes |
|---|---|---|
| delegate "owm-search" | one ranking for server and device, a static index, measured against today's server | board/engine-search.md, engine/crates/owm-search |
| Moonshot 10 (shared core) | started 2026-12-24 | board/core.md |
| Moonshot 4 (public transport) | started 2026-12-24 | board/transit.md |
| Moonshot 5 (routing) | started 2026-12-24, 10:17, with the Benelux numbers | board/routing.md |

## Decided with others

- M9 owns graph and shape encodings (`owm-graph`), M5 the hierarchy and queries. Base blocks = stable cells, hierarchy = an overlay that may be older.
- M2: update = small delta pack + new manifest. M2 and M9 agree on the cell cut.
- "Own addresses" (thread on the other computer): computes the search data from OSM instead of Photon's dumps, same JSON, so nothing changes here. One step is a port of GPL-2.0-only SQL: it stays a
  separate program and is never linked into the engine; whether it may live in the repository is the owner's decision. It has a stable order (Luxembourg, four days of edits: 0 of 206,529 blocks differ from
  a clean run), a list of changed objects (`owm-places since <mark> <store> <changes.jsonl>`, 40 records a day in Luxembourg) and **Slovenia** (artifact of run 51631260036; addresses 98.8 % first, Photon's dump 98.7).
  To do: a Slovenia pack against a Slovenia index, the first of the five countries nobody has compared; then an update of the search pack from the list of changes.
- M3: value = share of free flow, one byte with its origin; weekly shapes in a codebook; 4-bit delay class per junction approach in the graph.

- M5: ways aren't stored. A shortcut names the graph blocks it passes, and an exact search inside those finds the roads with live costs (hierarchy file of Belgium: 6 MB). Measured in a box
  Paris to Berlin: 500 km 2.6 MB, 800 km 3.5 MB, 7 round trips. M5 builds express blocks (fewer bytes along the way) and smaller search blocks (330 KB even for 5 km, grows with the map).
  **Open for all of Europe: building that box took 46 min and 15.9 GB of memory, a runner has 16.** It needs building in parts. #820 is at the gate (c00841d22, base #825).

## Load on the PC

One heavy local job for this whole thread, delegates included. Now: search. The route experiment is finished.

## Next

1. ~~Route bytes~~ finished, handed to Moonshot 5 (open there: ways that change with traffic, turn costs at size).
2. Search: put `owm-search` behind the job `search`, worker in the web app behind a switch, measure in a real browser with a phone's network. Being measured. First finding: the searches of older
   letters queued up; a new letter now cancels them ("Rue de la Montagne", CPU slowed 4×: 5.9 → 0.8 s).
3. ~~CSP~~ done in #793.
4. Pull requests as a stack: #803 `t3/engine-foundation` (owm-store, one ranking, ADR 0026; worktree `~/.t3/worktrees/openwebmap/engine-foundation`) → main;
   #793 (Moonshot 10: opening hours in Rust in both apps, first owm-ffi) on top, ready too (354bed3f4, all checks green; its base becomes main after #803); then the job `search`, which fixes owm-search's 13 clippy errors, so that CI's fmt and clippy can cover it. owm-ffi belongs to Moonshot 10 now.

   On #803 too: #821 `t3/engine-directories` (directory pages 135 → 29 KB a route, format OWMPACK2, reviewed). Order: #803 → #793 and #821 (either) → #825 `t3/road-graph` (Moonshot 9, on #821) → #820 (routing; brings
   `host.ts` + `read.ts`, the job `search` takes them from there).
   Also on #803: **#840 `t3/search-address-typos`** (addresses with a typo find their house, server + Android; 3 review rounds, approved; 0.4 → 89.7 % of swapped-letter addresses; streets that
   don't exist and numbers a street lacks give no other street's house). Free of the engine's order, only needs #803.
   On #821 too: #841 `t3/pack-patches` (Moonshot 4: update files with patches, a day of the Dutch timetable 3.3 MB → 459 KB; I reviewed and approved it). Conflicts with #825 in one `use` line: keep both.
   On #840: **#884** (delegate: owm-search ready for two indexes, server 0 of 10,878 answers differ, reviewed, at the gate, c039ecc79). Then the search in three more: formats with writers and tests, the
   search on them, the writer tool with the measuring part. After those **format 5** (list of areas in two steps), before Europe is built.
   Europe's search pack _(estimate)_: ~16 GB in one file, writer ≤ 11 GB of memory, ~2 h, ~32 GB of disk; first letter ~440 KB with format 4.
   Transit (Moonshot 4) comes on #821, its job kind `transit` on #793/#820.
   Also on #803: #814 (Moonshot 2, OSM store), later Moonshot 9's graph and Moonshot 5's routing on top of that. Whoever merges second joins engine/Cargo.toml: `members` has `tools/*`,
   and `tools/search-pack` must be in `exclude` (a workspace of its own).

## How to go on

`source work/engine/env.sh` (Rust with wasm32), `cd engine && cargo test`.
WASM: `cargo build -p owm-ffi --profile wasm --target wasm32-unknown-unknown`. Try the host: `work/engine/host-test.ts` with the pack of `cargo run -p owm-store --features write --example demo -- FILE`.

## What today's search gets wrong (Moonshot 11, 656 register questions, DE NL BE LU AT CH LI)

Right place first 54 %, in the first five 62 %. To fix in `owm-search` after the static index is measured, one commit each: house address with one typing error (0 of 36 found),
the kind of place ("Bahnhof Reichraming" gives a stream), one extra word empties the list. A ranking change also goes into Android's Kotlin port until that is replaced.

## Search on a planet server (Moonshot 9, work/planet/demand/RESULT.md)

Today's index with little memory: 45 disk reads per request with 160 MB, 28 with 384 MB; `docs.bin` is read by nearly every search. The static layout avoids it (places stand whole
under their words) and pays with size: the first pack has to report bytes per place and how often a place is stored.
