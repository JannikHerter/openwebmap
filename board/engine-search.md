# Engine · search without a server (delegate of Moonshot 1)

Updated 2026-12-24, 21:52 (before the PC was shut down). Branches, all pushed: `t3/moonshot-engine` (work, writes packs `OWMPACK1`), `t3/search-two-indexes` (= #884), `t3/search-pack-formats` (= #901), `-reader`, `-writer`
(for review, `OWMPACK2`; made from the work branch by `bash $S/cut.sh`, never edited by hand), `t3/engine-search-browser` (those + #820 + the web app).
Big files and scripts: S = `work/engine/search`. All numbers are measured unless marked otherwise. The sections from "Luxembourg" on are older; where they differ, this part counts.

## Go on here (stopped 24 December, 21:52; nothing of it runs any more)

| branch | pushed head | state |
|---|---|---|
| `t3/search-two-indexes` | c039ecc79 | #884, green, at the gate |
| `t3/search-pack-formats` | 3226bb1c1 | **#901**, on #884, CI green, review approved after 4 rounds. The next cut changes two lines (a street has at most 65,536 houses) |
| `t3/search-pack-reader` | 8a39df396 | review round 1: CHANGES. **Not up to date**: the fixes are in the work branch |
| `t3/search-pack-writer` | 050b5e811 | not reviewed, not up to date either |
| `t3/moonshot-engine` | 6805dc516 | all fixes; tests and clippy of owm-search pass. After the last change (a type alias, `--store`) the tool's tests and `pnpm check` were not run again |
| `t3/engine-search-browser` | 622a298cc | `pnpm check` passes. Has the writer branch of 050b5e811, so not yet the newest fixes |

Review of the reader, round 1 (Claude Opus 5.6 High; Astra is over its limit until 27 December), all fixed in 6805dc516:
S1 streets "at hand" were kept from pass to pass, so an answer could depend on the cache (not reproduced in 3,400 questions with and without a cache); S2 `/reverse` gave up after about 2 km (its work was counted
again for every column of cells); S3 `/reverse` with `layer=` but no tag found nothing; S4 `is_nowhere` took "not loaded" for "no"; S5 house counts from a damaged file; S6 sums that overflow.
Checked: `/reverse` against the server at 120 points, 5 kinds of questions: 600 of 600 the same (before: 2 wrong, layers nothing). Answers of `all-ask-7` and `bin/all-ask-9` (the fixes): 0 of 6,739 searches differ, 4 of 811
other requests do (`/reverse` with `radius=5`, the old reader stopped too early). `many.jsonl` and `number-begin.jsonl` were not compared any more. By Moonshot 11's rule a differing answer means: tell them about `/reverse`.

Next steps, in this order (R = the work branch's root, S as below):
1. `cd $R && bash $S/same-pack.sh $S/all4.pack all-ask-7 all-ask-9 15` (3 minutes; the rest of the comparison), `cd engine/tools/search-pack && cargo test` (`source $W/env.sh`, `CARGO_TARGET_DIR=$W/target-search/review`).
2. `bash $S/cut.sh > $S/log/cut.txt 2>&1` (1 minute), push formats (updates #901) and reader, review round 2 of the reader (`git diff 8a39df396 t3/search-pack-reader`), then its PR on `t3/search-pack-formats`, then the writer.
3. Browser branch: `git merge t3/search-pack-writer` (conflicts: take theirs in owm-search, owm-store and tools/search-pack, ours in `engine/Cargo.toml`), build the module, copy it with its `.br` to `$S/browser/files`, `pnpm check`.
4. The whole browser measurement: `mv $S/browser/dist-oldest $S/browser/dist` (keep the old one as `dist-all`, it is there), `bash $S/browser/all.sh m2 2 > $S/browser/log/m2.txt` (about 50 minutes), `node $S/browser/times.mjs m2-4g m2-slow`.
5. First load of the web app: `pnpm --filter @openwebmap/web speed --only=load` in the browser branch. Not measured yet.
6. Report to the lead; then the look-ups for slips in the first load, format 5.

`cut.sh` applies `$S/store-limits.patch` and `store-limits-2.patch` (a later fix in `owm-store` needs one more).
**Only on this PC:** everything in S: `all4.pack`, `bin/`, all scripts, the two patches, `browser/` with builds and raw numbers, question files, logs. `$S/tmp/` can go.

## Browser numbers so far (unfinished: 8 pairs of questions, one run, not the 40 pairs and 2 runs planned)

Real Chromium, phone size, CPU 4 times slower, 300 ms a key, the PC's load 4 to 6 of 12. ms, middle / 95 % (with 8 questions the 95 % is the worst one). "Each letter": until the list for its text or a longer one is there.
The module and the pack's root are loaded before the first key. The same first answers: 16 of 16 in every run.

| | last letter | first list | each letter | before the next key | list empty while typing |
|---|---|---|---|---|---|
| **30 ms one way, 20 Mbit/s** | | | | | |
| server, first search | 80 / 198 | 412 / 707 | 82 / 320 | 89 % | 6 % |
| server, second | 80 / 192 | 384 / 386 | 79 / 319 | 86 % | 3 % |
| device, first search, empty cache | 193 / 1209 | 922 / 1130 | 226 / 1197 | 62 % | 21 % |
| device, second | 443 / 639 | 775 / 870 | 297 / 949 | 56 % | 15 % |
| **75 ms one way, 1.6 Mbit/s** | | | | | |
| server, first search | 302 / 1230 | 1853 / 3432 | 772 / 1561 | 37 % | 50 % |
| server, second | 180 / 296 | 482 / 495 | 184 / 328 | 85 % | 8 % |
| device, first search, empty cache | 677 / 5910 | 2586 / 2841 | 1090 / 6186 | 20 % | 57 % |
| device, second | 1582 / 2983 | 1896 / 2346 | 1172 / 3346 | 16 % | 40 % |

**The device is slower than the server on both networks**, on a phone this slow clearly so while typing. On the slow network it is the bytes, on the other one the CPU, as taken apart below.

**Taken apart (24 December, 22:57, laptop; run 51666175489).** A model, not a browser: the real module, computing measured on a GitHub runner and counted 4 times, loading modelled as one connection; 30 pairs of
searches, Benelux and western Germany (2.0 GB, 4.8 million places), format 4, 6805dc516 without the shared blocks. ms, middle / 95 %:

| | fast, 1st search: last letter | each letter | fast, 2nd: last | each | slow, 1st: last | each | slow, 2nd: last | each |
|---|---|---|---|---|---|---|---|---|
| as it is | 297 / 1374 | 272 / 1974 | 425 / 1326 | 295 / 1908 | 1018 / 3401 | 1385 / 5693 | 838 / 3813 | 1066 / 4088 |
| without the CPU | 75 / 193 | 75 / 308 | 0 / 197 | 68 / 269 | 783 / 3018 | 1317 / 5303 | 411 / 3401 | 778 / 4846 |
| without round trips | 247 / 1200 | 141 / 1614 | 382 / 1200 | 234 / 1916 | 774 / 3955 | 1105 / 5384 | 782 / 2825 | 725 / 4891 |
| without a limit of bytes | 335 / 1200 | 196 / 1581 | 390 / 1200 | 239 / 1800 | 397 / 1480 | 370 / 1800 | 468 / 1200 | 358 / 1800 |

- **Fast network: the CPU** (without it the last letter takes 75 ms and 0 ms). **Slow network: the bytes**, then the CPU. Round trips are 1 to 2 a letter and matter least: format 5 (list of areas in two steps) is
  needed for Europe's size, it doesn't make typing faster by itself.
- The second search is not faster because its computing isn't saved by kept bytes: 285 ms a letter (4x) from the 16th letter on, though it loads nearly nothing there. It loads as much as the first (811 kB against 782).
- The most bytes come with the second letter: 195 kB in 17 requests (1st search), 124 kB (2nd). The module is built for size (`opt-level = "s"`).
- Scripts: `work/engine/search/time/`. Next: the shared blocks against without, a build for speed, a profile (run 51674732190).

What to do with older letters' searches, both measured at the same time: *cancel all* against *the oldest goes on, those between are cancelled* (in the table, and in the branch). Each letter, 95 %: 1448 -> 1197 and 1687 -> 949
(fast network, first and second search), 7676 -> 6186 and 5106 -> 3346 (slow). The last letter is sometimes later: middle 543 -> 677 and 1228 -> 1582 on the slow network, worst first search 745 -> 1209 on the fast one.
Raw: `$S/browser/log/v-oldest4g-1.jsonl`, `v-oldestslow-1.jsonl`, `v-all4g-1.jsonl`, `v-allslow-1.jsonl`. Module: 192,694 B with Brotli (limit 200,000).

## State

| step | state |
|---|---|
| A one ranking | done |
| B static index, 7 countries (DE CH NL AT BE LU LI) | **Moonshot 11: may answer in place of the server.** `$S/all4.pack` (4,021,197,110 B, format 4), reader `$S/bin/all-ask-7`: keep both as the reference. `all-ask-8` = the same with the reviews' fixes, same answers |
| pull requests | 1 of 4 is #884 (on #840), green, at the gate. 2 formats: #901, green, approved. 3 reader: review round 1 answered, round 2 to do. 4 writer: not reviewed yet |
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

## All of Europe: built and measured (25 December, run 51708025098, format 5, `work/engine/search/europe/`)

One pack of the 48 countries (42.2 million places, 151.7 million houses), on a GitHub runner with 16 GB and 12 GB of swap (no swap used):

- **13.36 GB** (houses 1.9, areas 5.3, tree 5.9, slips 0.3; the estimate was 16). **84 minutes**, 41 of them the tree; at most 12.4 GB of memory with the index's mapped pages.
- **Quality: right place among the first five in 92.8 % of 22,175 questions, server 91.6 %** (452 won, 188 lost). Best: Sweden +7.5, Ireland +4.8, Latvia +4.2; worse only in Spain and France (-1), Moldova, Portugal, Bulgaria (-0.3 to -0.9).
  By kind: a name with a typo and its town 74.8 -> 84.8 %; correct addresses 98.0 -> 97.5, number first 98.0 -> 97.2, name + town 98.9 -> 98.1. **13 correct questions find nothing** ("George Crescent 30, London",
  "Boulevard de la Tara 78, La Plaine-sur-Mer"): common words, a large town or one named by common words, no map. Presumably the budgets (`Limits::anywhere` 96 kB, 16 areas of a town) are too tight for so many places.
- **Typing in Benelux with this pack** against the small one: a whole first search 995 kB instead of 638, slow network last letter 1200 / 4103 ms instead of 683 / 2935, fast 152 / 589 instead of 97 / 269. The question for airports loads
  115 kB of the tree instead of 30, the areas near the map 385 instead of 273.
- **The root is 211 kB** (areas 105, countries and kinds 54), loaded before the first letter: with the second letter's 190 kB over the contract's 325.
- Next: the pack is kept as artifacts `europe-0` to `-2` of run 51721756164 (7 days), to try other limits without building again. Then the list of areas in two steps, the airports.
- **Why correct questions are lost** (run 51735893101, 11,247 questions on the stored pack, `limits.md`, `limits-loads.txt`, `lost-words.txt`; the server 91.6 %, every variant 92.9):

  | limits | correct questions lost | pasted, mean / 95 % kB |
  |---|---|---|
  | as built | 31 | 898 / 1597 |
  | `anywhere` 256 kB instead of 96 | 20 | 908 / 1666 |
  | 24 / 48 areas of a town instead of 6 / 16 | 25 | 952 / 1939 |
  | both | 19 | 963 / 2069 |

  So a larger `anywhere` is cheap, more areas are not. **Proven: a word in more than 64 areas keeps none of them** ("london: 518900 in 0, cut"; `AREAS` in `words.rs`): the pack doesn't know where London is.
  Also: words that a hyphen joins ("sa220", "plainesurmer") are in the pack, but the search doesn't use them; the densest word isn't always the town ("Tankstelle mit Shop, Budoradz").
- **The repair: #1070** (`t3/search-word-areas`, on #934; tests, fmt and clippy pass, run 51821477026; reviewed): the writer keeps the 64 areas with most of such a word's places if they have half of them; the reader looks for joined words, tries the words after the last comma as the town too,
  looks in more areas (`wide_areas`) only if no place has all words; `anywhere` 256 kB. Measured on the old pack, without the towns' areas (run 51769053758): correct questions lost **31 -> 15**, misspelt ones 45 -> 46 to 49.

  | variant | correct lost | misspelt lost | pasted, mean / 95 % kB |
  |---|---|---|---|
  | joined words only | 27 | 45 | 913 / 1637 |
  | + `anywhere` 256 kB | 18 | 45 | 924 / 1690 |
  | + two towns | 16 | 46 | 951 / 1734 |
  | + up to 32 more areas | 15 | 48 | 1010 / 2158 |
  | + up to 64 | 15 | 49 | 1039 / 2301 |

  With the **new pack: run 51753709844** (artifacts `europe-0` to `-2`, 13.36 GB, +0.5 MB; it knows where London is), smaller towns tried before big ones (run 51793068230, `towns.md`, `towns-loads.txt`):

  | variant | correct lost | misspelt lost | pasted, mean / 95 % kB |
  |---|---|---|---|
  | two towns, no more areas | 13 | 45 | 1073 / 2324 |
  | + up to 32 more areas of a big town | 12 | 46 | 1182 / 2879 |
  | + up to 64 | 13 | 51 | 1387 / 4261 |
  | + up to 32 of any other town too | 11 | 53 | 1441 / 4404 |

  **More areas don't pay, that part is out again.** Two towns at once instead of small ones first lost 16 / 53 (run 51783500060), one town 36 / 52. **The second town only if the first has no place with all words** loses as few (13 / 44) and loads less: 1029 / 2158 kB (run 51805307725).
- **Spanish road codes ("Carretera Lu-P-1412 1, Cervantes") were lost because only 16 streets (32 without a map) were asked for the house number.** `Limits::streets` is 32 now: 8 correct questions lost instead of 13, misspelt 43 instead of 44, pasted the same,
  typing +1 % (run 51808134605, `streets.md`, `streets-loads.txt`; 64 is no better). It wasn't `Limits::work`: ten times as much changes nothing for correct questions.
- **What typing costs in Europe** (74 addresses and names all over Europe, letter by letter, nothing loaded before, same run): first letter 394 kB (contract 325; the root is 213 of it), each further letter 54 kB in the middle and 473 at 95 %, a whole search 2.8 MB in the middle, 9.0 at 95 %.
  After the review (run 51811573074, `reviewed.md`, `reviewed-loads.txt`): the same 8 / 43 lost, pasted 1,025 kB, typing 3,360 kB a search on average. Not comparable with the 3,610 above: 18 of the 74 typed questions are others (`variants.mjs` draws them in the order the server answers; fix that before comparing traffic between runs).
  For Benelux with the small pack a first search was 638 kB. **Traffic is what is left to do for Europe, not quality.**
- **Format 6** (`t3/search-own-checksums`, on #1070; Europe's pack: run 51826265035): made for less traffic. Measured, the parts computed, from the real root of Europe's format 5 pack (`europe/root/`: `an.mjs` needs `tail.bin`, the last 400 kB of the artifact `europe-2`, which `curl -r` can fetch alone since it isn't compressed):

  | the root, kB packed | format 5 | format 6 |
  |---|---|---|
  | countries and kinds | 17.6 | 17.6 |
  | 4,101 areas | 97.8 | 54.5 |
  | 640 one-letter nodes | 11.7 | 9.0 |
  | 6,978 pages (tree, addresses' words) | 82.5 | about 38 |
  | all | 213 | **121 (built)** |

  1. A checksum stands in its block, not in every link to it (213 -> 143.5). 2. A page's key is cut to what tells it from the last entry of the page before (105 kB were computed with that page's first key, which was too good: cutting pages where the keys are short could still save up to 15). 3. The areas' numbers stand in columns (-9). 4. Each part has its own tables of codes (-4).

  Measured with the same questions (runs 51841991290 and 51846159187, `format5.md`, `format6.md`, `*-loads.txt`), the same 227 won / 59 lost:

  | kB, middle / 95 % | format 5 | format 6 | contract |
  |---|---|---|---|
  | first letter | 390 / 456 | **285** / 354 | 325 |
  | further letter | 47 / 419 | 45 / **406** (5 round trips) | 50 / 200 (3) |
  | whole search | 2,848 / 7,832 | 2,667 / 7,558 | |
  | pasted | 843 / 2,269 | 718 / 2,105 | 550 |

  Left over: the slowest 5 % of the further letters and pasted questions. Module 199,079 bytes.
- Module: 199,386 bytes (own limit 200,000). `rem_pio2_large` and its helpers (about 6 kB unpacked) are only for sine and cosine of huge numbers, which the search never asks for.
- `main` moved on: #884 has it since 25 December (0 of 35,611 answers differ, run 51796544815). For the pack that means new names (`short`, `official`) and `house_parts` for Turkish quarters: check the reader and writer when the stack follows.

## Module size with main's rules of 25 December (branch `t3/trial-newest-main`: #1092 + #884's head 990ddf961)

Main's new rules (town typed, postcode without its town, short names) took it from 199.1 to **232.0 kB** with Brotli. Now **216.8** (run 51861540049, all tests, fmt and clippy pass), without a change to any answer. About 17 kB are real search logic.

- `f64::clamp` with limits that aren't constants keeps a panic text with numbers in it, and so all of Rust's float formatting: 7 to 8 kB. `.max(a).min(b)` doesn't. `{:.3}` does it too: `thousandths`.
- `collect()` into a `BTreeMap` or `BTreeSet` sorts with the standard library, compiled again for every place: 7 kB. `owm_store::sort::map` inserts one by one.
- Find such things: `trial/wasm-size.mjs` lists the functions, `europe/root/sizediff.mjs OLD NEW` compares two lists.

When #884 is merged: merge main upwards through #901 … #1092, then this branch's commits after the merge become a pull request of their own. `Ask` has the field `number` from #905 on: main's `along.rs` and `e2e_tests.rs` need it.

## All of Europe: the estimate before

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

## Decided on the laptop (24 December, 22:10)

- `is_nowhere` took a country's name that is in no place's name for a word nobody has: being fixed in the work branch. **Not compared with `all4.pack`**: do that when the PC is on, and tell Moonshot 11 if answers differ.
- `candidates` says "these are all" for a street plus a town as soon as one word's places are all known, but of a word that may be in the address only the names are known. No question with another final answer
  found. Left as it is, named in the reader's pull request; a fix may change the order and loads more, so measure it with `all4.pack`.
- `/reverse` with `layer=` and no tag looks at the nearest 16,384 places.
- The writer leaves out a word that fewer than 20 addresses have and only as a street, also if no name has it: "Berliner Dom Lustgarten" finds nothing by its words. Being fixed in the writer's pull request (format 4
  stays, `all4.pack` keeps the fault). To measure: size and answers of the Benelux pack with and without it.
- `frequency` counts a country's name in addresses as 0 (the server: all places there), so the ranking takes it for a very rare word. Known, changes scores: measure with `all4.pack`.
- #901 gets one more line: a crafted file could make `pack/tree.rs` loop for ever.
- Rare street words are in (work branch 8f77bf0c7); used only to know whether a word is nowhere.
- `/reverse` with a limit above 1 gives a named place with a house number twice (the place, and its house): being fixed in the reader. **The 600 comparisons with the server all had limit=1.** Due: the same with a
  limit of 5 to 10, on the Benelux pack (runner), then the 7 countries.
- Known, for later, new packs only: of a street the pack has at most 64 points for `/reverse`, the server all (to count: streets with more, and the size); `osm_tag=highway:bus_stop` finds nothing (no app asks that).

## Reader and writer are pull requests (24 December, 23:30)

| | Base | Head | |
|---|---|---|---|
| #901 formats | `t3/search-two-indexes` (#884) | 1c7bf2430 | CI green, approved |
| #905 reader | `t3/search-pack-formats` | 8a855b006 | CI green, approved after 5 rounds |
| #906 writer | `t3/search-pack-reader` | 3b7f5e934 | CI green, approved after 2 rounds |

Reviews by sub-agents, a fresh one each round; e45ec2ea9 (three small notes of the last round, only `tools/search-pack`) wasn't reviewed. Work branch `t3/moonshot-engine` e45ec2ea9: format 4, ranking unchanged,
190,056 B with Brotli. The cut without cargo: `work/engine/search/cut-no-cargo.sh` (`CUT=<clean worktree>`, needs the two `store-limits` patches beside it, pushes nothing).

Still to compare on a large pack: 6a30977fe (layer without a tag), df3494e9b (countries' names), 8f77bf0c7 with eb3983949 (rare street words, **build the "with" pack from eb3983949 or later**), `/reverse` with a limit above 1.
Nothing after 6805dc516 was compared with `all4.pack`; `many.jsonl` and `number-begin.jsonl` not at all.

Known differences from the server, left: `candidates` may say "these are all" too early (street plus town); 64 points of a street for `/reverse`; `osm_tag` finds only the listed kinds (no `highway:`, `office`); a country's
name counts as very rare; a rare layer beyond the nearest 16,384 places isn't found; the first word of an address isn't found by its beginning; about 1 m of rounding at the edge of the nearest places.
Earlier traffic numbers counted the root twice: 56 kB and one request too many where "nothing loaded" was the start.
`ci.yml` doesn't cover `engine/tools` and runs no clippy there: a change can break the writer unseen. A small job for it is worth it.

## Less computing (24 December, 23:23, run 51676197275)

`t3/search-shared-blocks` ("shelf": blocks taken apart are kept for all questions of a search and the next letters) against without it, both at once on one runner, same model and pack as "Taken apart". 360 last answers compared, 0 differ.

| ms, middle / 95 % | fast, 1st search: last letter | each letter | fast, 2nd: last | each | slow, 1st: last | each | slow, 2nd: last | each |
|---|---|---|---|---|---|---|---|---|
| without | 384 / 896 | 245 / 1560 | 381 / 1200 | 282 / 2102 | 968 / 3537 | 1410 / 5649 | 854 / 3866 | 1057 / 4150 |
| with | 151 / 426 | 158 / 693 | 131 / 639 | 130 / 728 | 864 / 2985 | 1348 / 5551 | 543 / 3658 | 843 / 4858 |
| with, built for speed (`opt-level = 3`) | 137 / 362 | 149 / 585 | 105 / 588 | 115 / 588 | 803 / 3070 | 1338 / 5570 | 484 / 3528 | 825 / 4728 |

Computing a letter (4x): 172 -> 66 ms in the first search, 198 -> 85 in the second. Size 198,275 B with Brotli; for speed 227,487 (`opt-level = 2`: 221,647), over the limit and not worth it: 10 to 25 ms.
Profile of what is left: a fifth is comparing words with the addresses of each place, then the tree's lists copied to look into them, the ranking itself, memory. The first two are changed in 8ab745ae9, being measured.
On the slow network the second letter is the worst: 190 kB of what lies around the map (first search). Being measured: to load it when the search box is tapped.

**Second change** (run 51679034882, addresses' words found once, lists not copied): last letter 140 -> 107 ms, each letter 150 -> 121 on the fast network, computing a letter 67 -> 50 and 67 -> 46 ms. Same answers for the 60 searches
(the "360 compared" above are the same 60 searches under six conditions). Loading what lies around the map when the search box is tapped: nothing gained (each letter 1343 -> 1368 ms on the slow network). Dropped.

## To do for #905, #906, #915

`t3/trial-pack-compare` (run 51680173131): a pack of Benelux and western Germany by the new writer, about 5,000 searches and 2,800 `/reverse` questions: today's server, new reader and writer, new reader on the old pack, all old, and #915.
#915 there is cac886694, before its review's fixes: ask it again after them. `t3/trial-search-variants` (run 51680962486): #915 with the fixes against #906, the module's memory, which question loads what, and "the question near the map first".

**#915 after its review** (3cb4dc5cf, run 51682776243, against #906 on the same machine; ms, middle / 95 %). Same answers for the 60 searches, 198,401 B with Brotli.

| | fast, 1st: last letter | each letter | 2nd: last | each | slow, 1st: last | each | 2nd: last | each | memory after both, middle / most |
|---|---|---|---|---|---|---|---|---|---|
| #906 | 225 / 784 | 216 / 1216 | 251 / 1120 | 227 / 1500 | 866 / 3087 | 1382 / 5592 | 681 / 3662 | 945 / 4641 | 39 / 101 MB fast, 44 / 174 slow |
| #915 | 109 / 290 | 118 / 433 | 85 / 289 | 101 / 416 | 816 / 3049 | 1336 / 5519 | 427 / 3487 | 812 / 4687 | 28 / 63 MB fast, 21 / 54 slow |

- The question near the map first, the others after it: nothing gained (each letter 118 -> 108 on the fast network, 1336 -> 1500 on the slow one). Dropped.
- **What is loaded, kB a search in the mean** (first / second search): the question near the map 830 / 839, of it areas 449 / 402, tree 324 / 357, pages 53 / 56; far away 36 / 64; airports 37 / 36; local names 0.
  So on slow networks only fewer or smaller blocks for the question near the map help: the areas' lists and the tree. That belongs into format 5.

## Which part of a place takes how many bytes (25 December, run 51685263992, box 4.5,51.2,7.5,52.5)

Every 20th block packed again without each of its columns (`t3/trial-pack-columns`; the whole table: `work/engine/search/size/columns.txt`). How much smaller the packed block is:

| | lists of the areas | tree |
|---|---:|---:|
| the extra tags (hours, website, phone, wikidata, Overture's id, ...) | **36.6 %** | **24.3 %** |
| names | 15.1 % | 9.8 % |
| point | 10.7 % | 9.5 % |
| names of the street | 9.0 % | 6.6 % |
| OSM id / extent | 4.8 / 4.6 % | 3.8 / 4.5 % |
| names in other languages | 3.2 % | 2.9 % |

Each place is there 2.62 times in the areas and about 2.1 times in the tree, with all of it. Idea for format 5: the extra tags once, in a section of their own, loaded for the places an answer shows (one more
round trip). While typing the web app itself reads only `name`, `brand`, `wikidata`, `iata`, `icao` and `overture:id` of them; the filters (`osm_extra`) read cuisine, diet, wheelchair and the like for every candidate.
What typing gains is being measured with packs that lack them (`t3/trial-pack-details`).

The new writer's pack of Benelux and western Germany: 2,011,373,250 bytes against 2,011,292,394 before (+81 kB, the words of rare streets).

## The reviewed reader and writer against the server and the old ones (25 December, run 51684952638)

Pack of Benelux and western Germany; `work/engine/search/time/pack-compare.md`, `reverse-differ.mjs` sorts the differences. **0 of 4,396 searches changed** by the reader's or the writer's fixes. **#915: 0 of 7,196 questions differ.**
`/reverse` against the server, 2,800 questions at 350 places: only rounding (coordinates to a metre: swaps of places at most 0.6 m apart) and streets with more than 64 points (3 of 350 places: Oldenzaalsestraat, Maasvlakteweg).
To tell Moonshot 11 when the PC is on, with the four `radius=5` answers.

**Which extra tags** (run 51686603712, `size/columns-each-tag.txt`), packed blocks of the areas smaller without them: `overture:id` 13.3 %, `website` 8.8, `phone` 4.1, `opening_hours` 2.3, `description` 1.1; everything the
filters and the typing app read (cuisine, diet, wheelchair, brand, wikidata, ...) about 1.5 % together. So those stay with the place, the others move.

**What typing gains** (run 51689522785, `size/typing-slow.txt`; the pack of Benelux and western Germany without the large tags, #915's reader, same model as before): 2.01 -> 1.58 GB (their one copy has to be added again),
a whole first search 774 -> 635 kB. Slow network, each letter 1350 -> 1148 ms in the first search, 837 -> 578 in the second; last letter 825 -> 682 and 436 -> 361. Fast network: no difference beyond the noise.
Without any extra tag hardly better (617 kB). The upper limit of what the move can give: the link to the details and loading them for the places shown come on top. (The run's "84 other" answers only compare the order of the
JSON's keys, a fault of the script; the ranking reads the tags only for `osm_extra`. To be compared when it is built.)

**Other packers** (25 December, run 51693016684, `size/packers.txt`): the same blocks with zopfli are 8.3 to 9.2 % smaller, with libdeflate 12 only 1.6 to 2.8 %, with a dictionary of 32 kB 2.8 to 5.8 %. Zopfli needs about a
second a block (100 hours of computing for the 7 countries), but its gain is mostly that it begins new tables of codes where the text begins and ends: zlib can do that at our columns' borders:
**3.6 to 5.5 % smaller at every border, 4.2 to 5.8 % at the best ones** (run 51704349646, `size/packers-2.txt`), at hardly any or at 60 ms a block. Needs nothing new in the reader. About 25 kB of a search's 640: worth it, but last.

## Format 5 (25 December, branch `t3/search-details`, **pull request #934** on #915)

All tests, fmt and clippy of the three packages pass (run 51716489628, 66e7c036c). Module 199,565 B of 200,000.

1. **Tags that stand apart** (`pack/details.rs`): websites, phone numbers, descriptions, images, Overture's id once, in the area's own blocks (32 ids each, found through the area's header). The answer has them as before;
   `details=0` leaves them out and saves the round trip: for typing. The app has to ask again without it for the list that stays. Tests and measurement: run 51708020833 (`t3/trial-pack-details`, artifact `format5`). Module 199,812 B with Brotli (limit 200,000: nothing left for more).
2. **Streets with more than 64 ways** (39e0490d2): the server's index keeps 64 points with a street and all of them in `rev.bin`; the writer now takes them from there, so `/reverse` finds the street at all of its ways (not with `layer=street` alone: that looks at a street's middle, on the server too). In the same run.
3. **Europe** (`t3/trial-pack-europe`, run 51708025098, artifact `europe`, begun 25 December 03:16): one pack of the 48 countries on a runner, its size, memory and time, typing, and per country whether a real place is among the first five, server against pack.
4. **New tables of codes where a column of another kind begins** (43bfc0d46, `PackWriter::packed_columns`, writer only; each block as it is smaller, with or without). In both runs.

   **Run 51708020833** (fmt, clippy pass, **one test failed**: `columns_get_their_own_tables_of_codes`, its limit was too strict, fixed in 66e7c036c; box 2.5,49.4,9.5,53.6): the pack 2,011 -> **1,674 MB (-16.8 %)**; areas 799 -> 636, tree 845 -> 672, the tags that stand apart 75. Answers: 31 of 7,196 differ from format 4.
   5 of them are `/reverse` at long streets, now as the server; the 26 searches come from the budgets in bytes (`Limits`: `alone`, `together`, `anywhere`, `meant_bytes`): smaller blocks, more places looked at. A name with its street: 255
   instead of 251 of 265 have the server's first one in the first five, no kind of question got worse. `/reverse` against the server: 7 of 2,800 answers with another place, all because of rounding (under a metre).
   **Typing** (run 51711739051, the same model as before, format 4 -> 5, middle / 95 %, ms):

   | | 1st search: last letter | each letter | 2nd: last letter | each letter |
   |---|---|---|---|---|
   | fast network | 105 / 280 -> 97 / 269 | 116 / 423 -> 111 / 399 | 77 / 261 -> 76 / 242 | 98 / 379 -> 97 / 372 |
   | slow network | 814 / 2904 -> 683 / 2935 | 1346 / 5531 -> 1168 / 4093 | 412 / 3544 -> 341 / 2532 | 834 / 4744 -> 597 / 4032 |

   A whole first search loads 774 -> 638 kB, a second one 796 -> 659. The tags that stand apart, asked for after the last letter: fast 127 / 246 ms, slow 317 / 701 ms, 2 / 34 kB: good enough as it is.
   **Review** (25 December, 03:50, one reviewer who didn't write it): no wrong answers, no panics, the writer is deterministic. Fixed in the next commit: a crafted file could keep a filter on such a tag busy for minutes;
   tests with only one block of such tags per area; untrue comments. Open: loading them afterwards takes header -> list -> block, up to three round trips one after the other (measured, see above: good enough);
   if it is ever too slow, the list's length and CRC could stand in the root (6 bytes an area) or in the header (0.9 to 2 kB each).
5. To do: the list of areas in two steps and the countries' nodes outside of the root (if Europe's root needs it).
6. The app (`t3/engine-search-browser`, on Moonshot 10's #793, off for everyone): ask with `details=0` in `recentPlaces` while typing, and once more without it for the list that stays or the place somebody opens.
   Careful: `placeFromPhoton` makes the id of an Overture place from `overture:id`, which stands apart too: a row without it must not be saved or shared before the second answer is there.

## After GPT-6.3 Astra's two reviews (26 December): format 7, a strict comparison, a careful app

Stack: #884 <- #901 <- #905 <- #906 <- #915 <- #934 <- #1070 <- #1092 <- #1139 (15 kB less module, 217,099 bytes with `brotli -q 11`; the limit is 220). Every level passes its tests, fmt and clippy with `--locked` (run 51935421495).
Fixed: `Built::id` covers sheets and linked blocks; a block's own CRC is mixed with its place **in the file** (format 7); every kind of `place-kinds.json` is listed, a tag without a list is a 400; `pack_id` with `details=0`;
a temporary file of its own per build; the tool's lock file (it was out of date: `ci.yml` builds nothing of `engine/tools/search-pack`, and a test run that starts without `--locked` hides it).

- **Europe in format 7** (run 51935418041, artifacts `europe-0/1/2` until 2 January, `europe/format7-build.txt`): 13,541,869,844 bytes, root 121,234, 85 min and 12.9 GB of memory.
- **Against today's server** (run 51952319538, `europe/fair.mjs`, `europe/fair-51952319538.md`; 29,435 new questions, 38 countries, own language and another one, by OSM id or the same thing drawn twice): typed right 92.3 % server, 92.2 % pack in the
  first five (won 29, lost 45), first place 82.6 / 82.6 (76 / 62). With a typo 71.5 / 75.6 (448 / 79). Kinds nearby: 14,613 of 14,614. The run before it (51929853024) used a script that was still too kind; hardly any number changed.
- **Lost:** mostly a tiny town whose name is a common word, without a map ("Rua de Santo António 3, Pereira"). Most in ES, PT, PL.
- **What typing loads** (`europe/format7-loads.txt`): as format 6. With `details=0` and only every third letter: first letter 5 -> 3 round trips, a whole search 256 -> 161 requests and 2.67 -> 1.70 MB in the middle (95 %: 771 -> 508, 7.5 -> 4.6 MB).
  Still over the budgets for further letters at 95 % and for a pasted question (672 kB, 64 requests).
- **Next:** a real phone. Then fewer requests for pasted questions and the slowest letters; CI for the tool.
- **With main of 26 December, 16:30** (d52f43a2e): heads #884 2b1e3cdb0 … #1139 57514f9e1. Every level's tests pass (run 51969845051), module 218,009 bytes of 220,000. Main's server, #884's and #1139's give the same 39,157 answers (run 51969841487).
- **With main of 27 December** (5f84ba1fe: streets without house numbers, the letters of a canton, Georgian, Armenian): heads #884 4c02e7a4e … #1139 d33e17f6f. Main's server, #884's and #1139's give the same 45,684 answers on
  `data-europe51-20261226` (run 52078232732, now also with streets that may have no numbers); every level's tests pass (run 52078205793). A new field in `countries.json` has to be added in `Country::new` and in the test's list by hand.
- **The release `data-europe48-20261224` is gone** (region-data.yml deletes old ones): trials take `data-europe51-20261226`, 6 parts too. The format 7 pack (artifacts until 2 January) can't be compared with a server any more; a new comparison needs a new pack.
  Not compared yet: the pack's answers with main's rule for streets without numbers (it asks the index once more, so it may also load more).

- **Module:** 220,095 bytes with main of 27 December (95 over the limit); with `owm-ffi`'s `jobs` as a list instead of a `BTreeMap` 218,522 (run 52080014422, tests of `owm-ffi` pass). The change is eb5b46e8f on `t3/trial-pack-details`:
  **take `engine/crates/owm-ffi/src/engine.rs` from there into the browser branch** (`t3/engine-search-browser` still has the map).

## On a real phone (27 December, begun)

**Since 1 January the test uses the pack of run 53145004554 and the app's own `search.wasm` of #1752's code** (`t3/trial-search-phone` at 46e8966600). Run 53177808985 has all it needs in the artifact `phone` until 31 January (634 MB: unpack `pieces.tar` into `.phone-pieces/`, put `search.wasm` into `trial/phone/`), also after the pack's artifacts are gone. Then, on the owner's word only, `trial/phone/go.sh RZCT30T817K start,server,pasted,fast,slow,real hand` on the PC.
The same in Node on a runner, middle / 95 %: a pasted question computes 57 / 155 ms, 3 / 5 round trips, 541 / 1,353 kB. Typing, last letter to the list: 20 Mbit/s and 60 ms 113 / 402 ms, 1.6 Mbit/s and 150 ms 1.4 / 4.7 s. 42 to 58 MB of memory.

Branch `t3/trial-search-phone`, `trial/phone/`: `typing.mjs` (the model, runs in Node and in a browser's worker), `pack.mjs` (reads Europe's pack by ranges from the run's artifacts, no download of 13.5 GB), `go.sh SERIAL` (the test on a phone over USB), `report.mjs`.
The phone (Galaxy A52s, on the PC) is not measured yet: it needs the owner's go. The page in Chrome on the PC, computing not multiplied, middle / 95 %:

| | |
|---|---|
| computing a letter (4 questions, `details=0`) | 15 / 67 to 88 ms |
| pasted address, nothing loaded | 70 / 311 ms, 33 of 99 over 100 ms; the same again from memory 5 / 47 |
| fast network (60 ms, 20 Mbit/s): last letter until the list | 83 to 108 / about 420 ms |
| slow network (150 ms, 1.6 Mbit/s): last letter | 1.6 to 1.9 / about 4.8 s; each letter 1.2 to 1.6 / 6.2 to 7.5 s |
| memory of the module after two searches | 47 / 76 MB |

The later letters load 684 / 869 kB (first / second search), 574 / 783 with the first Europe pack (run 51708025098), same questions: 11 to 19 % more, probably #1070's areas. The cost of a pasted question is unpacking what is loaded for the first time.

### 28 December: two tries, nothing measured yet

The owner said yes to the test in Firefox (Chrome is switched off on this phone). Firefox opened twice by `am start`, but never asked for the page; why isn't known. The cable's forward works (checked with a plain server and `nc`). Another thread (Phone UI on Opel car screen) ran its own tests on the phone in the same minutes: **ask for the phone first, one test at a time.** Waiting for the owner's "phone is free". Then `trial/phone/go.sh RZCT30T817K "" hand` on the PC keeps the page ready for two hours, and the owner opens `localhost:8471`. The artifacts with Europe's pack end on 2 January.

`go.sh` takes the browser as its third argument now, finds a locked phone reliably, and logs what the phone asks for. The page asks today's server first, then reloads itself isolated: Firefox's clock steps 0.03 ms there, 2.3 ms otherwise. Firefox 162 on the PC, with much other load: 146 ms for a pasted address (Chrome 70), 31 ms a letter (15), the same 99 answers.

## main of 28 December (22a1a0e3f, then 3918c3cdf)

- **#884 is merged.** #901 to #1139 contain main (3918c3cdf). GitHub's "stack" link between them is dissolved, so that a merge doesn't rewrite the branches above: carry a merge up by hand.
- **#1282** (`t3/search-marks`, on #1139): format 8. What main's new rules need:
  - a place's flags are six bits now (four fitted: private toilets would have been "nearby");
  - facilities without a name (`F_CATEGORY_ONLY`) stand once, in the blocks of their kind; no word of their address finds them, `Index::points` leaves them out (`PlacePoints`: two lists), `/reverse?layer=other` has them, as on the server;
  - the words for a kind of place are in the pack, 32 pages of about 1.4 kB in `pages`, asked for at the start of `search` (`Index::is_kind`): no extra round trip;
  - `angle.rs` instead of the standard library's sine and tangent: 8 kB less code. The module is 217,927 B with Brotli (limit 220).
- Server before (main 22a1a0e3f) and with the whole stack, run 52299644083: **0 of 67,663 answers differ**. The index has no unnamed facilities (data release of 26 December): only the tool's test covers them, against the server on a small index.
- `Store::keys` (new in main) panicked on sections without a directory (`Linked`, `Sheets`): fixed in #901.
- GPT-6.3 Astra asked for changes on #1282 and on the merge in #901. Fixed the same day, second round to follow:
  - in the store: a loaded block remembers what it was read as (another kind at the same byte is damage); an id covers linked blocks from #901 on; running jobs hold at most 256 MiB above the budget, then the block counts as damaged (`Store::at_most`);
  - in the search: `nearest` and `points` stop when `Limits::work` is used up; street words of facilities without a name don't count; `dist_km` of opposite points.
- **main 066758bd5** (evening) brought three more rules; all nine levels contain it and pass their tests (run 52335085116):
  - #1108, municipalities: the pack keeps a village's municipality after the address lines (`FullAddress.around`, writer `Input::around`), the reader appends them in the server's order;
  - #1161, a house near a village that its address doesn't name: `Searcher::middle(cells)`, only for words too common to be searched everywhere, at most `Limits.village_places` (12,000) places. Found on the way: a pack always searched around the map, whichever cells were asked;
  - #1163, numbers with an addition (13-ZW): the shared ranking only, nothing in the format.
  - Size: the rules took the module to 235,631 B. `{:.1}` and `{:+.3}` in one debug text pull in the standard library's decimal printing; `thousandths()` instead (892a24346), 226,231 B. **A format string with a precision costs about 15 kB.**
  - A search holds its blocks in one table, not in ten (84cb68ade).
- **Rounds two and three of GPT-6.3 Astra** (28 December): #901 **approved** at 30886f7cd (the budget is kept in one place, `Store::keep`). #1282, fixed in 5882a3e37, fourth round to follow: a search's own memory has a limit, `Limits.memory` (256 MiB, about: names and tags counted, other blocks 8 times their unpacked bytes), and lists of a tag are read from the nearest areas first, `Limits.tagged` (4 MiB stored), so that a wide map answers instead of being refused; a word of a name isn't cut to 20 letters where it has to match exactly.
- **`t3/search-small-tables`** (**#1424**, on #1282): in WASM one hash table for all types (`owm_store::map`), not the standard library's, which was compiled about 70 times. 226,231 → 220,290 B; the server keeps the standard library's. Tests of the tool run with both.
- **Fourth round** (28 December, #1282 and small tables, "request changes"), fixed, a fifth round to follow: localities in a sheet of houses weren't counted as memory; kinds of places outside the root's table had no longest length and stay as long as the pack is open; a wide search for a tag looks only at areas within 51 km and counts the headers in `Limits.tagged`; the small hash table is a tree over the hashes (at most 33 steps to a number, whatever ids a pack has). New tests compare what blocks say they take with what the allocator gave them.
- **Size**: `--compress-relocations` (linker, `build.rs` of the module) writes addresses as short as they are: 48 kB less raw, 4 kB with Brotli, nothing else changes. 218,402 B with main's kinds of places. **wasm-opt doesn't help**: -Os and -Oz make the file 13 % smaller, but 7 kB larger with Brotli. The routing module can have the same flag.
- Server, main c3c389da4 against #1282 (7493a1f20), run 52366707268: **0 of 82,546 answers differ**. (It printed one: both servers' answers had been cut short by the deadline, and the script then compared one with a full answer. Asked 12 times each, all the same. Script corrected.)
- Memory of one normal search by its own count: 8 to 13 MB in the middle, 111 MB at most (region of the Netherlands and Belgium; limit 256 MiB).
- **main c3c389da4** (28 December, #1281): what isn't of the kind asked for loses, by OSM tags. So `Index::is_kind` is now `kind_of` and says the tags; the pack has them behind each word (a tab between). In all levels from #905 on; #901 touches none of it and stays as it is.
- **Wide searches for a tag** (run 52375310403, 7 towns of NL and BE, 3 to 50 km): up to 25 km the server's nearest places; at 50 km the server leaves out near ones (it keeps the 50,000 best known, `MAX_TAG_MATCHES`; shops around Groningen: 5 answers), the pack doesn't. At most 143 MB of memory, 4.3 MB loaded, 5 round trips. Restaurants at 25 km cost about 1.4 MB: could stop when enough places are nearer than the next area.
- Size at 923709c11 with small tables: **218,507 B** (limit 220,000).
- **main 663808472** (night of 28 December: 13-AE is not 13-A, up to 100 places around, access of playgrounds) is merged into all levels from #905 on, without a conflict: #1282 060f3224f, #1424 8513c9f4f. All tests pass (runs 52392292338, 52400018590), module 218,472 B. Compared with main's server (run 52392353440): **0 of 98,268 answers differ** (54 countries).
- **Rounds five to thirteen** (29 December, #1282 and #1424). #1424 is **approved** (round six), #1282 too (round thirteen, e13f3893b); both are pushed (small tables 89310b70d), tests run 52489545681. Round eight: an area's places, points and further tags have to be its own (ids and blocks past its end are damage).
  - Memory is counted, not estimated: each kind of block says what it takes (`memory`), a test compares that with the allocator. The shelf between searches has its own limit, `Limits::shelf` (32 MiB), and keeps an area's places only together with the header that counts their addresses. What is too much for a search doesn't stay on the shelf.
  - A wide search for a tag takes nothing apart from far areas while a nearer header is missing. A header that is unpacked isn't loaded again.
  - "12-16" counts as high as 16 when a street is looked for by number. A header can't lead past its area's end. Damage in a block that was only loaded on a guess ended the search at be09a0ffb (an earlier version of this line said the opposite); since round eight it doesn't, only too much memory does.
  - The small hash table takes a second hash after 32 steps.
  - Overlapping searches are tested: another one begins and ends between two steps.
  - Round nine: a place exactly on the line where its area ends was missed by a reverse search with a tag. Round ten: whether a search is refused because of a damaged block doesn't depend on what arrives first (`Store::missed`: damage counts once nothing else is missing); the map search 110 km around was taken for one near a village and loaded areas for that too.
  - Each fix is checked by putting the old behaviour back: the test has to fail then. Two tests didn't, and are stronger now.
  - Rounds eleven to thirteen: damage in a block only counts when nothing else is missing in that pass, also for the word that no place has and for an area's block that lacks its place; memory over the limit fails at once; further address words of a place aren't folded twice.
  - Six of eight old behaviours, put back, make the tests fail. Two don't (`ahead`: damage in a block loaded on a guess; `nowhere`: a word that no place has): of 125 searches none got a wrong answer from them, only needless refusals.
  - For a follow-up: `/reverse?layer=city` alone can miss a match behind 16,384 nearer places (the server filters first); `tools/search-pack/src/context.rs` and `town.rs` fold some words twice (`town.rs` on the server too); an area's distance is approximate at the cutoff; `Store::begin` clears damage for running jobs, so the host has to count its tries.
  - Known, stays: the pack rounds coordinates to 0.000001° (about 10 cm), so a place that near to the edge of a cell can be in the next one. **For the browser part:** a range that arrives shorter than asked for is ignored by `Store::provide` and asked for again, so the host has to check the length and count its tries.
- **Speed and memory** of round five's version against the one before, same pack (run 52473992364): last letter 105 / 287 ms on the fast network (before 106 / 278), 684 / 2,828 ms on the slow one (685 / 2,810); same bytes and round trips; 0 of 120 last answers differ. Memory of the module after two searches: at most 56 MB instead of 68 on the fast network, 49 instead of 46 on the slow one.
- **Correction: the comparisons with main's server didn't ask words for a kind of place.** `trial/compare.mjs` on `t3/search-compare-48` took whole lines of `kinds.txt` (tags, tab, all words) as one word. The other kinds of questions were right. Corrected on 29 December and run again, main ef57697fb against 6645b924f, run 52493023736: **0 of 98,268 answers differ**, 9,180 of them words for a kind of place, whole and half typed.
- **main ef57697fb** (#1430, the nearest of a kind, not the best known): merged into all levels. It asks for the word with several tag filters, so no tree of one kind answers it (`tree_kind`): the pack has the areas around the map and the best known places of the word. `trial/kinds.mjs` on `t3/trial-pack-memory` compares that with the server. Run 52491752076, 25 common words at 36 places in Benelux and western Germany: the same first place in 816 of 888, a nearer one in 9, none failed. The others: the nearest is far (often over 50 km), or only a longer word or another language's has it ("Apotheker" for "apotheke"). All tests pass with it (run 52491191665). **The whole module (`owm_ffi` with `search`) is 221,806 B then, 1.8 kB over the limit**; `search-module` alone is 216,575 B, not the number to compare with the limit. Smaller builds, measured on `search-module` (run 52490896544): `-Cllvm-args=-inline-threshold=10` 3.4 kB less, `opt-level = "z"` 19 kB less; measured on the whole module, three turns side by side (run 52496641313, fast network, CPU 4 times slower, last letter of the first search in the middle):
  - as it is 221,806 B, 142 ms; `inline-threshold=10` 219,534 B, 144 ms; `z` for the search only 204,374 B, 187 ms; `z` for all 202,476 B, 211 ms. So the first is the one to take if needed, `z` isn't.
  - The flag can only stand in `RUSTFLAGS` (`build.rs` can't set it) and would count for the routing module too if it stood in `.cargo/config.toml`.
  - Instead of that first: the texts of `debug=1` stay out of the module (cdaab354d): 220,809 B. Not enough, so the flag too, in `search-module/.cargo/config.toml` (58970db5f): **218,380 B** (run 52504772916). `engine/build.sh` has to pass it for the search only.
  - **main ef57697fb is in all pull requests now** (#905 to #1424, tests of every level: run 52502806777), the merge is reviewed and approved. #1282 and #1424 are no drafts any more.
  - How far the server's first place is, 25 common words, and whether the pack has the same first: up to 10 km 214 of 214, up to 25 km 395 of 403, up to 50 km 578 of 605, all 816 of 888. main's rule loads nothing more: 50 kB and 4 round trips a further letter before and with it (these words are heavier than names: a whole search 576 kB in the middle, 1.8 MB at 95 %).
- **The module has almost no room left**: 219,629 B at b291ab945 (limit 220,000). The next rule in the ranking goes over it: save code before.
- Open PRs of others that touch the ranking: #1353 (the same work done once), no conflict with this stack.
- **The browser part is #1486** (29 December, head a6631e47e, approved in round three at d0cff0a8d; since then only #1301's new head a64dbe36d with main a0961b539 merged), off for everyone, on #1301 and #1424: its base `t3/search-in-browser-base` is these two merged, to be made anew when one of them changes. `localStorage["owm:searchFiles"] = '"/data/current.json"'` switches it on (`docs/engine-search.md`).
  - `search.wasm` 218,589 B in the app. `open.ts` and `questions.ts` serve the driving directions too; blocks that two questions need are loaded once; `publish-packs.py` knows the search's sections.
  - Tried with Luxembourg's file (run 52508696552, 41.6 MB) and openwebmap.org as the backend: Chromium and Firefox with the development server, Chromium with the production build. Five searches typed letter by letter: only `/brand` went to the server; with the files missing the server answered everything. Two searches twice each, device and server in turns: the same first places at the end, last letter within 90 ms of the server's (files on the laptop's own disk, no slow network).
  - Rounds one and two of the review: the device has 8 s, then the server is asked; after a failure the server answers alone for a minute; opening the files has 30 s and doesn't hold questions that are given up; a status that isn't 2xx goes to the server; late side searches stop on the device only (what the server answers late is kept); `publish-packs.py back` compares a search file as a whole. Tried with files that never arrive: the first search 8.1 to 8.3 s, the next 0.2 s.
  - Not tried: Safari, a phone, the Europe pack in the app.
  - Still the server's: `/brand`, `/along`, `/inside`, the start page's early search (`first/search.ts`). `details=0` would save two round trips.
- **#901 is merged** (1 January, f82a5fbae; the owner's yes of 1 January). #905 is based on `main` now.
- **main dccc013e0** (1 January: more words for kinds, the nearest of a kind, a sight with its town (`sight.rs`), a landmark near the map although a far shop matches, a town before its county) is merged into all levels, #905 1551d3027 … #1282 1e5f7e25a, #1424 89f0aa7aa. By hand: `lib.rs` from #1139 on, one test in `kinds.rs` from #1282 on, and `nearby_spelling` has to ask with `asks_for_kind(e, p)?` from #1282 on (the merge alone doesn't compile).
  - Top of the stack, run 53120854801: all tests pass, module 217,464 B **of the search crate alone**. The app's module also has the C interface and the jobs over the files: **223,318 B, over the limit of 220,000** (run 53132069257). Measure the app's `search.wasm`, not `tools/search-module`.
  - Server against main's on the data of 29 December (the first with facilities without a name), run 53120859874: **0 of 102,115 answers differ**, main's new rules asked for too. **Spain, Portugal and Norway were not asked**, here and in every comparison since main's a52fe484e (28 December) was in that branch: `trial/compare.mjs` read a box with islands ("…;…") wrongly. Corrected; those three alone: run 53125706100.
  - Every level by itself: run 53125788991, all eight of #905 to #1282 pass. A new Europe pack (format 8, `data-europe51-search-20261229`) next to the server: run 53125823651, parts kept for 7 days.
  - **Where the 4.7 kB since a6631e47e come from** (run 53137897919): main's rules `sights`, `nearby_spelling`, `town_in_area`, `town_first` and `Sight::read`, about 8 kB raw. No compiler setting brings it under the limit. `BTreeMap` is compiled for six types of values, 51 kB raw, and std's text search 3 kB raw: both are being replaced on `t3/search-small-tables` (f91a93834 and the next commit), measured on `t3/trial-search-in-browser`. #1486's new heads wait for that and aren't pushed.
  - **Solved: 215,258 B** at 0c15e4d99 (run 53142363448, 4.7 kB of room). The sorted list for texts (`sorted.rs`) instead of `BTreeMap` and our own search for a part of a text bring 8 kB. Two review rounds: nothing may be inserted one by one from a pack (a hostile one made it move 120 GB), and a list with one key many times gives its memory back. Still to be had if it gets tight: about 1 kB, std's search for a part is still used for single letters (`.contains(char)`) in `translit.rs`, `countries.rs`, `score`.
  - **Server against main's, all 53 countries of the table, Spain, Portugal and Norway too** (run 53144274949): 0 of 109,141 answers differ, neither for #1282 (1e5f7e25a) nor for #1424; as fast (2.1 ms in the middle, main 2.2).
  - #1424 (0c15e4d99) and #1486 (62f3ad25c, with #1301 at c1fa38dc9 and the module of 215,258 B; `pnpm check` passes) are pushed.
  - **Europe's pack of 1 January** (run 53125823651, format 8, 51 countries, 44.6 million places): **14.39 GB** (houses 1.88, areas 5.97, tree 6.23, slips 0.28), root 174 kB, 81 minutes, 12.8 GB of memory at most. Its artifacts are useless (four parts, three saved). **The complete one: run 53145004554, 14,390,271,851 bytes, `europe-0` to `-3` until 8 January**; a run with a part missing fails now.
  - **Next to the server**, 28,490 questions: what people type is as good or better: name + town 98.6 (server 98.7), address 98.1 (98.0), address with a typo 88.9 (86.9), name + town with a typo 83.8 (75.3), half a name 88.9 (88.8). Two kinds count the server's own first answer as right: **word for a kind of place 88.4 %**, sight with its town 41.4 %. Of the 988 lost sights nearly all are nonsense on both sides ("castle of Pajala kommun": London College of Communication), a real one is "castle of Tunbridge Wells". **Real gap: of 6,080 words for a kind, 256 lost where the server found one within 100 km** ("zoo" in Greece, "bakery" 17 km away): the pack misses the nearest one if the word is common and none is close. To be repaired, before anybody uses it.
  - **The same by distance** (run 53145004554): the server's own find within 50 km: 96.0 % of the words for a kind (93 of 2,313 lost), farther away 83.8 % (611 of 3,767 lost). The lost near ones are 17 to 50 km away.
  - **Repaired: `t3/search-next-kind`** (on #1424). More parts of the word's list around the map don't help (run 53157522732: 2 of the 93, the writer keeps only a word's 4,096 best pairs in its parts, an ordinary bakery is in none). More areas do: up to 18 (`Limits.kind_areas`) if fewer than 8 of the kind are in the near ones. Run 53160886054, all of Europe next to the server: found within 50 km 99.3 % (15 of 2,305 lost), far away 85.7 %, every other kind of question as before. 27 or 72 areas find 2 to 7 more of the 93 and cost up to 22 round trips. Typing (150 ordinary questions): a further letter 71.6 kB instead of 70.3, a pasted one 563 instead of 510.
  - **Typing in all of Europe as an app asks**, with a map and `details=0` (run 53168983260, 150 questions; middle/95 %; the contract in brackets): first letter 4/4 round trips (4) and 360 to 380/460 kB (325, the root alone is 174); a further letter 1/4 round trips (1/3), 49 to 53/370 to 460 kB (50/200), 19 to 26/135 to 270 ms (100), words for a kind 49/173 kB and 39 ms. So the middle fits, the slow end is twice too much, and that isn't because of a missing map. Without `details=0` it is 6 round trips for the first letter.
  - **#1750, final code, run 53165815055**: within 50 km 99.5 % (12 of 2,312 lost), far away 85.8 %, all else the same. Time to compute 10 to 17 % less in the middle than #1424's code on the same runner. Module 216,809 B.
  - **What makes the slow end** (run 53170594903, 19 limits one by one, `letters.tsv`; run 53173832951 with the answers to 7,900 questions whose right answer is known: `questions.ndjson` of the first run, `trial/ask.mjs`, `trial/quality.mjs`, `trial/sweep.mjs` on `t3/trial-kind-words`): 16 % of the letters load more than 200 kB, mostly when a second or third word has just begun ("Rua d"). No limit alone is the cause, nor is the rounded place of the app's second request.
    - `towns` 1 instead of 2: loses nothing (2 right answers more), a further letter 373 kB at 95 % instead of 407, a pasted one 270 ms instead of 401. #1752 on #1750, module 216,734 B, tests pass.
    - `named_areas` 8 instead of 16 on top of that: 323 kB, but 3 of 428 addresses with a typo are lost. Not taken, unless the phone shows that it is needed.
    - `near_places` 24,000: first letter 351 kB instead of 376, a few places lost. Not taken.
    - The rest needs another layout for a word that has just begun, not limits.
  - Two reviews of it: a question that waits for data is now looked for once in a pass (`Session.waiting`), for all kinds of questions.
  - Main's #1530 (postcode before its houses, 1 January) is not in the stack yet. It merges without a conflict and asks the index once more for such queries.
- #1486 doesn't merge with this main yet: `build.gradle.kts` (from #1301), `photon.ts`, `styles.css`. To be done when #1301 has main.
- Trial branches: don't commit a merge that takes one side everywhere, git's `rerere` remembers it for all worktrees of this computer. Make the tree from the newest level and add `trial/` instead.
