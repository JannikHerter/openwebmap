# 0004 — No accounts, data stays on the device

Status: accepted (2026-11-19)

## Decision
The web app has no user accounts. Saved places, search history
and the last map view live in `localStorage`.
No analytics, no third-party requests at runtime (fonts, tiles and APIs come from our origin).

## Why
Privacy is a main reason people look for Google Maps alternatives, and not storing personal
data keeps hosting simple and cheap (no database, much smaller GDPR surface).

## Consequences
- No sync between devices (could later be added end-to-end encrypted, or via export/import).
- Crowdsourced traffic (roadmap) must be designed to work without identifiers.
