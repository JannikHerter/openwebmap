# 0029 — Our own rules for addresses and importance

Status: proposed (2026-12-24)

## Context
Our search takes addresses and importance from GraphHopper's Photon dumps, which Nominatim computed. They come weekly, and we can't
change them. To take OSM's edits within minutes (ADR 0028) we have to compute them ourselves.

Looked at:
1. **Run Nominatim**: a PostgreSQL database next to our services, and its rules are SQL under GPL-2.0-only. That can't be combined with our
   AGPL-3.0 code, so it could never be part of our own programs, only a separate service.
2. **Translate its rules**: a translation is a derived work, so the same licence applies.
3. **Rules of our own** (chosen), if they are at least as accurate.

## Decision
- `engine/crates/owm-address`, written without looking at Nominatim's code, settings or tests. Each rule has a source (the OSM wiki, a register,
  counted data, an experiment) in [address-rules.md](../address-rules.md). A rule without one doesn't go in.
- **What people wrote on the houses around decides**, before any distance to a road or village. That needs few rules per country: which border
  level is a municipality, how a postcode looks, and whether letters name the village or the municipality.
- **An answer depends only on what is near**, never on the order of the data. So a country can be computed in pieces, and an edit updated in
  place, with the same bytes as computing everything anew. `address-lab pieces` checks that and is the judge of every change.
- **Official registers are the judge of accuracy**, for the dump and for us on the same objects, with a third of the map and whole countries held
  back.
- **Importance** is how often a place's Wikipedia articles are read (QRank, CC0), and else a guess from population and kind.
- The core has no input or output and only plain arithmetic, so the apps could use it too.

## Consequences
- Nothing uses it yet. The search keeps the dumps until its evaluation is at least as good in every category with our data.
- We have to keep up with how OSM tags addresses ourselves.
- In Belgium and Luxembourg the town is the village people write, where the dump shows the municipality.
- OSM's gaps stay gaps: where no house has an address, only a register can help
  ([data-sources/addresses.md](../data-sources/addresses.md)).
- QRank is a small project on Wikimedia's servers. If it ends, the same numbers can be counted from Wikimedia's public page views.
