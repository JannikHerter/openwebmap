# The search index for all of Europe (2026-12)

The seven countries' index takes 68 minutes to build on the serve host, next to the live
services. For Europe, whose Photon dump is 3.4 times as large, that would be hours, and four
times the documents could make every key press slower. This note measures both and says what was
changed. It follows [the index format of 2026-12](2026-12-search-index-size.md), which stays.

**Result.** All of Europe builds on a free GitHub runner in 34.5 to 50 minutes with 2.3 to 4 GB of
the builder's own memory (the old builder was still parsing after 44). Today's seven countries take
10.4 minutes there. In a container of 1.25 GB, a search on Europe's index takes as long at the
median as one on today's index does with today's code. The slowest twentieth takes longer when only
one person asks (90 instead of 47 ms), and typos cost about 3.5 times as much. With 53 countries in
the index a few names in today's countries lose their first place to a namesake abroad (R@1 74.8 →
74.0 %), which needs a decision before such an index goes live.

## The build

### Where the time went

The old builder on a GitHub runner (4 vCPU, 16 GB; `GEOCODER_MEM_MB=2500`, 4 threads), stopped
to free the runner:

| | seven countries | Europe |
|---|---|---|
| lines of the dump | 51.7 M | 161 M (446 GB of JSON, 13.5 GB compressed) |
| parsing | 16.2 min | not finished after 44 min (124 M lines) |
| grouping the streets | 2.8 min | – |
| text index | 1 of 8.6 M documents when it was stopped, 20 min after the start | – |
| own memory | 3.9 GB | 1.9 GB until then |

One thread did the grouping, the text index was built after everything else, and every step
handed its records to the next one as JSON in a temporary file. More cores only helped the
parser.

### What it does now

`apps/geocoder/src/build.rs`, every step on all threads:

1. **Parse**: a thread takes a few MB of whole lines, so the reader only looks for line ends. The
   JSON is read in place (only strings with escapes are copied), and what a line gives is written
   in a binary form into sort buffers of the thread's own. Only a street's ways and the house
   numbers go through the sort by street. Every other place goes straight to the sort by
   importance; before, it went through both.
   An address (locality to country, with all its translations) is kept once in memory and
   referred to by a number: a place's record is a tenth of its line.
2. **Group**: the sorted runs are split into ranges of street keys, about four per thread. Each
   range writes a temporary file of its house numbers.
3. **Index**: the documents in order of importance are split into 16 ranges. One pass over a range
   writes its part of `docs.bin`, compresses its records and builds its text segment. The
   compression's dictionary is trained before, on 40,000 documents picked by a hash while
   parsing, so no second pass over the records is needed. An address's words and prefixes are
   prepared once, not per document.
4. **Pack**: the house numbers are packed range by range while one thread merges the text
   segments, in the order of the documents.
5. **Reverse grid**: ranges of cells, side by side.

`extsort.rs` is what makes this possible: each thread writes sorted runs of its own, in blocks of
128 KB with the first key of each block kept in memory, so a range of keys can be read from the
middle of every run.

The index doesn't depend on threads or memory. What is numbered in the order of arrival (address
parts, terms, postcodes) is renumbered by use or text at the end of its step; a test builds the
same dump with one thread and with five and compares every file.

| on a runner with 4 vCPU | seven countries | Europe |
|---|---|---|
| lines → documents, house numbers | 51.7 M → 8.6 M, 40.5 M | 161 M → 39.7 M, 114.2 M |
| **whole build** | **10.4 min** | **34.5 min** / **50.3 min** |
| own memory (`GEOCODER_MEM_MB`) | 1.7 GB (2500) | 4.0 GB (6000) / 2.3 GB (2500) |
| temporary files, at the peak | ~2 GB | ~9 GB, 24 GB with the index |
| index | 3.4 GB | 15.1 GB |

The two runs on Europe, in minutes:

| | parsing | streets | documents | merging the text segments | rest | all |
|---|---|---|---|---|---|---|
| 6 GB of buffers, zstd level 19 for `info.bin` | 13.8 | 1.0 | 16.4 | 3.0 (47 segments) | 0.3 | 34.5 |
| 2.5 GB (the default), level 15, the final code | 24.2 | 1.2 | 20.1 | 4.4 (108 segments) | 0.4 | 50.3 |

The second one should have been the faster one: level 19 was three quarters of the documents' time
(76 µs a record on each thread), level 15 takes 46 µs and makes `info.bin` 0.3 % larger. But that
runner needed 1.75 times as long for the parsing, whose code was the same. GitHub hands out
different machines (this one had an AMD EPYC 7763, the first one's model wasn't logged), and smaller
buffers mean more runs to sort and merge. The two weren't told apart. So plan with 35 to 50 min. A
runner with 16 GB has room for `GEOCODER_MEM_MB=6000`, with `GEOCODER_BUILD_MEMORY` raised to match.

The index is larger than the 10–11 GB projected from the 20-country trial: 3.8 times the documents
of the seven countries, with longer posting lists (`tantivy/` is 7.1 of the 15.1 GB). France,
Britain, Russia, Spain and Italy have as many documents as Germany or half of it.

## Same answers

- **Old and new builder, same dumps.** Belgium + Switzerland (1.3 M documents, 6.6 M house numbers),
  one binary on both indexes: 0 of 5,530 answers differ (`eval/diff.ts`, 1,565 of them with typed
  prefixes). On Luxembourg 5 of 9,176: two OSM objects with the same address at the same spot, of
  which the other one is shown. The old builder ordered such ties by the id as text ("10" before
  "9"), the new one by its number.
- **Old and new search code, the index of today.** 0 of 5,936 answers differ.
- **Any number of threads and any memory.** Four builds (1 and 5 threads, 1 and 256 MB) give the same
  files (`e2e_tests.rs`, `one_index_for_any_threads_and_memory`).

## Searching four times the documents

Counted in instructions (`valgrind --tool=callgrind` on the server, the second time a query is
asked), which don't depend on what else the machine does. In millions:

| query | seven countries: before | now | Europe: before | now |
|---|---|---|---|---|
| "s" | 16 | 8 | 36 | 8 |
| "Rue de l'Église", map at Frankfurt | 186 | 97 | 388 | 148 |
| "Brandenburgr Tor" (typo) | 269 | 255 | 981 | 928 |

("Before" already has the first change below.) What grew with the index:

1. **A union decoded whole posting lists.** "de" in the name or the address is one clause of a
   search in some map cells. tantivy's union collects the next 4,096 documents at every step, so
   the clause cost its whole list, however few documents the cells had. `query.rs` has a union
   whose parts only move to the document asked for. Together with keeping a typo query's matches
   (`Once`), 34 typical queries take 42 % less CPU time on Europe.
2. **The `id` column was opened for every candidate query.** A search reads candidates with 8 to 25
   queries, and each opened the column that maps tantivy's documents to ours. Opening decodes a
   header per 512 documents, 77,000 for Europe: 80 % of the work of "s". It is opened once now.

A typo search still grows with the word list: it walks the dictionary with an automaton and reads
the postings of every word that fits. It only runs when nothing matches what was typed.

### In milliseconds

The server in a container with 1.25 GB and 2 CPUs on a GitHub runner, the page cache dropped before
each index. `eval/bench.ts` types queries for places in the seven countries, first one person, then
four at once (with more pages already in memory). The times are for a key press, which is two or three
searches side by side. No errors in any run:

| p50 / p95 / p99 | one person | four at once | answers a second (four) |
|---|---|---|---|
| seven countries, before | 12.8 / 47 / 82 | 34 / 73 / 136 | 389 |
| seven countries, now | 6.4 / 35 / 65 | 9 / 30 / 63 | 1,190 |
| Europe, before | 41.1 / 155 / 297 | 136 / 265 / 486 | 97 |
| **Europe, now** | 11.4 / 90 / 221 | 15 / 66 / 219 | 564 |

Single queries, right after the start (cold) and asked again (warm):

| | seven, before: cold / warm | Europe, now: cold / warm |
|---|---|---|
| "Ber" | 44 / 2.4 | 28 / 1.6 |
| "Hauptstraße 1", no map position | 164 / 5.4 | 195 / 4.7 |
| "Rue de l'Église", map at Paris | 54 / 11 | 189 / 6.2 |
| "via roma 12" | 33 / 2.9 | 178 / 5.0 |
| "Amsterdm" (typo) | 273 / 12 | 1,418 / 23 |
| "Brandenburgr Tor" (typo) | 209 / 41 | 877 / 142 |

("Via Roma" and Paris are abroad for the seven countries' index: it has little to find there.)

Memory isn't the limit: after both rounds the process had 261 MB of its own and 740 MB of the index's
pages in memory, and no page had to be read twice. What is slow is the first read of a page from disk:
the typo above reads a large part of the word list. The serve host's disk wasn't measured.

## Ranking

13,978 queries for places in today's seven countries (`eval/run.ts`, the three holdouts and a set
that has Austria and Switzerland too), on the index of the seven and on Europe's, both from the
same dump:

| category | n | R@1 seven | R@1 Europe | R@5 seven | R@5 Europe | R@1 lost / won |
|---|---|---|---|---|---|---|
| address | 2,600 | 96.7 | 96.7 | 99.1 | 99.1 | 0 / 0 |
| name + city | 753 | 96.4 | 96.4 | 99.5 | 99.5 | 0 / 0 |
| category near a point | 660 | 99.7 | 99.7 | 99.6 | 99.6 | 0 / 0 |
| reverse | 753 | 99.9 | 99.9 | 99.9 | 99.9 | 0 / 0 |
| common name near the map | 300 | 88.3 | 88.0 | 97.0 | 97.0 | 1 / 0 |
| well-known place from far away | 600 | 91.7 | 91.2 | 96.5 | 96.3 | 4 / 1 |
| postcode | 753 | 98.5 | 97.9 | 100 | 100 | 5 / 0 |
| full name | 2,153 | 77.6 | 76.8 | 90.9 | 90.3 | 17 / 0 |
| typo | 753 | 73.0 | 71.7 | 86.1 | 84.7 | 11 / 1 |
| name in another language | 906 | 81.9 | 79.7 | 96.0 | 95.4 | 24 / 4 |
| typed prefix (3, 5, 8 characters, 60 %) | 3,747 | 34.2 | 32.9 | 60.5 | 59.1 | 54 / 4 |
| **all** | 13,978 | 74.8 | 74.0 | 86.6 | 86.0 | 116 / 10 |

**So it does get slightly worse**, where a name alone doesn't say which country is meant. The queries
lost have a namesake abroad ("Saint-Denis" in Belgium, "Tosca" the street in Kampen, "Bertrange"),
or a more important place there starts with the same letters ("Jenge"). 26 of the 116 have no map
position; the apps ask that way too, next to the search around the map, to recognise well-known
places. Tried, on 2,681 of the queries (all whose result had
changed, and every sixth or so of the others, so a few new losses may be missing):

- **Counting a word's rarity against the seven countries' documents** (the idf's N): 113 lost instead
  of 116.
- **A bonus for results in the country the map shows** (0.15 in the final score): 81 lost.
- **… and a candidate query limited to that country:** 71 lost. But on the index of the seven
  countries it isn't free: 9 lost and 9 won, two of them well-known places seen from another country.

None of it is in the code: it changes today's answers, and how much the country on the map should
count is a decision, not a fix. It has to be made before an index of Europe goes live, and ported to
the Android app's offline search.

## Not done

- **Ranking for many countries**, see above.
- **Typo searches** cost 3.6 times the instructions on Europe as on seven countries, and over a second
  the first time after a start.
- **Parsing** waits for one thread that unpacks the dump. The country dumps are separate files and
  could be unpacked side by side.
- **Registers and Overture places** were not in the Europe builds.
- **Building the index off the serve host.** The builder fits a free GitHub runner now; the workflow
  that builds all map data there, publishes it and has the box fetch and stage it is a change of its
  own (`GEOCODER_STAGE=1 scripts/data/import-geocoder.sh` is its search part).
