# 0009: Live location sharing through an end-to-end encrypted relay

Status: accepted (2026-11-24)

## Context

"Share my live location" needs something both devices can reach: the sharer's browser can't
serve the viewer. We have no accounts and promise not to track people. A position is about
the most sensitive data the app handles.

## Decision

- The places service runs a small relay: `POST /v1/live` starts a share (15 min, 1 h or 4 h)
  and returns an id and a write token; `PUT` replaces the one stored blob; `GET` reads it;
  `DELETE` ends it. Everything is in memory: nothing is written to disk, a restart ends all
  shares, and a share is deleted when it expires.
- A viewer reads immediately, then has one `GET /v1/live/<id>?after=<version>` open while
  visible. The version is random, independent of the position, the key and earlier updates.
  If it still matches, the relay waits up to 12 s. A change returns the latest snapshot,
  a quiet timeout returns 204, and a stop or expiry returns 404. All three are `no-store`.
  Disconnecting releases the wait. There is room for 16 waits per share and 128 in total.
  At capacity the relay omits the version, so viewers poll every 10 s as with older relays.
  A GET without `after` still answers at once.
  Over HTTP/1.1 the open GET takes one of the browser's six connections to the host, and the
  map's images up to four. That is accepted: HTTP/2 has no such limit, and browsers only have
  WebCrypto on HTTPS pages and `localhost`, so it takes local development or a proxy that
  serves HTTPS without HTTP/2 (docs/hosting.md#tls).
- The browser encrypts each position with AES-GCM (WebCrypto). The 256-bit key is generated
  on the device and only travels in the link's `#fragment`, which browsers don't send to
  servers. The relay stores ciphertext it can't read; the viewer removes the key from its
  address bar right away.
- Limits: 10 new shares per client per hour (`LIVE_SHARES_PER_HOUR`) (the client is keyed by a hash with a random
  per-process salt, never stored as an IP; IPv6 clients by their /64), at most 5,000 live
  shares, one update every 2.5 s, blobs up to 1,400 characters.
  A share without a first position after 3 minutes is over, whatever its duration: reads and
  writes get 404, and the sender's app says it ended at its next try. Both apps only start a
  share once they have a position, so this only hits a sender who is offline for that long, or
  a browser that gets no further fix.
  The write token is stored as a SHA-256 hash and compared in constant time.
- Saved places move between devices without any server: they are compressed into the
  link's fragment (`#import=…`), shown as a QR code when short enough.

## Consequences

- Anyone who has the link sees the location until it ends; the UI says so.
- The relay can see that a share exists, its size and its update times, not the position.
- No history: the viewer only gets the latest position, and a viewer opened after the end
  sees nothing.
- Browsers stop GPS for background tabs, so the viewer shows "updated … ago" growing then.
- The sharing tab keeps the share's id, write token and key in `sessionStorage`, so a reload
  continues the share (and it can still be stopped). Closing the tab leaves the share running
  until it expires, without new positions.
- Stopping deletes the share on the relay. Until the relay confirms, the sharing tab keeps the
  token (also across a reload) and retries; it shows "Stopping…" meanwhile. GPS is off at once.
- The viewer's map follows the shared position, so the map **tiles** it loads show roughly
  where that is, to whoever serves the tiles (the CDN in production, the gateway locally), as
  any map view shows what is looked at. Requests to our APIs that name the area in view (live
  traffic, the search bias) are not made while a share is being watched. The aerial-photo
  credit is the exception: it is only asked while the aerial photos show, and their tiles come
  from the places service too, at a finer grid than the credit's rounded box, so it tells the
  service nothing new (and the publishers' licences want their names on the map). Meanwhile a
  nearby list (restaurants, …) opened without a place looks around the viewer's own position
  instead, and without one it isn't loaded. Only "Search this area", which the viewer
  asks for after moving the map, names the area in view. Pages send no referrer, so no API
  request carries the share id either.
