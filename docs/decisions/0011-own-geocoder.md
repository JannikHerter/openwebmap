# 0011 — Our own geocoder (Rust, tantivy) instead of Photon

Status: accepted (2026-11-26)

## Context
Search (`/api/search`) ran on Photon 1.3 (Java 21 + embedded OpenSearch). It works well, but
it is the biggest memory consumer after MOTIS (research/2026-11-cost-reduction.md):

- the index of DE + NL + BE + LU is 14.7 GB, because 80 % of its 44.8 M documents are house
  numbers, each one an n-gram-indexed text document; import options (languages, extra tags)
  change the size by 1–5 %;
- 1 GB heap is enough, but latency depends on **5–6 GB of page cache**: with a 4 GB container
  limit p95 is ~230 ms, with 2 GB it is over a second.

That alone keeps the stack off an 8 GB server. The world map we plan later makes it worse
(Photon's planet index is ~95 GB and its README recommends 64 GB RAM).

Alternatives (research/2026-11-cost-reduction.md): Nominatim (PostgreSQL, ~100 GB for
Germany, no search-as-you-type), Pelias (Elasticsearch + libpostal, heavier), addok (Redis,
all in RAM), Cairn/Airmail (young tantivy-based projects without house numbers, categories or
location bias in the shape the app needs).

## Decision
Write our own geocoder, `apps/geocoder`, in **Rust** on **tantivy**, with **Photon's HTTP
API** (the parameters and GeoJSON properties the web app uses), built from the **same
Photon/Nominatim JSON dumps** (so Nominatim's address hierarchy, importance and names come for
free).

- House numbers are not text documents: they hang off their street (32 bytes each) and are
  looked up by number once the street matched. Ways of a street are merged.
- Documents are numbered by importance, so the n-gram postings are read only until the first
  few dozen matches (globally, and within the map cells around the location bias).
- Scoring follows Photon's (its reranker is ported, its location-bias formula reused).
- Everything is memory-mapped: tantivy's index and our own fixed-size stores. The process
  itself needs a few tens of MB; the page cache keeps what's hot.
- The index build streams the dumps with external sorts; its buffers are fractions of one
  memory setting, so memory is bounded by design (measured for DE + NL + BE + LU; the planet
  is an estimate until it has been built once).

Why Rust here, departing from ADR 0001 (TypeScript everywhere): ADR 0001 already said heavy
lifting stays with existing services and that hot paths may move to Rust behind the same API.
The geocoder is that case: the work is an inverted index over hundreds of millions of strings
with mmap'd postings. In Node there is no mature embeddable search library with mmap'd
indexes (and a V8 heap of this size would cost more than Photon's); tantivy is a Lucene-class
library with an FST term dictionary and compressed postings, used in production by Quickwit
and others. The service is small (one binary, five dependencies, each justified in
Cargo.toml) and speaks the same API as before, so the web app didn't change.

## Consequences
- A second toolchain: Rust, built only in Docker (`rust:1-slim-bookworm`); no local cargo
  needed. Unit tests: `pnpm --filter @openwebmap/geocoder test:rust`.
- Ranking is now ours to maintain. `apps/geocoder/eval` compares it with Photon per category
  (known-item recall for names, prefixes, addresses, postcodes, categories, multilingual
  names, typos, reverse) and must be rerun after ranking changes, on the tuning set and a
  holdout generated with another seed. At the time of this decision (3,177 + 3,177 queries,
  DE/NL/BE/LU) every category is at least as good as Photon's on both sets or within one or
  two queries (overall R@1 77–78 % vs 73–74 %), with a 5.8 GB index instead of 14.7 GB, in a
  1.5 GB container limit instead of ~6–10 GB, typing rounds at p50/p95 4/14 ms instead of
  12/31 ms and 6× the throughput. Details: docs/architecture.md#geocoding-appsgeocoder.
- Photon stays available as a compose profile (`--profile photon`), and the gateway falls
  back to it when the geocoder is down.
- Things Photon has that we don't: structured search (`/structured`), `include`/`exclude`
  categories, full geometries, the Nominatim update API (we rebuild monthly anyway).
