# 0026 — Search, routing and public transport run on the device, from static files

Status: proposed (2026-12-24)

## Context
Online, every search, route and connection is worked out on our server today. It holds the indexes of all
countries in memory, its cost grows with the number of users, and it sees what people look for and
where they go. The Android app has a second way for downloaded regions (ADR 0014, 0018): ports of
the search in Kotlin, its own files, and only where the user downloaded something first.

Looked at:
1. **Bigger servers**: nothing to build, but the cost stays tied to the users, and so does what we
   learn about them.
2. **Whole regions downloaded** (as the Android app does): works offline, but nobody downloads a
   country to look up one address on the web.
3. **Static files read in small ranges** (chosen): PMTiles does this for the map already. The device
   asks for the few blocks a question needs and keeps them, so places it has been to work offline.

## Decision
- One Rust workspace, `engine/`, is built for browsers (WASM), Android and the server. Its library
  crates have no files, threads, clock or C code, so an answer depends on the question and the
  data, not on the machine's speed or what is loaded.
- **Data are packs** (`engine/crates/owm-store`): immutable files of blocks, each with a checksum.
  A reader never waits for the network. It answers, or says which ranges are missing
  (`Stop::Miss`); the app loads all of them at once and asks again. So the same code runs over
  HTTP, a saved copy and a file mapped into memory, and a test can count round trips and bytes.
- An update is a small pack with the changed blocks on top of the old one, not a new file for
  everybody.
- Blocks are packed with deflate: its decoder is 11 kB of WASM (Brotli) against 26 kB for zstd,
  which made our search index's blocks of 16 KB only 0–13 % smaller.
- **One ranking** (`engine/crates/owm-search`): the geocoder's ranking asks an index through a trait,
  instead of tantivy. The server keeps tantivy behind it, and the device gets an index in packs.
  A second ranking would give other answers for the same query.
- The servers stay until the engine's answers are measured to be at least as good, area by area.

## Consequences
- The geocoder's image is built from the repository's root, because it needs `engine/` too. CI's
  `geocoder` job runs the tests of both.
- So far only the server uses `owm-search`, and the packs have no reader in an app. Each app's part
  comes in a pull request of its own.
- The server no longer gets the query, the exact start or the destination. The ranges a device asks
  for still say something: roughly which area, as map tiles do, and in a word index roughly which
  words. Hiding that too is open.
- Every dependency of a library crate costs download size, so each needs a reason in its
  `Cargo.toml`.
