# Engine · search without a server (delegate of Moonshot 1)

Updated 2026-12-24, 21:30. Branches: `t3/moonshot-engine` (work, local, writes packs `OWMPACK1`), `t3/search-two-indexes` (= #884), `t3/search-pack-formats`, `-reader`, `-writer`
(for review, local, `OWMPACK2`; made from the work branch by `bash $S/cut.sh`, never edited by hand), `t3/engine-search-browser` (local: those + #820 + the web app).
Big files and scripts: S = `work/engine/search`. All numbers are measured unless marked otherwise. The sections from "Luxembourg" on are older; where they differ, this part counts.

## State

| step | state |
|---|---|
| A one ranking | done |
| B static index, 7 countries (DE CH NL AT BE LU LI) | **Moonshot 11: may answer in place of the server.** `$S/all4.pack` (4,021,197,110 B, format 4), reader `$S/bin/all-ask-7`: keep both as the reference. `all-ask-8` = the same with the reviews' fixes, same answers |
| pull requests | 1 of 4 is #884 (on #840), green, at the gate. 2 formats: in review (round 1: 2 real findings, round 2: 1, all fixed). 3 reader, 4 writer: not reviewed yet |
| #886 (names of streets in every language) | merges into #884 without a conflict; the format has all names of a street already. After it, its `sort_by` in `rerank_street` should be `crate::sort::sort_by` (module size) |
| browser | `$S/browser/all.sh PREFIX RUNS` measures, `times.mjs PREFIX-4g PREFIX-slow` sums up. Module 192.5 kB Brotli |

Review findings: change the work branch, commit, `cut.sh` again. A fix in `owm-store` also has to go into `$S/store-limits.patch` (the cut takes `owm-store` from #821, not from the work branch).

## Number first, format 4

A word like "Rue", or one or two letters, has no whole list in an area: only its best known places. So the nearest streets were never candidates, and nobody looked for their number 17.
Format 4: a sheet of houses (4 KB, near streets together) has its streets' whole records too; `Starts` (5 kB an area) says what the streets of each sheet begin with and how high their numbers go.
If the typed words have no whole list, the nearest 12 sheets that fit are loaded. An area also says how far its streets reach out of it on each side (`/reverse` in LU + BE: 4.0 -> 3.1 trips).

| first five, server -> old -> new | n | server | old | new | won / lost |
|---|---|---|---|---|---|
| new houses, whole country | 1,878 | 82.6 | 67.6 | 83.7 | 39 / 20 |
| five big cities | 1,561 | 71.8 | 62.9 | 72.8 | 38 / 22 |
| Moonshot 11, 1,000 new addresses | 4,989 | 61.5 | | 65.1 | 156 / 41 |

Pack +114.5 MB (2.9 %), the first letter 301 kB (contract 325).

## In the browser: what the measurement found

The app asks four questions a letter (near the map, far, in the local language, airports) and lets the older letters' ones go on: the server answers all at once. On the device they computed one
after the other, the last letter's last ("Rue de la Montagne": 5.9 s after the last key). Now a new letter cancels the one before, and each step computes in a task of its own: 0.8 s.
A store of 24 MB loads the same bytes as 64 MB in five searches in a town (14 towns): 278 kB for the fifth, pasted.

## All of Europe: an estimate, nothing built

The live index of 48 countries has 42.2 million places (7 countries: 10.3) and about 146 million houses (40.5); file sizes on the server, read only.

- **Size: about 16 GB** (houses 1.9, areas 6.8, tree 6.9, slips 0.4 to 0.5). As much as the server's index with tantivy (15.9).
- **Writer:** at most 11 GB of memory of its own (measured 0.74 GB for 1.2 million places, under 3 GB for 10.3), 2 hours with 2 threads (30 minutes for 10.3 million), about 1 to 1.5 with 4.
  A runner has 16 GB: it fits, with 4 to 5 GB left as cache for the index of 16 GB. Disk: 32 GB. Last night's `search` job had 97 GB left after its downloads. Upload: 9 parts under 2 GB.
- **First letter: about 440 kB instead of 301**, because the root grows from 60 to about 200 kB: the list of areas 24 -> 100, the countries' first nodes 5 -> 25, the pages' keys and the rest 31 -> 75.
  Over the contract (325). It needs a list of areas in two steps and the countries' nodes outside of the root: a format 5, before Europe is built.
- **One pack, not one for each group.** With groups every far question ("Paris" from Berlin) asks all of them, at a border every letter asks two, and each has a root of its own. Areas don't know borders, so one pack costs a map at a border nothing.
- Unknown: the quality in the new countries (Greek, Cyrillic, "Via", "Calle"). Only a measurement shows it.

## Quality, server -> pack (first five, %)

| set | n | server | pack | won / lost |
|---|---|---|---|---|
| correct questions, holdout 2 + 3 | 6,354 | 90.0 | 90.1 | 33 / 23 |
| misspelt, new places (`slips-final2`, holdout 4's places, never tuned on) | 5,194 | 81.6 | 83.5 | 130 / 31 |
| misspelt, holdout 2 + 3 (`slips-fresh`; its lost addresses were looked at) | 7,952 | 77.2 | 79.3 | 238 / 71 |

Addresses on the new places: 1 won, 3 lost of 1,516. `slips-final` (its first draw) was looked at once, nothing was changed for it. Holdout 4's correct questions are still unused.
How: the section `slips` (each word under itself and every form with one letter left out: 89.8 MB, +2.3 %), then up to three towns that a slipped word may mean, those first where the other words are;
in a town that is typed right all its words are compared. Known weak: "Terminal 2 Münchn" is empty (a cut word that is a start of others), two slips in one question, a town that a slip turns into another real one.

## Traffic (this pack)

Counted for all searches the web app sends after a key. Chains (`/brand`) still ask the server.

| trips / kB | middle | 95 % |
|---|---|---|
| first letter | 3 / 293 (56 of it the same for everybody) | 4 / 323 |
| further letter | 1 / 29 | 3 / 235 |
| pasted, correct | 4 / 536 (14:05: 501) | 7 / 1,311 (6 / 1,245) |
| pasted, misspelt | 7 / 778 | 9 / 1,764 |

Correct questions cost 7 % more than at 14:05: rare words are looked up in `slips` too (about 24 kB on average), and unfinished rare words load the nodes above them (a bug fix).
Five searches in one town (47 towns, 14:05 pack): pasted 479 -> 281 (second) -> 273 kB (fifth), first letter 295 -> 108 -> 105 kB. `log/town-five.txt`. Reverse: cold 292 kB.

## CPU and memory

WASM in Node on this (busy) PC, 1,788 questions, half of them misspelt, before and after commit `bb963bbeb` under the same load: middle 44.8 -> 26.0 ms, 95 % 258 -> 118, worst 980 -> 477 (`cpu.sh`). Aim of the lead: 25 / 100. No more CPU work before the browser measurement.
Memory 110 MB after 1,788 questions with a store of 64 MB (the search module's; a setting). One question needs up to about 25 MB.

## Module size

224.6 -> 187.1 kB (189.3 with the search for misspelt addresses): `json.rs` (own small reader, writer and number parser instead of serde's and Rust's, whose tables don't compress), no float formatting, `named_town` once.
`bash $S/ffi-size.sh 40` builds it as `owm-ffi` does and lists what is in it.

## Proposed cut of the pull requests

About 6,300 lines without tests, too many for one: 1 `owm-store` (linked blocks, sheets) and `owm-search` smaller and ready for two indexes; 2 the reader (`owm-search/src/pack`);
3 the writer (`tools/search-pack`); 4 its measuring part. The commits of `t3/engine-static-search` follow it, except that the module-size commit touches 1 and 2.

## Scripts of today

```
scripts/dev/heavy-lock.sh --profile research --max-hold 90 -- bash $S/build-all.sh   # all.pack, 19 min on a calm PC. In Claude Code: timeout 7200000, or it is killed after 30 min
bash $S/gate.sh NAME PACK                # everything, 25 min; then slips.sh NAME PACK $S/slips-final2.jsonl
node $S/open-lost.mjs PACK               # Moonshot 11's open examples
node $S/profile.mjs X.cpuprofile         # where the WASM module's time goes
bash $S/both-slips.sh NAME PACK          # both sets of misspellings, a minute
BASE=$S/all bash $S/all-measure.sh NAME PACK   # correct questions: quality and traffic
node $S/repack.mjs all.pack OUT          # OWMPACK1 -> OWMPACK2 in a second (btrfs), prints what search.json needs
SLOW=4 bash $S/browser/run.sh NAME DELAY_MS MBIT PAIRS.json   # typing in the real app: server and device. DELAY one way, SLOW a phone's CPU
```

## Luxembourg, next to the server

(Old layout.) The server searches 7 countries, the pack only Luxembourg: it has fewer wrong places to choose from, so its rates are a little too kind.

| 696 holdout queries in the Luxembourg box | server | pack |
|---|---|---|
| first / first five, % | 74.6 / 86.0 | 75.1 / 85.4 |
| address (52) | 88.5 / 98.1 | 88.5 / 98.1 |
| typo (74) | 73.0 / 83.8 | 77.0 / 86.5 |
| prefix of 5 letters (61) | 37.7 / 60.7 | 39.3 / 55.7 |
| prefix of 8 letters (60) | 53.3 / 75.0 | 51.7 / 71.7 |

Lost against the server (first five): 12, won 8. Nine of the lost are beginnings such as "Rue C", "We Lo", "Rue de W" with dozens of equally good streets:
the pack knows the best ones of a common word, not all.
Moonshot 11's open questions in LU (49): the same result as the server for 48, one more found.

| budget (contract, section 9) | wanted | measured, every 16th query (21 searches) |
|---|---|---|
| first letter, nothing loaded | 4 round trips, 300 kB | 3 / 132 kB (p95 4 / 138) |
| whole query pasted, nothing loaded | 4 round trips, 300 kB | p50 4 / 207 kB, **p95 5 / 403 kB** |
| each further letter | 1 round trip, 50 kB | mean 0.7 / 15 kB, p50 0, **p95 2 / 67 kB** |
| CPU | 100 ms on a mid-range phone | WASM in V8 on the busy PC: p50 16 ms, p95 60 ms (`s`); p50 20, p95 101 (`z`). No phone measured |
| unpacked blocks | 64 MB | 1.4 MB at most |
| answers that depend on what is loaded | 0 | 0 |

## Size (for the lead's question)

Luxembourg: 33.2 MB = 408 bytes per place, houses included.

| section | bytes | |
|---|---|---|
| tree, words of all places | 12.9 MB | each place 2.1 times (nodes 0.47, leaves 1.34, long words 0.32), 70-77 bytes a time |
| tree, words of a country's best places | 5.7 MB | 1.1 times. Too much here: at least 20,000 places per country, a quarter of Luxembourg |
| areas | 11.8 MB | each place 2.4 times |
| houses | 2.7 MB | 9.6 bytes per house, once |
| pages + root | 0.08 MB | |

Layout 2, a list of ids in the tree's leaves instead of whole places: would save up to 8 of 33 MB, and cost a round trip and for every area a header (9 kB)
and a block (3 kB). A leaf's 68 places are in 7 of Luxembourg's areas, in 7 countries in many more. Not built for that reason (**computed, not measured**).
Nodes of 32 places instead of 64: 6 % fewer bytes per search, the same pack size, one query lost.

## The layout (engine/crates/owm-search/src/pack)

A list of ids costs a round trip more than the places themselves, and sixty places are sixty blocks. So a place stands **whole** under each word of its names,
and the query's other words are compared with the place. One list of the rarest word answers any combination.

- `tree`: all words of the index as a letter tree. A node holds the 64 most important places that no node above has. Who types "haupt" has loaded h, ha, hau, haup already.
  The best 8 % of each country (at least 20,000) a second time under a letter of the country.
- `areas`: boxes of at most 10,500 places, cut like a k-d tree, so they are evenly full. Blocks by word range, a list of all its words for typing errors, points for reverse.
- `pages`: entries of the tree (each page with the nodes above its first key, so one page is enough), and address words -> areas.
- `houses`: sheets of 4 KB, a street's record has the number of its sheet. Only the best 16 streets' houses are loaded (`Index::street_quota`; 8 loses 2 of 52 addresses).
- Blocks are found by links from their parent, no directory in between.
- A request is a job (`pack/request.rs`, `SearchPack::request` -> `owm_store::Job`): this is what `owm-ffi` should use. It keeps what it unpacked between the steps.

Changes for others: `owm-store` has `Kind::Linked` + `linked`, `Kind::Sheets` + `sheet`, `unpack` public. The trait `Index` has `First`, `Point`, `street_quota`.
`unicode.rs` (own table instead of the crate `unicode-normalization`, a test compares every character) and `sort.rs` (one small merge sort in WASM) made the module 57 kB smaller.

## How to go on

All in the repo's root, S = `work/engine/search`. Scripts say at their top what they do.

```
bash $S/build.sh            # the tool that reads packs (seconds); `build.sh all`: the one that writes them too (2 min)
bash $S/lux.sh NAME [--node 32 …]      # a Luxembourg pack, its sizes, traffic and quality
bash $S/measure.sh NAME PACK [--streets 8 …]   # only measure. SET=file.jsonl EVERY=16
node $S/lost.mjs $S/lux-report.json:server $S/NAME-report.json at5     # lost and won queries
python3 -I $S/open.py $S/../target-search/ask/release/search-pack PACK lu    # Moonshot 11's open questions, server and pack
bash $S/wasm.sh; bash $S/wasm-same.sh PACK QUERIES    # module size; WASM's answers against native ones
bash $S/same-server.sh 150             # the geocoder answers as the old binary (`bin/geocoder-old`, out of the running container)
$S/../target-search/ask/release/search-pack answer --pack PACK < questions.ndjson     # for Moonshot 11: {"id","q","lon","lat","zoom","limit"} per line
```

The tuning set `data/geocoder-eval` doesn't exist on this PC: only holdout 2, 3 and 4. Never read `questions-secret.ndjson` or `raw/_draw/`.

## New layout, 7 countries (`all.pack` of 12:59, reader `bin/all-ask`)

| 6,354 holdout queries, first / first five % | server | old layout | new layout |
|---|---|---|---|
| all | 77.3 / 90.0 | 76.5 / 88.7 | 77.0 / 89.0 |
| address | 94.9 / 99.4 | | 94.5 / 98.8 |
| typo | 71.7 / 85.3 | | 71.7 / 86.3 |
| prefix of 3 letters | 14.8 / 42.3 | | 16.0 / 42.0 |
| prefix of 5 letters | 31.3 / 64.3 | | 30.3 / 59.0 (worse) |
| prefix of 8 letters | 51.3 / 83.5 | | 50.0 / 80.8 (worse) |

Traffic of 96 typed searches, gap 2 KB: pasted query p50 4 trips / 385 kB, p95 6 / 866. First letter 3 / 261, p95 4 / 283. Further letter p50 1 / 14, p95 3 / 143.
**A whole typed search: p50 15 trips / 705 kB, p95 35 / 1,804.** The pasted query is over the contract's 300 kB.

Losses of the pack against the same ranking, by cause (Moonshot 11's list and `lost-km.mjs`). All fixed in `6fc04315b`, **effect not measured yet**:
1. two-letter words next to another word had no lists ("La Ma"), 2. a town with longer namesakes or a typo, 3. the typo search didn't look in the named town,
4. no map position: lists cut after 24 KB, 5. a word with many places kept only its best half, 6. words of an address that only the text index has (`context.rs`, "Bilzen" for a village in it).
5 and 6 need a new pack, and from `6fc04315b` on the reader does **not** read the `all.pack` of 12:59 (`bin/all-ask` does).
Still open: the ring 5-15 km from the map in dense regions, a postcode after a house number isn't used as town ("Koningin Astridlaan 32 3680").

## Branch `t3/search-address-typos` (fault a, for today's server)

`0a26ab7be`, ready for the lead's review, not pushed. Holdout: 1 of 6,354 answers differs, none won or lost. Open questions 42/47 -> 45/51 %.
Made typos in 763 holdout addresses: right house in the first five 0.3 -> 89.5 %, and that path takes twice as long (p50 21.8 -> 40.2 ms). `typos.sh`, `latency.sh`, `address-typos.sh`.

## Next

1. `all.pack` ready: `both-slips.sh`, `all-measure.sh`, `traps.sh`, `reverse.sh`, pasted traffic with `slips-120.jsonl`. If misspellings no longer lose beyond chance: paths to the lead.
2. Tell the lead the size and the cut, then the review. 3. WASM = native. 4. The browser measurement (`browser/pairs.json`, 40 pairs).
5. Ranking faults (b) to (e), then the final check on holdout 4, which nothing was tuned on.
