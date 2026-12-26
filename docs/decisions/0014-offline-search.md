# 0014 — Offline search in the Android app: a region search index in SQLite

Status: accepted (2026-12-02)

## Context
The Android app works without a connection for the map and for routes (docs/android.md#offline),
but search did not: without the server, finding a place, an address, the pharmacies around
the user or the address of a pin was impossible. Offline apps such as CoMaps ship a search
index with every downloaded region and search it on the phone.

Our server search is our own geocoder (ADR 0011): tantivy over the Photon dumps, with its own
ranking (`engine/crates/owm-search/src/search.rs`). A second ranking on the phone would give other answers
for the same query, and the online one is tuned and measured per category
(`apps/geocoder/eval`).

## Decision
Every **offline region** gets a third file, its **region search index**
(`<id>.<build>.search.sqlite`), and the phone searches it with a port of the server's search.

1. **Cut from the server's index, by the geocoder itself.** `geocoder offline --index DIR --bbox
   W,S,E,N --region ID --out FILE` (`apps/geocoder/src/offline.rs`) writes every document whose
   point lies in the box (and each street with a house number in it; of a street only its
   numbers, points and extent in the box, as the map and the routes end there: its own point
   outside, the first of its points in the box, else one of its numbers there, which then is
   no reverse answer of the street, its numbers are), with what the search
   reads: records (position, importance, tag,
   kind, flags), documents (names, address, extra tags) as zlib JSON lines in blocks of 64,
   the house numbers of streets in blocks (with their own OSM object, so a house number is
   the same result online and offline; a named place's number whose place is outside the
   box stands for that place and is no reverse answer, as on the server), posting lists of name words, their 1–3 letter
   prefixes, address words and prefixes, map cells for reverse lookups, and trigrams of the
   name words for typos. `scripts/data/build-offline.sh` runs it for each region. The same
   data as online, from the same dump.
2. **SQLite without FTS.** Android reads SQLite without a library of its own. The tables are
   plain key → blob; the search logic is ours, not SQLite's full-text search, whose tokenizer
   and ranking would not match the server's. Pages of 64 KB (fewer overflow pages for the
   blobs), VACUUMed. Posting lists are varints, zlib-compressed from 256 entries.
3. **The search is a port of `search.rs`** (`core/offline/search`): candidate pools, rescoring,
   the reranker, house numbers, the dedupe, the typo retry, reverse lookup and the place
   filters. The typo retry finds the words tantivy's fuzzy queries find: one edit away (and,
   for the word being typed, starting within one edit) by looking up every string one edit
   away in the sorted word list, which finds a wrong first letter and swapped letters in short
   words ("rwee"); two edits away through the words' three-character chunks, then the same edit
   distance, a swap of two neighbours one edit (a word with two edits that leave it no chunk in common, "tbuinegn" for
   "tubingen", is found online only: rare, and the eval's typos do as well offline). A region
   whose index fails while searching is left out and the others answer. `OfflineGeocoder` answers the geocoder's
   two requests (`/api`, `/reverse`) with the same GeoJSON as `format.rs`, so the app's
   `Geocoder` client stays as it is. The text folding is shared through test vectors that the
   Rust side writes (`engine/crates/owm-search/testdata/text-vectors.json`).
4. **A fallback, as for routing.** `SearchHttp` asks the server first; the phone answers when
   offline mode is on, Android reports no connection, or the server gives no geocoder's answer
   (no connection, nothing within 5 s, 5xx, something that is no FeatureCollection or no 400
   with a message). After that the phone answers first for 60 s. Results from the phone say so
   ("Offline: results from downloaded regions"). With no region downloaded, offline search
   shows the old error message with a link to Offline maps; with regions but none with a
   search index, offline mode still asks the server, as routing does for trips outside its
   regions (offline mode keeps downloads of tiles off, not every request).
5. **All regions at once.** A query searches every downloaded region (in parallel: the searching
   thread and three helpers, shared by all searches) and merges the results, each OSM object once (overlapping regions hold the same
   places; a house number standing for a place outside one region is shown as that place where
   another region has it). The typo retry runs only when no region found the words as typed,
   as it would in one index of all of them. Reverse lookups merge the same way.
6. **Wikipedia texts at build time.** `scripts/data/offline-wiki-texts.py` adds the first two
   sentences of a place's article in the country's language and English (through the
   Wikidata and Wikipedia APIs, one request at a time, cached for 90 days in
   `data/offline-wiki/`). The offline place card shows them with their licence (CC BY-SA 4.0).
   No photos offline.
7. **A format version.** The file's `meta.format` and the region list's `searchFormat` say which
   layout it has (2; 1 was a development build's, without the house numbers' OSM objects and
   `HN_NAMED`, which the app still reads: there a long press can answer with a named place's
   number whose place is outside the region), and the app refuses a house number with a flag it doesn't
   know instead of misreading the rest. An app that doesn't read that format downloads the region without the index
   (map and routes work) and says search needs an app update. A region downloaded before
   search indexes existed gets its index through "Update" (only the missing file), once
   `SEARCH_ONLY=1 build-offline.sh` added one to its build (a build's files never change, so
   it is a file added, not one replaced; it is cut from the search index of its day, which may
   know places the build's older map doesn't). A damaged index (SQLite says so, a block
   doesn't inflate) takes only search away: the app deletes it, the map and routes of its
   region stay, and "Update" downloads the index again.

## Measured (Baden-Württemberg, Photon dump of 2026-11-15)
- **Size**: 147 MB without the texts (1.08 M documents, ~345,000 streets with 4.1 M house
  numbers, 12 MB of it their OSM ids); the region's map and routing tiles together are 1.7 GB.
- **Quality**: 537 eval queries in the region (holdout sets 2 and 3), same index data:
  overall R@1 77.7 % (server 77.1 %), R@5 92.0 % (server 91.1 %); no category below the server.
  The phone searches only the region, the server all four countries: some far queries
  ("popular_far") are easier on the phone for that reason.
- **Speed** on a mid-range phone (Samsung Galaxy A52s, a non-debuggable build: a debuggable
  one is 2–3× slower), the eval queries typed letter by letter
  (`androidTest/OfflineSearchBenchmark`): p95 39 ms per keystroke without the typo retry,
  54 ms with it; reverse p95 15 ms; opening the index 0.3 s. With Bayern too (192 MB,
  overlapping at the border), each query searched in both: p95 60 ms without the typo retry,
  82 ms with it (Bayern alone: 41 ms). Above the 50 ms aimed at for one region; why is not
  measured yet (likely the helper threads, idle between keys, starting on the slow cores, or
  the garbage collector of two searches at once: a Perfetto trace of the benchmark would
  tell). The search box waits 250 ms after the last key before it asks, so typing doesn't lag.

## Consequences
- The search ranking lives twice (Rust and Kotlin). A ranking change in `search.rs` has to be
  ported, and `OfflineEvalServer` + `apps/geocoder/eval/run.ts` compare the two on a region.
- A region's download grows by ~9 % (BW: 147 MB on 1.7 GB).
- `build-offline.sh` needs Docker (the geocoder's image) and the search index of the server;
  the first build of a region with Wikipedia texts takes hours (BW: ~43,000 tagged places).
  The texts come from Wikimedia's APIs at build time, never from the phone.
- Opening a region's index reads its records into memory (BW: ~21 MB, 0.3 s on the phone
  above); the app does it when it goes offline, not on the first keystroke.
- A query can still be answered differently online and offline when the server has places
  outside the downloaded regions; offline only what is in a region can be found. A street
  without house numbers whose (merged) point lies just outside a region's box is not in it,
  though part of it is.
- Android Auto searches through the same fallback, but its screens don't yet say that the
  results come from the downloaded regions.
