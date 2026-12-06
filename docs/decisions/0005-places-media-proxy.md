# 0005 — Place photos and descriptions through our own proxy

Status: accepted (2026-11-20)

## Context
Place cards without photos and descriptions feel empty compared with other map apps
(see research/2026-11-ux-benchmark.md). Open sources exist: Wikimedia Commons (via OSM
`image`/`wikimedia_commons`/Wikidata P18), Panoramax street-level photos, Wikipedia
summaries. Loading them directly in the browser would send every user's IP address and the
places they look at to these third parties — against ADR 0004.

## Decision
A small `apps/places` service fetches media server-side, caches JSON (24 h, memory) and
images (disk, size-limited), and serves them on our origin under `/api/places`.
- Image URLs are **signed** (HMAC) by the service, so it only proxies URLs it produced
  itself — it is not an open proxy. Allowed upstream hosts are additionally restricted to
  Wikimedia and Panoramax.
- Every photo carries author, licence and a link to its source page; the UI always shows the
  attribution (CC BY-SA requires it).
- Panoramax photos are only used when they are within 25 m and the camera points at the place
  (±25°; until 2026-12: 60 m and ±45°, when three in four showed something else), or when
  the OSM object links to them (`panoramax` tag). A Commons file found by location alone is
  only used when its title names the place (research/2026-12-place-photos.md).

## Consequences
- One more service to run (tiny, stateless apart from the cache).
- Upstream outages only mean "no photo"; the card still works.
- No user photos/reviews yet: there is no open data of Google's quality for ordinary
  restaurants. Contributing photos to Panoramax/Commons is a possible future feature.
