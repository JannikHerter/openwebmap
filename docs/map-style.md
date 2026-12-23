# Map style

Our own MapLibre style for the Protomaps tiles ([ADR 0015](decisions/0015-own-map-style.md)).
The web app builds it at runtime (`apps/web/src/map/style.ts`); the Android app ships an
export of it. Terms (Map style, POI, POI category, Road number, Shield) are in
[GLOSSARY.md](../GLOSSARY.md).

## Where things are

| File (`apps/web/…`)              | What                                                                  |
| -------------------------------- | --------------------------------------------------------------------- |
| `src/map/basemap/palette.ts`     | Colour tables: `WARM_LIGHT`, `DARK`, POI category and shield colours  |
| `src/map/basemap/layers.ts`      | Ground, roads, paths, buildings, boundaries, labels; layer order      |
| `src/map/basemap/pois.ts`        | Every POI kind: category, tier, icon (`POI_KINDS`, `DETAIL_ICONS`)    |
| `src/map/basemap/shields.ts`     | Road shields: parsing `ref`, colours and zooms per country, layout    |
| `src/map/basemap/countries.ts`   | Simplified DE/NL/BE/LU outlines (generated, `build-country-outlines`) |
| `map-icons/`                     | The vendored CC0 POI icons ([README](../apps/web/map-icons/README.md)) |
| `public/map-sprites/<version>/`  | The built sprite (generated, `build-sprites`; the folder is its hash)  |
| `src/map/style.ts`               | Puts it together with overlays, satellite, terrain, the world backdrop |

The tiles are Protomaps' schema **v4** (`version` in the PMTiles metadata);
`scripts/data/download.sh` refuses an extract with another major version. A new major
version can rename kinds and layers: check this style against it before raising
`TILE_SCHEMA_MAJOR`.

## Slim tiles

`data/tiles/basemap.pmtiles` has less in it than Protomaps': the layers, features, attributes and
ids that no version of our apps reads are left out, everything else is as it was (geometries,
order, tiles, format). That is a sixth to a fifth of the bytes: 86.6 → 69.3 MB around Köln,
258 → 214 MB around Luxembourg, and a quarter off the heaviest tenth of Köln's zoom 15 tiles.
`download.sh tiles` does it while it downloads (`scripts/data/convert-tiles.sh slim <url>`, Rust,
`apps/tiles`): the tool reads Protomaps' file itself, with the same few range requests as
`pmtiles extract`, and writes only the slim archive, byte for byte what it would make of an extract.
The shields' tiles are built from the slim one: every road they read is in it. All of Europe
(16.4 million tiles stored): 43.5 → 36.7 GB in 23 minutes on 4 cores, download included, with at most 0.7 GB of memory.

- **What is kept** is in `apps/tiles/keep.json`: rules of a filter, zooms and attributes, one per
  line. `apps/web/scripts/basemap-keep.ts` works them out from every style the web app and the
  Android app can build, from the styles of **every Android version released** (installed apps read
  the same archive; the rules of `android-<version>` are never taken out) and from the code that
  opens tiles itself: the link preview (`PREVIEW_READS`), the search in saved maps, spoken
  landmarks, clicks and 3D buildings (`CLICKED`).
- **How** `owm-tiles` decides: a feature stays if a rule takes it, or might (`within` isn't worked
  out). It keeps the attributes those rules read, and what the filters need to answer as before:
  every filter is asked again on the cut feature.
- Tiles of zoom 14 are the deepest of a downloaded region and of zoom 15 the deepest online: they
  are drawn at every zoom further in, so what those zooms need stays in them.
- **Ids** cost a tenth of a town's tile. POIs keep theirs (`setFeatureState`), buildings only near a
  building part and at a tile's edge. So `feature.id` is `undefined` for most buildings.
- `world-low.pmtiles` is left as it is.

**When a change needs something new** (a layer, a kind, an attribute, a lower zoom), a test fails
until `pnpm --filter @openwebmap/web basemap-keep` has written the new list. The tiles on the server
don't have it until they are built again with that list: **build and swap in new tiles first, then
deploy the change**, or let the style do without for a month. The archive says which rules made it
(`openwebmap:slim` in its metadata, `pmtiles show`). Without a new list nothing needs a rebuild.

`node apps/web/scripts/compare-slim.ts <full> <slim>` checks an archive against the one it was made
from with MapLibre's own evaluator: the same features for every layer of every style, the same value
for every property. `--styles=<dir>` adds the styles of a released app.

## POIs

Each kind in `POI_KINDS` (361 of them) has a **POI category**, which sets the circle and label
colour, and a **tier**, which sets the zoom it appears from. A kind that isn't listed is not
drawn (benches, street lamps, trees …). The `pois` layer keeps its id: the app looks POIs up by
it (map clicks, category search, navigation; Android `MapController`), and by `pois_extra`'s
(`POI_LAYERS`).

**Two POI layers.** The basemap leaves out what is tagged only `healthcare=*` or `office=*`:
physiotherapists, psychotherapists, lawyers, insurance agents, tax advisors, government offices
and the Jobcenter (in central Köln 30 % of the health places and nearly all offices; 212,000
named places in the region, 2026-12). `scripts/data/extra-pois.ts` makes points of them for
`overlays.pmtiles` (layer `pois`, [map-layers.md](data-sources/map-layers.md)), drawn by
`pois_extra`: the same look, right below `pois` so the basemap's POIs are placed first. The
same layer has the unnamed toilets and playgrounds mapped as areas, the places of worship whose
name only Wikidata or a monument list has ([worship-names.md](data-sources/worship-names.md)),
and the shops, doctors and offices only Overture Maps knows (ADR 0020,
[overture-places.md](data-sources/overture-places.md)): their kinds are marked `both`.
- A kind says which layer has it (`layer`: the basemap's by default, `"extra"`, `"both"`), and
  each layer's expressions list only its kinds: the style stays within its size budget
  (`basemap.test.ts`). The extra layer starts at tier 3 at the earliest: a university's office
  (`office=university`) isn't the university.
- Kinds that come only from the extra layer have their own block in `POI_KINDS`; most offices
  share the briefcase icon.

| Tier | From zoom | Examples                                                         |
| ---- | --------- | ---------------------------------------------------------------- |
| 1    | 13        | hospital, university, station, airport, castle, zoo              |
| 2    | 15        | fire station, police, town hall, school, supermarket, hotel      |
| 3    | 16        | restaurant, café, bakery, pharmacy, doctors, bus stop, playground |
| 4    | 17        | hairdresser, most shops and services, dentist, car repair        |

- Named POIs first. Unnamed ones only from zoom 17, and only toilets, playgrounds, drinking
  water, ATMs and parking (`unnamed` in `POI_KINDS`): people look for these without knowing a
  name.
- The tiles carry the POIs by zoom 15 (Protomaps' `min_zoom` only thins out lower zooms), but
  of what is mapped as an area only the named ones. The unnamed toilets and playgrounds among
  those come from the extra layer.
  Offline maps on Android are cut one zoom lower (14), so tier 3 and 4 POIs in dense towns
  can be missing offline.
- Categories: food & drink, shopping, services, health, public & emergency, education,
  culture & sights, transport, nature & leisure, lodging. Each has a light and a dark colour
  (`POI_COLORS`), chosen to be told apart from each other and from the road and traffic colours.
- `kind_detail` picks a more specific icon: a place of worship's religion, a restaurant's or
  fast food's cuisine, a pitch's sport (`DETAIL_ICONS`).
- Look: a white icon on a coloured circle with a thin ring, the label beside it in the same
  colour (`text-variable-anchor`: right, left, below, above). Kinds without an icon (forests,
  nature reserves) are a label only.
- While a list of places is open (a category, a chain) or the card of one of its results, the
  web app leaves only landmarks (tier 1), with the public transport layer on the stops too.
  Around a single place found by searching it leaves tiers 1 and 2 and the stops. The open
  place keeps its name (`src/map/QuietPois.tsx`). A town, street or park found by searching
  keeps all POIs. The Android app doesn't do this yet.

## Road shields

`ref` holds a road's numbers separated by `;`, written differently per country ("B 10" in
Germany and Luxembourg, "N230" in the Netherlands and Belgium). The route relations add
`shield_text`, read before the ref (a Belgian way tagged only "E25" on the A602; at Liège
"E25;E40;E42" on the A3, where only the first three numbers fit), and their E numbers as
`network_N`/`shield_text_N` (`e-road`, relations 1–4; up to two are shown). A shield shows
the number without the space after its letters ("B 312" → B312, "L 170 R" → L170 R), and a
number that comes twice (in the ref and a relation, "A 8" and "A8", or twice in the ref) is
shown once. A bare relation number ("1" on the Antwerp ring R1) is left out when the way
has a ref, and so is a `shield_text` holding a list ("A8;A16;E42"). A number is letters
(one or two, or three capitals for the Bavarian district roads, "HAS 23"), then a digit; a
ref that doesn't start like that is a name ("Am Bach") or a motorway exit ("Ast 9 A 10")
and gets no shield.

- **Country** by `within` on simplified outlines (~1 km), not by the number: `A12` exists in
  three of our countries. The outlines share their borders exactly (tested), so a road gets one
  country's shields; outside the four, or across a border, a neutral white shield. Coasts are
  pushed ~3 km out to sea, so dams (Afsluitdijk), coastal towns and islands (of more than
  ~1.5 km²: not Helgoland, which has no cars) stay inside. Where the two shores of an estuary
  would be pushed past each other (the Weser at Bremerhaven) the push is smaller, and narrow
  inlets that simplifying folds over (the Warnow at Rostock) are closed: MapLibre counts a
  fold as outside. Then each country's polygons are merged (`polygon-clipping`, a dev
  dependency of the build script only): `within` wants a line inside one polygon, and a road
  onto an island (Rügendamm, Zeelandbrug, Wolgast–Usedom) runs through two; the water left
  between them is filled, not a hole. Straits wider than two pushes (the 8 km Oosterschelde
  mouth under the Oosterscheldekering, the Scheldt at Antwerp, which Natural Earth leaves out
  of Belgium and where the coast isn't pushed next to the Netherlands) stay open: a road
  across them gets the neutral shield. The build script checks that no outline crosses
  itself and that pushing loses no land; the tests check fixed links with MapLibre's `within`.
  Asking the outline is slow: for every road in every shield layer, MapLibre reprojects all
  its vertices and tests each road segment against each edge. So a country's bounding box
  says no first and a few rectangles well inside it say yes (`country-boxes.ts`, from
  `scripts/build-country-boxes.ts`; a test checks they give the outline's answer); only roads
  near a border get to the outline. That halved the time the shields add to loading a view.
- **Up to three shields** side by side, one symbol layer per slot (`roads_shields_de`,
  `roads_shields_de_2`, `roads_shields_de_3`, …). Slot 1 is placed first, so it wins collisions.
  E numbers go last, except in Belgium, where they come first. Each number shows from its own
  zoom (below); the ones shown close up without gaps and are centred together (by their
  estimated widths: 0.62 em per character, the fit padding, and the sprite's margin outside
  its content box, which also counts in collisions: an e2e test checks that MapLibre places
  every shield of a group) on the middle of
  each piece of road (`line-center`: the same point in every slot's layer; with `line`
  MapLibre joins touching pieces per layer, and the slots would drift apart where a second
  number begins).
- **Spacing:** a motorway is a dozen pieces in a zoom 9 tile, each with its own shield, so a
  shield keeps room free around it (`icon-padding`: 16 px at zoom 9–10, 8 px from 13; none
  further out, where the town names, placed first, leave room for few shields anyway), which
  thins out the same road's shields (Erfurt at zoom 9: the A71 four times, not seven). Only
  on a group's outer sides: between its own shields the room stays at 2 px. Wider spacing
  hid streets' only shields in Köln, and the POIs and street names placed after the shields.
- **Colours** follow the signs (Americana's CC0 shield definitions for NL/BE/LU):

  | Country | Shields                                                                     |
  | ------- | --------------------------------------------------------------------------- |
  | DE      | A blue/white (only on motorways and trunks: Augsburg's district roads are "A" too), B yellow/black, L, K, S, St white |
  | NL      | A red/white, N yellow/black, S outlined                                     |
  | BE      | N blue/white, A, B, R outlined                                              |
  | LU      | A, B blue/white, N red/white, CR yellow/black                               |
  | all     | E green/white                                                               |

- **Zooms** per number: motorways and E roads from 6, national roads from 9 (DE B; NL and BE N with up to
  two digits; LU B and N), regional from 11 (DE L, S, St; NL and BE three-digit N, and N with a
  suffix, "N34z", as the tier counts characters; BE R and B),
  everything else from 13. From 11, E numbers show in Germany, the Netherlands and
  Luxembourg only on roads without another number: zoomed out they help find the way across
  countries, closer in the national number is the one on the exit signs (and a dual
  carriageway showed "A9 E49 E51" twice). Belgium keeps them, its signs show them first.
- Shield images are stretchable sprites (`icon-text-fit`), one per colour. The text colour is
  inside `text-field` (`format`), not a data-driven `text-color`: MapLibre sends a data-driven
  paint expression along with every tile, and this one cost a third of the frame rate while
  panning.
- Every layout property repeats the parsing, so it is kept small: each number becomes one
  string with its zoom and colour code in front ("6bA8": zoom 6, blue, "A8"), and the slots
  and zoom steps only move those strings around. The filter only checks that a road has enough
  numbers for the slot; whether a shield shows at the zoom is up to the layout (an empty text
  without an icon draws nothing).
- **Worked out ahead of time** (web app): the expressions above and the outlines in the
  filters were 525 of the style's 687 kB. Every MapLibre worker parsed them before it laid out
  the first tile (~500–600 ms on a laptop, several times that on a phone), and evaluated them
  for every road of every tile in 13 layers. `scripts/data/build-shields.sh` (run by
  `download.sh tiles` on each new basemap, before it is swapped in) evaluates them once instead,
  with MapLibre's own evaluator (`shield-values.ts`, `apps/web/scripts/build-shield-tiles.ts`),
  and writes `data/tiles/shields.pmtiles` (layer `shields`): per basemap tile the road pieces
  that show a shield at its zoom, with the basemap's geometry, and per slot `text1`–`text3`,
  `color1`–`color3` and `offset1`–`offset3` (ems, left out when 0); `alone` marks the
  neutral shields. The web map's layers (`shieldTileLayers`, source `owm-shields`) only read
  them: one per slot for all four countries, and one for the neutral shields (more room on
  their sides, placed first as before). The style is 131 kB, and the shields come with the
  map. The same road pieces give the same anchors; within a country the shields are placed in
  the same order; at a border all slot-1 shields now come before any slot 2, and between the
  countries the tile's order decides, not DE before NL before BE before LU. A unit test
  checks that the tile layers show what the expression layers show for every road of the
  shield tests, and that the build takes each road's country as `within` does. Outside the
  region the neutral shields still come from the world overview by expressions
  (`backdrop-roads_shields`), without the outlines: every road there is outside our countries.
  The builder reads the archive one directory at a time and sends each worker at most
  128 tile addresses per batch. A worker gets its next batch after SQLite has accepted
  its results. Long runs of identical tiles still get evaluated at every coordinate.
  The archive records the zooms that actually contain shields. The build script runs
  `pmtiles verify` before replacing the previous archive.
- **Android uses the same shield tiles online**. The four styles from
  `export-native-style.ts` share a separate `local-shields.json` with the original
  expressions. Downloaded regions only contain basemap extracts, so Android uses these
  expressions to draw their shields. It also falls back to them on a server that cannot
  serve the shield archive. Both the phone and Android Auto remember this per server
  until the app process restarts. No extra download is needed for offline regions.

## Place names

The tiles can carry a place (`places`, kind `locality`) one zoom before its `min_zoom`: most
towns from 7, many villages from 10, hamlets from 12. Collisions alone left zoom 7 with more names than
8 (172 against 144 between Strasbourg and Munich, desktop), so below 8 a place shows early
only with roughly 10,000 people or more (`population_rank` 6): 140 names there. Rank 7
(~20,000) halved them, but left little more than Salzburg and Hallein in the Alps on a phone.
At 10, where the villages arrive, the names keep more room around them (`text-padding` 14
instead of 8): 116 names instead of 152 in Upper Swabia. MapLibre takes the padding at the
tile's zoom, a whole number, so the curve changes 10 only; 9 and 11 keep 7 and 9.

## Close zoom

House numbers from 17 (buildings' `addr_housenumber`), one-way arrows from 16,
paths dashed by type (footway, cycleway, track, steps, bridleway) from 14, car parks from 15,
building outlines, and village and town names larger and in Medium. Road tints stay pale on
purpose: the traffic layer (with a dark casing) draws green to red on top.

## Satellite

Imagery begins at zoom 5 (`apps/places/src/imagery.ts`: a Sentinel-2 mosaic, from 11 aerial
photos). Below it satellite shows the normal light or dark map; from 5 the imagery, under
light translucent roads and light labels on a dark halo (the dark flavour's, `forSatellite`
in `style.ts`). It is one set of layers, not two: each property that differs switches at
zoom 5 (`untilImagery`: a `step` on the zoom, or the switch added to a curve over the zoom,
or a curve that starts above 5 cut to its first value), and the ground under the
imagery (land use, water, earth) and the casings end there. Shields and one-way arrows keep
their look. The Android app ships `satellite.json` and `satellite-dark.json`.

## The lite map

Where the browser draws WebGL on the CPU (no graphics driver, for example a Flatpak browser
whose NVIDIA runtime is older than the driver) or with Settings → Map detail → Light, the map
is simpler (`lite` in `buildStyle`). It is also drawn at Full HD at most while it moves, and
with the screen's own pixels once it rests (up to 2560 × 1440, `sharpenAtRest` in
`src/map/software.ts`). If labels look smeared at rest, check that first: Settings says when
the CPU draws the map.

## Changing the style

1. Edit `palette.ts`, `layers.ts`, `pois.ts` or `shields.ts`.
2. After a change to POI kinds, icons, shields or colours: `pnpm --filter @openwebmap/web
   build-sprites` (writes `public/map-sprites/<version>/`, the version being the files' hash,
   `sprite-version.ts`, and the Android sprite).
3. `pnpm --filter @openwebmap/web export-native-style` (Android; a test fails while stale).
   After a change to `shields.ts` (which number at which zoom, colours, texts, slots): rebuild
   the shields' tiles, `scripts/data/build-shields.sh` (main checkout; in a worktree
   `node apps/web/scripts/build-shield-tiles.ts <basemap> <out.mbtiles>` + `OWM_TILES`): the
   web map reads the values from them, the tests only compare the two layer sets.
   A layer, kind or attribute the style didn't use before: `basemap-keep`, and new tiles before
   the deploy ([Slim tiles](#slim-tiles)).
4. `pnpm check`, then compare the reference views with a run from before the change:

   ```bash
   pnpm dev:web   # needs the gateway (pnpm infra:up)
   pnpm --filter @openwebmap/web reference-views after   # --only=geisingen-z17,stuttgart-z11 for some
   # the same views of the old code: its dev server in a second checkout (git worktree) on
   # its own port, photographed by this checkout's script (the URL that Vite prints there)
   pnpm --filter @openwebmap/web reference-views before "$before_url"
   ```

   They go to `data/style-reference/<label>/` (13 views + live traffic, light/dark,
   desktop/mobile).
5. `pnpm --filter @openwebmap/web perf` against the old style for anything that adds layers or
   large expressions, and `speed` (`--only=load,jump`, development.md#is-my-build-slower) for
   how long the first view takes and how much more the workers have to do. `perf` measures frame
   times, not how long the workers take to lay out a tile.

The style must stay valid (`validateStyleMin`, tested) and within its budgets: 140 kB for the
web map, 681 kB for the Android app's, and its layer counts (`map.style.*` in
`scripts/ci/perf-budgets.json`, CI's `budgets` job, development.md#performance-budgets). It is built
in the browser, not downloaded, so the size is what MapLibre parses and compiles, once per
worker (~60 ms for the shields), and what the Android app ships per look (50 kB gzipped).

The web map lays out its tiles in up to four workers (half the cores, `gl.ts`): MapLibre 6
uses one outside Safari, and every tile then waits for the one before. In Zen on 12 cores,
ten views took 18.5 s with one worker and 10 s with four.
Most of it is the shields: every shield layer carries the country outlines, and every layout
property repeats the reading of the numbers.

**Expressions are evaluated per feature, and a `var` isn't cached**: MapLibre evaluates the
bound expression again each time a `var` is read, so a `let` only saves writing it out.
Layered `let`s that each read the one before several times cost multiplicatively; the
shields once took 120 ms per road and Köln's tiles never finished. `shields.ts` reads the
road's properties (cheap) where it needs them and an expensive value only a few times. The
most expensive roads (in Germany and Belgium) take 3–5 ms, a road with one number 0.4 ms. A
test counts how often their shields read the road's properties, which grows with every
re-evaluated `var`: 8,000–15,000 times now, 1.3–4.1 million with the layered `let`s, at most
50,000 (both took 0.2–0.4 µs per read, so roughly 20 ms). It counts rather than times, so a
busy machine doesn't fail it. A value
used in several places is still bound in a `let`, for the size: the style holds each shield
expression ~40 times.

**A list in an `in` is copied per feature on Android**: MapLibre Native copies it twice each time
it is evaluated. Write `["in", x, ["literal", […]]]` as usual: the export turns it into a `match`
with the same answer, which looks the value up in a hash table.

**The areas that fade in have no `minzoom` on purpose** (`landuse_park`, `_farm`, `_residential`,
`_industrial`, `_commercial`), although their tiles are laid out while they are still transparent.
Until a tile is loaded, one from further out stands in for it, on Android usually the one four zooms
up, which is always downloaded along (those in between only stand in if they are stored on the phone).
A `minzoom` takes the areas out of that tile, so they show up late: starting them one or two zooms
below their fade, the first look near Paris at zoom 11.9 differed in 76 % of the pixels. Low enough
for no first look to change (four below the fade), it leaves out 0–2 % of the fills. What did cost
was drawing them while transparent: our MapLibre for Android leaves that out (patch `0010`,
docs/android.md#our-maplibre), as MapLibre GL JS does.
