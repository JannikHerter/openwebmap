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
- The browser encrypts each position with AES-GCM (WebCrypto). The 256-bit key is generated
  on the device and only travels in the link's `#fragment`, which browsers don't send to
  servers. The relay stores ciphertext it can't read; the viewer removes the key from its
  address bar right away.
- Limits: 10 new shares per client per hour (client keyed by a daily-salted hash, never the
  IP), at most 5,000 live shares, one update every 2.5 s, blobs up to 1,400 characters.
  The write token is stored as a SHA-256 hash and compared in constant time.
- Saved places move between devices without any server: they are compressed into the
  link's fragment (`#import=…`), shown as a QR code when short enough.

## Consequences

- Anyone who has the link sees the location until it ends; the UI says so.
- The relay can see that a share exists, its size and its update times, not the position.
- No history: the viewer only gets the latest position, and a viewer opened after the end
  sees nothing.
- Browsers stop GPS for background tabs, so the viewer shows "updated … ago" growing then.
