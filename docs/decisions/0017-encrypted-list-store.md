# Deferred proposal — Shared lists in an end-to-end encrypted store

Status: deferred (2026-12-09). Shared lists stay snapshots in the link for now; this is the
design to pick up if lists that stay up to date or collaborative lists are wanted. Proposed
2026-12-06. The filename keeps the original proposal number for existing links.
[ADR 0017](0017-elevation-from-terrain.md) covers elevation.

## Context

Lists of saved places can be shared by link without any server: the list travels in the
link's fragment (`#list=…`, see [research](../research/2026-12-shared-lists.md)). That link
is a snapshot: it can't follow later changes, can't be revoked, grows with the list, and
several people can't edit one list. Those need a copy both sides can reach. We have no
accounts (ADR 0004) and the live-location relay (ADR 0009) shows how to keep data we can't
read, but it is in memory only, which is wrong for lists that last months.

## Decision (proposed)

- The places service stores shared lists: `POST /v1/lists` creates one and returns an id and
  a write token; `GET /v1/lists/:id` returns the encrypted blob with its version (ETag);
  `PUT` replaces it only if `If-Match` names the current version (409 otherwise); `DELETE`
  removes it. Writes need the write token, stored as a SHA-256 hash and compared in constant
  time.
- The browser encrypts the list with AES-GCM (WebCrypto) under a random 256-bit key that only
  travels in the link's `#fragment`. A view link carries the id and key, an edit link also the
  write token. The server stores ciphertext it can't read.
- Stored on disk in one SQLite file (`node:sqlite`, no new dependency) in
  `data/places-lists/`, so lists survive restarts. The last 5 versions of each list are kept
  (to undo vandalism by an editor).
- Limits: blobs up to 64 KB; 10 new lists per client per hour (the client keyed as in
  ADR 0009: a hash with a random per-process salt, never stored, IPv6 by /64); one write per
  list every 2 s; at most 100,000 lists; a list neither read nor written for 180 days is
  deleted (last-use time kept to the day only).
- Concurrent edits are merged in the clients (union of places, tombstones for removals, the
  newer note wins), never on the server.

## Consequences

- Short links of fixed length, lists that stay up to date for viewers, collaborative editing.
- The server can see that a list exists, its size, and when it's read and written; not its
  name, places or notes. Anyone with a link has its access until the list is replaced by a
  new one; one person can't be removed from a list.
- A new kind of data on disk to back up and to answer for: we can delete a list by id on a
  notice, but we can't look into it.
- Lists depend on our server; every device keeps its own copy and can upload it again.
- The Android app needs the same crypto, merge and test vectors in `core/`.
