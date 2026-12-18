# 0020 — Overture Maps places as a second source of POIs

Status: proposed (2026-12-16)

## Context
OSM in our region misses many small shops, doctors' practices and offices. In central Köln
OSM has 8,036 named places, 427 of them health places; the Overture Maps Foundation's places
theme has 4,467 more there that OSM lacks, 660 of them health places (practices in a shared
medical centre, physiotherapists, dentists). People look for exactly these on a map.

Overture's places are open (CDLA-Permissive-2.0; Foursquare's Apache-2.0, All the Places'
CC0) and published monthly as GeoParquet on S3. They are business listings (Meta,
Microsoft, BrightQuery, Foursquare …), not surveyed: some places are closed or misplaced.

Options looked at:
1. **OSM only** (as before): no licence question, but the gaps stay until mappers fill them.
2. **Overture next to OSM, without what OSM has** (chosen): an Overture place is shown and
   found only where OSM has nothing like it nearby.
3. **Overture instead of OSM for POIs**: more places, but we would lose OSM's detail (opening
   hours, wheelchair, levels) and its corrections, and the map would no longer be OSM's.
4. **Both, unfiltered**: every place twice where both have it.

## Decision
- `scripts/data/build-overture.sh` reads a release with DuckDB (the one it pins, which a
  person moves on: `overture-places.md#a-new-release`), keeps the places
  of our countries that Overture is sure of (confidence ≥ 0.77, open), maps their categories
  to OSM tags (`overture-categories.ts`) and leaves out those OSM has (same brand, a similar
  name or a rare word in common nearby; `overture-places.sql`), on the build host, once a
  month (`update-region.sh` step `overture`).
- The places go where OSM's extra POIs are: the `pois` layer of `overlays.pmtiles`, drawn
  by the extra POI layer (no new layer for clicks, keyboard, filters and occlusion), and the
  search index as dump lines without an OSM id (like the register house numbers). No ranking
  change.
- The filtered set is an ODbL derivative database of OSM (OSMF's horizontal-layers and
  collective-database guidelines); we publish it as one: ODbL, the method of making it in
  this repository, OSM's and Overture's credit with each source's licence on the map, the
  card, the legal notice and the Android app's About.
- The place card says a place isn't in OSM and where it is from; "Report a problem" still
  leaves an OSM note, marked as about an Overture place: a mapper can add it to OSM (then
  the next build drops Overture's) or map it as closed (`disused:*`, which drops it too).

## Consequences
- ~1.1 M more places in the seven countries; the search index grows ~10 % (+0.6 GB for four
  countries), the overlays archive by ~64 MB (+10 %), and the Android app's offline POIs with
  them (Nordrhein-Westfalen 2.5 → 15.8 MB, next to a 673 MB map); the build ~6 min. Search answers a nearby
  "pharmacy" with an Overture one when it is nearer than OSM's. Search latency grew more
  than the index (p50 +29 %, p99 +35 % for +14 % documents): worth a look if it matters.
- Map and search stay in step on one machine (`update-region.sh` waits for the places);
  with `remote-build.sh` the serve host's search takes the month before's places.
- OSM stays the source that wins: everything OSM has is shown from OSM, and a fix in OSM
  removes the Overture place. We don't send fixes to Overture.
- A schema change in a new release fails the build; the last places stay until the SQL is
  adapted (`docs/data-sources/overture-places.md`).
- Overture is not OSM: wrong listings reach the map without a mapper having seen them.
  The confidence threshold and the dedupe keep it small; the card says where a place comes
  from.
- For the same reason spoken directions don't name an Overture place as the landmark at a
  turn (web `LANDMARK_FILTER`, Android `MapController.poisNear`): a closed shop or one at the
  house's address point would mislead at the moment it matters.
