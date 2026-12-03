# 0015 — Our own map style on the Protomaps tiles

Status: accepted, implemented (2026-12-03)

## Context
Close up, the map showed far less than CoMaps or Google Maps. In Geisingen (Pfronstetten) the
fire station, the hairdresser and the road number L 253 were missing, and house numbers only
came at the closest zoom.
Nothing was lost in the data: the Protomaps tiles carry every **POI** kind (with cuisine,
religion and sport in `kind_detail`), the **Road number** of every road (`ref`) and the
house numbers of buildings. The `@protomaps/basemaps` style draws only 37 POI kinds and shields
only for roads in an OSM route relation (`shield_text`), and house numbers only from zoom 18.

## Decision
We keep the Protomaps tiles (ADR 0003) and write our own **Map style** for them, replacing the
`@protomaps/basemaps` layer generator. The style is built from colour tables. Its rules:

- **POIs**: every useful kind, each in one of ten POI categories that sets the icon and label
  colour, shown in four zoom tiers (z13, 15, 16, 17), with a white icon on a coloured circle.
  Icons come from Maki/Temaki and OSM Carto (CC0) where they fit, otherwise our own.
- **Shields**: shaped and coloured after the road's country and network (A, B, L, K in Germany,
  A, N, S in NL, A, N, R and E in Belgium, Luxembourg's networks), each number from its tier's
  zoom.
  The country is found by the style, not from the number, since `A12` exists in three countries.
- **Looks**: warm in light mode first, a cool look later as a second colour table; one dark look.
  Satellite is derived from them. The Android app gets the same style (export-native-style).
- **Traffic**: pale road tints, so the traffic colours (with a casing) stay readable on top.

## Considered options
- **Patch the generated layers** (as before): almost every layer changes, and the generator's
  layer list and filters would have to be undone one by one.
- **Our own tiles** (Planetiler with our own profile): the data we need is already in the
  Protomaps tiles. Our own tiles would add a pipeline to every data update, for brands and
  address points only.

## Consequences
- No more style updates from upstream; Protomaps' tile schema is still theirs, so a schema
  change in a new extract can break our style. The schema is pinned: `scripts/data/download.sh`
  refuses a build whose major schema version isn't the one the style is written for (v4).
- Code that names base layers (`pois` in CategoryPanel, MapInteractions, Navigation and the
  Android MapController; `LABELS_START_LAYER`) keeps working: the new style keeps those ids.
- The sprite is ours too (`apps/web/public/map-sprites/<version>`, built from vendored CC0
  icons, in a folder named after its content hash so it can be cached for good); fonts stay in
  `data/assets`. The Android app always draws with the sprite it ships.
- The road country comes from simplified outlines (~1 km) that share their borders and reach
  out to sea: a road within ~1 km of a land border may get the neighbour's shields or, across
  it, the neutral one.
- Switched without a `?style=next` phase: the reference views (`pnpm --filter @openwebmap/web
  reference-views`) looked right in light/dark, desktop/mobile and on Android, and `pnpm perf`
  measured no slowdown (60 fps in all four scenarios, the old style 43–60). The old style and
  `@protomaps/basemaps` are gone. Details and how to change the style: docs/map-style.md.
