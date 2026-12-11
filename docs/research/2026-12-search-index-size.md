# Search index size and the import at Europe scale (2026-12)

Europe means 4–5× today's input (DE + NL + BE + LU). Measured on 2026-12-10 with
`python3 -I scripts/bench/footprint.py --sample`, the search index of the four countries was
6.2 GB, and the projection for Europe was 24 GB on a 320 GB serve host that also stages the
next index beside the live one. On the box the monthly import took 69 min at its low CPU
weight, 4.1 GB of its own memory and ~16 GB of temporary files, and its disk check asked for
5× the live index + 6 GB.

Result: **index format 3** keeps tantivy as it is, compresses the stores around it and gives
the **same answers** in **43 % of the space** (BE + LU, measured), with the same latency
warm and better latency under a memory limit. The build's temporary files went **from 1.6×
the old index to 0.3× of the new one** (BE + LU: the peak of temporary files + output fell
from 1,648 MB to 342 MB). Its memory doesn't grow with the input apart from two
small parts (see "The import"). The geocoder still reads format 2 indexes, so a deploy needs no
new index first.

The experiment's files (scripts, logs, measurements) are in
`data/research/scale-2026-12/search/` of the main checkout. They are not in git.

## What was in the index

DE + NL + BE + LU, 6.17 GB (footprint.py):

| file | GB | what |
|---|---|---|
| `info.bin` | 2.78 | the output fields of each document as JSON, ~400 bytes a document |
| `hn.bin` | 1.17 | house numbers, 32 bytes each |
| tantivy | 1.09 | the text index (postings, terms, a small doc store) |
| `rev.bin` | 0.74 | reverse-geocoding points, 16 bytes each, sorted by z16 cell |
| `docs.bin` | 0.22 | 32 bytes a document |

A 100,000-document sample of `info.bin` (`tools/info_fields.py`) showed:

- `r` (the rescoring terms) took 41 % of the bytes. These are the normalised words of the
  document's address and are the same for every place at that address.
- coordinates and extent (`x`, `e`) took 17 %.
- names (`n`) took 9 %.
- the rest was JSON syntax and repeated keys.

zstd -3 over the whole file packs it to 14 %, so most of it is repetition.

`hn.bin` stored lon/lat as f32, the OSM id as u64, the house number inline or by id, and the
postcode and parts ids as u32. Neighbouring records of one street differ by a few metres and
OSM ids that are often close together: delta coding measured ~9 bytes a record on a sample
(`tools/hn_delta.py`). `rev.bin`'s points sit in 1.53 million z16 cells; the largest spread of
coordinates inside a cell (54,931 in the 2^32 grid) fits in 16 bits (`tools/rev_stats.py`).

In tantivy (`geocoder stats`, BE + LU) the postings take 77 MB, 45 MB of them in `c` (the
context prefixes, ~100 per document). Every field is used by the search (n, nf, c, cf, t, g,
including their IDF), so nothing there can go without changing answers.

## What changed (format 3)

- **`info.bin`**: each record is compressed on its own with zstd (level 19) and a dictionary
  of 110 KB, trained on 100,000 records sampled from the index being built (`info.dict`).
  Records stay random-access: the search reads 100–200 of them a query, and one decompression
  with a prepared dictionary takes microseconds. Frames are stored without zstd's 4-byte magic
  number. `r` is no longer in the record: the address terms are interned in `terms.*` (one
  entry per distinct address, shared by all its places) and the record keeps its id `t`; the
  postcode terms are derived from `pc` when the record is read.
- **`hn.bin`**: blocks of 16 house numbers. Each holds a flag byte, zigzag varint
  differences of the coordinates (to the record before) and of the OSM id (40 bits, type in
  the top bits), a number of digits only as a varint, anything else as its bytes, and the
  postcode and parts as 24-bit ids. `hnblocks.bin` holds each block's offset and
  `hnstreets.bin` each street's first house (8 bytes a street, replaced `hnparts.ids`). A
  lookup binary-searches the street's houses by number, decoding at most 16 records a step.
- **`rev.bin`**: 8-byte points (16-bit offsets from their cell's corner, the document id);
  `revcells.bin` holds each cell's first point and corner (16 bytes a cell).
- `docs.bin`, the tantivy index and the interned strings and parts stay as they were.
- The build's sort runs are written as zstd streams (level 1), and the info records go to a
  zstd stream before they are compressed with the dictionary.

## Same answers: how it was checked

The old build is nondeterministic with several parser threads: one of 650,374 documents can
get another street's translations (a pre-existing bug, see "Found on the way"). Both versions
were therefore also built with `--threads 1`, which is deterministic, from the same dumps.

- **All stored data**: every one of the 650,374 info records of BE + LU (old and new, read
  through each format's own code) is equal, `docs.bin` too apart from the info offsets. The
  same holds for LU plus the Luxembourg address register (50,299 documents).
- **Raw responses**: `apps/geocoder/eval/diff.ts` sends each request to both servers, back to
  back, and compares the JSON. It used the holdout sets 2–4 of `data/geocoder-eval`, every
  prefix of each query (`--prefixes`, the typing rounds) and 4,000 random reverse points:
  61,495 requests from 13,831 queries.
  - new binary + format 3 against old binary + format 2 (`--threads 1`): **0 differences**.
  - LU + register: 0 differences.
  - new binary on the old format 2 index against the old binary: 0 differences.
  - multithreaded builds: 1 difference, the nondeterminism above.
- **Offline region**: `geocoder offline --bbox 4.2,50.75,6.53,50.95` (93,733 documents,
  628,413 house numbers, 18.7 MB) gives the same SQLite content from the old index, the new
  index and the new binary on the old index (only `meta.built` differs).
- **Address registers**: `geocoder conflate` with the LU register writes byte-identical
  output (14,515 lines) against the old and the new index, and against a format 2 index with
  the new binary.
- Quality per category (`eval/run.ts`) follows from identical responses and was not rerun.
- `cargo test` (unit tests including the new formats' round trips, and the end-to-end tests
  on `testdata/`) and `pnpm check` pass. The committed code (after `cargo fmt`) builds an LU
  index byte-identical to the one the tested binary built.

## Sizes

BE + LU dumps (`belgium` + `luxemburg`, 5.27 million lines), bytes:

| | format 2 | format 3 |
|---|---|---|
| info | 261,470,831 | 53,484,966 + dictionary 112,640 + terms 2.3 MB |
| house numbers | hn.bin 142,175,072 + hnparts.ids 17,771,884 | hn.bin 46,036,892 + blocks 2.2 MB + streets 1.35 MB |
| reverse | 85,665,936 | 42,832,968 + cells 2.56 MB |
| tantivy | 92.8 MB | 92.8 MB |
| docs.bin | 20.8 MB | 20.8 MB |
| **all** | **621,985,979** | **265,983,401 (43 %)** |

LU alone: 33.7 MB → 15.1 MB. DE + NL + BE + LU, built afterwards (see below):
6,111,898,540 → 2,767,131,816 bytes (45 %): `info.bin` 2.78 → 0.60 GB, `hn.bin` with its
tables 1.28 → 0.41 GB, `rev.bin` with its cells 0.72 → 0.38 GB.

## Latency and page cache

`apps/geocoder/eval/bench.ts` with holdout 2 (300 sessions, 7,983 requests a pass: typing
rounds, reverse, nearby), BE + LU, both servers in containers on this machine, which ran
~20 other agents at the time (load 40–60). Runs were back to back and alternated; the
numbers are noisy. Typing round p50 / p95 / p99 in ms, throughput in requests/s:

| run | old (format 2) | new (format 3) |
|---|---|---|
| warm, 1 client | 2.4 / 8.6 / 15.0, 1,199 | 2.5 / 8.9 / 13.6, 1,189 |
| warm, 1 client, repeat | 3.7 / 12.7 / 21.5, 823 | 2.6 / 8.8 / 14.4, 1,169 |
| warm, 8 clients | 12.9 / 25.2, 2,078 | 12.8 / 25.1, 2,082 |
| warm, 8 clients, repeat | 11.7 / 21.9, 2,312 | 13.1 / 25.1, 2,075 |

Under a container memory limit, after dropping the index from the page cache
(`posix_fadvise(DONTNEED)`, `tools/evict.py`): a cold pass, then a second pass. "Cache" is the
container's file cache afterwards, "faults" its major page faults (`memory.stat`):

| limit | old: cold, second pass | cache, faults | new: cold, second pass | cache, faults |
|---|---|---|---|---|
| 300 MB | 3.0 / 9.5, 1,055; 3.5 / 11.2, 889 | 296 MB, 37,070 | 3.6 / 12.9, 795; 2.7 / 8.8, 1,147 | 113 MB, 20,032 |
| 160 MB | 4.2 / 17.1, 653; 4.6 / 18.6, 599 | 144 MB, 82,506 | 3.1 / 11.3, 932; 2.2 / 7.9, 1,323 | 109 MB, 19,241 |
| 100 MB | 4.6 / 15.3, 646; 4.9 / 18.1, 582 | 87 MB, 125,686 | 3.0 / 9.0, 1,082; 3.6 / 11.7, 881 | 87 MB, 51,296 |

Warm, the two are equal within the noise: decompressing an info record costs about as much as
reading the larger JSON. With little memory the new index is faster, because its working
set is smaller: at 300 MB the old index fills the limit, while the new one settles at 113 MB.
At 160 MB and 100 MB it has a third to a half of the old one's major faults and 1.5–2× its
throughput. The one worse run is the new index's cold pass at 300 MB, which was not repeated.
On the box the geocoder shares the page cache with Valhalla and MOTIS, so a smaller working
set matters more there than here.

## The import

Build of BE + LU (`--mem-mb 2500`, the container limits as in `import-geocoder.sh`; own
memory = the build's peak RssAnon; disk = peak of temporary files + output, polled):

| | threads | time | own memory | temp + output |
|---|---|---|---|---|
| format 2 | 4 | 126 s | 1,309 MB | 1,648 MB |
| format 3 | 4 | 125 s | 1,235 MB | 342 MB |
| format 2 | 1 | 405 s | 1,430 MB | 1,648 MB |
| format 3 | 1 | 365 s | 1,452 MB | 325 MB |

DE + NL + BE + LU with format 3, built after the experiment (the committed binary, 5 threads,
`--mem-mb 2500`, the four Photon dumps without the address registers, on the shared machine
under load): 1,480 s, peak RSS 4,345 MB (own memory 3,555 MB), temporary files + output at
most 4.25 GB for a 2.77 GB index. None of the format's limits is reached with Germany in it
(35.6 million house numbers, 45.0 million reverse points; the largest group has 2,027
records: Hauptstraße in Berlin).

Its answers against the live format 2 index (served by the same binary, holdout sets 2 and 3
with prefixes): 10 of 37,255 differ, all of them one street (Fellbacher Straße in
Rommelshausen), whose house numbers carry a district in one index and not in the other. That
is the build's run-to-run difference with several threads, not the format: cut down to that
street's county (150,206 dump lines), old and new format built with one thread answer 6,000
addresses identically, while two builds of the *old* format with 4 threads differ in 4 of
them, in the same way (a house number's district there or not).

What needs memory, and whether it grows with the input (from the code, `build.rs`):

- **Fixed by `GEOCODER_MEM_MB`**: the sort buffers, tantivy's indexing heap, the interners
  of names and terms (parts, terms: each keeps at most `mem/16/128` entries in its map and
  stores further ones again, which costs disk but no memory) and the set of streets whose
  address was sent. Each merge reader of an external sort buffers ~1 MB per run.
- **Fixed by constants**: the 100,000 dictionary samples (~40 MB) and the batches between
  the parser threads.
- **Grows with the input**:
  - the two interners behind 24-bit ids keep every entry to look it up (~100 bytes each):
    the distinct postcodes and long house numbers (484,354 for the four countries, some
    millions for Europe (estimate): a few hundred MB) and the distinct locality and district
    pairs of house numbers (few).
  - tantivy's merge of the segments keeps a mapping of ~4 bytes per document (Europe,
    ~20 million documents (estimate): ~80 MB).
  - one group of the grouping step is held in memory at once. That is all records of one
    street name in one city, with their house numbers. It depends on the data, not the input
    size: the largest was 1,132 records in BE + LU (Kortrijksesteenweg in Gent), 228 in LU.
  - the compression step holds 65,536 records at a time, a fixed amount.

So Europe should need about the same memory as the four countries plus that postcode table
(4.3 GB measured; Europe an estimate: not built).

Temporary disk:

- The old build's ~16 GB were its external sorts' runs, uncompressed: the parsed records
  sorted by street, then the documents and links, while the output grows beside them.
- The runs are now zstd streams (level 1). The info stream before the dictionary is one too
  (BE + LU: 153 MB for 261 MB of JSON), and the house numbers wait in 23-byte records
  (`hn.tmp`) before they are packed.
- In BE + LU the peak of temporary files + output fell from 1,648 MB to 342 MB. That is
  76 MB above the finished index.

`remote-build.sh` checked the disk with 5× the live index + 6 GB + margin. It now asks for
2× the live index + 6 GB + margin when the live index is format 3. A format 2 index keeps the
old formula: then the box may still serve an image that builds format 2.

## What it means for Europe (estimates)

- **Index**: 24 GB projected for format 2. At 43 % that is **~10.5 GB**, with tantivy (1.09
  GB today, ~4.3 GB for Europe) now the largest single part.
- **Import**: memory as today. The peak of temporary files + output is ~1.3× the new index,
  so ~14 GB (format 2: ~90 GB). The box keeps the live index, the new one and the
  dumps (3.4 GB today, ~14 GB for Europe) at the same time: ~40 GB instead of ~130 GB.
- **Time**: proportional to the input, ~4.5× today's 69 min on the box (~5 h at low
  priority), unchanged by this work. Compression with the dictionary is parallel and took
  ~9 s of the 125 s for BE + LU.
- **Page cache**: the working set is smaller. In the bench above format 3 settled at 113 MB
  of page cache where format 2 filled a 300 MB limit. On the box the geocoder shares the page
  cache with the other services; its 1,280 MB limit has never bounded it (hosting.md, "Page
  cache").

## Tried and not kept

- **Block compression of `info.bin`** (8 records a frame): 64 instead of ~85–95 bytes a
  record in the Python sample, ~25 % less `info.bin`. But each read then decompresses 8
  records for 1. Not built; a follow-up if `info.bin` becomes the largest part again.
- **Fewer tantivy postings**: every field is used. The country names in `c`/`cf` are the
  same for every document of a country (perhaps 14 % of the postings, an estimate); leaving
  them out would need a ranking change and a new eval.

## Found on the way

- **The build is nondeterministic with several threads** (format 2 as well). In the parse
  step, the consumer sends the first address record per street key in the order the parser
  threads deliver their batches, and the grouping uses it as the template of a hidden street
  (its names, address parts and `r`). Two builds of LU with `--threads 4` differ in 6 of
  49,992 documents (e.g. one has `n: {default, fr}`, the other `{de: Dreikantonstraße, …}`),
  and `geocoder conflate` writes 25 of 14,515 lines differently. A fix: pick the template
  deterministically (e.g. the smallest line number) instead of the first to arrive.

## Risks

- **A new C dependency** (`zstd` 0.13, which builds libzstd). It is maintained, widely used,
  and built in the same Docker image.
- **Limits of the format**: OSM ids up to 2^37 (OSM is at ~1.3·10^10 < 2^34), at most 2^24
  postcodes + long house numbers (BE + LU: 14,421 entries; the live four-country index: 484,354) and
  2^24 house-number parts. The build fails with a clear error beyond them. These count
  distinct strings: the build keeps all of them in memory to look them up (~100 bytes each,
  no cap as for names and terms, where a repeat only costs disk; with the cap, 1.28 million
  at the default memory, every further one would have taken a new id per house number and
  Europe would have hit the limit; the build's log says for names and address terms how many
  it stored past their cap, which is what to read on the first build of a much bigger
  region). Reverse points are stored as 16-bit offsets within
  their zoom 16 tile, so they must lie in Web Mercator's range (±85.05° latitude, ±180°
  longitude): points beyond it all land in the edge tile, and two of them far apart fail
  the build ("reverse points of cell … too far apart"). Nothing in Europe is there (Svalbard
  ends at 81° N); a planet build would have to leave such points out of the reverse grid.
- **Version 2 reading code** stays until every index in use is format 3. It can go after the
  next monthly import on the box. The offline SQLite files are unaffected.

## Rollout

`remote-build.sh`'s search phase builds with the image the box serves and swaps the index
without changing the image. The order is: deploy the new image (it reads the live format 2
index, checked with 0 differences above), then the next monthly search phase builds format
3. Conflating the registers against the format 2 live index works with the new binary, so
the OSM-only base build (+~18 min) isn't needed for that run. A rollback of the image after a
format 3 index is live needs a format 2 index again: the old binary refuses format 3 at
startup ("index version 3 (expected 2): rebuild the index"), and the swap deletes `index.old`
as soon as its health check has passed. So before the first search phase with the new image,
keep a copy (`cp -a data/geocoder/index data/geocoder/index.v2`, 6 GB), and delete it once a
rollback past this change is off the table; without the copy, search is down until the old
image has built its index anew (docs/hosting.md, "Going back").
