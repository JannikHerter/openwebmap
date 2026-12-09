# Shared and collaborative lists of places (2026-12-06)

Gap from the Google Maps comparison of 2026-12-06: Google Maps lets a user share one list of
saved places by link ("view" or "follow" it) and make a list collaborative so friends can
add places. Both need a Google account. OpenWebMap had saved places with named lists, notes
and home/work in `localStorage` (ADR 0004: no accounts), file export/import and a one-off
transfer of all saved places by link (`#import=…`, `lib/transfer.ts`), but no way to share one
list for someone else to look at on the map, and no shared editing.

This note compares the ways to do it without accounts and without tracking, records what was
built (read-only lists in the link), and designs collaborative lists.

## 1. Read-only shared list

### Option A: the list in the link's fragment (built)

The list travels compressed in the link: `https://openwebmap.org/#list=<deflate-raw, base64url>`.
Browsers never send the fragment to a server, so nothing is stored anywhere and our server
never learns that a list was shared. This is what `#import=…` already does for all saved
places.

**Format** (`place/sharedList.ts`): `{"v":1,"n":"<name>","p":[[name, lon, lat, osm, category,
address, note], …]}`, coordinates to 5 decimals (about 1 m), trailing empty fields left out.
Measured link lengths (base64url characters of the value, realistic Cologne places with
address and category, measured with a throwaway Node script and `zlib.deflateRawSync`):

| Places | GeoJSON (as `#import=`) | compact GeoJSON, 5 decimals | tuples (chosen) | tuples without address |
|---:|---:|---:|---:|---:|
| 10 | 896 | 782 | 642 | 504 |
| 20 | 1,275 | 1,115 | 920 | 766 |
| 50 | 2,256 | 1,978 | 1,640 | 1,399 |
| 100 | 3,808 | 3,339 | 2,784 | 2,331 |

The tuple form is about 25 % shorter than the transfer link's GeoJSON. That's what keeps a
list of 50 places under the QR code limit we already use (`MAX_QR_LENGTH` = 1,800, tested).
Brotli would save another 10–25 %, but `CompressionStream` only supports deflate and gzip in
all browsers. Notes are free text (up to 1,000 characters each) and can make a link much
longer.

**What link lengths survive:**

- Browsers: far more than we need. Chromium accepts URLs up to 2 MB, Firefox 1 MB (but
  keeps only about 2,000 characters in history and bookmarks), Safari about 80,000. The value
  leaves the address bar as soon as the app reads it, so the history limit doesn't matter.
- Messengers: Telegram limits a message to 4,096 characters and splits longer ones, which cuts
  the link. Signal sends bodies over about 2 KB as a "long text" attachment (the link still
  arrives whole). WhatsApp allows far longer messages (reportedly 65,536 characters; not checked). SMS gets split or turned into MMS by
  carriers. Some mail clients wrap long lines. So the dialog warns above 4,000 characters
  (`LONG_LINK`) and suggests leaving out the notes or sending a file.
- Link previews: messengers that build previews on their servers (Slack, Teams, Discord,
  Facebook Messenger) fetch the URL without the fragment, so they only see the start page.
  The list itself is in the message, though, so whoever stores the message (the chat service,
  the mail provider) can read the list. That's the same for any link that carries its key
  (option B too), as long as the stored list exists.
- QR codes: up to 1,800 characters (the transfer link's limit).

A link cut off by a messenger fails to decompress: the app says "the link is incomplete or
damaged" instead of showing part of the list (tested).

**Privacy:** home and work are never shared (a "Saved places" list usually contains home).
Notes are left out unless the user ticks "Include my notes": the note field says "Only on
this device". Nothing reaches our server. Opening a list moves the map there, so the tile
requests show that area to whoever serves the tiles, as with any link to a place.

**Limits of the approach:** the link is a snapshot. Later changes to the list don't reach
the people who have the link, and a sent link can't be revoked or made to expire. Very long
lists with notes give links some apps cut.

### Option B: an end-to-end encrypted list stored on our server

The browser encrypts the list with AES-GCM under a random 256-bit key, uploads the ciphertext
to `apps/places`, and shares `https://openwebmap.org/#slist=<id>.<key>`. The server stores a
blob it can't read, as the live-location relay does (ADR 0009).

What it adds over option A:

- Short links of fixed length (about 70 characters) whatever the size of the list: always a
  QR code, never cut by a messenger.
- A list that changes: the owner can update the stored list (with a write token kept on the
  device) and everyone with the link sees the new version. This is Google's "follow".
- Expiry and deletion: the owner can delete the list; unused lists expire.

What it costs:

- **A store that survives restarts.** ADR 0009's relay is in memory on purpose (a position is
  only useful for minutes). A list must last months, so it goes to disk: a new kind of data on
  our server, and a new decision (proposed: [ADR 0017](../decisions/0017-encrypted-list-store.md)).
- **Abuse:** an anonymous encrypted blob store can be misused as file hosting. Small blobs
  (64 KB), rate limits per client (as `LIVE_SHARES_PER_HOUR`), a total cap and expiry make it
  worthless for that. We can't see what's stored; on a notice we can delete a list by its id.
- **Metadata:** the server sees that a list exists, its size, and when it's read and written.
  It never sees names, places or the key.
- **Availability:** a shared list depends on our server and is lost with its disk (the owner
  keeps the list locally and can upload it again).
- **Cost:** small. 50,000 lists of 20 KB are 1 GB. A viewer checks for updates only when it
  opens the list (or every few minutes while it's open, answered with 304).

### Recommendation for read-only lists

Option A now (built): it needs no server, no new decision, and covers the common case (a
handful to a few dozen places sent to friends). Build option B together with collaborative
lists, which need the same store: a read-only link to a stored list is the same thing as a
collaborative list without the edit token. Then the share dialog can offer "Short link that
stays up to date" next to the snapshot link.

## 2. Collaborative lists (design, not built)

Several people edit one list: everyone with the edit link can add and remove places and
change notes; everyone sees the others' changes.

### Building blocks

- **Store:** the encrypted list store of option B, with versions:
  `POST /v1/lists` creates a list (returns `id` and a write token), `GET /v1/lists/:id`
  returns `{ version, iv, data }` with an `ETag`, `PUT /v1/lists/:id` replaces the blob only
  when `If-Match` names the current version (otherwise 409), `DELETE` removes it. Writes need
  the write token (stored as a SHA-256 hash, compared in constant time, as in `live.ts`).
- **Keys by link, two capabilities:** a view link carries `id.key` (it can read and decrypt),
  an edit link carries `id.key.token` (it can also write). AES-GCM's authentication means that
  nobody without the key, the server included, can change a list without readers noticing.
  The write token keeps people who only have the view link from overwriting it.
- **Local copy:** each device keeps the lists it joined (`id`, key, token, last version, the
  decrypted list) in `localStorage`, apart from the saved places: the list works offline and
  can be uploaded again if the server loses it.

### Merging concurrent edits

Two people editing at once must not lose each other's changes. Options:

| Approach | How | Size | Fits? |
|---|---|---|---|
| Last writer wins on the whole list | the later upload replaces the earlier | none | no: one person's new places vanish |
| Compare-and-swap + three-way merge | upload with `If-Match`; on 409 fetch the newer version, merge it with the local changes against the version both started from, retry | ~100 lines | **yes** |
| Encrypted operation log | each change is an encrypted entry appended on the server; clients replay the log | ~200 lines + compaction | works, but the log grows and someone must compact it |
| CRDT library (Yjs, Automerge) | merge-anything data types, sync messages through the relay | Yjs ≈ 25 KB gzipped, Automerge ≈ 1 MB (WebAssembly) | too big for a list of at most 200 places |

**Recommended: compare-and-swap with a tiny state-based merge written by us.** Each place
in the stored list carries `addedAt`, an optional `removedAt` (a tombstone, so a removal
isn't undone by someone who still had the place) and its note with `noteAt`. Merging two
versions: the union of places by id; a place is removed when its `removedAt` is newer than
its `addedAt`; the note with the later `noteAt` wins (field by field last-writer-wins). This
merge is commutative and idempotent, so the order of retries doesn't matter. Tombstones older
than 90 days are dropped. The whole list is at most a few tens of KB, so uploading it entire
on every change is fine.

Clocks: device clocks can be wrong. Using `max(now, newest time in the list + 1)` as the
time of a change keeps a device whose clock is behind from losing every conflict.

**Sync:** while a collaborative list is open, the app asks `GET` with `If-None-Match` every
30 seconds and when the tab comes back to the foreground (304 when nothing changed). No
WebSockets: the polling of the live-location viewer works, and Caddy and the places service
stay as they are.

### Risks

- **Links are bearer credentials.** Whoever has the edit link can edit, forever. Removing one
  person means a new list (new id, key and token) and sending the new link to everyone else;
  the app can do this in one step ("Make a new link"), but it can't take back the old copy.
- **Vandalism by an editor** (deleting everything): keep the last few versions on the server
  (still encrypted) and offer "restore an earlier version" in the app.
- **Lost server data:** every member has the list locally and can upload it again.
- **Metadata:** the server sees a list's size and its write and read times, so it can tell
  how many devices poll a list. It never sees who they are (no accounts; client hashes for
  rate limits stay in memory, as in ADR 0009).
- **Content we can't see:** same as option B. A 64 KB limit and expiry keep the store useless
  for anything but lists.
- **Complexity:** a merge that runs on two platforms (web and the Android app's `core/`) must
  give the same result; it needs shared test vectors.

### Costs

Server: one SQLite file (`node:sqlite`, already used by the traffic service; no new
dependency) in `data/places-lists/`, ~1 GB for 50,000 lists, a few requests a second at most.
Development: the store with tests (~300 lines), the client store, merge and polling (~500
lines), UI (join, members' link, restore), the Android port.

### Recommendation for collaborative lists

Feasible within "no accounts, no tracking". Build it as a second step when there's demand,
after ADR 0017 is accepted: store, view links that stay up to date (option B), then edit
links with the merge above. Don't use a CRDT library.

**Decision (2026-12-09):** shared lists stay snapshots for now. ADR 0017 is deferred, not
accepted; nothing is stored on a server.

## Android app

The Android app has saved places with lists and notes (`core/model/Saved.kt`) and already
reads `#import=…` links (`core/text/Transfer.kt`, a port of `lib/transfer.ts`). For shared
lists it would need:

- `core/text/SharedList.kt`: a port of `place/sharedList.ts` (encode, decode with the same
  limits, `shareablePlaces`, `withSavedCopy`) with its tests, and the cut-off-link case.
- `MainActivity`: recognise `#list=` in links and shared texts (beside `transferIn`), as a new
  `Incoming` kind. Today such a link opens the app without the list.
- UI: the list as markers on the map and a sheet with its places, "Save a copy", "Close";
  "Share list" on a saved list with the notes switch and the QR code. Strings in four languages.
- Collaborative lists later: AES-GCM is in `javax.crypto`, the merge and its test vectors
  ported to `core/`, polling while the list is shown.

## Sources

- Telegram message limit (4,096 characters): bugs.telegram.org/c/1423, Bot API `sendMessage`.
- Signal's long-text attachment above ~2 KB: Signal-Desktop `LONG_ATTACHMENT_LIMIT`.
- Browser URL limits: Simon Willison's URL limits investigation (Dec 2025).
